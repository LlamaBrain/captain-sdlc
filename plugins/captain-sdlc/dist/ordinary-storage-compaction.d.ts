import { type WorktreeRegistration } from "./worktree-storage.js";
export declare function loadOrdinaryCompactionPolicy(registration: WorktreeRegistration): Promise<{
    output: string;
    commands: {
        build: string;
    };
    outputRetention: import("./output-retention.js").OutputRetention;
    retained: import("./lifecycle-storage.js").RetainedStoragePolicy;
    referencePaths: string[];
} | undefined>;
type Policy = NonNullable<Awaited<ReturnType<typeof loadOrdinaryCompactionPolicy>>>;
/** Validate the fixed slot without traversing or clearing its retained contents. */
export declare function verifyOrdinaryOutputSlot(registration: WorktreeRegistration, output: string, create?: boolean): Promise<void>;
export declare function setOrdinaryStoragePaused(dataRoot: string, registration: WorktreeRegistration, paused: boolean): Promise<void>;
export declare function ordinaryStorageProducer(dataRoot: string, registration: WorktreeRegistration, config: Policy, assertLease: () => Promise<void>, revision: number): Promise<void>;
export declare function compactOrdinaryStorage(dataRoot: string, registration: WorktreeRegistration, config: Policy, mode?: "lifecycle" | "startup" | "terminal-retry", terminalEvidence?: string[]): Promise<{
    blocker?: string | undefined;
    next_action?: string | undefined;
    budgetBytes: number;
    overBudgetBytes: number;
    retainedBytes: number;
    reclaimableBytes: number;
    complete: boolean;
    measurement: "logical";
    allocatedBytes: null;
    items: import("./worktree-compaction.js").CompactionItem[];
    recoveredBytes: number;
    operations: import("./worktree-compaction.js").CompactionOperation[];
}>;
export {};
