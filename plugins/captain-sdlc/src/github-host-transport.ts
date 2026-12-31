import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import type { HostedMergeReceipt, HostedProvider, HostedPullRequest, HostedRepository } from "./hosted-squash.js";
import { draftPublicationCorrelation, type DraftPublicationComment, type DraftPublicationHost, type DraftPublicationPull } from "./draft-publication.js";
import { createGitHubNativeProjectReader } from "./github-native-project.js";
import { createGitHubProjectMembershipHost } from "./project-membership-github.js";
import type { ProjectMembershipHost } from "./project-membership.js";
import { createGitHubIssueProgressHost } from "./issue-progress-github.js";
import type { IssueProgressHost } from "./issue-progress.js";
import { validArtifactPath, type TaskEvidenceReader } from "./task-evidence.js";
import type { IssuePublicationHost, PublishedIssue } from "./issue-publication.js";

export interface GitHubPullRequest extends HostedPullRequest {
  state: "open" | "closed";
  draft: boolean;
  source: HostedPullRequest["source"] & { head: string };
  target: HostedPullRequest["target"] & { repository: HostedRepository; head: string };
}

export interface GitHubRepositoryObservation {
  repository: HostedRepository;
  branches: ReadonlyArray<{ ref: string; head: string }>;
  pulls: readonly GitHubPullRequest[];
  complete: boolean;
}

export type GitHubTaskVisibility = "public" | "private";

export interface GitHubIssueObservation {
  repository: HostedRepository;
  visibility: GitHubTaskVisibility;
  number: number;
  nodeId: string;
  title: string;
  body: string;
  state: "open" | "closed";
  locked: boolean;
  milestoneNumber: number | null;
}

export interface GitHubSquashRequest {
  repository: HostedRepository;
  number: number;
  sourceRef: string;
  targetRef: string;
  approvedHead: string;
  nonce: string;
  commitTitle: string;
  commitMessage: string;
}

export interface GitHubHostTransport extends HostedProvider {
  readPullRequest(repository: HostedRepository, number: number): Promise<GitHubPullRequest>;
  readBranchHead(repository: HostedRepository, ref: string): Promise<string>;
  readCommitTree?(repository: HostedRepository, oid: string): Promise<string>;
  readTopicHead(repository: HostedRepository, ref: string): Promise<string | null>;
  listOpenPullRequests(repository: HostedRepository): Promise<GitHubPullRequest[]>;
  assertRequiredChecks(repository: HostedRepository, head: string, checks: readonly GitHubRequiredCheck[]): Promise<VerifiedGitHubCheck[]>;
  mergeSquash(request: GitHubSquashRequest): Promise<HostedMergeReceipt>;
}
export type GitHubRequiredCheck = { name: string; appId: number };
export type VerifiedGitHubCheck = GitHubRequiredCheck & { id: number; head: string };

export type GitHubInvocation = (args: string[], input?: string, signal?: AbortSignal) =>
  Promise<{ stdout: string; exitCode: number | null }>;
type GitHubActionsReadControl = {
  signal: AbortSignal;
  beforeRequest(): void;
  exhaustedRateLimit(): void;
};
export type GitHubActionsReader = {
  listRuns(start: string, end: string, page: number, perPage: number): Promise<unknown>;
  readRun(runId: number): Promise<unknown>;
  readAttempt(runId: number, attempt: number): Promise<unknown>;
  listJobs(runId: number, attempt: number, page: number, perPage: number): Promise<unknown>;
  listArtifacts(runId: number, page: number, perPage: number): Promise<unknown>;
  readWorkflowDefinition(path: string, revision: string): Promise<unknown>;
};
export const githubWorkflowPath = /^\.github\/workflows\/[A-Za-z0-9_.-]{1,120}\.ya?ml$/;
type GitHubEvidenceInvocation = (args: string[]) => Promise<{ stdout: Buffer; exitCode: number | null }>;
export type GitHubHostErrorKind = "read" | "refused" | "indeterminate";

type JsonObject = Record<string, unknown>;

const apiVersion = "2022-11-28";
const requestTimeout = 30_000;
const maxResponseBytes = 8 * 1024 * 1024;
const maxEvidenceBytes = 9_000_000;
const maxEvidenceHeaderBytes = 65_536;
const issuePageSize = 100;
const maxIssuePages = 10;
const transientReadStatuses = new Set([408, 429, 500, 502, 503, 504]);
const transientReadErrors = new Set(["EAGAIN", "EBUSY", "ECONNRESET", "ETIMEDOUT"]);
const oidPattern = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const repositoryPattern = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/;
const refusedStatuses = new Map([
  [403, "GitHub refused permission or repository policy for the squash request"],
  [404, "GitHub could not resolve the approved pull request"],
  [405, "GitHub refused to merge under the current pull request rules"],
  [409, "GitHub refused the squash because the approved pull request head changed"],
  [422, "GitHub rejected the squash request"],
]);

export class GitHubHostError extends Error {
  readonly kind: GitHubHostErrorKind;
  readonly status: number | undefined;

  constructor(kind: GitHubHostErrorKind, message: string, status?: number) {
    super(message);
    this.name = "GitHubHostError";
    this.kind = kind;
    this.status = status;
  }
}

