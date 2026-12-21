import { readAuthorizedLeaseSnapshotReadOnly } from "./authority.js";
export type MergeLeaseSnapshot = NonNullable<Awaited<ReturnType<typeof readAuthorizedLeaseSnapshotReadOnly>>>;
export type MergeLeaseGeneration = {
    leaseId: string;
    revision: number;
    generation: string;
};
export type MergeActivity = {
    token: string;
    operation: MergeLeaseGeneration;
    resources: MergeLeaseGeneration[];
    deferredReleases: Array<{
        generation: MergeLeaseGeneration;
        token: string;
    }>;
};
export type MergeLeaseClosure = {
    schemaVersion: 1;
    mergeId: string;
    sessionId: string;
    mergeRevision: number;
    mergeSha256: string;
    operation: MergeLeaseGeneration;
    resources: MergeLeaseGeneration[];
};
export declare function captureMergeLeaseGeneration(dataRoot: string, leaseId: string, owner: string, token: string): Promise<MergeLeaseGeneration>;
export declare function closedGenerationState(generation: MergeLeaseGeneration, lease: MergeLeaseSnapshot | undefined): "held" | "released" | "replacement";
export declare function recordMergeLeaseClosure(dataRoot: string, token: string, receipt: MergeLeaseClosure): Promise<void>;
export declare function readMergeLeaseClosure(dataRoot: string, token: string): Promise<MergeLeaseClosure | undefined>;
