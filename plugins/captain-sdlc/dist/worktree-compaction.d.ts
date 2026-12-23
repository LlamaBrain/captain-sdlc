import type { ProjectPolicy } from './lifecycle.js';
import { type ReferenceArchiveRequest } from './reference-archive.js';
import { type WorktreeRegistration } from './worktree-storage.js';
export type CompactionBinding = {
    registration: WorktreeRegistration;
    ownerId: string;
    policy: Pick<ProjectPolicy, 'outputRetention' | 'sourceManifestExcludes' | 'artifactPaths' | 'commands'>;
    inventoryRoots?: readonly string[];
};
export type GeneratedOutputSelection = {
    generationId: string;
    revision: number;
    scope: string;
    producerSha256: string;
    files: Array<{
        path: string;
        bytes: number;
        sha256: string;
    }>;
};
export type CompactionOptions = {
    budgetBytes: number;
    recoveryOnly?: boolean;
    measureNestedClone?: (absoluteRoot: string, limit: {
        maxEntries: number;
    }) => Promise<{
        bytes: number | null;
        complete: boolean;
        reason: string;
    } | undefined>;
    protectedPaths?: readonly string[];
    activeGenerations?: readonly string[];
    referenceArchive?: ReferenceArchiveRequest;
    referenceFor?: (files: readonly GeneratedOutputSelection['files'][number][]) => Promise<ReferenceArchiveRequest | undefined>;
};
export type CompactionItem = {
    path: string;
    bytes: number;
    disposition: 'retained' | 'reclaimable';
    reason: string;
};
export type CompactionInventory = {
    retainedBytes: number;
    reclaimableBytes: number;
    budgetBytes: number;
    overBudgetBytes: number;
    complete: boolean;
    measurement: 'logical';
    allocatedBytes: null;
    items: CompactionItem[];
};
export type CompactionOperation = {
    id: string;
    state: 'complete' | 'blocked';
    recoveredBytes: number;
    reason?: string;
};
export type CompactionResult = CompactionInventory & {
    recoveredBytes: number;
    operations: CompactionOperation[];
};
type Fence = () => Promise<void>;
type CompactionHooks = {
    afterQuarantine?: () => Promise<void>;
    afterUnlink?: () => Promise<void>;
};
/** Worktree compaction uses the caller's existing signed mutation fence. */
export declare class WorktreeCompaction {
    private readonly dataRoot;
    private readonly hooks?;
    constructor(dataRoot: string, hooks?: CompactionHooks | undefined);
    private binding;
    private verifyOwner;
    private generationPrefix;
    private generations;
    recordGeneratedOutput(binding: CompactionBinding, selection: GeneratedOutputSelection, assertOwner: Fence): Promise<void>;
    private filePath;
    private protectedPaths;
    private selectable;
    private inspect;
    inventory(binding: CompactionBinding, options: CompactionOptions): Promise<CompactionInventory>;
    private pending;
    pendingOperations(commonGitDir: string): Promise<readonly {
        id: string;
        ownerId: string;
        worktreePath: string;
    }[]>;
    pendingOwners(commonGitDir: string): Promise<readonly {
        ownerId: string;
        worktreePath: string;
    }[]>;
    private ensureQuarantine;
    private archiveRequest;
    private stopAt;
    private apply;
    compact(binding: CompactionBinding, options: CompactionOptions, assertOwner: Fence): Promise<CompactionResult>;
}
export {};
