import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { createGitHubHostTransport, type GitHubInvocation } from "./github-host-transport.js";
import type { HostedRepository } from "./hosted-squash.js";
import type { TaskEvidenceGitTransport } from "./task-evidence-git-publication.js";
import { git, gitForGitHub } from "./workspace.js";

type RefCreate = Parameters<TaskEvidenceGitTransport["createRef"]>[0];

export type GitHubEvidencePublicationScope = RefCreate & {
  origin: string;
  candidateDirectory: string;
  maxBytes: number;
};

type Dependencies = {
  invoke?: GitHubInvocation;
  push?: (args: ["push", ...string[]], cwd: string) => Promise<void>;
};

type TreeRow = { path: string; mode: string; type: string; sha: string; size?: number };
type BlobRow = TreeRow & { size: number };

const exec = promisify(execFile);
const timeout = 30_000;
const maxBlobBytes = 9_000_000;
const maxResponseBytes = 13_000_000;
const maxTreeEntries = 512;
const name = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/;
const evidenceRef = /^refs\/heads\/captain\/evidence\/[a-z0-9][a-z0-9-]{0,127}$/;
const oid = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const transientStatuses = new Set([408, 429, 500, 502, 503, 504]);
const transientCodes = new Set(["EAGAIN", "ECONNRESET", "ETIMEDOUT", "EBUSY"]);

function requireMatch(condition: unknown, code: string): asserts condition {
  if (!condition) throw Object.assign(new Error(`GitHub evidence ${code}`), { code });
}

function exactText(pattern: RegExp, value: unknown): value is string {
  return typeof value === "string" && value === value.trim() && pattern.test(value);
}

function objectId(value: unknown): value is string {
  return exactText(oid, value) && /[1-9a-f]/.test(value);
}

function gitObjectHash(type: "blob" | "commit", bytes: Uint8Array, id: string): string {
  return createHash(id.length === 40 ? "sha1" : "sha256").update(`${type} ${bytes.byteLength}\0`).update(bytes).digest("hex");
}

function jsonObject(value: unknown, code: string): Record<string, unknown> {
  requireMatch(value && typeof value === "object" && !Array.isArray(value), code);
  return value as Record<string, unknown>;
}

const gh: GitHubInvocation = async args => {
  try {
    const { stdout } = await exec("gh", args, { windowsHide: true, timeout, maxBuffer: maxResponseBytes,
      env: { ...process.env, GH_PROMPT_DISABLED: "1", GH_PAGER: "cat" } });
    return { stdout, exitCode: 0 };
  } catch (error) {
    const failure = error as { code?: number | string; killed?: boolean; stdout?: string };
    if (typeof failure.code === "number" && typeof failure.stdout === "string") {
      return { stdout: failure.stdout, exitCode: failure.code };
    }
    throw Object.assign(new Error("GitHub evidence authenticated request failed"), { code: failure.killed ? "ETIMEDOUT" : failure.code });
  }
};

async function getObject(invoke: GitHubInvocation, endpoint: string, code: string): Promise<Record<string, unknown>> {
  const args = ["api", "--hostname", "github.com", "--method", "GET", "--include", "--header", "Accept: application/vnd.github+json",
    "--header", "X-GitHub-Api-Version: 2022-11-28", endpoint];
  for (let attempt = 0; ; attempt++) {
    let response: Awaited<ReturnType<GitHubInvocation>>;
    try {
      response = await invoke(args);
    } catch (error) {
      if (attempt < 2 && transientCodes.has((error as NodeJS.ErrnoException)?.code ?? "")) {
        await delay(50 * 2 ** attempt);
        continue;
      }
      requireMatch(false, code);
    }
    requireMatch(Buffer.byteLength(response.stdout) <= maxResponseBytes, code);
    const status = Number(/^HTTP\/\d+(?:\.\d+)?[ \t]+(\d{3})\b/.exec(response.stdout)?.[1]);
    if (attempt < 2 && transientStatuses.has(status)) {
      await delay(50 * 2 ** attempt);
      continue;
    }
    const split = /\r?\n\r?\n/.exec(response.stdout);
    requireMatch(status === 200 && response.exitCode === 0 && split, code);
    let decoded: unknown;
    try { decoded = JSON.parse(response.stdout.slice(split.index + split[0].length)); }
    catch { requireMatch(false, code); }
    return jsonObject(decoded, code);
  }
}

function evidencePath(value: unknown): value is string {
  return typeof value === "string" && value === value.trim() && !/[\\:%\u0000-\u001f\u007f]/.test(value) &&
    value.split("/").every(segment => segment && segment.toLowerCase() !== ".git" && !/[. ]$/.test(segment));
}

