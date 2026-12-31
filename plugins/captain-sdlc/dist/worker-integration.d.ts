import { reconcileReadyLanding, type ReadyBinding, type ReadyKey, type ReadyObservation } from "./draft-readiness.js";
import { type ReadyEvidenceProvider, type ReadyRunSelector } from "./draft-ready-policy.js";
export type WorkerKey = ReadyKey & {
    target: string;
};
export type WorkerCandidate = {
    ready: ReadyObservation;
    assignment: string;
    leadSession: string;
    grantId: string;
    projectRoot: string;
    mergeId: string;
    revision: number;
    sessionId: string;
    proofId: string;
    reviewId: string;
    approvedTree: string;
    title: string;
    message: string;
    rulesSatisfied: boolean;
    workerAllowed: boolean;
    autoDelete: boolean;
    deletionAllowed: boolean;
};
export type WorkerPlan = Omit<WorkerCandidate, "ready"> & {
    binding: ReadyBinding;
    mergeHead: string;
    nonce: string;
    method: "squash";
};
type Landing = Parameters<typeof reconcileReadyLanding>[2] & {
    included: boolean;
    verified: boolean;
};
declare const triggers: readonly ["push", "closed", "synchronize", "delete", "metadata", "other"];
export interface WorkerProvider {
    live?(): void;
    observe(key: WorkerKey): Promise<WorkerCandidate>;
    events(plan: WorkerPlan): Promise<Record<typeof triggers[number], number> & {
        complete: boolean;
    }>;
    landing(plan: WorkerPlan): Promise<Landing | undefined>;
}
type Writer = WorkerProvider & {
    back(plan: WorkerPlan, confirm: () => Promise<void>): Promise<"refused" | void>;
};
export declare function reconcileWorker(data: string, host: Writer, key: WorkerKey): Promise<{
    state: "pending";
    reason: string;
} | {
    state: "blocked";
    reason: string;
} | {
    state: "verified";
    head: string;
}>;
export type WorkerResult = Awaited<ReturnType<typeof reconcileWorker>>;
export interface WorkerQueue {
    candidates(): Promise<WorkerKey[]>;
    subscribe(wake: () => void): () => void;
    report?(key: WorkerKey | undefined, result: WorkerResult): Promise<void>;
}
export type WorkerDelivery = WorkerQueue & WorkerProvider & {
    evidence: ReadyEvidenceProvider;
    owner(key: WorkerKey): Promise<ReadyRunSelector>;
};
export declare function observeDelivery(data: string, provider: WorkerDelivery, key: WorkerKey): Promise<WorkerCandidate>;
export declare function startWorkerIntegration(queue: WorkerQueue, reconcile: (key: WorkerKey) => Promise<WorkerResult>): {
    wake: () => void;
    idle: () => Promise<void>;
    stop(): Promise<void>;
};
export {};
