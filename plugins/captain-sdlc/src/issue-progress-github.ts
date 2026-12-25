import type { HostedRepository } from "./hosted-squash.js";
import type { IssueProgressComment, IssueProgressHost, IssueProgressScope } from "./issue-progress.js";

type JsonObject = Record<string, unknown>;
type ErrorKind = "read" | "refused" | "indeterminate";
type IssueSubject = Awaited<ReturnType<IssueProgressHost["readIssue"]>> & { locked: boolean };

export type GitHubIssueProgressDependencies = {
  api(method: "GET" | "POST", endpoint: string, body?: JsonObject): Promise<unknown>;
  readIssue(repository: HostedRepository, number: number): Promise<IssueSubject>;
  readContext: IssueProgressHost["readContext"];
};

export class GitHubIssueProgressHostError extends Error {
  constructor(readonly kind: ErrorKind, message: string, readonly status?: number) {
    super(message);
    this.name = "GitHubIssueProgressHostError";
  }
}

const apiBase = "https://api.github.com";
const markerPrefix = "captain-issue-progress:";
const correlationPattern = /^[a-f0-9]{64}$/;
const repoName = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/;
const nodeId = /^[A-Za-z0-9+/_=-]{1,256}$/;
const pageSize = 100;
const maxPages = 10;

function object(value: unknown): JsonObject | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : undefined;
}

