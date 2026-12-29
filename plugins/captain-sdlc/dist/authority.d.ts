import { type NativeReleaseIntentChecker, type NativeReleaseIntentContext } from "./release-intent.js";
type LeasePayload = {
    intentId: string;
    leaseToken: string;
    [key: string]: unknown;
};
export declare function writeAuthorized(root: string, bucket: string, id: string, payload: unknown): Promise<void>;
export declare function readAuthorized<T>(root: string, bucket: string, id: string): Promise<T>;
export declare function putAuthorizedOnceExact<T>(root: string, bucket: string, id: string, payload: T): Promise<T>;
export declare function readAuthorizedLease<T extends LeasePayload>(root: string, id: string): Promise<T>;
export declare function readAuthorizedLeaseState<T extends LeasePayload>(root: string, id: string): Promise<{
    state: "held" | "released";
    payload: T;
} | undefined>;
export declare function ensureAuthorizedLease<T extends LeasePayload>(root: string, id: string, payload: T): Promise<T>;
export declare function acquireAuthorizedLease<T extends LeasePayload>(root: string, id: string, payload: T): Promise<string>;
export declare function releaseAuthorizedLease(root: string, id: string, intentId: string, leaseToken: string): Promise<void>;
/** Release one inspected generation without following a replacement lease. */
export declare function releaseAuthorizedLeaseAtGeneration(root: string, id: string, intentId: string, leaseToken: string, expectedRevision: number, resourceGeneration: string): Promise<void>;
/** Authenticate existing evidence without bootstrapping keys or checkpoints. */
export declare function readAuthorizedReadOnly<T>(root: string, bucket: string, id: string, readText?: (file: string, kind: "key" | "envelope") => Promise<string>): Promise<T>;
/** Keep the key within this scan. Verify all envelopes, including unrelated
 * entries, before a caller publishes a status result. Preserve input order. */
export declare function readAuthorizedBatchReadOnly<T>(root: string, bucket: string, ids: readonly string[], readText?: (file: string, kind: "key" | "envelope") => Promise<string>): AsyncGenerator<{
    id: string;
    payload: T;
}>;
/** Inspect signed lease ownership without migration, watermark publication or recovery. */
export declare function readAuthorizedLeaseSnapshotReadOnly<T extends LeasePayload>(root: string, id: string): Promise<{
    state: "held" | "released";
    payload: T;
    revision: number | null;
    legacy: boolean;
} | undefined>;
/** Only the final held-to-released transition may lack its checkpoint. The
 * caller must verify the signed interruption receipt before publishing it. */
export declare function inspectInterruptedRelease(root: string, id: string): Promise<{
    lease: {
        state: "held" | "released";
        payload: LeasePayload;
        revision: number | null;
        legacy: boolean;
    } | undefined;
    finish: (() => Promise<void>) | undefined;
}>;
export declare function readRunCheckpoints<T>(root: string, intent: string, count: number): AsyncGenerator<{
    revision: number;
    run: Awaited<T>;
    watermark: unknown;
}, void, unknown>;
/** Preserve the existing public read-only lease result shape. */
export declare function readAuthorizedLeaseStateReadOnly<T extends LeasePayload>(root: string, id: string): Promise<{
    state: "held" | "released";
    payload: T;
} | undefined>;
/** Migrate and release only one fully bound inspected raw legacy generation. */
export declare function releaseAuthorizedLegacyLeaseAtGeneration(root: string, id: string, intentId: string, leaseToken: string, resourceGeneration: string, afterMigration?: () => Promise<void>, afterRevision?: () => Promise<void>): Promise<void>;
/** Read the single incomplete legacy migration checkpoint without repairing it. */
export declare function readAuthorizedLegacyLeaseMigrationReadOnly<T extends LeasePayload = LeasePayload>(root: string, id: string, intentId: string, resourceGeneration: string): Promise<{
    state: "held";
    payload: T;
    revision: 0;
    legacy: false;
}>;
/** A repossessed intent can never publish a new Begin, even after projection replay. */
export declare function assertIntentNotRepossessed(root: string, intentId: string): Promise<void>;
/** Keep the existing SDK authority inside the trusted native invocation. */
export declare function runAuthorizedNativeReleaseIntentChecker(root: string, checker: NativeReleaseIntentChecker, cwd: string, forbiddenRoots: string[], context: NativeReleaseIntentContext): Promise<{
    exitCode: number;
    stdout: string;
    stderr: string;
    summary?: import("./release-intent.js").NativeReleaseIntentSummary;
}>;
export {};
