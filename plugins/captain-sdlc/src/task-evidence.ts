import { createHash } from "node:crypto";
import type { HostedRepository } from "./hosted-squash.js";

type ArtifactVisibility = "public-safe" | "private" | "local-only";
type RepositoryVisibility = "public" | "private";

export type TaskEvidenceBinding = {
  repository: HostedRepository;
  taskId: string;
  intentId: string;
  runId: string;
  attemptId: string;
};

export type TaskEvidenceRevisions = {
  tested: string;
  testedTree: string;
  base: string;
  target: string;
  integrated?: string;
};

export type TaskEvidenceVerification = {
  producer: string;
  version: string;
  scenario: string;
  phase: string;
  check: string;
  outcome: "passed" | "failed";
  recordedAt: string;
};

type ArtifactMetadata = {
  path: string;
  mediaType: string;
  encoding: string;
  visibility: ArtifactVisibility;
  required: boolean;
};

type ReferenceArtifact = { path: string; bytes: number; sha256: string };

export type TaskEvidenceManifest = {
  schemaVersion: 1;
  binding: TaskEvidenceBinding;
  revisions: TaskEvidenceRevisions;
  verification: TaskEvidenceVerification;
  artifacts: readonly (ArtifactMetadata & ReferenceArtifact)[];
};

type ManifestInput = Omit<TaskEvidenceManifest, "schemaVersion" | "artifacts"> & {
  artifacts: readonly (ArtifactMetadata & { bytes: Uint8Array })[];
};

type CustodyDestination = {
  repository: HostedRepository;
  visibility: RepositoryVisibility;
  commit: string;
};

export type TaskEvidenceCustodySelection = CustodyDestination & { selectedPaths: readonly string[] };

export type TaskEvidenceCustodyReference = {
  binding: TaskEvidenceBinding;
  destination: CustodyDestination;
  artifacts: readonly ReferenceArtifact[];
};

type ArtifactRead = { repository: HostedRepository; commit: string; path: string };

/** An independent, authenticated reader of the immutable destination. */
export interface TaskEvidenceReader {
  getRepository(repository: HostedRepository): Promise<{
    repository: HostedRepository;
    visibility: RepositoryVisibility;
  }>;
  /** Confirm repository reachability before returning bytes from the exact commit and path. */
  readArtifact(request: ArtifactRead): Promise<ArtifactRead & { bytes: Uint8Array }>;
}

type CustodyBlocker =
  | "invalid-manifest"
  | "invalid-selection"
  | "required-artifact-omitted"
  | "artifact-visibility-denied"
  | "repository-unavailable"
  | "repository-identity-changed"
  | "repository-visibility-changed"
  | "artifact-unavailable"
  | "artifact-binding-mismatch"
  | "artifact-content-mismatch";

export type TaskEvidenceCustodyResult =
  | { state: "blocked"; retainOriginal: true; reason: CustodyBlocker; path?: string; reference?: never }
  | { state: "verified"; reference: TaskEvidenceCustodyReference };

const objectId = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const digestPattern = /^[0-9a-f]{64}$/;
const repositoryName = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/;
const controls = /[\u0000-\u001f\u007f]/;

function nonEmptyText(value: string): boolean {
  return typeof value === "string" && value.length > 0 && value === value.trim() && !controls.test(value);
}

function validObjectId(value: string): boolean {
  return nonEmptyText(value) && objectId.test(value) && /[1-9a-f]/.test(value);
}

function validRepository(repository: HostedRepository | undefined): repository is HostedRepository {
  return !!repository && Number.isSafeInteger(repository.id) && repository.id > 0 &&
    nonEmptyText(repository.fullName) && repositoryName.test(repository.fullName) &&
    !repository.fullName.endsWith("/.") && !repository.fullName.endsWith("/..");
}

function copyRepository({ id, fullName }: HostedRepository): HostedRepository {
  return { id, fullName };
}

function sameRepository(expected: HostedRepository, observed: HostedRepository | undefined): boolean {
  return expected.id === observed?.id && expected.fullName === observed.fullName;
}

export function validArtifactPath(path: string): boolean {
  return nonEmptyText(path) && !/[\\:%]/.test(path) && path.split("/").every(segment =>
    segment.length > 0 && segment.toLowerCase() !== ".git" && !/[. ]$/.test(segment));
}

function validArtifactMetadata(artifact: ArtifactMetadata): boolean {
  return validArtifactPath(artifact.path) && nonEmptyText(artifact.mediaType) && nonEmptyText(artifact.encoding) &&
    (artifact.visibility === "public-safe" || artifact.visibility === "private" || artifact.visibility === "local-only") &&
    typeof artifact.required === "boolean";
}

