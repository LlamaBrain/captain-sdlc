import type { RepositoryNativeEvidencePolicy } from "./repository-native-policy.js";
import { type TaskEvidenceManifest } from "./task-evidence.js";
type Artifact = TaskEvidenceManifest["artifacts"][number];
export type EvidenceCaptureFile = Omit<Artifact, "bytes"> & {
    sourcePath: string;
    byteLength: number;
};
/** Read only preselected output bytes within the committed evidence policy. */
export declare function readTaskEvidenceCapture(worktree: string, policy: RepositoryNativeEvidencePolicy, selection: readonly EvidenceCaptureFile[]): Promise<{
    path: string;
    mediaType: string;
    encoding: string;
    visibility: "public-safe" | "private" | "local-only";
    required: boolean;
    bytes: Buffer<ArrayBuffer>;
}[]>;
export {};
