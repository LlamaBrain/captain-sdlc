import { formatIntentDisplay } from "./intent-display.js";
import { diagnoseMergeTarget } from "./target-diagnostics.js";
export type RepositoryAuditArgs = {
    checkout: string;
    target_ref?: string;
    session_id?: string;
};
type Verdict = "safe_to_retire" | "preserve_work_first" | "recover_first" | "keep_active" | "unknown";
type Target = {
    ref: string;
    oid: string;
};
type Ref = Target & {
    upstream?: string;
};
type Blocker = {
    code: string;
    reason: string;
    next_action: string;
};
type Worktree = {
    checkout: string;
    head?: string;
    ref?: string;
    detached: boolean;
    locked: boolean;
    prunable: boolean;
};
type WorktreeState = Worktree & {
    git_dir?: string;
    inspection: "verified" | "unavailable" | "changed";
    staged: string[];
    unstaged: string[];
    untracked: string[];
    ignored: string[];
    operations: string[];
    uninspected_paths?: string[];
};
type Work = WorktreeState & {
    target: Target | null;
    integration: "ancestral" | "equivalent" | "remaining" | "unknown";
    unique_commits: string[];
    remaining_paths: string[];
    upstream?: {
        ref: string;
        oid?: string;
        cache_only: true;
        ahead?: number;
        behind?: number;
    };
    verified_retained_head?: boolean;
};
type Resource = {
    resource_id: string;
    kind: string;
    state: "held";
    role: "exclusive";
    owner_id: string;
    owner_resolution: "verified" | "missing_record" | "conflicting";
    revision: number | null;
    generation?: string;
    ref?: string;
    acquisition_reason: string;
    dependents: string[];
    next_action: string;
};
type IntentRow = ReturnType<typeof formatIntentDisplay> & {
    status?: string;
    phase?: string;
    branch?: string;
    checkout?: string;
    last_verified_activity?: {
        kind: string;
        at?: string;
    };
    target: Target | null;
    recorded_target_ref?: string;
    recorded_target_oid?: string;
    holdings: Resource[];
    work?: Work;
    retained_stashes: Array<{
        oid: string;
        finalization_id: string;
    }>;
    verdict: Verdict;
    blockers: Blocker[];
    next_action: string;
    evidence: Array<{
        bucket: string;
        id: string;
        revision?: number;
    }>;
};
/** Read a repository-scoped inventory. Operator permission is supplied by the
 * trusted transport, never by a session selector in caller arguments. */