function snapshotProvenance(input: Pick<TaskEvidenceManifest, "binding" | "revisions" | "verification">) {
  const { repository, taskId, intentId, runId, attemptId } = input.binding;
  const { tested, testedTree, base, target, integrated } = input.revisions;
  const { producer, version, scenario, phase, check, outcome, recordedAt } = input.verification;
  if (!validRepository(repository) || ![taskId, intentId, runId, attemptId].every(nonEmptyText)) {
    throw new Error("Evidence must identify the exact repository, task, intent, run, and producer attempt");
  }
  if (![tested, testedTree, base, target].every(validObjectId) ||
      (integrated !== undefined && !validObjectId(integrated))) {
    throw new Error("Evidence revisions must be full Git object IDs");
  }
  if (![producer, version, scenario, phase, check, recordedAt].every(nonEmptyText) ||
      (outcome !== "failed" && outcome !== "passed") ||
      !Number.isFinite(Date.parse(recordedAt)) || new Date(recordedAt).toISOString() !== recordedAt) {
    throw new Error("Evidence must identify a recorded producer result");
  }
  return {
    binding: { repository: copyRepository(repository), taskId, intentId, runId, attemptId },
    revisions: { tested, testedTree, base, target, ...(integrated === undefined ? {} : { integrated }) },
    verification: { producer, version, scenario, phase, check, outcome, recordedAt },
  };
}

function digest(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export function buildTaskEvidenceManifest(input: ManifestInput): TaskEvidenceManifest {
  const provenance = snapshotProvenance(input);
  const paths = new Set<string>();
  const artifacts = input.artifacts.map(artifact => {
    const { path, mediaType, encoding, visibility, required, bytes } = artifact;
    if (!validArtifactMetadata(artifact) || paths.has(path) || !(bytes instanceof Uint8Array)) {
      throw new Error("Evidence artifacts must have unique canonical paths and byte payloads");
    }
    paths.add(path);
    return { path, mediaType, encoding, visibility, required, bytes: bytes.byteLength, sha256: digest(bytes) };
  });
  return { schemaVersion: 1, ...provenance, artifacts };
}

function blocked(reason: CustodyBlocker, path?: string): TaskEvidenceCustodyResult {
  return { state: "blocked", retainOriginal: true, reason, ...(path === undefined ? {} : { path }) };
}

/** Verify custody from the caller's signed manifest and authorized selection. */
export async function verifyTaskEvidenceCustody(
  manifest: TaskEvidenceManifest,
  selection: TaskEvidenceCustodySelection,
  reader: TaskEvidenceReader,
): Promise<TaskEvidenceCustodyResult> {
  let binding: TaskEvidenceBinding;
  const descriptors = new Map<string, ArtifactMetadata & ReferenceArtifact>();
  try {
    if (manifest.schemaVersion !== 1 || !Array.isArray(manifest.artifacts)) return blocked("invalid-manifest");
    binding = snapshotProvenance(manifest).binding;
    for (const artifact of manifest.artifacts) {
      if (!validArtifactMetadata(artifact) || descriptors.has(artifact.path) ||
          !Number.isSafeInteger(artifact.bytes) || artifact.bytes < 0 ||
          !nonEmptyText(artifact.sha256) || !digestPattern.test(artifact.sha256)) {
        return blocked("invalid-manifest");
      }
      descriptors.set(artifact.path, artifact);
    }
  } catch {
    return blocked("invalid-manifest");
  }

  if (!selection) return blocked("invalid-selection");
  const { visibility, commit, selectedPaths } = selection;
  if (!validRepository(selection.repository) || (visibility !== "public" && visibility !== "private") ||
      !validObjectId(commit) || !Array.isArray(selectedPaths) || selectedPaths.length === 0 ||
      new Set(selectedPaths).size !== selectedPaths.length) {
    return blocked("invalid-selection");
  }
  const selected = new Set(selectedPaths);
  for (const artifact of descriptors.values()) {
    if (artifact.required && !selected.has(artifact.path)) return blocked("required-artifact-omitted", artifact.path);
  }
  const expected: ReferenceArtifact[] = [];
  for (const path of selected) {
    const artifact = descriptors.get(path);
    if (!artifact) return blocked("invalid-selection");
    if (artifact.visibility === "local-only" || (visibility === "public" && artifact.visibility !== "public-safe")) {
      return blocked("artifact-visibility-denied", path);
    }
    expected.push({ path, bytes: artifact.bytes, sha256: artifact.sha256 });
  }

  const repository = copyRepository(selection.repository);
  try {
    const observed = await reader.getRepository(copyRepository(repository));
    if (!sameRepository(repository, observed.repository)) return blocked("repository-identity-changed");
    if (observed.visibility !== visibility) return blocked("repository-visibility-changed");
  } catch {
    return blocked("repository-unavailable");
  }

  for (const artifact of expected) {
    try {
      const read = await reader.readArtifact({ repository: copyRepository(repository), commit, path: artifact.path });
      if (!sameRepository(repository, read.repository) || read.commit !== commit || read.path !== artifact.path) {
        return blocked("artifact-binding-mismatch", artifact.path);
      }
      if (!(read.bytes instanceof Uint8Array) || read.bytes.byteLength !== artifact.bytes || digest(read.bytes) !== artifact.sha256) {
        return blocked("artifact-content-mismatch", artifact.path);
      }
    } catch {
      return blocked("artifact-unavailable", artifact.path);
    }
  }
  return { state: "verified", reference: { binding, destination: { repository, visibility, commit }, artifacts: expected } };
}
