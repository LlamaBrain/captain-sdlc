import { type Span } from "./contract.js";
import { type Diagnostic } from "./intervals.js";
type ActivityTotal = {
    observed: number;
    wallSamples: number;
    elapsedSamples: number;
    inclusiveMs: number | null;
    exclusiveMs: number | null;
    processMs: number | null;
};
export declare function accountSpans(spans: Span[], diagnostic: Diagnostic): {
    unknownWallSpans: number;
    unknownElapsedSpans: number;
    timed: import("./intervals.js").TimedSpan[];
    processBySpan: Map<string, number>;
    blockedCriticalPathMs: null;
    observedBlockedDependencyChainMs: number | null;
    explicitHumanMs: number | null;
    activeWallMs: number | null;
    overlapMs: number | null;
    waitingOverlapWithWorkMs: number | null;
    activities: Record<"design" | "implementation" | "build" | "verification" | "rework" | "lifecycle" | "tool-friction" | "waiting" | "human-attention", ActivityTotal>;
    processMs: number | null;
};
export {};
