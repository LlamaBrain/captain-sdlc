import type { Observation } from "./contract.js";
type CheckpointRun = {
    schemaVersion: number;
    revision: number;
    taskId?: string;
    runId: string;
    intentId: string;
    worktreePath: string;
    commonGitDir: string;
    committedState?: {
        head: string;
        tree: string;
    };
};
export type CheckpointGate = {
    run: CheckpointRun;
    stage: "checkpoint" | "proof";
    scope: string;
    invocationId?: string;
    startedAt: string;
    endedAt: string;
    elapsedMs: number;
    exitCode: number;
    stdout: string;
};
export type CheckpointProducer = {
    repository: string;
    ticket?: {
        producerVersion: string;
        suite: string;
    };
};
export declare function projectCheckpointMetrics(event: CheckpointGate, producer: CheckpointProducer): {
    observations: Observation[];
    diagnostics: string[];
    metadata: {
        reference: {
            revision: string;
            schemaVersion: 1;
            repository: string;
            runId: string;
            attemptId: string;
            taskId?: string | undefined;
            revisionRole?: "base" | "tested" | "artifact" | undefined;
            artifactId?: string | undefined;
            milestone?: string | undefined;
            project?: string | undefined;
            taskType?: string | undefined;
            engine?: string | undefined;
            estimateBucket?: "sand" | "pebble" | "stone" | "rock" | "boulder" | "mountain" | undefined;
            hardware?: string | undefined;
            lane?: string | undefined;
            buildMode?: "full" | "incremental" | undefined;
        };
        sourceId: string;
        generation: number;
        observedAt: string;
        evidenceId: string;
        captainIntentId: string;
    };
};
export {};
