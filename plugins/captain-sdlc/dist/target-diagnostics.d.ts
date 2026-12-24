import { type AuthorityInventoryEntry } from "./branch-lease-recovery.js";
export type TargetDiagnosticArgs = {
    target_worktree: string;
    target_ref: string;
    session_id?: string;
    source_refs?: string[];
};
export declare function diagnoseMergeTarget(dataRoot: string, input: TargetDiagnosticArgs, access: {
    operator: boolean;
}, checkedInventory?: AuthorityInventoryEntry[]): Promise<{
    read_only: boolean;
    captain_green: boolean;
    inspected_at: string;
    repository: {
        primary_checkout: string;
        common_git_dir: string;
    };
    target: {
        worktree: string;
        ref: string;
        head: string;
    };
    affected_sources: string[];
    blockers: {
        kind: string;
        affected_sources: string[];
    }[];
    lease: Record<string, unknown> | {
        holder_key?: string | undefined;
    };
    worktree_ownership: Record<string, unknown> | {
        holder_key?: string | undefined;
    };
    dirt: {
        policy: {
            state: "unavailable" | "not_applicable" | "opted_in" | "not_opted_in";
            head: string;
            commit_policy_path: string | null;
            path_file: string | null;
            rules_sha256: string | null;
        };
        notebook_disposition: {
            state: "operator_decision_required" | "blocked";
            tool: "captain_finalize_bookkeeping" | null;
            worktree: string;
            branch: string;
            expected_files: import("./bookkeeping-finalization.js").ExpectedFinalizationSnapshot["files"];
            expected_snapshot: import("./bookkeeping-finalization.js").ExpectedFinalizationSnapshot;
            requirements: string[];
            effect: string;
        } | null;
        git_operations: string[];
        git_operation_coverage: "inaccessible" | "observed";
        clean: boolean;
        changed_during_inspection: boolean;
        changes: {
            path: string;
            index_status: string;
            worktree_status: string;
            staged: boolean;
            unstaged: boolean;
            untracked: boolean;
        }[];
        notebook_changes: {
            bookkeeping_eligibility: "eligible" | "outside_rules" | "unsafe_content_or_mode" | "policy_unavailable";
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
    };
    changed_during_inspection: boolean;
}>;
