import type { MetricsReference, Observation } from "./contract.js";
type UsageObservation = Extract<Observation, {
    kind: "usage";
}>;
type AdapterResult = {
    observations: UsageObservation[];
    diagnostics: string[];
};
type ParallelBurnContext = {
    reference: MetricsReference;
    evidenceId: string;
    sessionId: string;
    startedAt?: string;
    endedAt?: string;
};
type CodexContext = ParallelBurnContext & {
    rootTurnId: string;
};
/** Codex 0.180.0 top-level token_usage_record rows. Read `usage` exactly once per response. */
export declare function adaptCodexUsage(text: string, context: CodexContext): AdapterResult;
/** Parallel Burn v1.2.0 MessageEvent 1.0 projections. Normalized zeros cannot establish coverage. */
export declare function adaptParallelBurnUsage(text: string, context: ParallelBurnContext): AdapterResult;
export {};
