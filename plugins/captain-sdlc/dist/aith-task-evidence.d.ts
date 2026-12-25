import { type TaskEvidenceBinding } from "./task-evidence.js";
type ExpectedEvidence = {
    binding: TaskEvidenceBinding;
    project: string;
    tested: string;
    producerVersion: string;
};
type ScopedVisual = {
    correlationId: string;
    workflowId: string;
    stepId: string;
};
type SelectedFile = {
    path: string;
    sha256: string;
    byteLength: number;
    bytes: Uint8Array;
};
type CaptureTiming = {
    correlationId: string;
    workflowId: string;
    path: string;
    sha256: string;
    timestampUtc: string;
};
export type AithEvidenceArtifactSelection = SelectedFile & ({
    base: "trace";
} | ({
    base: "runtime_smoke_run";
    captureTiming?: CaptureTiming;
} & ScopedVisual));
export type AithTaskEvidenceInput = {
    traceLine: Uint8Array;
    /** Exact task, repository, tested revision and producer version from the caller's verified context. */
    expected: ExpectedEvidence;
    /** The caller must authenticate this exact mapping through existing signed authority. */
    mapping?: ExpectedEvidence & {
        eventId: string;
        eventSha256: string;
    };
    /** The caller supplies authorized, contained byte snapshots and any verified capture timing receipt. */
    artifacts: readonly AithEvidenceArtifactSelection[];
    maxSelectedBytes: number;
};
type VisualOutcome = "pass" | "fail" | "inconclusive";
type ArtifactReference = Omit<SelectedFile, "bytes"> & ({
    base: "trace";
} | ({
    base: "runtime_smoke_run";
    visualOutcome: VisualOutcome;
    captureRecordedAt?: string;
} & ScopedVisual));
/** Convert one authorized AITH v1 line into ancillary task evidence. Its verdict does not qualify a task. */
export declare function projectAithTaskEvidence(input: AithTaskEvidenceInput): {
    artifacts: ArtifactReference[];
    elapsedMs?: number | undefined;
    binding: {
        repository: {
            id: number;
            fullName: string;
        };
        taskId: string;
        intentId: string;
        runId: string;
        attemptId: string;
    };
    tested: string;
    source: {
        eventId: string;
        eventSha256: string;
        recordedAt: string;
        producer: "ath";
        producerVersion: string;
        authority: "ancillary-trace";
        bindingSource: "signed-mapping" | "trace-refs";
    };
    reportedResult: string;
};
export {};
