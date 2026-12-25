import type { ExpectedFinalizationSnapshot } from "./bookkeeping-finalization.js";
import { assertWorktreeBinding } from "./workspace.js";
type Binding = Awaited<ReturnType<typeof assertWorktreeBinding>>;
type Change = {
    path: string;
    index_status: string;
    worktree_status: string;
    staged: boolean;
    unstaged: boolean;
    untracked: boolean;
};
type PolicyState = "not_applicable" | "opted_in" | "not_opted_in" | "unavailable";
type Eligibility = "eligible" | "outside_rules" | "unsafe_content_or_mode" | "policy_unavailable";
type NotebookDisposition = {
    state: "operator_decision_required" | "blocked";
    tool: "captain_finalize_bookkeeping" | null;
    worktree: string;
    branch: string;
    expected_files: ExpectedFinalizationSnapshot["files"];
    expected_snapshot: ExpectedFinalizationSnapshot;
    requirements: string[];
    effect: string;
};
/** Git status, bound notebook evidence, and a single scoped action for the destination. */
export declare function inspectTargetDirt(binding: Binding): Promise<{
    policy: {
        state: PolicyState;
        head: string;
        commit_policy_path: string | null;
        path_file: string | null;
        rules_sha256: string | null;
    };
    notebook_disposition: NotebookDisposition | null;
    git_operations: string[];
    git_operation_coverage: "observed" | "inaccessible";
    clean: boolean;
    changed_during_inspection: boolean;
    changes: Change[];
    notebook_changes: {
        bookkeeping_eligibility: Eligibility;
        head_oid: string | null;
        index_oid: string | null;
        working_sha256: string | null;
        working_state: "absent" | "regular" | "unsupported" | "unreadable";
        note_ids: string[];
        provenance: {
            checkout: string;
            head: string;
            writer: "unverified";
            write_checkout: "unverified";
            recorded_transports: string[];
            recorded_event_times: string[];
            evidence_gap: string;
        };
        path: string;
        index_status: string;
        worktree_status: string;
        staged: boolean;
        unstaged: boolean;
        untracked: boolean;
    }[];
    uninspected_paths: string[];
}>;
export {};
