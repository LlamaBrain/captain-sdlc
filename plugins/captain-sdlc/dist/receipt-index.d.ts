import { putAuthorizedOnceExact } from "./authority.js";
type Bucket = "user-requests" | "user-authorizations";
type Scopes<T> = (receipt: T) => string[] | Promise<string[]>;
/** Read-only even during recovery. Never sign a new index from a diagnostic. */
export declare function scopedReceiptIds(data: string, bucket: Bucket, selectors: string[]): Promise<string[]>;
export declare function publishReceipts<T extends {
    id: string;
}>(data: string, bucket: Bucket, scopes: Scopes<T>, publish: (append: typeof putAuthorizedOnceExact) => Promise<T[]>): Promise<T[]>;
export {};