type AuditAccess = {
    operator: boolean;
    afterSnapshot?: () => Promise<void>;
};
export declare function auditRepository(dataRoot: string, args: RepositoryAuditArgs, access: AuditAccess): Promise<{
    read_only: true;
    coverage: "restricted" | "incomplete";
    coverage_gaps: Blocker[];
    repository: {
        checkout: string;
        common_git_dir: string;
    };
    target: Target | null;
    snapshot_at: string;
    summary: {
        total: null;
        counts: null;
    };
    safe_to_retire: IntentRow[];
    at_risk: IntentRow[];
    shared_blockers: Resource[];
    intents: IntentRow[];
    resources: Resource[];
    unmatched_git: {
        worktrees: Work[];
        branches: Array<Ref & {
            work?: Work;
        }>;
        stashes: Array<{
            oid: string;
            owner: "unassigned";
        }>;
        checkpoint_refs: Ref[];
        recorded_missing_checkouts: Array<{
            checkout: string;
            intent_id: string;
        }>;
    };
    merge_operations: never[];
    target_diagnostics: Awaited<ReturnType<typeof diagnoseMergeTarget>>[];
    changed_during_inspection: boolean;
} | {
    read_only: true;
    coverage: "verified" | "incomplete";
    coverage_gaps: Blocker[];
    repository: {
        checkout: string;
        common_git_dir: string;
    };
    target: Target | null;
    snapshot_at: string;
    summary: {
        total: number;
        counts: {
            safe_to_retire: number;
            preserve_work_first: number;
            recover_first: number;
            keep_active: number;
            unknown: number;
        };
    };
    safe_to_retire: ({
        intent_id: string;
        short_id: string;
        project: string;
        title: string;
        milestone: string | undefined;
        label: string;
    } & {
        status?: string;
        phase?: string;
        branch?: string;
        checkout?: string;
        last_verified_activity?: {
            kind: string;
            at?: string;
        };
        target: Target | null;
        recorded_target_ref?: string;
        recorded_target_oid?: string;
        holdings: Resource[];
        work?: Work;
        retained_stashes: Array<{
            oid: string;
            finalization_id: string;
        }>;
        verdict: Verdict;
        blockers: Blocker[];
        next_action: string;
        evidence: Array<{
            bucket: string;
            id: string;
            revision?: number;
        }>;
    })[];
    at_risk: ({
        intent_id: string;
        short_id: string;
        project: string;
        title: string;
        milestone: string | undefined;
        label: string;
    } & {
        status?: string;
        phase?: string;
        branch?: string;
        checkout?: string;
        last_verified_activity?: {
            kind: string;
            at?: string;
        };
        target: Target | null;
        recorded_target_ref?: string;
        recorded_target_oid?: string;
        holdings: Resource[];
        work?: Work;
        retained_stashes: Array<{
            oid: string;
            finalization_id: string;
        }>;
        verdict: Verdict;
        blockers: Blocker[];
        next_action: string;
        evidence: Array<{
            bucket: string;
            id: string;
            revision?: number;
        }>;
    })[];
    shared_blockers: Resource[];
    intents: ({
        intent_id: string;
        short_id: string;
        project: string;
        title: string;
        milestone: string | undefined;
        label: string;
    } & {
        status?: string;
        phase?: string;
        branch?: string;
        checkout?: string;
        last_verified_activity?: {
            kind: string;
            at?: string;
        };
        target: Target | null;
        recorded_target_ref?: string;
        recorded_target_oid?: string;
        holdings: Resource[];
        work?: Work;
        retained_stashes: Array<{
            oid: string;
            finalization_id: string;
        }>;
        verdict: Verdict;
        blockers: Blocker[];
        next_action: string;
        evidence: Array<{
            bucket: string;
            id: string;
            revision?: number;
        }>;
    })[];
    resources: Resource[];
    unmatched_git: {
        worktrees: (Worktree & {
            git_dir?: string;
            inspection: "verified" | "unavailable" | "changed";
            staged: string[];
            unstaged: string[];
            untracked: string[];
            ignored: string[];
            operations: string[];
            uninspected_paths?: string[];
        } & {
            target: Target | null;
            integration: "ancestral" | "equivalent" | "remaining" | "unknown";
            unique_commits: string[];
            remaining_paths: string[];
            upstream?: {
                ref: string;
                oid?: string;
                cache_only: true;
                ahead?: number;
                behind?: number;
            };
            verified_retained_head?: boolean;
        })[];
        branches: {
            work: Work;
            ref: string;
            oid: string;
            upstream: string | undefined;
        }[];
        stashes: {
            oid: string;
            owner: "unassigned";
        }[];
        checkpoint_refs: {
            ref: string;
            oid: string;
            upstream: string | undefined;
        }[];
        recorded_missing_checkouts: {
            intent_id: string;
            checkout: string;
        }[];
    };
    merge_operations: {
        merge_id: string;
        source_checkout: string;
        target_checkout: string;
        target_ref: string;
        state: string;
        source_pin: string | undefined;
        target_pin: string | undefined;
        revision: number;
        retirement: import("./merge-workflow.js").RetirementRecovery | undefined;
    }[];
    target_diagnostics: {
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
    }[];
    changed_during_inspection: boolean;
}>;
export {};
