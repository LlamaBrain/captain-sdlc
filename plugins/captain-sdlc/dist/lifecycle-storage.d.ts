import type { Run } from "./lifecycle.js";
import type { OutputRetention } from "./output-retention.js";
import type { WorktreeRegistration } from "./worktree-storage.js";
export type RetainedStoragePolicy = {
    schema_version: 1;
    budgetBytes?: number;
    producerManifests: Record<string, string>;
    protectedPaths: string[];
    inventoryRoots?: string[];
    referencePaths?: string[];
};
export type StorageCheckpoint = "checkpoint" | "pause" | "resume" | "terminal" | "startup";
export type RetainedStorageReport = {
    retainedBytes?: number;
    reclaimableBytes?: number;
    recoveredBytes?: number;
    budgetBytes?: number;
    overBudgetBytes?: number;
    measurement?: "logical";
    allocatedBytes?: number | null;
    complete?: boolean;
    items?: ReadonlyArray<{
        path: string;
        bytes: number;
        disposition: "retained" | "reclaimable";
        reason: string;
    }>;
    operations?: ReadonlyArray<{
        id: string;
        state: "complete" | "blocked";
        recoveredBytes: number;
        reason?: string;
    }>;
    blocker?: string;
    next_action?: string;
};
export type ProducedStorageGeneration = {
    generationId: string;
    revision: number;
    scope: string;
    files: Array<{
        path: string;
        bytes: number;
        sha256: string;
    }>;
    clones?: Array<{
        path: string;
        head: string;
        outputRoot: string;
    }>;
    producerSha256: string;
};
export interface RetainedLifecycleStorage {
    pendingOwners(commonGitDir: string): Promise<ReadonlyArray<{
        ownerId: string;
        worktreePath: string;
    }>>;
    recordProduced?(input: {
        run: Run;
        registration: WorktreeRegistration;
        generation: ProducedStorageGeneration;
        assertOwner: () => Promise<void>;
    }): Promise<void>;
    compact(input: {
        run: Run;
        registration: WorktreeRegistration;
        checkpoint: StorageCheckpoint;
        options: {
            budgetBytes?: number;
            protectedPaths: string[];
            inventoryRoots: string[];
        };
        assertOwner: () => Promise<void>;
    }): Promise<RetainedStorageReport>;
}
export declare function captureRetainedReferencePaths(value: unknown): string[];
export declare function storageRelativePath(value: unknown): string;
export declare function captureRetainedStorage(value: unknown, retention: OutputRetention | undefined, explicitOutputRoots: boolean, commands: Record<string, string>): RetainedStoragePolicy;
export declare function captureProducerOutputs(root: string, relativeManifest: string, roots: string[]): Promise<() => Promise<{
    clones?: {
        path: string;
        head: string;
        outputRoot: string;
    }[] | undefined;
    files: {
        path: string;
        bytes: number;
        sha256: string;
    }[];
}>>;
export declare function retainedStorageOptions(run: Run): {
    budgetBytes: number | undefined;
    protectedPaths: string[];
    inventoryRoots: string[];
};
