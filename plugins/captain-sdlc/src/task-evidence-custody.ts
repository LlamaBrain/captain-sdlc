import { createHash, randomBytes } from "node:crypto";
import { lstat } from "node:fs/promises";
import path from "node:path";
import { putAuthorizedOnceExact, readAuthorizedReadOnly } from "./authority.js";
import {
  verifyTaskEvidenceCustody,
  type TaskEvidenceCustodyReference,
  type TaskEvidenceCustodySelection,
  type TaskEvidenceManifest,
  type TaskEvidenceReader,
} from "./task-evidence.js";

type Destination = Omit<TaskEvidenceCustodySelection, "selectedPaths">;
type SelectedArtifact = { path: string; sha256: string; bytes: number };
type PublicationManifest = { schemaVersion: 1; artifacts: readonly SelectedArtifact[] };
type PublicationLocator = Pick<Destination, "repository" | "commit"> & { correlation: string };

type AuthorizedScope = {
  operationId: string;
  scopeSha256: string;
  manifest: TaskEvidenceManifest;
  selection: TaskEvidenceCustodySelection;
};

export interface TaskEvidenceCustodyDependencies {
  maxPublishBytes: number;
  /** Verify the exact signed source and current operator authority locally. */
  authorize(scope: AuthorizedScope): Promise<{ id: string; scopeSha256: string } | undefined>;
  /** Read an original from the caller's configured retained staging. */
  readOriginal(path: string, manifest: TaskEvidenceManifest): Promise<Uint8Array>;
  reader: TaskEvidenceReader & {
    /** Confirm reachability and read the publication manifest from the exact immutable destination. */
    readPublication(locator: PublicationLocator): Promise<PublicationLocator & { manifest: PublicationManifest }>;
  };
  /** Dispatch one exact write, conditional on the currently authorized repository visibility. */
  publish(request: {
    destination: Destination;
    correlation: string;
    manifest: PublicationManifest;
    artifacts: readonly { path: string; bytes: Uint8Array }[];
  }): Promise<void>;
}

type Request = { manifest: TaskEvidenceManifest } & (
  | { mode: "local-only" | "reconcile"; selection?: TaskEvidenceCustodySelection }
  | { mode: "offline" | "online"; selection: TaskEvidenceCustodySelection }
);

export type TaskEvidenceCustodyStatus =
  | { state: "local-only" | "pending" | "blocked"; retainOriginal: true; reason?: string; previousReceipt?: string; reference?: never }
  | { state: "verified"; reference: TaskEvidenceCustodyReference; receipt: string; reason?: never; retainOriginal?: never; previousReceipt?: never };

type Plan = {
  scope: AuthorizedScope;
  destination: Destination;
  publication: PublicationManifest;
  size: number;
};

type Staging = {
  schemaVersion: 1;
  scopeSha256: string;
  authorizationId: string;
  selection: TaskEvidenceCustodySelection;
};

type Attempt = { schemaVersion: 1; stagingSha256: string; authorizationId: string; correlation: string };
type Receipt = { schemaVersion: 1; attemptSha256: string; reference: TaskEvidenceCustodyReference };

const stagedBucket = "task-evidence-custody-staged";
const attemptBucket = "task-evidence-custody-attempts";
const receiptBucket = "task-evidence-custody-receipts";
const commitId = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const sha256 = /^[0-9a-f]{64}$/;
const repositoryName = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/;

