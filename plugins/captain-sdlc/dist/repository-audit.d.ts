import { type AuthorityInventoryEntry } from "./branch-lease-recovery.js";
import { type SignedDraftAttemptFinding, type SignedDraftPublication } from "./draft-publication.js";
import { formatIntentDisplay } from "./intent-display.js";
import { diagnoseMergeTarget } from "./target-diagnostics.js";
export type RepositoryAuditArgs = {
    checkout: string;
    target_ref?: string;
    session_id?: string;
};
export type RepositoryHostedSnapshot = {
    state: "verified" | "partial" | "stale" | "offline" | "unavailable";
    repository?: {
        id: number;
        fullName: string;
    };
    observed_at?: string;
    branches?: readonly {
        ref: string;
        head: string;
    }[];
    pull_requests?: readonly {
        number: number;
        state: "open" | "closed";
        draft: boolean;
        source_repository_id: number | null;
        source_ref: string;
        source_head: string;
        target_ref: string;
        target_head: string;
        integrated_head?: string;
    }[];
};
type ObservedRepository = NonNullable<RepositoryHostedSnapshot["repository"]>;
type ObservedPull = NonNullable<RepositoryHostedSnapshot["pull_requests"]>[number];
export declare function sameHostedRepository(observed: ObservedRepository | undefined, signed: ObservedRepository): boolean;
export declare function draftPublicationReceipt(publication: SignedDraftPublication): {
    repository: import("./hosted-squash.js").HostedRepository;
    number: number;
    source_ref: string;
    target_ref: string;
    target_head: string;
    revision: number;
    observed_at: string;
};
export declare function hostedPullBlocker(state: RepositoryHostedSnapshot["state"], pull: {
    state: ObservedPull["state"];
    binding?: {
        source_changed: boolean;
        target_changed: boolean;
    } | null;
} | undefined): "Refresh the hosted observation and recheck the previously observed changed or closed pull request." | "Review the changed hosted binding or closed pull request before any authorized update." | undefined;
export type ContinuityEvidence = {
    intent_id: string;
    local_ref?: string;
    local_head?: string;
    last_verified_head?: string;
    last_published_head?: string;
    integrated_head?: string;
    acceptance_pending?: boolean;
    pending_retirements?: readonly string[];
};
export declare function continuityEvidenceDigest(evidence: ContinuityEvidence): string;
type Verdict = "safe_to_retire" | "preserve_work_first" | "recover_first" | "keep_active" | "unknown";
type EvidenceRecord = AuthorityInventoryEntry["value"];
type Target = {
    ref: string;
    oid: string;
    cache_only?: true;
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
    task_id?: string;
    status?: string;
    phase?: string;
    branch?: string;
    checkout?: string;
    local_head?: string;
    local_base_head?: string;
    last_verified_head?: string;
    intent_cancelled?: true;
    failure?: {
        scope: string;
        exit_code: number;
        command_sha256?: string;
    };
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
type Unassigned = {
    observation_id: string;
    owner: "unassigned";
    next_action: string;
};
type RetirementObligation = {
    id: string;
    kind: "merge" | "ordinary" | "external" | "compaction";
    state: "pending" | "blocked" | "complete" | "unknown";
    owner_id?: string;
    source_checkout?: string;
    source_ref?: string;
    source_head?: string;
    target_ref?: string;
    target_head?: string;
    integrated_head?: string;
    blocker?: string;
    next_action: string;
    evidence: Array<{
        bucket: string;
        id: string;
        revision?: number;
    }>;
};
export declare function projectHostedObservation(snapshot: RepositoryHostedSnapshot | undefined, operations: EvidenceRecord[], publications: readonly SignedDraftPublication[]): {
    state: "verified" | "unavailable" | "offline" | "stale" | "partial";
    source: "unavailable" | "host" | "provider_cache";
    repository: {
        id: number;
        fullName: string;
    } | undefined;
    observed_at: string | undefined;
    branches: {
        ref: string;
        head: string;
    }[] | undefined;
    pull_requests: {
        number: number;
        state: "open" | "closed";
        draft: boolean;
        observation_id: string | undefined;
        source_repository_id: number | null;
        source_ref: string;
        source_head: string;
        target_ref: string;
        target_head: string;
        integrated_head: string | undefined;
        binding: {
            kind: "signed_draft";
            intent_id: string;
            recorded_source_head: string;
            recorded_target_head: string;
            source_changed: boolean;
            target_changed: boolean;
            merge_id?: undefined;
        } | {
            kind: "signed_merge";
            merge_id: string;
            recorded_source_head: string;
            recorded_target_head: string;
            source_changed: boolean;
            target_changed: boolean;
            intent_id?: undefined;
        } | null;
        next_action: string;
    }[];
    unmatched_pull_requests: number[];
};
type ContinuityState = "active" | "awaiting_first_commit" | "awaiting_publication" | "draft" | "ready" | "blocked" | "integrated" | "integrated_with_open_requirements" | "retirement_pending" | "superseded" | "unknown";
declare function projectTaskContinuity(checkout: string, intents: IntentRow[], publications: readonly SignedDraftPublication[], attempts: readonly SignedDraftAttemptFinding[], publicationCoverage: boolean, hosted: ReturnType<typeof projectHostedObservation>, retirements: RetirementObligation[], operations: EvidenceRecord[]): Promise<{
    evidence_digest: string;
    task_id: string | undefined;
    state: ContinuityState;
    next_action: string;
    local_changes: boolean | undefined;
    live_branch_head: string | undefined;
    failure: {
        scope: string;
        exit_code: number;
        command_sha256?: string;
    } | undefined;
    live_pull_head: string | undefined;
    published_comparison: string;
    publication_state: string;
    pending_publication_attempts: string[];
    publication_receipt: {
        repository: import("./hosted-squash.js").HostedRepository;
        number: number;
        source_ref: string;
        target_ref: string;
        target_head: string;
        revision: number;
        observed_at: string;
    } | undefined;
    retirement_obligations: string[];
    intent_id: string;
    local_ref: string | undefined;
    local_head: string | undefined;
    last_verified_head: string | undefined;
    last_published_head: string | undefined;
    integrated_head: string | undefined;
    acceptance_pending: boolean;
    pending_retirements: string[];
}[]>;
/** Read a repository-scoped inventory. Operator permission is supplied by the
 * trusted transport, never by a session selector in caller arguments. */
export type AuditAccess = {
    operator: boolean;
    afterSnapshot?: () => Promise<void>;
    hostedSnapshot?: RepositoryHostedSnapshot;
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
        worktrees: Array<Work & Unassigned>;
        branches: Array<Ref & Unassigned & {
            work?: Work;
        }>;
        stashes: Array<{
            oid: string;
        } & Unassigned>;
        checkpoint_refs: Ref[];
        recorded_missing_checkouts: Array<{
            checkout: string;
            intent_id: string;
        }>;
    };
    merge_operations: never[];
    target_diagnostics: Awaited<ReturnType<typeof diagnoseMergeTarget>>[];
    cached_tracking_refs: Array<Target & {
        cache_only: true;
    }>;
    hosted: {
        state: "verified" | "unavailable" | "offline" | "stale" | "partial";
        source: "unavailable" | "host" | "provider_cache";
        repository: {
            id: number;
            fullName: string;
        } | undefined;
        observed_at: string | undefined;
        branches: {
            ref: string;
            head: string;
        }[] | undefined;
        pull_requests: {
            number: number;
            state: "open" | "closed";
            draft: boolean;
            observation_id: string | undefined;
            source_repository_id: number | null;
            source_ref: string;
            source_head: string;
            target_ref: string;
            target_head: string;
            integrated_head: string | undefined;
            binding: {
                kind: "signed_draft";
                intent_id: string;
                recorded_source_head: string;
                recorded_target_head: string;
                source_changed: boolean;
                target_changed: boolean;
                merge_id?: undefined;
            } | {
                kind: "signed_merge";
                merge_id: string;
                recorded_source_head: string;
                recorded_target_head: string;
                source_changed: boolean;
                target_changed: boolean;
                intent_id?: undefined;
            } | null;
            next_action: string;
        }[];
        unmatched_pull_requests: number[];
    };
    retirement_obligations: RetirementObligation[];
    publication_attempts: SignedDraftAttemptFinding[];
    task_continuity: Awaited<ReturnType<typeof projectTaskContinuity>>;
    reconciliation_counts: {
        signed_tasks: null;
        unassigned_local_scopes: null;
        signed_drafts: null;
        local_awaiting_publication: null;
        unresolved_tasks: null;
        unassigned_pull_requests: null;
    };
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
        total: null;
        counts: null;
    } | {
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
        task_id?: string;
        status?: string;
        phase?: string;
        branch?: string;
        checkout?: string;
        local_head?: string;
        local_base_head?: string;
        last_verified_head?: string;
        intent_cancelled?: true;
        failure?: {
            scope: string;
            exit_code: number;
            command_sha256?: string;
        };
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
        task_id?: string;
        status?: string;
        phase?: string;
        branch?: string;
        checkout?: string;
        local_head?: string;
        local_base_head?: string;
        last_verified_head?: string;
        intent_cancelled?: true;
        failure?: {
            scope: string;
            exit_code: number;
            command_sha256?: string;
        };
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
        task_id?: string;
        status?: string;
        phase?: string;
        branch?: string;
        checkout?: string;
        local_head?: string;
        local_base_head?: string;
        last_verified_head?: string;
        intent_cancelled?: true;
        failure?: {
            scope: string;
            exit_code: number;
            command_sha256?: string;
        };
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
        worktrees: {
            observation_id: string;
            owner: "unassigned";
            next_action: string;
            checkout: string;
            head?: string;
            ref?: string;
            detached: boolean;
            locked: boolean;
            prunable: boolean;
            git_dir?: string;
            inspection: "verified" | "unavailable" | "changed";
            staged: string[];
            unstaged: string[];
            untracked: string[];
            ignored: string[];
            operations: string[];
            uninspected_paths?: string[];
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
        }[];
        branches: {
            work: Work;
            observation_id: string;
            owner: "unassigned";
            next_action: string;
            ref: string;
            oid: string;
            upstream: string | undefined;
        }[];
        stashes: {
            observation_id: string;
            owner: "unassigned";
            next_action: string;
            oid: string;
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
            git_operation_coverage: "observed" | "inaccessible";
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
    cached_tracking_refs: {
        ref: string;
        oid: string;
        cache_only: true;
    }[];
    hosted: {
        state: "verified" | "unavailable" | "offline" | "stale" | "partial";
        source: "unavailable" | "host" | "provider_cache";
        repository: {
            id: number;
            fullName: string;
        } | undefined;
        observed_at: string | undefined;
        branches: {
            ref: string;
            head: string;
        }[] | undefined;
        pull_requests: {
            number: number;
            state: "open" | "closed";
            draft: boolean;
            observation_id: string | undefined;
            source_repository_id: number | null;
            source_ref: string;
            source_head: string;
            target_ref: string;
            target_head: string;
            integrated_head: string | undefined;
            binding: {
                kind: "signed_draft";
                intent_id: string;
                recorded_source_head: string;
                recorded_target_head: string;
                source_changed: boolean;
                target_changed: boolean;
                merge_id?: undefined;
            } | {
                kind: "signed_merge";
                merge_id: string;
                recorded_source_head: string;
                recorded_target_head: string;
                source_changed: boolean;
                target_changed: boolean;
                intent_id?: undefined;
            } | null;
            next_action: string;
        }[];
        unmatched_pull_requests: number[];
    };
    retirement_obligations: RetirementObligation[];
    task_continuity: {
        evidence_digest: string;
        task_id: string | undefined;
        state: ContinuityState;
        next_action: string;
        local_changes: boolean | undefined;
        live_branch_head: string | undefined;
        failure: {
            scope: string;
            exit_code: number;
            command_sha256?: string;
        } | undefined;
        live_pull_head: string | undefined;
        published_comparison: string;
        publication_state: string;
        pending_publication_attempts: string[];
        publication_receipt: {
            repository: import("./hosted-squash.js").HostedRepository;
            number: number;
            source_ref: string;
            target_ref: string;
            target_head: string;
            revision: number;
            observed_at: string;
        } | undefined;
        retirement_obligations: string[];
        intent_id: string;
        local_ref: string | undefined;
        local_head: string | undefined;
        last_verified_head: string | undefined;
        last_published_head: string | undefined;
        integrated_head: string | undefined;
        acceptance_pending: boolean;
        pending_retirements: string[];
    }[];
    reconciliation_counts: {
        signed_tasks: number | null;
        unassigned_local_scopes: number;
        signed_drafts: number | null;
        local_awaiting_publication: number | null;
        unresolved_tasks: number | null;
        unassigned_pull_requests: number | null;
    };
    publication_attempts: SignedDraftAttemptFinding[];
}>;
export {};
