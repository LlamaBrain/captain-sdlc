import type { Run } from "./lifecycle.js";
export type TaskResource = {
    state: "held" | "unknown";
    operation: string | null;
    revision: number | null;
} | {
    state: "released";
    operation: string;
    revision: number | null;
    matches_last_receipt: boolean;
};
type Next = {
    state: "ready" | "stopped" | "paused" | "resource_wait" | "human_decision" | "complete" | "unknown";
    owner: string | null;
    action: string | null;
    reason: string;
    evidence: string;
};
export declare function taskActivity(run: Run, now?: number, resource?: TaskResource): {
    observed_at: string | null;
    resource: TaskResource | null;
    last_operation: {
        kind: string;
        scope: string | null;
        exit_code: number | null;
        recorded_at: string | null;
        evidence: string | null;
    };
    next: Next;
    runnable_wait: {
        state: string;
        ms: number;
        reason: null;
        evidence: string;
    } | {
        state: string;
        ms: null;
        reason: string;
        evidence: string | null;
    };
};
export {};