function runGh(args: string[], input: string | undefined, limit: number, signal?: AbortSignal): Promise<{ stdout: Buffer; exitCode: number | null }> {
  return new Promise((resolve, reject) => {
    const child = spawn("gh", args, {
      env: { ...process.env, GH_PROMPT_DISABLED: "1", GH_PAGER: "cat" },
      stdio: ["pipe", "pipe", "ignore"],
      windowsHide: true,
      signal,
    });
    const timer = setTimeout(() => {
      child.kill();
      reject(Object.assign(new Error("GitHub CLI request timed out"), { code: "ETIMEDOUT" }));
    }, requestTimeout);
    timer.unref();
    const output: Buffer[] = [];
    let size = 0;
    child.stdout.on("data", chunk => {
      size += chunk.length;
      if (size <= limit) output.push(chunk);
      else {
        clearTimeout(timer);
        child.kill();
        reject(new Error("GitHub response exceeded the bounded output limit"));
      }
    });
    child.on("error", error => {
      clearTimeout(timer);
      reject(error);
    });
    child.stdin.on("error", () => {});
    child.stdin.end(input);
    child.on("close", exitCode => {
      clearTimeout(timer);
      resolve({ stdout: Buffer.concat(output), exitCode });
    });
  });
}

const runGhApi: GitHubInvocation = async (args, input, signal) => {
  const { stdout, exitCode } = await runGh(args, input, maxResponseBytes, signal);
  return { stdout: stdout.toString("utf8"), exitCode };
};
const runGhEvidence: GitHubEvidenceInvocation = args => runGh(args, undefined, maxEvidenceBytes + maxEvidenceHeaderBytes);

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function object(value: unknown, message: string): JsonObject {
  assert(value !== null && typeof value === "object" && !Array.isArray(value), message);
  return value as JsonObject;
}

function assertRepository(repository: HostedRepository) {
  assert(Number.isSafeInteger(repository?.id) && repository.id > 0 &&
    typeof repository.fullName === "string" && repositoryPattern.test(repository.fullName) &&
    !/\/(?:\.|\.\.)$/.test(repository.fullName), "Invalid trusted GitHub repository identity");
}

function assertNumber(number: unknown): asserts number is number {
  assert(typeof number === "number" && Number.isSafeInteger(number) && number > 0,
    "Invalid exact GitHub pull request number");
}

function branchName(ref: string): string {
  assert(typeof ref === "string" && ref.startsWith("refs/heads/") && ref.length <= 1024,
    "Invalid exact GitHub branch ref");
  const branch = ref.slice("refs/heads/".length);
  assert(!branch.includes("..") && !branch.endsWith(".") && branch.split("/").every(component =>
    /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/.test(component) && !component.endsWith(".lock")),
  "Invalid exact GitHub branch ref");
  return branch;
}

function sameRepository(left: HostedRepository | null, right: HostedRepository): boolean {
  return left?.id === right.id && left.fullName === right.fullName;
}

function repositoryFromHost(input: unknown): HostedRepository {
  const value = object(input, "GitHub returned an invalid repository response");
  assert(typeof value.id === "number" && typeof value.full_name === "string",
    "GitHub repository response lacks its exact name or ID");
  const repository = { id: value.id, fullName: value.full_name };
  assertRepository(repository);
  return repository;
}

function normalizeSide(input: unknown, allowNullRepository = false): GitHubPullRequest["source"] {
  const value = object(input, "GitHub returned an invalid pull request side");
  assert(typeof value.ref === "string" && typeof value.sha === "string" && oidPattern.test(value.sha),
    "GitHub pull request ref or revision is invalid");
  const ref = "refs/heads/" + value.ref;
  branchName(ref);
  const repository = value.repo === null && allowNullRepository ? null : repositoryFromHost(value.repo);
  return { repository, ref, head: value.sha };
}

function normalizePullRequest(input: unknown, repository: HostedRepository): GitHubPullRequest {
  const value = object(input, "GitHub returned an invalid pull request");
  assertNumber(value.number);
  assert((value.state === "open" || value.state === "closed") && typeof value.draft === "boolean",
    "GitHub returned an invalid pull request state");
  const source = normalizeSide(value.head, true);
  const target = normalizeSide(value.base);
  assert(target.repository && sameRepository(target.repository, repository),
    "GitHub pull request target repository differs from approval");
  const merged = typeof value.merged_at === "string" && Number.isFinite(Date.parse(value.merged_at));
  assert((value.merged_at === null || merged) && (value.merged === undefined || value.merged === merged),
    "GitHub returned contradictory pull request merge evidence");
  let landed: string | null = null;
  if (merged) {
    assert(value.state === "closed" && typeof value.merge_commit_sha === "string" && oidPattern.test(value.merge_commit_sha),
      "GitHub pull request lacks an exact landed revision");
    landed = value.merge_commit_sha;
  }
  return { number: value.number, state: value.state, draft: value.draft, merged,
    landed, source, target: { ...target, repository: target.repository } };
}