function positiveId(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function sameRepository(left: HostedRepository, right: HostedRepository): boolean {
  return left.id === right.id && left.fullName === right.fullName;
}

function assertBinding(condition: unknown, kind: ErrorKind, message: string, status?: number): asserts condition {
  if (!condition) throw new GitHubIssueProgressHostError(kind, message, status);
}

function exactScope(input: IssueProgressScope, kind: ErrorKind): IssueProgressScope {
  const { repository, issue, visibility, taskId, targetRef } = input;
  assertBinding(positiveId(repository.id) && typeof repository.fullName === "string" && repoName.test(repository.fullName) &&
    !/\/(?:\.|\.\.)$/.test(repository.fullName) && (visibility === "private" || visibility === "public") &&
    issue.repositoryId === repository.id && positiveId(issue.number) && typeof issue.nodeId === "string" && nodeId.test(issue.nodeId),
  kind, "Invalid exact GitHub repository or issue for progress comments.");
  return { repository: { id: repository.id, fullName: repository.fullName },
    issue: { repositoryId: issue.repositoryId, number: issue.number, nodeId: issue.nodeId }, visibility, taskId, targetRef };
}

const issueEndpoint = (scope: IssueProgressScope) => `/repos/${scope.repository.fullName}/issues/${scope.issue.number}`;
const commentEndpoint = (scope: IssueProgressScope, id: number) => `/repos/${scope.repository.fullName}/issues/comments/${id}`;

function boundComment(value: unknown, scope: IssueProgressScope, kind: ErrorKind) {
  const row = object(value);
  assertBinding(row && positiveId(row.id) && row.issue_url === apiBase + issueEndpoint(scope) &&
    row.url === apiBase + commentEndpoint(scope, row.id) && typeof row.body === "string" &&
    Buffer.from(row.body, "utf8").toString("utf8") === row.body, kind, "GitHub returned an unverified issue comment.");
  return { id: row.id, body: row.body, actorId: object(row.user)?.id };
}

function normalizeComment(row: ReturnType<typeof boundComment>, scope: IssueProgressScope, kind: ErrorKind): IssueProgressComment {
  assertBinding(positiveId(row.actorId), kind, "GitHub returned an issue comment without a verified author.");
  return { id: row.id, body: row.body, actorId: row.actorId, repository: { ...scope.repository }, issue: { ...scope.issue } };
}

function validateBody(body: string, correlation: string) {
  assertBinding(typeof correlation === "string" && correlationPattern.test(correlation), "refused", "Invalid progress comment correlation.");
  const trailer = `\n\n<!-- ${markerPrefix}${correlation} -->`;
  assertBinding(typeof body === "string" && body.endsWith(trailer) && Buffer.byteLength(body) <= 8192 + trailer.length &&
    Buffer.from(body, "utf8").toString("utf8") === body && !body.includes("\0"), "refused", "Invalid approved progress comment body.");
  const text = body.slice(0, -trailer.length);
  assertBinding(text.trim().length > 0 && !text.includes(markerPrefix), "refused", "Invalid approved progress comment text.");
}

/** Official issue-comment REST routes only. The caller owns the signed attempt and independent receipt. */
export function createGitHubIssueProgressHost(dependencies: GitHubIssueProgressDependencies): IssueProgressHost {
  async function verifyIssue(scope: IssueProgressScope, kind: "read" | "refused") {
    const observed = await dependencies.readIssue({ ...scope.repository }, scope.issue.number);
    assertBinding(sameRepository(observed.repository, scope.repository) && observed.number === scope.issue.number &&
      observed.nodeId === scope.issue.nodeId && observed.visibility === scope.visibility &&
      (observed.state === "open" || observed.state === "closed"), kind, "GitHub issue identity or visibility differs from the approved issue.");
    return observed;
  }

  return {
    readContext: repository => dependencies.readContext(repository),
    readIssue: (repository, number) => dependencies.readIssue(repository, number),

    async listComments(input, correlation) {
      const scope = exactScope(input, "read");
      assertBinding(typeof correlation === "string" && correlationPattern.test(correlation), "read", "Invalid progress comment correlation.");
      await verifyIssue(scope, "read");
      const comments: IssueProgressComment[] = [];
      let lastId = 0;
      for (let page = 1; page <= maxPages; page++) {
        const query = new URLSearchParams({ per_page: String(pageSize), page: String(page) });
        const response = await dependencies.api("GET", `${issueEndpoint(scope)}/comments?${query}`);
        assertBinding(Array.isArray(response) && response.length <= pageSize, "read", "GitHub returned an invalid issue comment page.");
        for (const item of response) {
          const row = boundComment(item, scope, "read");
          if (row.id <= lastId) return { complete: false, comments: [] };
          lastId = row.id;
          if (row.body.includes(correlation)) comments.push(normalizeComment(row, scope, "read"));
        }
        if (response.length < pageSize) return { complete: true, comments };
      }
      return { complete: false, comments: [] };
    },

    async readComment(input, id) {
      const scope = exactScope(input, "read");
      assertBinding(positiveId(id), "read", "Invalid exact GitHub issue comment number.");
      await verifyIssue(scope, "read");
      const row = boundComment(await dependencies.api("GET", commentEndpoint(scope, id)), scope, "read");
      assertBinding(row.id === id, "read", "GitHub returned an issue comment different from the requested comment.");
      return normalizeComment(row, scope, "read");
    },

    async appendComment(input) {
      const scope = exactScope(input.scope, "refused");
      const { actorId, body, correlation } = input;
      assertBinding(positiveId(actorId), "refused", "Invalid approved GitHub progress actor.");
      validateBody(body, correlation);

      const issue = await verifyIssue(scope, "refused");
      assertBinding(issue.state === "open" && issue.locked === false, "refused", "GitHub issue is closed or its unlocked state cannot be verified.");
      const context = await dependencies.readContext({ ...scope.repository });
      assertBinding(sameRepository(context.repository, scope.repository) && context.visibility === scope.visibility && context.actorId === actorId,
        "refused", "GitHub repository visibility or authenticated actor differs from the approved progress action.", 403);

      const value = await dependencies.api("POST", `${issueEndpoint(scope)}/comments`, { body });
      const posted = normalizeComment(boundComment(value, scope, "indeterminate"), scope, "indeterminate");
      assertBinding(posted.body === body && posted.actorId === actorId, "indeterminate", "GitHub progress append response does not match the approved actor and body.");
    },
  };
}
