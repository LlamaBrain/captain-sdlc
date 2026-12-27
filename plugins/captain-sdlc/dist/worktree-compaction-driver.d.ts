import type { RetainedLifecycleStorage } from "./lifecycle-storage.js";
import { WorktreeCompaction } from "./worktree-compaction.js";
export declare function createRetainedLifecycleStorage(dataRoot: string, engine?: WorktreeCompaction): RetainedLifecycleStorage;
