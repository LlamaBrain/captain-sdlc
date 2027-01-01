import { reconcileFreshDelivery, type FreshConnection } from "./dispatch-fresh.js";
import type { ReceiverConnection } from "./dispatch-receiver.js";
type Readback = Parameters<typeof reconcileFreshDelivery>;
type Reader = Readback[0];
type Open = Readback[2];
type Observation = Awaited<ReturnType<FreshConnection["observe"]>>;
export type DeliveryRecord = {
    operationId: string;
} & ({
    phase: "absent";
} | {
    phase: "unsent";
    open: Open;
} | {
    phase: "submitted";
    open: Open;
    turnId?: string;
});
export interface DeliverySource {
    restricted: FreshConnection["restricted"];
    record(id: string, signal: AbortSignal): Promise<DeliveryRecord | "unknown">;
    identity(signal: AbortSignal): ReturnType<Reader["identity"]>;
    request(method: Parameters<Reader["call"]>[0], args: Record<string, unknown>, signal: AbortSignal): Promise<unknown>;
    ownsExclusive: Readback[3];
}
export type ManagedHost = Required<Omit<ReceiverConnection, "fresh">> & {
    fresh: Omit<FreshConnection, "observe"> & DeliverySource;
};
export interface CapacitySource {
    subscribe(wake: () => void): () => void;
    refresh(): void | Promise<void>;
}
export declare function observeOperation(host: DeliverySource, id: string, timeoutMs?: number): Promise<Observation>;
export declare function managedReceiver(host: ManagedHost, capacity: CapacitySource, intervalMs?: number): Required<ReceiverConnection>;
export declare function startManagedCaptain(host: ManagedHost, capacity: CapacitySource): Promise<void>;
export {};
