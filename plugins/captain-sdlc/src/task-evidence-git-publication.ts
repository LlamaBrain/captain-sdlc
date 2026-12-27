import { createHash, randomBytes } from "node:crypto";
import { lstat } from "node:fs/promises";
import path from "node:path";
import { putAuthorizedOnceExact, readAuthorizedReadOnly } from "./authority.js";
import type { HostedRepository } from "./hosted-squash.js";
import type { TaskEvidenceCustodyDependencies } from "./task-evidence-custody.js";

type Publication = Parameters<TaskEvidenceCustodyDependencies["publish"]>[0];
type PublicationManifest = Publication["manifest"];
type Visibility = Publication["destination"]["visibility"];

export const gitEvidenceManifestPath = ".captain/evidence-manifest.json";

export type TaskEvidenceGitApproval = {
  authorizationId: string;
  repository: HostedRepository;
  visibility?: Visibility;
  ref: string;
  commit: string;
  manifestSha256: string;
  maxBytes: number;
};

type ExactApproval = TaskEvidenceGitApproval & { visibility: Visibility };
type RefCreate = Pick<ExactApproval, "repository" | "visibility" | "ref" | "commit">;
type GitCommit = {
  commit: string;
  parents: readonly string[];
  entries: readonly { path: string; mode: string; bytes: Uint8Array }[];
};

export interface TaskEvidenceGitTransport {
  getRepository(repository: HostedRepository): Promise<{ repository: HostedRepository; visibility: Visibility }>;
  readRef(repository: HostedRepository, ref: string): Promise<{ repository: HostedRepository; ref: string; head: string | null }>;
  /** Enumerate the complete tree and read regular blobs within the authorized size bound. */
  inspectCandidate(commit: string, maxBytes: number): Promise<GitCommit>;
  /** Atomically create only the exact absent ref. Refuse other identity or visibility and existing refs. */
  createRef(request: RefCreate): Promise<void>;
  /** Independently read the immutable commit and its complete tree from the bound repository. */
  readCommit(repository: HostedRepository, commit: string, maxBytes: number): Promise<GitCommit & { repository: HostedRepository }>;
}

type Dependencies = {
  transport: TaskEvidenceGitTransport;
  /** Resolve the current signed authority for the exact normalized scope. */
  verifyAuthorization(approval: ExactApproval): Promise<boolean>;
};

type Attempt = {
  schemaVersion: 1;
  approval: ExactApproval;
  correlation: string;
  nonce: string;
  manifest: PublicationManifest;
};

export class GitEvidencePublicationError extends Error {
  constructor(readonly code: string) {
    super(`Git evidence publication ${code}`);
    this.name = "GitEvidencePublicationError";
  }
}

const bucket = "task-evidence-git-attempts";
const evidenceRef = /^refs\/heads\/captain\/evidence\/[a-z0-9][a-z0-9-]{0,127}$/;
const oid = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const sha = /^[0-9a-f]{64}$/;
const repositoryName = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/;

function requireMatch(condition: unknown, code: string): asserts condition {
  if (!condition) throw new GitEvidencePublicationError(code);
}

function digest(payload: Uint8Array | string): string {
  return createHash("sha256").update(payload).digest("hex");
}

function sameRepository(left: HostedRepository, right: HostedRepository): boolean {
  return left.id === right?.id && left.fullName === right.fullName;
}

function exactText(pattern: RegExp, value: string): boolean {
  return typeof value === "string" && value === value.trim() && pattern.test(value);
}

function artifactPath(value: string): boolean {
  return typeof value === "string" && value === value.trim() && !/[\\:%\u0000-\u001f\u007f]/.test(value) &&
    value.toLowerCase() !== gitEvidenceManifestPath && value.split("/").every(segment =>
      segment && segment.toLowerCase() !== ".git" && !/[. ]$/.test(segment));
}

function canonicalManifest(manifest: PublicationManifest): PublicationManifest {
  requireMatch(manifest?.schemaVersion === 1 && Array.isArray(manifest.artifacts) && manifest.artifacts.length > 0,
    "manifest-mismatch");
  const paths = new Set<string>();
  const artifacts = manifest.artifacts.map(artifact => {
    requireMatch(artifact && artifactPath(artifact.path) && !paths.has(artifact.path.toLowerCase()) &&
      Number.isSafeInteger(artifact.bytes) && artifact.bytes >= 0 && exactText(sha, artifact.sha256), "manifest-mismatch");
    paths.add(artifact.path.toLowerCase());
    return { path: artifact.path, sha256: artifact.sha256, bytes: artifact.bytes };
  });
  artifacts.sort((left, right) => left.path < right.path ? -1 : left.path === right.path ? 0 : 1);
  return { schemaVersion: 1, artifacts };
}

