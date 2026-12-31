import { type FreshConnection } from "./dispatch-fresh.js";
import type { AdmissionView } from "./dispatch-admission.js";
import type { LifecycleStore } from "./lifecycle.js";
type Query = {
    project_root: string;
    session_id: string;
    request_id: string;
};
type Status = {
    state: "waiting" | "unverified" | "stopped" | "offered" | "accepted" | "uncertain" | "started";
    operationId?: string;
    reason?: string;
};
type Grant = {
    requestId: string;
    receiptId: string;
    scopeSha256: string;
    projectRoot: string;
    intentId: string;
    runId: string;
    sessionId: string;
    turnId: string;
    revision: number;
    generation: string;
    role: "tester";
    action: "record_red";
    paths: string[];
    head: string;
};
type Offer = {
    operationId: string;
    requestId: string;
    sessionId: string;
    generation: string;
    intentId: string;
    runId: string;
    turnId: string;
    expectedRevision: number;
    binding: string;
};
type Effect = Offer & {
    revision: number;
    outputSha256: string;
};
type Fence = () => Promise<void>;
export type ReceiverConnection = {
    fresh?: FreshConnection;
    grant(requestId: string): Promise<Grant | undefined>;
    inspect(requestId: string): Promise<AdmissionView>;
    reserveOnce(offer: Offer, fence: Fence): Promise<"reserved" | "overlap" | "capacity">;
    accept(offer: Offer, fence: Fence): Promise<Offer | undefined>;
    lookup(operationId: string): Promise<Effect | undefined | "unknown">;
    performOnce(offer: Offer, fence: Fence): Promise<Effect | undefined>;
    subscribe?(wake: () => void): () => void;
    onError?(error: unknown): void;
};
export declare function dispatchStatus(data: string, store: LifecycleStore, query: Query, live?: Status): Promise<Status>;
export declare function connectDispatchReceiver(data: string, store: LifecycleStore, connection: ReceiverConnection, signal?: AbortSignal): Promise<{
    status: (query: Query) => Promise<Status>;
    close(): Promise<void>;
}>;
export {};