function validateMergeRequest(request: GitHubSquashRequest): void {
  assertRepository(request.repository);
  assertNumber(request.number);
  assert(branchName(request.sourceRef) !== branchName(request.targetRef), "Invalid identical source and target refs");
  assert(typeof request.approvedHead === "string" && oidPattern.test(request.approvedHead), "Invalid approved source OID");
  assert(typeof request.commitTitle === "string" && request.commitTitle.trim() && request.commitTitle.length <= 256 &&
    !/[\r\n\0]/.test(request.commitTitle) && !/^\s*Captain-Retirement\s*:/i.test(request.commitTitle),
  "Invalid exact commit title");
  assert(typeof request.nonce === "string" && /^[a-f0-9]{64}$/.test(request.nonce) &&
    typeof request.commitMessage === "string" && Buffer.byteLength(request.commitMessage) <= 64 * 1024 &&
    !request.commitMessage.includes("\0"), "Invalid exact journal commit message");
  const lines = request.commitMessage.replace(/(?:\r?\n)+$/, "").split(/\r?\n/);
  const expected = "Captain-Retirement: " + request.nonce;
  const trailers = lines.filter(line => /^\s*Captain-Retirement\s*:/i.test(line));
  assert(trailers.length === 1 && trailers[0] === expected && lines.at(-1) === expected,
    "Invalid exact journal correlation trailer");
}

function readHttp(response: string): { status: number | undefined; body: unknown; rateLimited?: boolean } {
  const head = /^(?:HTTP\/\d+(?:\.\d+)?)[ \t]+(\d{3})[^\r\n]*\r?\n/.exec(response);
  const separator = /\r?\n\r?\n/.exec(response);
  if (!head || !separator) return { status: undefined, body: undefined };
  const status = Number(head[1]);
  const body = response.slice(separator.index + separator[0].length);
  const headers = response.slice(head[0].length, separator.index);
  const rateLimited = /^x-ratelimit-remaining:[ \t]*0[ \t]*\r?$/im.test(headers) || status === 429 ||
    (status === 403 && (/^retry-after:/im.test(headers) || /rate limit/i.test(body)));
  try {
    return { status, body: JSON.parse(body), rateLimited };
  } catch {
    return { status, body: undefined, rateLimited };
  }
}

/**
 * The caller must bind this adapter to committed repository configuration and
 * persist the approved squash attempt before requesting a mutation.
 */