export function gitEvidenceManifestBytes(manifest: PublicationManifest): Uint8Array {
  return Buffer.from(`${JSON.stringify(canonicalManifest(manifest))}\n`, "utf8");
}

function matchesBlob(bytes: Uint8Array | undefined, expected: { bytes: number; sha256: string }): boolean {
  return bytes instanceof Uint8Array && bytes.byteLength === expected.bytes && digest(bytes) === expected.sha256;
}

function matchesPayloads(blobs: readonly { path: string; bytes: Uint8Array }[], manifest: PublicationManifest): boolean {
  if (!Array.isArray(blobs) || blobs.length !== manifest.artifacts.length) return false;
  const observed = new Map(blobs.map(blob => [blob.path, blob.bytes]));
  return manifest.artifacts.every(artifact => matchesBlob(observed.get(artifact.path), artifact));
}

function verifyTree(commit: GitCommit, approval: ExactApproval, manifest: PublicationManifest, code: string) {
  requireMatch(commit?.commit === approval.commit && Array.isArray(commit.parents) && commit.parents.length === 0 &&
    Array.isArray(commit.entries) && commit.entries.length === manifest.artifacts.length + 1 &&
    commit.entries.every(entry => entry.mode === "100644"), code);
  const index = commit.entries.find(entry => entry.path === gitEvidenceManifestPath);
  requireMatch(matchesBlob(index?.bytes, { bytes: gitEvidenceManifestBytes(manifest).byteLength, sha256: approval.manifestSha256 }) &&
    matchesPayloads(commit.entries.filter(entry => entry.path !== gitEvidenceManifestPath), manifest), code);
}

export class TaskEvidenceGitPublication {
  private readonly approval: ExactApproval;

  constructor(private readonly dataRoot: string, approval: TaskEvidenceGitApproval, private readonly dependencies: Dependencies) {
    const { authorizationId, repository, ref, commit, manifestSha256, maxBytes, visibility = "private" } = approval;
    this.approval = { authorizationId, repository: { id: repository.id, fullName: repository.fullName },
      visibility, ref, commit, manifestSha256, maxBytes };
  }

  readonly reader: TaskEvidenceCustodyDependencies["reader"] = {
    getRepository: async repository => {
      this.requireRepository(repository, this.approval.commit);
      return this.observeRepository();
    },
    readPublication: async locator => {
      this.requireRepository(locator.repository, locator.commit);
      const attempt = await this.readAttempt();
      requireMatch(attempt && attempt.correlation === locator.correlation, "scope-mismatch");
      await this.readRemote(attempt.manifest);
      return { repository: { ...this.approval.repository }, commit: this.approval.commit,
        correlation: attempt.correlation, manifest: attempt.manifest };
    },
    readArtifact: async request => {
      this.requireRepository(request.repository, request.commit);
      const attempt = await this.readAttempt();
      requireMatch(attempt && attempt.manifest.artifacts.some(artifact => artifact.path === request.path), "artifact-mismatch");
      const remote = await this.readRemote(attempt.manifest);
      const entry = remote.entries.find(entry => entry.path === request.path);
      requireMatch(entry, "remote-commit-mismatch");
      return { repository: { ...this.approval.repository }, commit: this.approval.commit,
        path: entry.path, bytes: new Uint8Array(entry.bytes) };
    },
  };

  readonly publish: TaskEvidenceCustodyDependencies["publish"] = async request => {
    const approval = this.approval;
    this.requireRepository(request.destination.repository, request.destination.commit);
    const correlation = request.correlation;
    requireMatch(request.destination.visibility === approval.visibility && exactText(sha, correlation), "scope-mismatch");
    const manifest = canonicalManifest(request.manifest);
    this.requireManifest(manifest);
    requireMatch(matchesPayloads(request.artifacts, manifest), "artifact-mismatch");

    const previous = await this.readAttempt();
    if (previous) return this.reconcile(previous, correlation, manifest);
    requireMatch(await this.dependencies.verifyAuthorization(structuredClone(approval)), "authority-denied");
    await this.requireRef(false);
    const candidate = await this.dependencies.transport.inspectCandidate(approval.commit, approval.maxBytes);
    verifyTree(candidate, approval, manifest, "candidate-mismatch");

    const attempt: Attempt = { schemaVersion: 1, approval, correlation, nonce: randomBytes(32).toString("hex"), manifest };
    try {
      await putAuthorizedOnceExact(this.dataRoot, bucket, this.operationId(), attempt);
    } catch (error) {
      const winner = await this.readAttempt();
      if (!winner) throw error;
      return this.reconcile(winner, correlation, manifest);
    }

    const { repository, ref, commit, visibility } = approval;
    try {
      await this.dependencies.transport.createRef({ repository: { ...repository }, ref, commit, visibility });
    } catch {
      // Reconcile a refusal or lost response by observing the exact ref and commit independently.
    }
    await this.readRemote(manifest);
  };

