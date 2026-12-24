import type { Span, Usage } from "./contract.js";
export declare function group<T>(values: T[], key: (value: T) => string): [string, T[]][];
export declare function usageSummary(usage: Usage[]): {
    provider: string;
    model: string | null;
    observations: number;
    evidence: string[];
    tokens: {
        [k: string]: {
            observed: number;
            missing: number;
            tokens: number | null;
            overflow: boolean;
        };
    };
    equivalentCost: null;
    actualExpense: null;
}[];
type Timing = {
    span: Span;
    elapsed?: number;
    process?: number;
};
export declare function summarizeVerification(timing: Timing[]): {
    workload: {
        repository: string;
        revision: string;
        project: string | null;
        taskType: string | null;
        estimateBucket: "sand" | "pebble" | "stone" | "rock" | "boulder" | "mountain" | null;
        engine: string | null;
        hardware: string | null;
        lane: string | null;
        buildMode: "full" | "incremental" | null;
        tool: string | null;
        producer: {
            name: string;
            version: string;
        };
    };
    activity: "build" | "lifecycle" | "implementation" | "design" | "verification" | "rework" | "tool-friction" | "waiting" | "human-attention";
    suite: string | null;
    testCase: string | null;
    phase: string | null;
    timingRole: "envelope" | "activity";
    population: number;
    timing: {
        sampleCount: number;
        totalMs: number | null;
        medianMs: number | null;
        maxMs: number | null;
        p95Ms: number | null;
        p99Ms: number | null;
    };
    outcomes: {
        [k: string]: number;
    };
    retries: number;
    evidence: string[];
}[];
export declare function summarizeBottlenecks(timing: Timing[]): {
    cumulativeShareOfMeasuredBurden: number | null;
    activity: "build" | "lifecycle" | "implementation" | "design" | "verification" | "rework" | "tool-friction" | "waiting" | "human-attention";
    reason: string;
    workload: {
        repository: string;
        revision: string;
        project: string | null;
        taskType: string | null;
        estimateBucket: "sand" | "pebble" | "stone" | "rock" | "boulder" | "mountain" | null;
        engine: string | null;
        hardware: string | null;
        lane: string | null;
        buildMode: "full" | "incremental" | null;
        tool: string | null;
        producer: {
            name: string;
            version: string;
        };
    };
    recurrence: number;
    timing: {
        sampleCount: number;
        totalMs: number | null;
        medianMs: number | null;
        maxMs: number | null;
        p95Ms: number | null;
        p99Ms: number | null;
    };
    retries: number;
    criticalPathMs: null;
    confidence: ("unavailable" | "exact" | "derived" | "estimated")[];
    evidence: string[];
}[];
export declare function summarizeActivity(timing: Timing[]): {
    dimension: string;
    key: string;
    population: number;
    retries: number;
    process: {
        sampleCount: number;
        totalMs: number | null;
        medianMs: number | null;
        maxMs: number | null;
        p95Ms: number | null;
        p99Ms: number | null;
    };
}[];
export {};