function validateTree(input: readonly unknown[], maxBytes: number, commit: string): BlobRow[] {
  requireMatch(input.length > 0 && input.length <= maxTreeEntries, "tree-mismatch");
  const files: BlobRow[] = [];
  const directories = new Set<string>();
  const paths = new Set<string>();
  let remaining = maxBytes;
  for (const entry of input) {
    const row = jsonObject(entry, "tree-mismatch");
    const { path, mode, type, sha, size } = row;
    requireMatch(evidencePath(path) && !paths.has(path.toLowerCase()) && objectId(sha) && sha.length === commit.length, "tree-mismatch");
    paths.add(path.toLowerCase());
    if (type === "tree") {
      requireMatch(mode === "040000", "tree-mismatch");
      directories.add(path);
    } else {
      requireMatch(type === "blob" && mode === "100644" && typeof size === "number" && Number.isSafeInteger(size) && size >= 0,
        "tree-mismatch");
      requireMatch(size <= maxBlobBytes && size <= remaining, "budget-exceeded");
      remaining -= size;
      files.push({ path, mode, type, sha, size });
    }
  }
  const usedDirectories = new Set<string>();
  for (const file of files) {
    const components = file.path.split("/");
    components.pop();
    for (let depth = 1; depth <= components.length; depth++) {
      const directory = components.slice(0, depth).join("/");
      requireMatch(directories.has(directory), "tree-mismatch");
      usedDirectories.add(directory);
    }
  }
  requireMatch(files.length > 0 && usedDirectories.size === directories.size, "tree-mismatch");
  return files;
}

function verifyBlob(bytes: Buffer, row: BlobRow): Buffer {
  requireMatch(bytes.byteLength === row.size && gitObjectHash("blob", bytes, row.sha) === row.sha, "blob-mismatch");
  return bytes;
}

function blobBytes(raw: Record<string, unknown>, row: BlobRow): Buffer {
  requireMatch(raw.sha === row.sha && raw.size === row.size && raw.encoding === "base64" &&
    typeof raw.content === "string" && /^[A-Za-z0-9+/=\r\n]*$/.test(raw.content), "blob-mismatch");
  const encoded = raw.content.replace(/[\r\n]/g, "");
  requireMatch(encoded.length === 4 * Math.ceil(row.size / 3), "blob-mismatch");
  const bytes = Buffer.from(encoded, "base64");
  requireMatch(bytes.toString("base64") === encoded, "blob-mismatch");
  return verifyBlob(bytes, row);
}

function scrubbedReadEnvironment(): NodeJS.ProcessEnv {
  return {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key))),
    GIT_ALLOW_PROTOCOL: "", GIT_NO_LAZY_FETCH: "1", GIT_NO_REPLACE_OBJECTS: "1", GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0",
    GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
  };
}

async function localObject(directory: string, args: string[], maxBuffer: number): Promise<Buffer> {
  const { stdout } = await exec("git", ["--no-replace-objects", "--no-lazy-fetch", ...args], {
    cwd: directory, encoding: "buffer", env: scrubbedReadEnvironment(), timeout, maxBuffer: Math.max(maxBuffer, 1024), windowsHide: true,
  });
  return stdout;
}

async function inspectLocal(directory: string, commit: string, maxBytes: number) {
  const raw = await localObject(directory, ["cat-file", "commit", commit], 65_536);
  const separator = raw.indexOf("\n\n");
  requireMatch(separator >= 0 && gitObjectHash("commit", raw, commit) === commit, "commit-mismatch");
  const headers = raw.subarray(0, separator).toString("latin1").split("\n");
  const tree = headers[0].slice("tree ".length);
  requireMatch(headers[0].startsWith("tree ") && objectId(tree) && tree.length === commit.length &&
    !headers.some(header => header.startsWith("parent ")), "commit-mismatch");
  const listing = await localObject(directory, ["ls-tree", "--full-tree", "-rltz", commit], 524_288);
  const decoded = new TextDecoder("utf-8", { fatal: true }).decode(listing);
  requireMatch(decoded.endsWith("\0"), "tree-mismatch");
  const row = /^(\d{6}) (\S+) ([a-f0-9]+) +(-|\d+)\t(.+)$/;
  const files = validateTree(decoded.slice(0, -1).split("\0").map(line => {
    const parsed = row.exec(line);
    requireMatch(parsed, "tree-mismatch");
    const [, mode, type, sha, size, path] = parsed;
    return { path, mode, type, sha, size: size === "-" ? undefined : Number(size) };
  }), maxBytes, commit);
  const entries: Awaited<ReturnType<TaskEvidenceGitTransport["inspectCandidate"]>>["entries"][number][] = [];
  for (const row of files) {
    const bytes = await localObject(directory, ["cat-file", "blob", row.sha], row.size);
    entries.push({ path: row.path, mode: row.mode, bytes: verifyBlob(bytes, row) });
  }
  return { commit, parents: [], entries };
}