  private requireRepository(repository: HostedRepository, commit: string) {
    const approval = this.approval;
    requireMatch(typeof approval.authorizationId === "string" && approval.authorizationId.trim() &&
      Number.isSafeInteger(approval.repository.id) && approval.repository.id > 0 &&
      exactText(repositoryName, approval.repository.fullName) && !/\/\.{1,2}$/.test(approval.repository.fullName) &&
      (approval.visibility === "private" || approval.visibility === "public") &&
      exactText(evidenceRef, approval.ref) && exactText(oid, approval.commit) && /[1-9a-f]/.test(approval.commit) &&
      exactText(sha, approval.manifestSha256) && Number.isSafeInteger(approval.maxBytes) && approval.maxBytes > 0, "invalid-scope");
    requireMatch(sameRepository(approval.repository, repository) && commit === approval.commit, "scope-mismatch");
  }

  private requireManifest(manifest: PublicationManifest) {
    const bytes = gitEvidenceManifestBytes(manifest);
    requireMatch(digest(bytes) === this.approval.manifestSha256, "manifest-mismatch");
    let remaining = this.approval.maxBytes - bytes.byteLength;
    for (const artifact of manifest.artifacts) {
      remaining -= artifact.bytes;
      requireMatch(remaining >= 0, "budget-exceeded");
    }
  }

  private operationId(): string {
    return digest(JSON.stringify([this.approval.repository.id, this.approval.ref]));
  }

  private async readAttempt(): Promise<Attempt | undefined> {
    const operationId = this.operationId();
    let attempt: Attempt;
    try {
      attempt = await readAuthorizedReadOnly<Attempt>(this.dataRoot, bucket, operationId);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      try {
        await lstat(path.join(this.dataRoot, bucket, `${operationId}.json`));
      } catch (missing) {
        if ((missing as NodeJS.ErrnoException).code === "ENOENT") return undefined;
        throw missing;
      }
      attempt = await readAuthorizedReadOnly<Attempt>(this.dataRoot, bucket, operationId);
    }
    requireMatch(attempt.schemaVersion === 1 && exactText(sha, attempt.correlation) && exactText(sha, attempt.nonce) &&
      JSON.stringify(attempt.approval) === JSON.stringify(this.approval), "scope-mismatch");
    const manifest = canonicalManifest(attempt.manifest);
    this.requireManifest(manifest);
    return { ...attempt, manifest };
  }

  private async observeRepository() {
    const approval = this.approval;
    const observed = await this.dependencies.transport.getRepository({ ...approval.repository });
    requireMatch(sameRepository(approval.repository, observed.repository), "repository-changed");
    requireMatch(observed.visibility === approval.visibility, "visibility-changed");
    return { repository: { ...approval.repository }, visibility: observed.visibility };
  }

  private async requireRef(exists: boolean) {
    const { ref, commit, repository } = this.approval;
    await this.observeRepository();
    const observed = await this.dependencies.transport.readRef({ ...repository }, ref);
    requireMatch(sameRepository(repository, observed.repository) && observed.ref === ref, "scope-mismatch");
    if (exists) {
      requireMatch(observed.head !== null, "ref-missing");
      requireMatch(observed.head === commit, "ref-diverged");
    } else {
      requireMatch(observed.head !== commit, "ref-already-exists");
      requireMatch(observed.head === null, "ref-diverged");
    }
  }

  private async readRemote(manifest: PublicationManifest) {
    const { repository, commit, maxBytes } = this.approval;
    await this.requireRef(true);
    const remote = await this.dependencies.transport.readCommit({ ...repository }, commit, maxBytes);
    requireMatch(sameRepository(repository, remote.repository), "repository-changed");
    verifyTree(remote, this.approval, manifest, "remote-commit-mismatch");
    await this.requireRef(true);
    return remote;
  }

  private async reconcile(attempt: Attempt, correlation: string, manifest: PublicationManifest): Promise<void> {
    requireMatch(attempt.correlation === correlation, "scope-mismatch");
    await this.readRemote(manifest);
  }
}
