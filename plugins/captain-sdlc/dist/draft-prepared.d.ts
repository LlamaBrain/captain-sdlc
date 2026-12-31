import { type ReadyBinding, type ReadyEffect, type ReadyKey, type ReadyObservation } from "./draft-readiness.js";
import { type ReadyEvidenceProvider, type ReadyRunSelector } from "./draft-ready-policy.js";
type Selection = {
    key: ReadyKey;
    run: ReadyRunSelector;
    mergeId: string;
    mergeRevision: number;
    sourceRef: string;
    targetRef: string;
    publishedHead: string;
    base: string;
    finalHead: string;
};
type Consumer = {
    provider?: ReadyEvidenceProvider;
    inspectLocal(): Promise<boolean>;
    observeGitHub(verified: ReadyObservation): Promise<ReadyObservation>;
    apply(binding: ReadyBinding, effect: ReadyEffect, observed: ReadyObservation, authorize: () => Promise<boolean>): Promise<void>;
};
/** Connect the signed Prep to independent host grants, current observations and durable claims.
 * This interface is process-local. Nothing in the tool request can supply evidence or methods. */
export declare function driveReadyDraft(data: string, selection: Selection, host: Consumer): Promise<{
    state: "pending" | "qualified" | "failed" | "blocked";
    reason: string;
    merge: false;
    route?: "ready" | "none" | "synchronize" | "dispatch" | "adopt";
    topology?: "feature" | "worker" | "standalone";
    effect?: ReadyEffect;
} | {
    state: "blocked";
    reason: string;
    merge: false;
}>;
export {};
