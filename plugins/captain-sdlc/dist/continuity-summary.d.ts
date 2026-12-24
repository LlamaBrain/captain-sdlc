import { checkpointStatus } from "./lifecycle.js";
import { draftPublicationReceipt, type ContinuityEvidence, type RepositoryHostedSnapshot } from "./repository-audit.js";
type TaskState = "awaiting_begin" | "blocked" | "paused" | "active" | "locally_verified" | "unknown" | "draft" | "ready" | "integrated" | "integrated_with_open_requirements" | "retirement_pending";
type Task = ContinuityEvidence & {
    task_id?: string;
    ref?: string;
    head?: string;
    evidence_digest?: string;
    state: TaskState;
    next_action: string;
    pending_publication_attempts?: string[];
    local_checkpoint?: ReturnType<typeof checkpointStatus>;
    publication_receipt?: ReturnType<typeof draftPublicationReceipt>;
    live_pull_head?: string;
    live_branch_head?: string;
};
type Branch = {
    ref: string;
    head: string;
    state: "unassigned";
    next_action: string;
};
export type RepositoryContinuity = {
    observed_at: string;
    coverage: "verified" | "incomplete";
    observations: string[];
    task_count: number;
    legacy_branch_count: number;
    tasks: Task[];
    legacy_branches: Branch[];
    last_verified_snapshot?: {
        observed_at: string;
        tasks: Task[];
        legacy_branches: Branch[];
    };
};
export declare function invalidateRepositoryContinuity(dataRoot: string, common: string): void;
export declare function observeRepositoryContinuity(dataRoot: string, checkout: string, hosted?: RepositoryHostedSnapshot | Promise<RepositoryHostedSnapshot>): Promise<RepositoryContinuity>;
export declare function incompleteRepositoryContinuity(): RepositoryContinuity;
export {};