function contentHash(bytes: Uint8Array | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function recordHash(value: object): string {
  return contentHash(JSON.stringify(value, (_key, entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return entry;
    return Object.fromEntries(Object.keys(entry).sort().map(key => [key, entry[key]]));
  }));
}

function retaining(state: "local-only" | "pending" | "blocked", reason?: string, previousReceipt?: string): TaskEvidenceCustodyStatus {
  return { state, retainOriginal: true, ...(reason ? { reason } : {}), ...(previousReceipt ? { previousReceipt } : {}) };
}

function goodPath(path: string): boolean {
  return typeof path === "string" && path === path.trim() && !/[\\:%\u0000-\u001f\u007f]/.test(path) &&
    path.split("/").every(segment => segment && segment.toLowerCase() !== ".git" && !/[. ]$/.test(segment));
}

function goodSelection(selection: TaskEvidenceCustodySelection): boolean {
  const { repository, visibility, commit, selectedPaths } = selection;
  return repository && Number.isSafeInteger(repository.id) && repository.id > 0 &&
    typeof repository.fullName === "string" && repositoryName.test(repository.fullName) &&
    repository.fullName === repository.fullName.trim() && !/\/\.{1,2}$/.test(repository.fullName) &&
    (visibility === "public" || visibility === "private") && typeof commit === "string" && commitId.test(commit) &&
    commit === commit.trim() && /[1-9a-f]/.test(commit) && Array.isArray(selectedPaths) && selectedPaths.length > 0 &&
    selectedPaths.every(goodPath) && new Set(selectedPaths).size === selectedPaths.length;
}

function makePlan(operationId: string, manifest: TaskEvidenceManifest, selection: TaskEvidenceCustodySelection): Plan | string {
  if (manifest.schemaVersion !== 1 || !Array.isArray(manifest.artifacts)) return "invalid-manifest";
  if (!goodSelection(selection)) return "invalid-selection";
  const { id, fullName } = selection.repository;
  const destination = { repository: { id, fullName }, visibility: selection.visibility, commit: selection.commit };
  const paths = new Set([...selection.selectedPaths].sort());
  const descriptors = new Map<string, TaskEvidenceManifest["artifacts"][number]>();
  for (const artifact of manifest.artifacts) {
    if (!goodPath(artifact.path) || descriptors.has(artifact.path) || typeof artifact.required !== "boolean" ||
        !["public-safe", "private", "local-only"].includes(artifact.visibility) ||
        !Number.isSafeInteger(artifact.bytes) || artifact.bytes < 0 || typeof artifact.sha256 !== "string" ||
        artifact.sha256.length !== 64 || !sha256.test(artifact.sha256)) return "invalid-manifest";
    descriptors.set(artifact.path, artifact);
    if (artifact.required && !paths.has(artifact.path)) return "required-artifact-omitted";
  }
  const artifacts: SelectedArtifact[] = [];
  let size = 0;
  for (const path of paths) {
    const artifact = descriptors.get(path);
    if (!artifact) return "invalid-selection";
    if (artifact.visibility === "local-only" || (destination.visibility === "public" && artifact.visibility !== "public-safe")) {
      return "artifact-visibility-denied";
    }
    size += artifact.bytes;
    if (!Number.isSafeInteger(size)) return "budget-exceeded";
    artifacts.push({ path, sha256: artifact.sha256, bytes: artifact.bytes });
  }
  const exactSelection = { ...destination, selectedPaths: [...paths] };
  const scopeSha256 = recordHash({ schemaVersion: 1, operationId, manifestSha256: recordHash(manifest), selection: exactSelection });
  return {
    scope: { operationId, scopeSha256, manifest, selection: exactSelection },
    destination,
    publication: { schemaVersion: 1, artifacts },
    size,
  };
}

async function signed<T>(root: string, bucket: string, id: string): Promise<T | undefined> {
  try {
    return await readAuthorizedReadOnly<T>(root, bucket, id);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    try {
      await lstat(path.join(root, bucket, `${id}.json`));
    } catch (missing) {
      if ((missing as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw missing;
    }
    // The record now exists. A second signed read distinguishes concurrent creation from a missing key.
    return readAuthorizedReadOnly<T>(root, bucket, id);
  }
}

function matchesStaging(staged: Staging, plan: Plan): boolean {
  return staged.schemaVersion === 1 && staged.scopeSha256 === plan.scope.scopeSha256 &&
    recordHash(staged.selection) === recordHash(plan.scope.selection);
}

export class TaskEvidenceCustodyService {
  constructor(private readonly dataRoot: string, private readonly dependencies: TaskEvidenceCustodyDependencies) {}

  /** Persist and verify custody. Local file retirement remains a separate CAP-001 operation. */
  async run(request: Request): Promise<TaskEvidenceCustodyStatus> {
    if (request.mode === "local-only") return retaining("local-only");
    try {
      return await this.runCustody(structuredClone(request));
    } catch {
      return retaining("blocked", "custody-journal-unavailable");
    }
  }

  private async runCustody(request: Request): Promise<TaskEvidenceCustodyStatus> {
    const { manifest, mode } = request;
    const { repository: { id }, taskId, intentId, runId, attemptId } = manifest.binding;
    const integrated = manifest.revisions?.integrated;
    const operationId = recordHash({ id, taskId, intentId, runId, attemptId, ...(integrated ? { integrated } : {}) });
    let staged = await signed<Staging>(this.dataRoot, stagedBucket, operationId);
    const selection = request.selection ?? staged?.selection;
    if (!selection) return retaining("pending", "no-staged-selection");
    const plan = makePlan(operationId, manifest, selection);
    if (typeof plan === "string") return retaining("blocked", plan);
    if (staged && !matchesStaging(staged, plan)) {
      return retaining("blocked", "scope-conflict");
    }

    const receipt = await signed<Receipt>(this.dataRoot, receiptBucket, operationId);
    const existingAttempt = await signed<Attempt>(this.dataRoot, attemptBucket, operationId);
    if (existingAttempt) {
      staged ??= await signed<Staging>(this.dataRoot, stagedBucket, operationId);
      if (!staged || !matchesStaging(staged, plan) || existingAttempt.schemaVersion !== 1 || existingAttempt.stagingSha256 !== recordHash(staged) ||
          !sha256.test(existingAttempt.correlation) ||
          (receipt && (receipt.schemaVersion !== 1 || receipt.attemptSha256 !== recordHash(existingAttempt)))) {
        return retaining("blocked", "custody-journal-conflict");
      }
      if (mode === "offline") return retaining("pending", "offline", receipt ? operationId : undefined);
      return this.reconcile(plan, existingAttempt, receipt);
    }
    if (receipt) return retaining("blocked", "custody-journal-conflict");
    if (mode === "reconcile") return retaining("pending", staged ? "staged" : "no-staged-selection");
    const maxBytes = this.dependencies.maxPublishBytes;
    if (!Number.isSafeInteger(maxBytes) || maxBytes < plan.size) return retaining("blocked", "budget-exceeded");
    const approval = await this.dependencies.authorize(structuredClone(plan.scope)).catch(() => undefined);
    if (!approval || typeof approval.id !== "string" || !approval.id.trim() || approval.scopeSha256 !== plan.scope.scopeSha256) {
      return retaining("blocked", "authority-mismatch");
    }
    const originals = await this.readOriginals(plan);
    if (typeof originals === "string") return retaining("blocked", originals);

    if (!staged) {
      const proposed: Staging = { schemaVersion: 1, scopeSha256: plan.scope.scopeSha256,
        authorizationId: approval.id, selection: plan.scope.selection };
      try {
        staged = await putAuthorizedOnceExact(this.dataRoot, stagedBucket, operationId, proposed);
      } catch (error) {
        staged = await signed<Staging>(this.dataRoot, stagedBucket, operationId);
        if (!staged) throw error;
        if (!matchesStaging(staged, plan)) return retaining("blocked", "scope-conflict");
      }
    }
    if (mode === "offline") return retaining("pending", "offline");
    const repositoryBlock = await this.observeDestination(plan.destination);
    if (repositoryBlock) return retaining(repositoryBlock === "repository-unavailable" ? "pending" : "blocked", repositoryBlock);
    const candidate: Attempt = {
      schemaVersion: 1, stagingSha256: recordHash(staged), authorizationId: approval.id, correlation: randomBytes(32).toString("hex"),
    };
    try {
      await putAuthorizedOnceExact(this.dataRoot, attemptBucket, operationId, candidate);
    } catch (error) {
      const winner = await signed<Attempt>(this.dataRoot, attemptBucket, operationId);
      if (!winner || winner.stagingSha256 !== candidate.stagingSha256 || winner.schemaVersion !== 1 || !sha256.test(winner.correlation)) throw error;
      return this.reconcile(plan, winner);
    }

    try {
      await this.dependencies.publish(structuredClone({
        destination: plan.destination, correlation: candidate.correlation, manifest: plan.publication, artifacts: originals,
      }));
    } catch {
      // A response failure does not establish whether the provider accepted the signed attempt.
    }
    return this.reconcile(plan, candidate);
  }

  private async readOriginals(plan: Plan): Promise<readonly { path: string; bytes: Uint8Array }[] | string> {
    const originals: { path: string; bytes: Uint8Array }[] = [];
    for (const artifact of plan.publication.artifacts) {
      let read: Uint8Array;
      try {
        read = await this.dependencies.readOriginal(artifact.path, structuredClone(plan.scope.manifest));
      } catch {
        return "original-unavailable";
      }
      if (!(read instanceof Uint8Array) || read.byteLength !== artifact.bytes) return "original-mismatch";
      const bytes = new Uint8Array(read);
      if (contentHash(bytes) !== artifact.sha256) return "original-mismatch";
      originals.push({ path: artifact.path, bytes });
    }
    return originals;
  }

  private async observeDestination(destination: Destination): Promise<string | undefined> {
    try {
      const observed = await this.dependencies.reader.getRepository({ ...destination.repository });
      if (observed.repository.id !== destination.repository.id || observed.repository.fullName !== destination.repository.fullName) {
        return "repository-identity-changed";
      }
      if (observed.visibility !== destination.visibility) return "repository-visibility-changed";
    } catch {
      return "repository-unavailable";
    }
  }

  private async reconcile(plan: Plan, attempt: Attempt, receipt?: Receipt): Promise<TaskEvidenceCustodyStatus> {
    const { operationId, manifest, selection } = plan.scope;
    const uncertain = (reason: string) => retaining(receipt ? "blocked" : "pending", reason, receipt ? operationId : undefined);
    const repositoryBlock = await this.observeDestination(plan.destination);
    if (repositoryBlock) return uncertain(repositoryBlock);

    const { repository, commit } = plan.destination;
    try {
      const observed = await this.dependencies.reader.readPublication({ repository: { ...repository }, commit, correlation: attempt.correlation });
      if (observed.repository.id !== repository.id || observed.repository.fullName !== repository.fullName ||
          observed.commit !== commit || observed.correlation !== attempt.correlation ||
          recordHash(observed.manifest) !== recordHash(plan.publication)) return uncertain("publication-manifest-mismatch");
    } catch {
      return uncertain("publication-manifest-unavailable");
    }
    const result = await verifyTaskEvidenceCustody(manifest, selection, this.dependencies.reader);
    if (result.state !== "verified") return uncertain(result.reason);
    const current: Receipt = { schemaVersion: 1, attemptSha256: recordHash(attempt), reference: result.reference };
    if (receipt && recordHash(receipt) !== recordHash(current)) return uncertain("custody-receipt-mismatch");
    if (!receipt) await putAuthorizedOnceExact(this.dataRoot, receiptBucket, operationId, current);
    return { state: "verified", reference: result.reference, receipt: operationId };
  }
}