export function createGitHubHostTransport(invoke: GitHubInvocation = runGhApi,
    invokeEvidence: GitHubEvidenceInvocation = runGhEvidence): GitHubHostTransport & {
  openActionsRepository(repository: HostedRepository, control: GitHubActionsReadControl): Promise<GitHubActionsReader>;
  observeRepository(fullName: string): Promise<GitHubRepositoryObservation>;
  changeDraft(input: { repository: HostedRepository; pullNumber: number; sourceRef: string; targetRef: string;
    sourceHead: string; targetHead: string; mergeHead: string }, effect: "ready" | "restore",
    authorize: () => Promise<boolean>): Promise<void>;
  draftReader(repository: HostedRepository): (args: string[]) => Promise<string>;
  draft: Omit<DraftPublicationHost, "pushRef">;
  tasks: {
    readIssue(repository: HostedRepository, number: number): Promise<GitHubIssueObservation>;
    readProject: ReturnType<typeof createGitHubNativeProjectReader>;
    readPolicyBlob(repository: HostedRepository, commit: string):
      Promise<{ repository: HostedRepository; visibility: GitHubTaskVisibility; blob: string }>;
  };
  issuePublication: IssuePublicationHost;
  issueProgress: IssueProgressHost;
  projectMembership: ProjectMembershipHost;
  evidenceReader(ref: string): TaskEvidenceReader;
} {
  function indeterminate(status?: number): GitHubHostError {
    return new GitHubHostError("indeterminate",
      "GitHub squash outcome is unproven. Reconcile the durable attempt with a fresh read before any further action.",
      status);
  }

  async function api(method: "GET" | "PUT" | "POST", endpoint: string, body?: JsonObject,
      control?: GitHubActionsReadControl): Promise<unknown> {
    const args = ["api", "--hostname", "github.com", "--method", method, "--include",
      "--header", "Accept: application/vnd.github+json", "--header", "X-GitHub-Api-Version: " + apiVersion, endpoint];
    if (body !== undefined) args.push("--input", "-");
    for (let attempt = 0;; attempt++) {
      const mayRetry = !control && method === "GET" && attempt < 2;
      let response: Awaited<ReturnType<GitHubInvocation>>;
      control?.beforeRequest();
      try {
        const input = body === undefined ? undefined : JSON.stringify(body);
        response = control ? await invoke(args, input, control.signal) : await invoke(args, input);
      } catch (error) {
        if (mayRetry && transientReadErrors.has((error as NodeJS.ErrnoException | undefined)?.code ?? "")) {
          await delay(50 * 2 ** attempt);
          continue;
        }
        if (method === "POST") throw new GitHubHostError("indeterminate", "GitHub publication outcome is uncertain.");
        throw method === "PUT" ? indeterminate() : new GitHubHostError("read", "GitHub authenticated read failed");
      }
      const { status, body: result, rateLimited } = readHttp(response.stdout);
      if (rateLimited) control?.exhaustedRateLimit();
      if (status === (method === "POST" && endpoint !== "graphql" ? 201 : 200) && response.exitCode === 0 && result !== undefined) return result;
      if (method === "POST") {
        const refused = status !== undefined && [400, 401, 403, 404, 409, 422].includes(status);
        throw new GitHubHostError(refused ? "refused" : "indeterminate",
          refused ? "GitHub refused the publication action." : "GitHub publication outcome is uncertain.", status);
      }
      if (method === "PUT") {
        const refusal = status === undefined ? undefined : refusedStatuses.get(status);
        if (refusal) throw new GitHubHostError("refused", refusal, status);
        throw indeterminate(status);
      }
      if (!mayRetry || !status || !transientReadStatuses.has(status)) {
        throw new GitHubHostError("read", "GitHub authenticated read did not return a valid result", status);
      }
      await delay(50 * 2 ** attempt);
    }
  }

  async function repositoryMetadata(repository: HostedRepository, control?: GitHubActionsReadControl) {
    assertRepository(repository);
    const endpoint = "/repos/" + repository.fullName;
    const metadata = object(await api("GET", endpoint, undefined, control), "GitHub returned invalid repository metadata");
    const hostRepository = repositoryFromHost(metadata);
    assert(sameRepository(hostRepository, repository), "GitHub repository differs from its trusted repository identity");
    return { endpoint, metadata };
  }

  async function openActionsRepository(repository: HostedRepository, control: GitHubActionsReadControl): Promise<GitHubActionsReader> {
    const { endpoint } = await repositoryMetadata(repository, control);
    const runs = endpoint + "/actions/runs";
    const get = (resource: string) => api("GET", resource, undefined, control);
    const run = (id: number) => {
      assertNumber(id);
      return runs + "/" + id;
    };
    const attempt = (id: number, number: number) => {
      assertNumber(number);
      return run(id) + "/attempts/" + number;
    };
    const pages = (page: number, perPage: number) => {
      assertNumber(page);
      assertNumber(perPage);
      assert(page <= 100 && perPage <= 100, "Actions pagination exceeds the read bound");
      return { per_page: String(perPage), page: String(page) };
    };
    return {
      listRuns(start, end, page, perPage) {
        const utc = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
        assert(utc.test(start) && utc.test(end) && start < end, "Invalid Actions creation window");
        return get(runs + "?" + new URLSearchParams({ created: start + ".." + end, ...pages(page, perPage) }));
      },
      readRun: id => get(run(id)),
      readAttempt: (id, number) => get(attempt(id, number)),
      listJobs: (id, number, page, perPage) =>
        get(attempt(id, number) + "/jobs?" + new URLSearchParams(pages(page, perPage))),
      listArtifacts: (id, page, perPage) => get(run(id) + "/artifacts?" + new URLSearchParams(pages(page, perPage))),
      readWorkflowDefinition(path, revision) {
        assert(githubWorkflowPath.test(path) && oidPattern.test(revision), "Actions workflow definition needs an exact path and revision");
        return get(endpoint + "/contents/" + path + "?ref=" + revision);
      },
    };
  }

  async function verifyRepository(repository: HostedRepository): Promise<string> {
    assertRepository(repository);
    await verifyActor();
    return (await repositoryMetadata(repository)).endpoint;
  }

  async function verifyActor() {
    const identity = object(await api("GET", "/user"), "GitHub authentication did not identify a user");
    assert(typeof identity.id === "number" && Number.isSafeInteger(identity.id) && identity.id > 0,
      "GitHub authentication did not identify a user");
    return identity.id;
  }

  function verifiedVisibility(metadata: JsonObject): GitHubTaskVisibility {
    const visibility = metadata.visibility;
    assert((visibility === "public" || visibility === "private") && metadata.private === (visibility === "private"),
      "GitHub repository visibility is unavailable or unsupported");
    return visibility;
  }

  function normalizeIssue(issue: JsonObject, repository: HostedRepository, visibility: GitHubTaskVisibility, number: number): GitHubIssueObservation {
    assert(Number.isSafeInteger(number) && number > 0, "Invalid exact GitHub issue number");
    const repositoryUrl = `https://api.github.com/repos/${repository.fullName}`;
    assert(!Object.hasOwn(issue, "pull_request") && issue.number === number && issue.repository_url === repositoryUrl,
      "GitHub issue differs from the exact requested repository and issue");
    assert(typeof issue.node_id === "string" && /^[A-Za-z0-9+/_=-]{1,256}$/.test(issue.node_id) &&
      typeof issue.title === "string" && (issue.body === null || typeof issue.body === "string") &&
      (issue.state === "open" || issue.state === "closed") && typeof issue.locked === "boolean",
      "GitHub returned incomplete issue metadata");
    let milestoneNumber: number | null = null;
    if (issue.milestone !== null) {
      const milestone = object(issue.milestone, "GitHub returned invalid issue milestone metadata");
      assert(typeof milestone.number === "number" && Number.isSafeInteger(milestone.number) && milestone.number > 0,
        "GitHub returned an invalid issue milestone number");
      milestoneNumber = milestone.number;
    }
    return { repository, visibility, number, nodeId: issue.node_id, title: issue.title, body: issue.body ?? "",
      state: issue.state, locked: issue.locked, milestoneNumber };
  }

  async function issueRepositoryContext(repository: HostedRepository) {
    const { endpoint, metadata } = await repositoryMetadata(repository);
    const visibility = verifiedVisibility(metadata);
    assert(metadata.has_issues === true, "GitHub repository issues are unavailable or disabled");
    return { endpoint, visibility };
  }

  async function readIssueResponse(repository: HostedRepository, number: number) {
    assert(Number.isSafeInteger(number) && number > 0, "Invalid exact GitHub issue number");
    const { endpoint, visibility } = await issueRepositoryContext(repository);
    const row = object(await api("GET", `${endpoint}/issues/${number}`), "GitHub returned invalid issue metadata");
    return { row, visibility };
  }

  async function readIssue(repository: HostedRepository, number: number): Promise<GitHubIssueObservation> {
    const { row, visibility } = await readIssueResponse(repository, number);
    return normalizeIssue(row, repository, visibility, number);
  }

  function publishedIssue(row: JsonObject, repository: HostedRepository, visibility: GitHubTaskVisibility, number: number): PublishedIssue {
    const { nodeId, title, body, state } = normalizeIssue(row, repository, visibility, number);
    const actor = object(row.user, "GitHub issue has no authenticated author identity");
    assert(typeof actor.id === "number" && Number.isSafeInteger(actor.id) && actor.id > 0, "GitHub issue has an invalid author identity");
    return { repository, visibility, actorId: actor.id, number, nodeId, state, title, body };
  }

  async function readIssueContext(repository: HostedRepository) {
    assertRepository(repository);
    const actorId = await verifyActor();
    const { visibility } = await issueRepositoryContext(repository);
    return { repository, visibility, actorId };
  }

  const issuePublication: IssuePublicationHost = {
    readContext: readIssueContext,
    async listIssues(repository, correlation) {
      assert(/^[a-f0-9]{64}$/.test(correlation), "Invalid GitHub issue operation correlation");
      const { endpoint, visibility } = await issueRepositoryContext(repository);
      const issues = new Map<number, PublishedIssue>();
      for (let page = 1; page <= maxIssuePages; page++) {
        const query = new URLSearchParams({ state: "all", sort: "created", direction: "asc", per_page: String(issuePageSize), page: String(page) });
        const response = await api("GET", `${endpoint}/issues?${query}`);
        assert(Array.isArray(response) && response.length <= issuePageSize, "GitHub returned an invalid issue listing");
        for (const item of response) {
          const row = object(item, "GitHub returned an invalid issue listing row");
          if (Object.hasOwn(row, "pull_request")) continue;
          assert(typeof row.number === "number", "GitHub returned an issue without a number");
          if (issues.has(row.number)) return { complete: false, issues: [...issues.values()] };
          issues.set(row.number, publishedIssue(row, repository, visibility, row.number));
        }
        if (response.length < issuePageSize) return { complete: true, issues: [...issues.values()] };
      }
      return { complete: false, issues: [...issues.values()] };
    },
    async readIssue(repository, number) {
      const { row, visibility } = await readIssueResponse(repository, number);
      return publishedIssue(row, repository, visibility, number);
    },
    async createIssue(input) {
      const { repository, visibility, actorId, title, body } = input;
      assert(title.trim() === title && title.length > 0 && title.length <= 256 && !/[\r\n\x00]/.test(title) &&
        body.trim().length > 0 && body.length <= 65_536 && !body.includes("\x00"), "Invalid approved GitHub issue text");
      const current = await readIssueContext(repository);
      assert(current.actorId === actorId && current.visibility === visibility, "GitHub issue actor or visibility changed before publication");
      await api("POST", `/repos/${repository.fullName}/issues`, { title, body });
    },
  };

  async function readPullRequest(repository: HostedRepository, number: number): Promise<GitHubPullRequest> {
    assertNumber(number);
    const endpoint = await verifyRepository(repository);
    const value = normalizePullRequest(await api("GET", endpoint + "/pulls/" + number), repository);
    assert(value.number === number, "GitHub returned a pull request different from the exact requested number");
    return value;
  }

  async function readTopicHead(repository: HostedRepository, ref: string): Promise<string | null> {
    const branch = branchName(ref);
    const endpoint = await verifyRepository(repository);
    let response;
    try {
      response = await api("GET", endpoint + "/git/ref/heads/" + encodeURIComponent(branch));
    } catch (error) {
      if (error instanceof GitHubHostError && error.status === 404) return null;
      throw error;
    }
    const result = object(response, "GitHub returned an invalid branch response");
    const commit = object(result.object, "GitHub branch response lacks a commit object");
    assert(result.ref === ref && commit.type === "commit" &&
      typeof commit.sha === "string" && oidPattern.test(commit.sha),
    "GitHub branch response lacks the exact ref or commit");
    return commit.sha;
  }

  function evidenceReader(ref: string): TaskEvidenceReader {
    branchName(ref);
    return {
      async getRepository(repository) {
        assertRepository(repository);
        await verifyActor();
        const { metadata } = await repositoryMetadata(repository);
        return { repository, visibility: verifiedVisibility(metadata) };
      },
      async readArtifact({ repository, commit, path }) {
        assert(oidPattern.test(commit), "Invalid exact GitHub evidence revision");
        assert(validArtifactPath(path), "Invalid exact GitHub evidence path");
        const head = await readTopicHead(repository, ref);
        assert(head, "GitHub evidence ref is unavailable");
        const endpoint = "/repos/" + repository.fullName;
        if (head !== commit) {
          const comparison = object(await api("GET", `${endpoint}/compare/${commit}...${head}?per_page=1&page=1`),
            "GitHub did not verify evidence ancestry");
          const base = object(comparison.base_commit, "GitHub comparison has no exact base");
          const mergeBase = object(comparison.merge_base_commit, "GitHub comparison has no exact merge base");
          assert(comparison.status === "ahead" && base.sha === commit && mergeBase.sha === commit,
            "GitHub evidence revision is not reachable from the configured ref");
        }
        const relative = path.split("/").map(encodeURIComponent).join("/");
        const { stdout, exitCode } = await invokeEvidence(["api", "--hostname", "github.com", "--method", "GET", "--include",
          "--header", "Accept: application/vnd.github.raw+json", "--header", "X-GitHub-Api-Version: " + apiVersion,
          `${endpoint}/contents/${relative}?ref=${commit}`]);
        const header = stdout.subarray(0, maxEvidenceHeaderBytes).toString("latin1");
        const separator = /\r?\n\r?\n/.exec(header);
        assert(exitCode === 0 && /^HTTP\/\d+(?:\.\d+)?[ \t]+200\b/.test(header) && separator,
          "GitHub did not return the exact evidence payload");
        const bytes = stdout.subarray(separator.index + separator[0].length);
        assert(bytes.length <= maxEvidenceBytes, "GitHub evidence payload exceeded the bounded byte limit");
        assert(await readTopicHead(repository, ref) === head, "GitHub evidence ref changed during retrieval");
        return { repository, commit, path, bytes };
      },
    };
  }

  async function readPolicyBlob(repository: HostedRepository, commit: string) {
    assert(oidPattern.test(commit), "Invalid exact GitHub policy revision");
    const { endpoint, metadata } = await repositoryMetadata(repository);
    const value = object(await api("GET", `${endpoint}/git/commits/${commit}`), "Invalid hosted policy commit");
    const tree = object(value.tree, "Hosted policy commit has no tree");
    assert(value.sha === commit && typeof tree.sha === "string" && oidPattern.test(tree.sha), "Hosted policy commit changed");
    async function treeEntry(oid: string, entry: string, type: string, mode: string) {
      const content = object(await api("GET", `${endpoint}/git/trees/${oid}`), "Invalid hosted policy tree");
      assert(content.sha === oid && content.truncated === false && Array.isArray(content.tree), "Hosted policy tree is incomplete");
      const entries = content.tree.map(value => object(value, "Invalid hosted policy tree entry")).filter(value => value.path === entry);
      const [selected] = entries;
      assert(entries.length === 1 && selected.type === type && selected.mode === mode &&
        typeof selected.sha === "string" && oidPattern.test(selected.sha), "Hosted policy path is unavailable or not a regular file");
      return selected.sha;
    }
    const directory = await treeEntry(tree.sha, ".captain-sdlc", "tree", "040000");
    const blob = await treeEntry(directory, "codex-policy.json", "blob", "100644");
    return { repository, visibility: verifiedVisibility(metadata), blob };
  }

  function draftPull(raw: unknown, repository: HostedRepository): DraftPublicationPull {
    const pull = normalizePullRequest(raw, repository);
    const row = object(raw, "GitHub returned invalid draft metadata");
    assert(row.body === null || typeof row.body === "string", "GitHub returned an invalid draft body");
    const body = row.body ?? "";
    return { number: pull.number, repository, sourceRepository: pull.source.repository,
      sourceRef: pull.source.ref, targetRef: pull.target.ref, sourceHead: pull.source.head, targetHead: pull.target.head,
      state: pull.state, draft: pull.draft, body, correlation: draftPublicationCorrelation(body) };
  }

  function draftComment(raw: unknown): DraftPublicationComment {
    const row = object(raw, "GitHub returned invalid checkpoint metadata");
    assertNumber(row.id);
    assert(typeof row.body === "string", "GitHub returned an invalid checkpoint comment");
    return { id: row.id, body: row.body, correlation: draftPublicationCorrelation(row.body) };
  }

  const readProject = createGitHubNativeProjectReader(invoke);
  return {
    openActionsRepository,
    async changeDraft(input, effect, authorize) {
      const { repository, pullNumber } = input;
      assertRepository(repository);
      assertNumber(pullNumber);
      const restoring = effect === "restore";
      const p = object(await api("GET", "/repos/" + repository.fullName + "/pulls/" + pullNumber), "Missing PR");
      const exact = (side: unknown, ref: string, head: string) => {
        const value = object(side, "Invalid PR branch");
        return object(value.repo, "Missing PR repository").id === repository.id &&
          value.ref === branchName(ref) && value.sha === head && oidPattern.test(head);
      };
      assert((restoring || effect === "ready") && p.number === pullNumber && p.state === "open" && p.auto_merge === null &&
        p.draft === !restoring && typeof p.node_id === "string" && /^[A-Za-z0-9_=-]+$/.test(p.node_id) &&
        p.merge_commit_sha === input.mergeHead && oidPattern.test(input.mergeHead) &&
        exact(p.head, input.sourceRef, input.sourceHead) && exact(p.base, input.targetRef, input.targetHead),
        "Draft transition pins changed");
      const action = restoring ? "convertPullRequestToDraft" : "markPullRequestReadyForReview";
      const query = "mutation($id:ID!){" + action + "(input:{pullRequestId:$id}){pullRequest{id isDraft}}}";
      assert(await authorize(), "Draft transition authority withdrawn");
      const outcome = object(await api("POST", "graphql", { query, variables: { id: p.node_id } }), "Unknown draft status");
      const data = object(outcome.data, "Missing transition readback");
      const changed = object(object(data[action], "Missing transition").pullRequest, "Missing changed PR");
      assert(!outcome.errors && changed.id === p.node_id && changed.isDraft === restoring, "Unconfirmed draft transition");
    },
    draftReader(repository) {
      assertRepository(repository);
      const root = "repos/" + repository.fullName;
      return async args => {
        const [apiName, endpoint] = args;
        assert(apiName === "api" && args.length === 2 && (endpoint === root || endpoint.startsWith(root + "/")) &&
          !/[\s\\#]|\.\.|%(?:25|2e|5c|00|0a|0d)/i.test(endpoint), "Invalid draft repository read");
        return JSON.stringify(await api("GET", "/" + endpoint));
      };
    },
    readPullRequest,
    readTopicHead,
    tasks: { readIssue, readProject, readPolicyBlob },
    issuePublication,
    issueProgress: createGitHubIssueProgressHost({ api, readIssue, readContext: readIssueContext }),
    projectMembership: createGitHubProjectMembershipHost({ invoke, readActor: verifyActor, readProject }),
    evidenceReader,
    draft: {
      readRef: readTopicHead,
      async listPulls(repository, sourceRef, targetRef) {
        const endpoint = await verifyRepository(repository);
        const owner = repository.fullName.split("/", 1)[0];
        const query = new URLSearchParams({ state: "all", head: `${owner}:${branchName(sourceRef)}`,
          base: branchName(targetRef), per_page: "100", page: "1" });
        const items = await api("GET", `${endpoint}/pulls?${query}`);
        assert(Array.isArray(items) && items.length <= 100, "GitHub returned an invalid draft listing");
        const pulls = items.map(item => draftPull(item, repository));
        assert(new Set(pulls.map(pull => pull.number)).size === pulls.length, "GitHub draft listing returned duplicate PRs");
        return { complete: items.length < 100, pulls };
      },
      async createDraft(input) {
        const { repository, sourceRef, targetRef, sourceHead, targetHead, title, body, correlation } = input;
        assert(draftPublicationCorrelation(body) === correlation && oidPattern.test(sourceHead) && oidPattern.test(targetHead), "Invalid exact GitHub draft request");
        const [source, target] = await Promise.all([readTopicHead(repository, sourceRef), readTopicHead(repository, targetRef)]);
        if (source !== sourceHead || target !== targetHead) throw new GitHubHostError("refused", "GitHub ref pins changed before draft creation.");
        const endpoint = await verifyRepository(repository);
        return draftPull(await api("POST", `${endpoint}/pulls`, { head: branchName(sourceRef), base: branchName(targetRef), title, body, draft: true }), repository);
      },
      async listComments(repository, pullNumber) {
        assertNumber(pullNumber);
        const endpoint = await verifyRepository(repository);
        const items = await api("GET", `${endpoint}/issues/${pullNumber}/comments?per_page=100&page=1`);
        assert(Array.isArray(items) && items.length <= 100, "GitHub returned an invalid checkpoint comment listing");
        const comments = items.map(draftComment);
        assert(new Set(comments.map(comment => comment.id)).size === comments.length, "GitHub checkpoint listing returned duplicate comments");
        return { complete: items.length < 100, comments };
      },
      async appendComment({ repository, pullNumber, body, correlation }) {
        assertNumber(pullNumber);
        assert(draftPublicationCorrelation(body) === correlation, "Invalid exact GitHub checkpoint request");
        const endpoint = await verifyRepository(repository);
        return draftComment(await api("POST", `${endpoint}/issues/${pullNumber}/comments`, { body }));
      },
    },
    async observeRepository(fullName) {
      assert(repositoryPattern.test(fullName) && !/\/(?:\.|\.\.)$/.test(fullName), "Invalid GitHub repository name");
      const endpoint = "/repos/" + fullName;
      const [identity, repoResult] = await Promise.all([api("GET", "/user"), api("GET", endpoint)]);
      const actor = object(identity, "GitHub authentication did not identify a user");
      assert(typeof actor.id === "number" && Number.isSafeInteger(actor.id) && actor.id > 0, "GitHub authentication did not identify a user");
      const repository = repositoryFromHost(repoResult);
      assert(repository.fullName.toLowerCase() === fullName.toLowerCase(), "GitHub observation did not return the configured repository");
      const [branchPage, pullPage] = await Promise.all([
        api("GET", `${endpoint}/branches?per_page=100&page=1`),
        api("GET", `${endpoint}/pulls?state=all&sort=updated&direction=desc&per_page=100&page=1`),
      ]);
      assert(Array.isArray(branchPage) && branchPage.length <= 100 && Array.isArray(pullPage) && pullPage.length <= 100,
        "Invalid bounded GitHub inventory response");
      const refs = new Set<string>();
      const branches = branchPage.map(raw => {
        const item = object(raw, "GitHub repository observation returned an invalid branch");
        const commit = object(item.commit, "GitHub repository observation lacks a branch commit");
        assert(typeof item.name === "string" && typeof commit.sha === "string" && oidPattern.test(commit.sha), "GitHub branch ref or head is invalid");
        const ref = `refs/heads/${item.name}`;
        branchName(ref);
        assert(!refs.has(ref), "GitHub inventory returned a duplicate branch");
        refs.add(ref);
        return { ref, head: commit.sha };
      });
      const pulls = pullPage.map(raw => normalizePullRequest(raw, repository));
      assert(new Set(pulls.map(pull => pull.number)).size === pulls.length, "GitHub inventory returned a duplicate pull request");
      return { repository, branches, pulls, complete: branchPage.length < 100 && pullPage.length < 100 };
    },
    async readCommitTree(repository, oid) {
      assert(oidPattern.test(oid), "GitHub commit verification requires an exact object ID");
      const endpoint = await verifyRepository(repository);
      const commit = object(await api("GET", `${endpoint}/git/commits/${oid}`), "Invalid hosted Git commit");
      const tree = object(commit.tree, "Hosted Git commit has no tree");
      assert(commit.sha === oid && typeof tree.sha === "string" && oidPattern.test(tree.sha),
        "Hosted Git commit tree differs from the exact requested commit");
      return tree.sha;
    },
    async assertRequiredChecks(repository, head, checks) {
      const endpoint = await verifyRepository(repository);
      assert(oidPattern.test(head) && checks.length > 0, "Hosted verification requires exact configured checks at the approved HEAD");
      const verified: VerifiedGitHubCheck[] = [];
      for (const check of checks) {
        const query = new URLSearchParams({ check_name: check.name, app_id: String(check.appId), filter: "latest", per_page: "2" });
        const result = object(await api("GET", `${endpoint}/commits/${head}/check-runs?${query}`), "Invalid hosted check response");
        assert(result.total_count === 1 && Array.isArray(result.check_runs) && result.check_runs.length === 1,
          `Hosted check ${check.name} is missing or ambiguous`);
        const current = object(result.check_runs[0], "Invalid hosted check run");
        const app = object(current.app, "Hosted verification does not identify its check app");
        assert(typeof current.id === "number" && Number.isSafeInteger(current.id) && app.id === check.appId && current.name === check.name && current.head_sha === head &&
          current.status === "completed" && current.conclusion === "success", `Hosted check ${check.name} has no success at the approved HEAD`);
        verified.push({ ...check, id: current.id, head });
      }
      return verified;
    },
    async readBranchHead(repository, ref) {
      const head = await readTopicHead(repository, ref);
      if (!head) throw new GitHubHostError("read", "The requested GitHub destination ref is absent.", 404);
      return head;
    },
    async listOpenPullRequests(repository) {
      const endpoint = await verifyRepository(repository);
      const opened = new Map<number, GitHubPullRequest>();
      for (let page = 1; page <= 100; page++) {
        const values = await api("GET", endpoint + "/pulls?state=open&sort=created&direction=asc&per_page=100&page=" + page);
        assert(Array.isArray(values) && values.length <= 100, "GitHub returned an invalid open pull request page");
        for (const raw of values) {
          const value = normalizePullRequest(raw, repository);
          assert(value.state === "open" && !value.merged && !opened.has(value.number),
            "GitHub open pull request pagination changed; refresh dependency evidence");
          opened.set(value.number, value);
        }
        if (values.length < 100) return [...opened.values()];
      }
      throw new Error("GitHub open pull request list exceeded its bounded page count");
    },
    async mergeSquash(request) {
      const { repository, number, sourceRef, targetRef, approvedHead, commitTitle, commitMessage } = request;
      try {
        validateMergeRequest(request);
        const value = await readPullRequest(repository, number);
        assert(value.state === "open" && !value.draft && !value.merged &&
          sameRepository(value.source.repository, repository) && value.source.ref === sourceRef &&
          value.source.head === approvedHead && value.target.ref === targetRef,
        "GitHub pull request binding no longer matches the approved squash");
      } catch (error) {
        const reason = error instanceof Error ? error.message : "the host verification failed";
        throw new GitHubHostError("refused", `Hosted squash preflight refused the request before submission: ${reason}`,
          error instanceof GitHubHostError ? error.status : undefined);
      }
      const result = await api("PUT", "/repos/" + repository.fullName + "/pulls/" + number + "/merge", {
        sha: approvedHead, merge_method: "squash", commit_title: commitTitle, commit_message: commitMessage,
      });
      if (result === null || typeof result !== "object" || !("merged" in result) || result.merged !== true ||
          !("sha" in result) || typeof result.sha !== "string" || !oidPattern.test(result.sha)) throw indeterminate(200);
      return { method: "squash", repository, pullRequest: number, sourceHead: approvedHead, landed: result.sha };
    },
  };
}
