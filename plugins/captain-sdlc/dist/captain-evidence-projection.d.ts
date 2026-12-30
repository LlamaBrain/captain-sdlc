import { type Run } from "./lifecycle.js";
/** The caller selects an entry from a signature-verified Captain run. */
export declare function projectCaptainEvidenceAttempt(run: Run, receiptIndex: number, projectionVersion: string): {
    schemaVersion: 1;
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
    revisions: {
        tested: string;
        testedTree: string;
        base: string;
    };
    targetRef: string;
    sourceRef: string;
    verification: {
        producer: string;
        version: string;
        scenario: string;
        phase: string;
        check: string;
        outcome: "passed" | "failed";
        recordedAt: string;
        commandSha256: string;
        exitCode: unknown;
    };
    qa: {
        acceptedCheckIds: string[];
        needsChangesCheckIds: string[];
        unableToTestCheckIds: string[];
        unreviewedCheckIds: string[];
    };
    origin: {
        receiptIndex: number;
        receiptSha256: string;
    };
};
