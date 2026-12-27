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
type ReferenceArtifact = {
    path: string;
    bytes: number;
    sha256: string;
};
export type TaskEvidenceManifest = {
    schemaVersion: 1;
    binding: TaskEvidenceBinding;
    revisions: TaskEvidenceRevisions;
    verification: TaskEvidenceVerification;
    artifacts: readonly (ArtifactMetadata & ReferenceArtifact)[];
};
type ManifestInput = Omit<TaskEvidenceManifest, "schemaVersion" | "artifacts"> & {
    artifacts: readonly (ArtifactMetadata & {
        bytes: Uint8Array;
    })[];
};
type CustodyDestination = {
    repository: HostedRepository;
    visibility: RepositoryVisibility;
    commit: string;
};
export type TaskEvidenceCustodySelection = CustodyDestination & {
    selectedPaths: readonly string[];
};
export type TaskEvidenceCustodyReference = {
    binding: TaskEvidenceBinding;
    destination: CustodyDestination;
    artifacts: readonly ReferenceArtifact[];
};
type ArtifactRead = {
    repository: HostedRepository;
    commit: string;
    path: string;
};
/** An independent, authenticated reader of the immutable destination. */
export interface TaskEvidenceReader {
    getRepository(repository: HostedRepository): Promise<{
        repository: HostedRepository;
        visibility: RepositoryVisibility;
    }>;
    /** Confirm repository reachability before returning bytes from the exact commit and path. */
    readArtifact(request: ArtifactRead): Promise<ArtifactRead & {
        bytes: Uint8Array;
    }>;
}
type CustodyBlocker = "invalid-manifest" | "invalid-selection" | "required-artifact-omitted" | "artifact-visibility-denied" | "repository-unavailable" | "repository-identity-changed" | "repository-visibility-changed" | "artifact-unavailable" | "artifact-binding-mismatch" | "artifact-content-mismatch";
export type TaskEvidenceCustodyResult = {
    state: "blocked";
    retainOriginal: true;
    reason: CustodyBlocker;
    path?: string;
    reference?: never;
} | {
    state: "verified";
    reference: TaskEvidenceCustodyReference;
};
export declare function validArtifactPath(path: string): boolean;
export declare function buildTaskEvidenceManifest(input: ManifestInput): TaskEvidenceManifest;
/** Verify custody from the caller's signed manifest and authorized selection. */
export declare function verifyTaskEvidenceCustody(manifest: TaskEvidenceManifest, selection: TaskEvidenceCustodySelection, reader: TaskEvidenceReader): Promise<TaskEvidenceCustodyResult>;
export {};
