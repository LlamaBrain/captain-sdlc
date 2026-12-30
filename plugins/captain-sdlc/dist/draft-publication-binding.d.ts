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
    host: Omit<DraftPublicationHost, "pushRef">;
    publishRef: typeof publishExactRef;
};
export declare function proofProgress(run: Run): DraftCheckpoint | undefined;
export declare function previewDraftPublication(store: LifecycleStore, selection: DraftSelection): Promise<{
    read_only: boolean;
    publication: DraftPublicationRequest;
    checkpoint: DraftCheckpoint | null;
    approval_digest: string;
    authorization_instruction: string;
}>;
export declare function verifiedSourcePublication(run: Run, head: string): Promise<boolean>;
declare function publishExactRef(run: Run, url: string, ref: string, head: string, expected: string | null): Promise<void>;
export declare function createDraftPublicationBindings(transport: DraftTransport): {
    publishTaskDraft(dataRoot: string, store: LifecycleStore, selection: DraftSelection): Promise<import("./draft-publication.js").DraftPublicationResult>;
    refreshTaskDraft(dataRoot: string, store: LifecycleStore, run: Run, checkpoint?: DraftCheckpoint): Promise<import("./draft-publication.js").DraftPublicationResult | {
        state: string;
        reason: string;
    } | undefined>;
};
export declare const publishTaskDraft: (dataRoot: string, store: LifecycleStore, selection: DraftSelection) => Promise<import("./draft-publication.js").DraftPublicationResult>, refreshTaskDraft: (dataRoot: string, store: LifecycleStore, run: Run, checkpoint?: DraftCheckpoint) => Promise<import("./draft-publication.js").DraftPublicationResult | {
    state: string;
    reason: string;
} | undefined>;
export declare function refreshProofDraft(dataRoot: string, store: LifecycleStore, run: Run, refresh?: (dataRoot: string, store: LifecycleStore, run: Run, checkpoint?: DraftCheckpoint) => Promise<import("./draft-publication.js").DraftPublicationResult | {
    state: string;
    reason: string;
} | undefined>): Promise<import("./draft-publication.js").DraftPublicationResult | {
    state: string;
    reason: string;
} | undefined>;
export {};
