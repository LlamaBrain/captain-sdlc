import type { projectCaptainEvidenceAttempt } from "./captain-evidence-projection.js";
import { type TaskEvidenceManifest } from "./task-evidence.js";
import type { projectTaskEvidenceContext } from "./task-evidence-context.js";
import type { TaskEvidenceIntegrationResult } from "./task-evidence-integration.js";
type Projection = ReturnType<typeof projectCaptainEvidenceAttempt>;
type SelectedArtifact = Omit<TaskEvidenceManifest["artifacts"][number], "bytes" | "sha256"> & {
    bytes: Uint8Array;
};
export type TaskEvidenceCaptureSelection = {
    origin: Projection;
    target: string;
    destinationVisibility: "public" | "private";
    artifacts: readonly SelectedArtifact[];
    context?: ReturnType<typeof projectTaskEvidenceContext>;
    integration?: Extract<TaskEvidenceIntegrationResult, {
        state: "integrated";
    }>;
};
export declare const taskEvidenceRecordPath = "task-record.json";
/** Assemble selected bytes before the candidate, approval and custody operations. */
export declare function makeTaskEvidenceSelection(input: TaskEvidenceCaptureSelection): {
    artifacts: {
        bytes: Uint8Array<ArrayBuffer>;
        path: string;
        mediaType: string;
        encoding: string;
        visibility: "public-safe" | "private" | "local-only";
        required: boolean;
    }[];
    manifest: TaskEvidenceManifest;
};
export {};
