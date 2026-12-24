type StrayFile = {
    path: string;
    blob: string;
};
export type TemporaryMergeStash = {
    side: "source" | "target";
    head: string;
    marker: string;
    files: StrayFile[];
    state: "parking" | "parked" | "restored" | "restore_blocked";
    stash_oid?: string;
    failure?: string;
};
export declare function snapshotMergeStrays(worktree: string): Promise<StrayFile[]>;
export declare function parkMergeStrays(worktree: string, stash: TemporaryMergeStash): Promise<string>;
export declare function containsIgnoredStrays(worktree: string, paths: string[]): Promise<boolean>;
export declare function remainingStrayPath(worktree: string, stash: TemporaryMergeStash): Promise<string | undefined>;
export declare function restoreMergeStrays(worktree: string, stash: TemporaryMergeStash): Promise<void>;
export {};
