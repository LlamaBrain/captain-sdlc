import type { LifecycleStore } from "./lifecycle.js";
type Capture = {
    sourcePath: string;
    sha256: string;
    byteLength: number;
};
type Selection = {
    intentId: string;
    sessionId: string;
    captures: readonly Capture[];
};
/** Preserve explicitly selected reference files through the configured CAP-001 archive. */
export declare function archiveTaskEvidence(dataRoot: string, store: LifecycleStore, selection: Selection, archiveRoot?: string | undefined): Promise<{
    state: "blocked";
    reason: string;
    retain_original: boolean;
    receipt?: undefined;
    manifest_path?: undefined;
    manifest_sha256?: undefined;
    archivedBytes?: undefined;
} | {
    state: "archive-verified";
    receipt: string;
    manifest_path: string;
    manifest_sha256: string;
    archivedBytes: number;
    retain_original: boolean;
    reason?: undefined;
}>;
export {};
