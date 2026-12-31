import type { ReadyBinding, ReadyKey, ReadyObservation } from "./draft-readiness.js";
export type ReadyRunSelector = {
    intentId: string;
    runId: string;
    sessionId: string;
    revision: number;
};
export type ReadyPolicyEvidence = {
    schemaVersion: 1;
    run: ReadyRunSelector;
    key: ReadyKey;
    mergeId: string;
    mergeRevision: number;
    reviewRequiredBeforeMerge: boolean;
    gatesBeforeReady: boolean;
    view: Omit<ReadyObservation, "proof">;
};
export type ReadyReviewEvidence = {
    schemaVersion: 1;
    run: ReadyRunSelector;
    binding: ReadyBinding;
    reviewer: string;
    approved: boolean;
    blockers: number;
    policyDigest: string;
};
type Loaded = {
    status: "ready";
    observation: ReadyObservation;
} | {
    status: "hold";
    reason: string;
};
export declare const readyEvidenceId: (run: ReadyRunSelector, key: ReadyKey) => string;
export type RemoteFacts = Pick<ReadyObservation, "head" | "base" | "tree" | "mergeHead" | "draft" | "marked" | "draftRuns" | "historyComplete" | "deliverySettled" | "runs">;
export type ReadyObservationRevision = {
    schemaVersion: 1;
    evidenceId: string;
    revision: number;
    previousSha256?: string;
    policyDigest: string;
    snapshot: RemoteFacts;
};
/** Constructed by a trusted host, never deserialized from a tool request. Each
 * method authenticates its own principal and checks current authority. Neither
 * the RPC owner nor a locally cached receipt may vouch for the reviewer. */
export interface ReadyEvidenceProvider {
    grant(evidenceId: string): Promise<{
        sessionId: string;
        policy: ReadyPolicyEvidence;
        snapshot?: RemoteFacts;
    } | undefined>;
    review(evidenceId: string): Promise<{
        sessionId: string;
        review: ReadyReviewEvidence;
    } | undefined>;
}
export declare function loadHostedReadyObservation(dataRoot: string, owner: ReadyRunSelector, key: ReadyKey, provider?: ReadyEvidenceProvider): Promise<Loaded>;
export declare function loadReadyObservation(dataRoot: string, owner: ReadyRunSelector, key: ReadyKey): Promise<Loaded>;
/** During the signed Merge Back transition the original Prep is no longer the
 * tail. Recheck the independent principals, unchanged run and signed readiness
 * evidence here. The integration writer checks the Prep and transition itself. */
export declare function currentWorkerProof(data: string, run: ReadyRunSelector, key: ReadyKey, provider: ReadyEvidenceProvider, observed: ReadyObservation): Promise<{
    proofId: string;
    reviewId: string;
    mergeId: string;
    revision: number;
} | undefined>;
export {};
