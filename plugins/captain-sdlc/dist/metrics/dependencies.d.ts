import type { Diagnostic, TimedSpan } from "./intervals.js";
export declare function validParents(timed: TimedSpan[], lookup: Map<string, TimedSpan>, diagnostic: Diagnostic): Map<string, string>;
export declare function dependencyTime(timed: TimedSpan[], lookup: Map<string, TimedSpan>, diagnostic: Diagnostic): {
    blockedCriticalPathMs: null;
    observedBlockedDependencyChainMs: number | null;
};
