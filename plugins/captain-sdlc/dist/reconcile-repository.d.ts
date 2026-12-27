import { auditRepository } from "./repository-audit.js";
type AuditArgs = Parameters<typeof auditRepository>[1];
export declare function reconcileRepository(dataRoot: string, args: AuditArgs, access: {
    operator: boolean;
    hosted?: boolean;
    recoveryRoots?: string[];
}): Promise<{
    reconciliation: null;
    read_only: true;
    coverage: "unavailable" | "restricted";
    coverage_gaps: {
        code: string;
        reason: string;
        next_action: string;
    }[];
    repository: {
        checkout: string;
        common_git_dir: string;
    } | null;
    target: null;
    snapshot_at: string;
    inventory_coverage: {
        readonly git: "unavailable";
        readonly pending_tasks: "unavailable";
        readonly hosted: "unavailable";
    };
    summary: {
        total: null;
        counts: null;
    };
    safe_to_retire: null;
    at_risk: null;
    shared_blockers: null;
    intents: null;
    resources: null;
    local_git: null;
    unmatched_git: null;
    merge_operations: null;
    target_diagnostics: null;
    cached_tracking_refs: null;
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
        }[] | null;
        unmatched_pull_requests: number[] | null;
    };
    retirement_obligations: null;
    publication_attempts: null;
    task_continuity: null;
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
    recovery_inventory?: {
        read_only: true;
        observed_at: string;
        roots: {
            path: string;
            state: "observed" | "inaccessible" | "partial";
            available_bytes?: number;
        }[];
        items: {
            kind: "git" | "archive" | "archive_file";
            path: string;
            state: "verified" | "missing" | "inaccessible" | "changed" | "ownership-unverified" | "outside-limit";
            evidence_id: string;
            head?: string;
            branch?: string;
            common_git_dir?: string;
            bytes?: number;
            expected_sha256?: string;
            next_action: string;
        }[];
    } | undefined;
    reconciliation: {
        legacy_branch_count: number | null;
        tasks: (import("./repository-audit.js").ContinuityEvidence & {
            task_id?: string;
            ref?: string;
            head?: string;
            evidence_digest?: string;
            state: "blocked" | "integrated" | "ready" | "unknown" | "paused" | "draft" | "active" | "integrated_with_open_requirements" | "retirement_pending" | "awaiting_begin" | "locally_verified";
            next_action: string;
            pending_publication_attempts?: string[];
            local_checkpoint?: ReturnType<typeof import("./lifecycle.js").checkpointStatus>;
            publication_receipt?: ReturnType<typeof import("./repository-audit.js").draftPublicationReceipt>;
            live_pull_head?: string;
            live_branch_head?: string;
        })[] | null;
        task_count: number | null;
        observed_at: string;
        coverage: "verified" | "incomplete";
        observations: string[];
        legacy_branches: {
            ref: string;
            head: string;
            state: "unassigned";
            next_action: string;
        }[];
        last_verified_snapshot?: {
            observed_at: string;
            tasks: (import("./repository-audit.js").ContinuityEvidence & {
                task_id?: string;
                ref?: string;
                head?: string;
                evidence_digest?: string;
                state: "blocked" | "integrated" | "ready" | "unknown" | "paused" | "draft" | "active" | "integrated_with_open_requirements" | "retirement_pending" | "awaiting_begin" | "locally_verified";
                next_action: string;
                pending_publication_attempts?: string[];
                local_checkpoint?: ReturnType<typeof import("./lifecycle.js").checkpointStatus>;
                publication_receipt?: ReturnType<typeof import("./repository-audit.js").draftPublicationReceipt>;
                live_pull_head?: string;
                live_branch_head?: string;
            })[];
            legacy_branches: {
                ref: string;
                head: string;
                state: "unassigned";
                next_action: string;
            }[];
        };
    } | null;
    read_only: true;
    coverage: "verified" | "incomplete";
    coverage_gaps: {
        code: string;
        reason: string;
        next_action: string;
    }[];
    repository: {
        checkout: string;
        common_git_dir: string;
    };
    target: {
        ref: string;
        oid: string;
        cache_only?: true;
    } | null;
    snapshot_at: string;
    inventory_coverage: {
        readonly git: "complete" | "partial";
        readonly pending_tasks: "unavailable" | "complete" | "partial";
        readonly hosted: "unavailable" | "complete" | "partial";
    };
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
    local_git: {
        branches: {
            ref: string;
            oid: string;
            upstream: string | undefined;
        }[];
        worktrees: {
            checkout: string;
            head: string | undefined;
            ref: string | undefined;
            detached: boolean;
            locked: boolean;
            prunable: boolean;
            inspection: "verified" | "unavailable" | "changed";
        }[];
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
        target: {
            ref: string;
            oid: string;
            cache_only?: true;
        } | null;
        recorded_target_ref?: string;
        recorded_target_oid?: string;
        holdings: {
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
        }[];
        work?: {
            checkout: string;
            head?: string;
            ref?: string;
            detached: boolean;
            locked: boolean;
            prunable: boolean;
        } & {
            git_dir?: string;
            inspection: "verified" | "unavailable" | "changed";
            staged: string[];
            unstaged: string[];
            untracked: string[];
            ignored: string[];
            operations: string[];
            uninspected_paths?: string[];
        } & {
            target: {
                ref: string;
                oid: string;
                cache_only?: true;
            } | null;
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
        retained_stashes: Array<{
            oid: string;
            finalization_id: string;
        }>;
        verdict: "unknown" | "safe_to_retire" | "preserve_work_first" | "recover_first" | "keep_active";
        blockers: {
            code: string;
            reason: string;
            next_action: string;
        }[];
        next_action: string;
        evidence: Array<{
            bucket: string;
            id: string;
            revision?: number;
        }>;
    })[] | null;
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
        target: {
            ref: string;
            oid: string;
            cache_only?: true;
        } | null;
        recorded_target_ref?: string;
        recorded_target_oid?: string;
        holdings: {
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
        }[];
        work?: {
            checkout: string;
            head?: string;
            ref?: string;
            detached: boolean;
            locked: boolean;
            prunable: boolean;
        } & {
            git_dir?: string;
            inspection: "verified" | "unavailable" | "changed";
            staged: string[];
            unstaged: string[];
            untracked: string[];
            ignored: string[];
            operations: string[];
            uninspected_paths?: string[];
        } & {
            target: {
                ref: string;
                oid: string;
                cache_only?: true;
            } | null;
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
        retained_stashes: Array<{
            oid: string;
            finalization_id: string;
        }>;
        verdict: "unknown" | "safe_to_retire" | "preserve_work_first" | "recover_first" | "keep_active";
        blockers: {
            code: string;
            reason: string;
            next_action: string;
        }[];
        next_action: string;
        evidence: Array<{
            bucket: string;
            id: string;
            revision?: number;
        }>;
    })[] | null;
    shared_blockers: {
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
    }[] | null;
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
        target: {
            ref: string;
            oid: string;
            cache_only?: true;
        } | null;
        recorded_target_ref?: string;
        recorded_target_oid?: string;
        holdings: {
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
        }[];
        work?: {
            checkout: string;
            head?: string;
            ref?: string;
            detached: boolean;
            locked: boolean;
            prunable: boolean;
        } & {
            git_dir?: string;
            inspection: "verified" | "unavailable" | "changed";
            staged: string[];
            unstaged: string[];
            untracked: string[];
            ignored: string[];
            operations: string[];
            uninspected_paths?: string[];
        } & {
            target: {
                ref: string;
                oid: string;
                cache_only?: true;
            } | null;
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
        retained_stashes: Array<{
            oid: string;
            finalization_id: string;
        }>;
        verdict: "unknown" | "safe_to_retire" | "preserve_work_first" | "recover_first" | "keep_active";
        blockers: {
            code: string;
            reason: string;
            next_action: string;
        }[];
        next_action: string;
        evidence: Array<{
            bucket: string;
            id: string;
            revision?: number;
        }>;
    })[] | null;
    resources: {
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
    }[] | null;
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
            target: {
                ref: string;
                oid: string;
                cache_only?: true;
            } | null;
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
            work: {
                checkout: string;
                head?: string;
                ref?: string;
                detached: boolean;
                locked: boolean;
                prunable: boolean;
            } & {
                git_dir?: string;
                inspection: "verified" | "unavailable" | "changed";
                staged: string[];
                unstaged: string[];
                untracked: string[];
                ignored: string[];
                operations: string[];
                uninspected_paths?: string[];
            } & {
                target: {
                    ref: string;
                    oid: string;
                    cache_only?: true;
                } | null;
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
    }[] | null;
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
        unmatched_pull_requests: number[] | null;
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
        }[] | null;
    };
    retirement_obligations: {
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
    }[] | null;
    task_continuity: {
        evidence_digest: string;
        task_id: string | undefined;
        state: "blocked" | "integrated" | "ready" | "unknown" | "draft" | "active" | "superseded" | "awaiting_first_commit" | "awaiting_publication" | "integrated_with_open_requirements" | "retirement_pending";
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
    }[] | null;
    reconciliation_counts: {
        signed_tasks: number | null;
        unassigned_local_scopes: number | null;
        signed_drafts: number | null;
        local_awaiting_publication: number | null;
        unresolved_tasks: number | null;
        unassigned_pull_requests: number | null;
    };
    publication_attempts: import("./draft-publication.js").SignedDraftAttemptFinding[] | null;
}>;
export declare function observeStartupContinuity(dataRoot: string, checkout: string): Promise<{
    hosted: {
        observed_pull_requests?: number | undefined;
        observed_at?: string | undefined;
        state: "verified" | "unavailable" | "offline" | "stale" | "partial";
    };
    observed_at: string;
    coverage: "verified" | "incomplete";
    observations: string[];
    task_count: number;
    legacy_branch_count: number;
    tasks: (import("./repository-audit.js").ContinuityEvidence & {
        task_id?: string;
        ref?: string;
        head?: string;
        evidence_digest?: string;
        state: "blocked" | "integrated" | "ready" | "unknown" | "paused" | "draft" | "active" | "integrated_with_open_requirements" | "retirement_pending" | "awaiting_begin" | "locally_verified";
        next_action: string;
        pending_publication_attempts?: string[];
        local_checkpoint?: ReturnType<typeof import("./lifecycle.js").checkpointStatus>;
        publication_receipt?: ReturnType<typeof import("./repository-audit.js").draftPublicationReceipt>;
        live_pull_head?: string;
        live_branch_head?: string;
    })[];
    legacy_branches: {
        ref: string;
        head: string;
        state: "unassigned";
        next_action: string;
    }[];
    last_verified_snapshot?: {
        observed_at: string;
        tasks: (import("./repository-audit.js").ContinuityEvidence & {
            task_id?: string;
            ref?: string;
            head?: string;
            evidence_digest?: string;
            state: "blocked" | "integrated" | "ready" | "unknown" | "paused" | "draft" | "active" | "integrated_with_open_requirements" | "retirement_pending" | "awaiting_begin" | "locally_verified";
            next_action: string;
            pending_publication_attempts?: string[];
            local_checkpoint?: ReturnType<typeof import("./lifecycle.js").checkpointStatus>;
            publication_receipt?: ReturnType<typeof import("./repository-audit.js").draftPublicationReceipt>;
            live_pull_head?: string;
            live_branch_head?: string;
        })[];
        legacy_branches: {
            ref: string;
            head: string;
            state: "unassigned";
            next_action: string;
        }[];
    };
}>;
export {};
