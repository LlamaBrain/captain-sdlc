import { type ChildSelection } from "./draft-commit.js";
import { type ReadyObservation } from "./draft-readiness.js";
import type { ReadyEvidenceProvider } from "./draft-ready-policy.js";
import type { MergeStatus } from "./merge-workflow.js";
import { type DraftReadDeps } from "./draft-actions.js";
import type { DraftPublicationDependencies, SignedDraftPublication } from "./draft-publication.js";
import { type DraftCheckpoint, type DraftPublicationHost, type DraftPublicationRequest, type DraftPublicationText } from "./draft-publication.js";
import { type LifecycleStore, type Run } from "./lifecycle.js";
type Repository = DraftPublicationRequest["scope"]["repository"];
export type DraftSelection = {
    intentId: string;
    sessionId: string;
    repository: Repository;
    targetRef: string;
    sourceHead: string;
    targetHead: string;
    expectedRemoteHead: string | null;
    publicText: DraftPublicationText;
    existingPullNumber?: number;
    checkpoint?: DraftCheckpoint;
};
type DraftTransport = {
    signer?: DraftSigner;
    ready?: ReadyServices;
    actions?: DraftPublicationDependencies["actions"];
    host: Omit<DraftPublicationHost, "pushRef">;
    publishRef: typeof publishExactRef;
};
export declare function previewDraftPublication(store: LifecycleStore, selection: DraftSelection): Promise<{
    read_only: boolean;
    publication: DraftPublicationRequest;
    checkpoint: DraftCheckpoint | null;
    approval_digest: string;
    authorization_instruction: string;
}>;
export declare function verifiedSourcePublication(run: Run, head: string): Promise<boolean>;
declare function publishExactRef(run: Run, url: string, ref: string, head: string, expected: string | null, repository: Repository, authorize?: () => Promise<boolean>): Promise<void>;
/** Configured by a trusted host. The owner cannot inject a key, signer or approval through tool arguments. */
export interface DraftSigner {
    authorize(input: Readonly<ChildSelection>): Promise<string | null>;
    sign(input: Readonly<ChildSelection>, message: string): Promise<string>;
    verifySignature(input: Readonly<ChildSelection>, head: string): Promise<boolean>;
}
type ReadyServices = {
    provider?: ReadyEvidenceProvider;
    dispatch?(observation: ReadyObservation, authorize: () => Promise<boolean>): Promise<void>;
};
export declare function createDraftPublicationBindings(transport: DraftTransport): {
    prepareTaskChild(dataRoot: string, store: LifecycleStore, selection: DraftSelection, purpose: ChildSelection["purpose"]): Promise<{
        state: "blocked";
        reason: string;
    } | {
        state: "candidate";
        child: {
            head: string;
            claim: string;
            requiresVerification: true;
            task: string;
            owner: string;
            repository: import("./hosted-squash.js").HostedRepository;
            ref: string;
            parent: string;
            tree: string;
            base: string;
            purpose: "suppress" | "integration";
        };
        reason: string;
    }>;
    advancePreparedDraft(dataRoot: string, store: LifecycleStore, prep: MergeStatus, draft: SignedDraftPublication, provider?: ReadyEvidenceProvider): Promise<{
        state: "pending" | "qualified" | "failed" | "blocked";
        reason: string;
        merge: false;
        route?: "ready" | "none" | "synchronize" | "dispatch" | "adopt";
        topology?: "feature" | "worker" | "standalone";
        effect?: import("./draft-readiness.js").ReadyEffect;
    } | {
        state: "blocked";
        reason: string;
        merge: false;
    }>;
    publishTaskDraft(dataRoot: string, store: LifecycleStore, selection: DraftSelection): Promise<import("./draft-publication.js").DraftPublicationResult>;
    refreshTaskDraft(dataRoot: string, store: LifecycleStore, run: Run, checkpoint?: DraftCheckpoint): Promise<import("./draft-publication.js").DraftPublicationResult | {
        state: string;
        reason: string;
    } | undefined>;
};
declare function workflowReader(run: Run, repository: Repository): DraftReadDeps;
/** Compute a staged message only for the signed watched selection. Any missing
 * coverage keeps the commit local. No authorization is inferred from a remote. */
export declare function planTaskDraftCommit(dataRoot: string, store: LifecycleStore, owner: Run, tree: string, reader?: typeof workflowReader): Promise<"local-only" | "suppress" | "no-match">;
export declare const publishTaskDraft: (dataRoot: string, store: LifecycleStore, selection: DraftSelection) => Promise<import("./draft-publication.js").DraftPublicationResult>, refreshTaskDraft: (dataRoot: string, store: LifecycleStore, run: Run, checkpoint?: DraftCheckpoint) => Promise<import("./draft-publication.js").DraftPublicationResult | {
    state: string;
    reason: string;
} | undefined>, advancePreparedDraft: (dataRoot: string, store: LifecycleStore, prep: MergeStatus, draft: SignedDraftPublication, provider?: ReadyEvidenceProvider) => Promise<{
    state: "pending" | "qualified" | "failed" | "blocked";
    reason: string;
    merge: false;
    route?: "ready" | "none" | "synchronize" | "dispatch" | "adopt";
    topology?: "feature" | "worker" | "standalone";
    effect?: import("./draft-readiness.js").ReadyEffect;
} | {
    state: "blocked";
    reason: string;
    merge: false;
}>;
export { driveReadyDraft } from "./draft-prepared.js";