export function createGitHubEvidencePublicationTransport(input: GitHubEvidencePublicationScope, dependencies: Dependencies = {}): TaskEvidenceGitTransport {
  const { repository: { id, fullName }, commit, candidateDirectory, origin, ref, visibility, maxBytes } = input;
  requireMatch(Number.isSafeInteger(id) && id > 0 && exactText(name, fullName) && !/\/\.{1,2}$/.test(fullName) &&
    objectId(commit) && exactText(evidenceRef, ref) && (visibility === "private" || visibility === "public") &&
    origin === `https://github.com/${fullName}.git` && path.isAbsolute(candidateDirectory) &&
    Number.isSafeInteger(maxBytes) && maxBytes > 0, "scope-mismatch");
  const repository = { id, fullName };
  const invoke = dependencies.invoke ?? gh;
  const push = dependencies.push ?? gitForGitHub;
  const host = createGitHubHostTransport(invoke);
  const repositoryReader = host.evidenceReader(ref);
  const endpoint = `/repos/${fullName}/git`;

  function requireRepository(requested: HostedRepository) {
    requireMatch(requested?.id === id && requested.fullName === fullName, "scope-mismatch");
  }

  async function observeRepository() {
    const observed = await repositoryReader.getRepository({ ...repository });
    requireMatch(observed.visibility === visibility, "visibility-changed");
    return observed;
  }

  return {
    async getRepository(requested) {
      requireRepository(requested);
      return repositoryReader.getRepository({ ...repository });
    },
    async readRef(requested, requestedRef) {
      requireRepository(requested);
      requireMatch(requestedRef === ref, "scope-mismatch");
      return { repository: { ...repository }, ref, head: await host.readTopicHead({ ...repository }, ref) };
    },
    async inspectCandidate(requestedCommit, requestedMaxBytes) {
      requireMatch(requestedCommit === commit && requestedMaxBytes === maxBytes, "scope-mismatch");
      return inspectLocal(await realpath(candidateDirectory), commit, maxBytes);
    },
    async readCommit(requested, requestedCommit, requestedMaxBytes) {
      requireRepository(requested);
      requireMatch(requestedCommit === commit && requestedMaxBytes === maxBytes, "scope-mismatch");
      await observeRepository();
      const node = await getObject(invoke, `${endpoint}/commits/${commit}`, "commit-unavailable");
      const tree = jsonObject(node.tree, "commit-mismatch").sha;
      requireMatch(node.sha === commit && Array.isArray(node.parents) && node.parents.length === 0 && objectId(tree) &&
        tree.length === commit.length, "commit-mismatch");
      const listing = await getObject(invoke, `${endpoint}/trees/${tree}?recursive=1`, "tree-unavailable");
      requireMatch(listing.sha === tree && listing.truncated === false && Array.isArray(listing.tree), "tree-mismatch");
      const rows = validateTree(listing.tree, maxBytes, commit);
      const entries: Awaited<ReturnType<TaskEvidenceGitTransport["readCommit"]>>["entries"][number][] = [];
      for (const row of rows) {
        const blob = await getObject(invoke, `${endpoint}/blobs/${row.sha}`, "blob-unavailable");
        entries.push({ path: row.path, mode: row.mode, bytes: blobBytes(blob, row) });
      }
      return { repository: { ...repository }, commit, parents: [], entries };
    },
    async createRef(request) {
      requireRepository(request.repository);
      requireMatch(request.ref === ref && request.commit === commit && request.visibility === visibility, "scope-mismatch");
      const candidate = await realpath(candidateDirectory);
      await inspectLocal(candidate, commit, maxBytes);
      const parent = await realpath(tmpdir());
      const isolated = await mkdtemp(path.join(parent, "captain-evidence-push-"));
      try {
        await git(["init", "--quiet", "--bare", "--template=", `--object-format=${commit.length === 40 ? "sha1" : "sha256"}`], isolated);
        await git(["config", "--local", "http.followRedirects", "false"], isolated);
        await git(["config", "--local", "protocol.allow", "never"], isolated);
        await git(["config", "--local", "protocol.https.allow", "always"], isolated);
        await git(["-c", "protocol.file.allow=always", "fetch", "--no-tags", "--no-write-fetch-head", "--no-recurse-submodules", candidate, commit], isolated);
        requireMatch(await git(["rev-parse", "--verify", `${commit}^{commit}`], isolated) === commit, "commit-mismatch");
        const current = await host.readTopicHead({ ...repository }, ref);
        requireMatch(current === null, "ref-exists");
        await observeRepository();
        try {
          await push(["push", "--atomic", "--porcelain", "--no-follow-tags", "--recurse-submodules=no",
            `--force-with-lease=${ref}:`, origin, `${commit}:${ref}`], isolated);
        } catch {
          requireMatch(false, "push-indeterminate");
        }
      } finally {
        if (path.dirname(isolated) === parent && path.basename(isolated).startsWith("captain-evidence-push-")) {
          await rm(isolated, { recursive: true });
        }
      }
    },
  };
}
