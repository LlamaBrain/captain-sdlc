import type { HostedRepository } from "./hosted-squash.js";
export type ReadyKey = {
    repository: HostedRepository;
    pullNumber: number;
};
export type ReadyEffect = "ready" | "push" | "restore" | "dispatch";
type Event = "push" | "pull_request" | "pull_request_target" | "workflow_dispatch";
type Activity = "ready_for_review" | "synchronize" | "converted_to_draft" | "push" | "workflow_dispatch";
type Match = "yes" | "no" | "unknown";
export type ReadyWorkflow = {
    workflow: string;
    provider: string;
    event: Event;
    types?: string[];
    checks: string[];
    branch: Match;
    paths: Match;
    token: Match;
    jobs: Match;
};
export type ReadyRun = {
    id: string;
    attempt: number;
    head: string;
    base: string;
    mergeHead: string | null;
    workflow: string;
    provider: string;
    event: Event;
    action: Activity;
    checks: Record<string, "queued" | "running" | "success" | "cancelled" | "skipped" | "failure">;
};
export type ReadyBinding = ReadyKey & {
    owner: string;
    sourceRef: string;
    targetRef: string;
    sourceHead: string;
    finalHead: string;
    tree: string;
    base: string;
    policy: string;
};
export type ReadyObservation = {
    binding: ReadyBinding;
    topology: {
        integrationRef: string;
        feature?: {
            ref: string;
            head: string;
            destination: string;
            pull: {
                number: number;
                draft: boolean;
            } | null;
        };
        verified: boolean;
    };
    grant: {
        binding: ReadyBinding;
        effects: ReadyEffect[];
        hostedChecks: string[];
    } | null;
    open: boolean;
    draft: boolean;
    head: string;
    tree: string;
    base: string;
    mergeHead: string | null;
    marked: boolean;
    mergeable: boolean;
    localOnly: boolean;
    sharedHead: boolean;
    child?: {
        parent: string;
        head: string;
        tree: string;
        signed: boolean;
        marked: boolean;
    };
    proof: {
        head: string;
        tree: string;
        base: string;
        local: boolean;
        reviewed: boolean;
        blockers: number;
        beforeReview: boolean;
        beforeMerge: boolean;
        proposedMerge: boolean;
    };
    historyComplete: boolean;
    policyVerified: boolean;
    otherTriggersExcluded: boolean;
    landing: {
        head: string;
        base: string;
        tree: string;
        verified: boolean;
        draftSafe: boolean;
        redundantRuns: number;
        unexpectedRuns: number;
    };
    requiredProviders?: Record<string, string>;
    required: string[];
    mandatoryWorker: string[];
    workflows: ReadyWorkflow[];
    draftRuns: string[];
    runs: ReadyRun[];
    deliverySettled: boolean;
};
export interface ReadyHost {
    observe(key: ReadyKey): Promise<ReadyObservation>;
    apply(binding: ReadyBinding, effect: ReadyEffect): Promise<void>;
}
type Route = "ready" | "synchronize" | "dispatch" | "none" | "adopt";
type Topology = "worker" | "feature" | "standalone";
type Assessment = {
    state: "pending" | "qualified" | "failed" | "blocked";
    reason: string;
    merge: false;
    route?: Route;
    topology?: Topology;
    effect?: ReadyEffect;
};
export declare function evaluateReadiness(s: ReadyObservation): Assessment;
export declare function advanceReadiness(data: string, host: ReadyHost, key: ReadyKey): Promise<Assessment>;
/** Never create a qualification during integration. Match the signed plan and
 * final coverage, including the exact test merge of this worker. */
export declare function qualifiedWorker(data: string, observation: ReadyObservation): Promise<boolean>;
export declare function reconcileReadyLanding(data: string, binding: ReadyBinding, observed: {
    source: string;
    base: string;
    head: string;
    tree: string;
    featureDraftSafe: boolean;
    unexpectedRuns: string[];
    requiredAfterLanding: string[];
}): Promise<{
    verified: boolean;
    remaining: string[];
    merge: false;
}>;
export {};
