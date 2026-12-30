import { type HostedBase } from "./workspace.js";
import { captainCancelFailedBegin } from "./failed-begin-cancellation.js";
import { z } from "zod";
import { LifecycleStore, checkpointStatus, type ExternalTaskReference, type HitlCheck, type PlanReference, type Run } from "./lifecycle.js";
import { git } from "./workspace.js";
import { abortMerge, applyPreparedCommit, assertWorktreeBinding, commitAtomic, commitEvidence, ensureWorktree, loadPolicy, prepareMerge, preparedMergeState, reconcilePreparedCommit, reconcilePreparedMerge, repositoryIdentity } from "./workspace.js";
import type { IssueIdentity } from "./task-association.js";
export declare const taskIdSchema: z.ZodString;
export type CaptainBeginStage = "reservation" | "lease-acquired" | "worktree-created" | "run" | "permit" | "active";
export type ClientOwnerArgs = {
    client_pid?: number;
    close_token_hash?: string;
};
export type CaptainBeginArgs = ClientOwnerArgs & {
    intent_id: string;
    objective: string;
    project_root: string;
    task_id?: string;
    plan_paths?: string[];
    hitl_checks?: HitlCheck[];
};
export type CaptainIssueIntentArgs = {
    session_id: string;
    turn_id: string;
    project_root: string;
    prompt: string;
    task_id?: string;
    task_title?: string;
    milestone?: string;
    resume_of?: string;
    target_branch?: string;
    hosted_base?: HostedBase;
    action?: "start" | "resume";
    request_kind?: "instruction" | "goal";
    source_request_id?: string;
    plan_reference?: PlanReference;
    external_task_ref?: ExternalTaskReference;
};
declare const nativeTaskReaders: {
    readIssue(repository: import("./hosted-squash.js").HostedRepository, number: number): Promise<import("./github-host-transport.js").GitHubIssueObservation>;
    readProject: ReturnType<typeof import("./github-native-project.js").createGitHubNativeProjectReader>;
    readPolicyBlob(repository: import("./hosted-squash.js").HostedRepository, commit: string): Promise<{
        repository: import("./hosted-squash.js").HostedRepository;
        visibility: import("./github-host-transport.js").GitHubTaskVisibility;
        blob: string;
    }>;
};
declare const defaultNativeIssueReader: (repository: import("./hosted-squash.js").HostedRepository, number: number) => Promise<import("./github-host-transport.js").GitHubIssueObservation>;
type NativeIssueReader = typeof defaultNativeIssueReader;
type NativeProjectReader = typeof nativeTaskReaders.readProject;
export type CaptainBeginDependencies = {
    repositoryIdentity: typeof repositoryIdentity;
    loadPolicy: typeof loadPolicy;
    ensureWorktree: typeof ensureWorktree;
    storageDataRoot?: string;
    afterStage?: (stage: CaptainBeginStage) => Promise<void>;
    readNativeIssue?: NativeIssueReader;
    readNativeProject?: NativeProjectReader;
};
export declare function captainBegin(store: LifecycleStore, { intent_id, objective, project_root, task_id, plan_paths, hitl_checks, client_pid, close_token_hash }: CaptainBeginArgs, dependencies?: CaptainBeginDependencies): Promise<{
    external_retirement_recovery?: {
        operation_id: string;
        state: "complete" | "blocked";
        reason?: string;
        next_action?: string;
        evidence_root?: string;
    }[] | {
        state: string;
        reason: string;
    }[] | undefined;
    compaction_recovery?: {
        operations: {
            intentId: string;
            report: import("./lifecycle-storage.js").RetainedStorageReport;
        }[];
    } | {
        error: string;
    } | undefined;
    native_evidence?: {
        retained_bytes: number;
        operations: ({
            stage_id: string;
            state: string;
            reason: string;
        } | {
            stage_id: string;
            state: string;
            reason?: undefined;
        } | {
            manifest_reference?: {
                path: string;
                sha256: string;
                byteLength: number;
                repository: import("./hosted-squash.js").HostedRepository;
                commit: string;
            } | undefined;
            ref?: string | undefined;
            state: "local-only" | "pending" | "blocked";
            retainOriginal: true;
            reason?: string;
            previousReceipt?: string;
            reference?: never;
            stage_id: string;
        } | {
            manifest_reference?: {
                path: string;
                sha256: string;
                byteLength: number;
                repository: import("./hosted-squash.js").HostedRepository;
                commit: string;
            } | undefined;
            ref?: string | undefined;
            state: "verified";
            reference: import("./task-evidence.js").TaskEvidenceCustodyReference;
            receipt: string;
            reason?: never;
            retainOriginal?: never;
            previousReceipt?: never;
            stage_id: string;
        })[];
    } | {
        state: "blocked";
        reason: string;
    } | {
        state: "reconciling";
    } | undefined;
    retirement_recovery?: {
        operations: import("./merge-workflow.js").RetirementRecovery[];
    } | {
        error: string;
    } | undefined;
    native_issue?: import("./issue-publication.js").IssuePublicationResult | {
        state: "local_only" | "unavailable";
    } | {
        state: "blocked";
        reason: string;
    } | {
        readonly state: "unavailable";
    } | {
        state: "unassociated";
    } | {
        issue: IssueIdentity;
        issue_identity_source: "signed_publication_receipt";
        state: "local-only" | "blocked" | "open" | "offline" | "pending" | "closed" | "denied" | "awaiting-verification";
        operationId?: string;
        reason?: string;
    } | {
        issue: IssueIdentity;
        issue_identity_source: "signed_publication_receipt";
        state: "unavailable";
    } | {
        lineage?: {
            split_from_task_id?: string | undefined;
            parent_task_id?: string | undefined;
            selected_key: {
                key: string;
                state: "retired" | "current";
            };
            plan: {
                path: string;
                sha256: string;
                commit: string;
            };
        } | undefined;
        progress?: import("./issue-progress.js").IssueProgressResult[] | {
            state: "blocked";
            reason: string;
        }[] | undefined;
        membership?: import("./project-membership.js").ProjectMembershipResult | undefined;
        project?: import("./github-native-project.js").GitHubNativeProjectObservation | {
            readonly state: "pending";
            readonly reason: "provider-unavailable";
        } | undefined;
        state: "observed";
        repository: import("./hosted-squash.js").HostedRepository;
        visibility: import("./github-host-transport.js").GitHubTaskVisibility;
        number: number;
        nodeId: string;
        issueState: "open" | "closed";
        milestoneNumber: number | null;
    } | undefined;
    reconciliation?: {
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
            local_checkpoint?: ReturnType<typeof checkpointStatus>;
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
                local_checkpoint?: ReturnType<typeof checkpointStatus>;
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
    } | undefined;
    storage_compaction?: import("./lifecycle-storage.js").RetainedStorageReport;
    user_request?: import("./user-request.js").UserRequestStatus;
    checkpoint?: import("./lifecycle.js").CheckpointStatus;
    schemaVersion: 1 | 2;
    revision: number;
    previousRevisionSha256?: string;
    runId: string;
    operationToken: string;
    intentId: string;
    sessionId: string;
    turnId: string;
    activationToken?: string;
    taskId?: string;
    objective: string;
    projectRoot: string;
    worktreePath: string;
    baseHead: string;
    branch: string;
    targetBranch?: string;
    commonGitDir: string;
    gitDir: string;
    leaseId?: string;
    leaseToken?: string;
    sessionLeaseId?: string;
    sessionLeaseToken?: string;
    profile: import("./lifecycle.js").Profile;
    visualRequired: boolean;
    startedAt: string;
    phase: "tdd_red" | "implement" | "prove" | "hitl" | "complete";
    status: "running" | "paused" | "green" | "red";
    policy: import("./lifecycle.js").ProjectPolicy;
    documentationScope?: import("./documentation-scope.js").DocumentationScope;
    taskTicket?: import("./lifecycle.js").TaskTicket;
    preparedMerges?: import("./workspace.js").PreparedMerge[];
    mutationOperation?: import("./lifecycle.js").WorktreeMutationOperation;
    commitOperation?: import("./lifecycle.js").CommitOperation;
    preparedCommit?: import("./lifecycle.js").PreparedCommit;
    terminalCommit?: import("./lifecycle.js").TerminalCommit;
    committedState?: import("./lifecycle.js").SourceState;
    accountedCommit?: import("./lifecycle.js").AccountedCommit;
    continuityState?: import("./lifecycle.js").SourceState;
    evidence: Array<Record<string, unknown>>;
}>;
export { captainCancelFailedBegin };
export declare function captainPrepareDependencies(store: LifecycleStore, args: {
    intent_id: string;
    session_id: string;
    package_root: string;
}): Promise<import("./dependency-preparation.js").DependencyReceipt>;
export declare function captainDoctor(store: Pick<LifecycleStore, "doctor"> & Partial<Pick<LifecycleStore, "intentRecord">>, offset?: number): Promise<{
    pausedHandoffs: {
        worktreeState?: {
            head: string;
            tree: string;
        } | undefined;
        evidenceCount: number;
        user_request_status?: ("expressed" | "unclear" | "revoked") | "stale" | "missing" | undefined;
        intent: {
            intent_id: string;
            short_id: string;
            project: string;
            title: string;
            milestone: string | undefined;
            label: string;
        };
        handoffId: string;
        checkpoint?: import("./lifecycle.js").CheckpointStatus;
        schemaVersion: 1;
        intentId: string;
        runId: string;
        revision: number;
        sessionId: string;
        turnId: string;
        projectRoot: string;
        worktreePath: string;
        branch: string;
        taskId?: string;
        objective: string;
        phase: Run["phase"];
        status: Run["status"];
        planPath?: string;
        phaseLabel?: string;
        completedSteps: string[];
        summary: string;
        nextSteps: string[];
        blockers: string[];
        context?: string;
        resumeDirective: string;
        redirectPrompt?: string;
    }[];
    next_handoff_offset?: number | undefined;
    activeRuns: {
        taskId?: string | undefined;
        intentId: string;
        sessionId: string;
        turnId: string;
        status: "paused" | "running" | "green" | "red";
        phase: "complete" | "tdd_red" | "implement" | "prove" | "hitl";
        worktreePath: string;
        branch: string;
        projectRoot: string;
    }[];
    coverage_gaps?: {
        intent_id: string;
        code: string;
        next_action: string;
    }[] | undefined;
}>;
export declare function captainIssueIntent(store: LifecycleStore, { session_id, turn_id, project_root, prompt, task_id, task_title, milestone, resume_of, target_branch, hosted_base, action, request_kind, source_request_id, plan_reference, external_task_ref }: CaptainIssueIntentArgs, authorityRoot?: string): Promise<{
    intent_id: string;
    intent: {
        intent_id: string;
        short_id: string;
        project: string;
        title: string;
        milestone: string | undefined;
        label: string;
    };
    existing_owner: boolean;
    next_action: string;
} | {
    resume_instruction: string;
    plan_paths?: string[] | undefined;
    intent_id: string;
    intent: {
        intent_id: string;
        short_id: string;
        project: string;
        title: string;
        milestone: string | undefined;
        label: string;
    };
    user_request: import("./user-request.js").UserRequestStatus;
    existing_owner?: undefined;
    next_action?: undefined;
} | {
    begin_instruction: string;
    plan_paths?: string[] | undefined;
    intent_id: string;
    intent: {
        intent_id: string;
        short_id: string;
        project: string;
        title: string;
        milestone: string | undefined;
        label: string;
    };
    user_request: import("./user-request.js").UserRequestStatus;
    existing_owner?: undefined;
    next_action?: undefined;
}>;
export type CaptainCommitArgs = {
    intent_id: string;
    paths: string[];
    subject: string;
    task_outcome?: "Implements" | "Completes" | "Needs-QA";
    final: boolean;
    breaking_description?: string;
};
export type CaptainResumeDependencies = {
    assertWorktreeBinding: typeof assertWorktreeBinding;
    git: typeof git;
    commitEvidence: typeof commitEvidence;
    continuityDataRoot?: string;
    readNativeIssue?: NativeIssueReader;
    readNativeProject?: NativeProjectReader;
};
export declare function captainResume(store: LifecycleStore, resumeIntentId: string, dependencies?: CaptainResumeDependencies, client?: ClientOwnerArgs): Promise<{
    storage_compaction?: import("./lifecycle-storage.js").RetainedStorageReport;
    native_evidence?: {
        retained_bytes: number;
        operations: ({
            stage_id: string;
            state: string;
            reason: string;
        } | {
            stage_id: string;
            state: string;
            reason?: undefined;
        } | {
            manifest_reference?: {
                path: string;
                sha256: string;
                byteLength: number;
                repository: import("./hosted-squash.js").HostedRepository;
                commit: string;
            } | undefined;
            ref?: string | undefined;
            state: "local-only" | "pending" | "blocked";
            retainOriginal: true;
            reason?: string;
            previousReceipt?: string;
            reference?: never;
            stage_id: string;
        } | {
            manifest_reference?: {
                path: string;
                sha256: string;
                byteLength: number;
                repository: import("./hosted-squash.js").HostedRepository;
                commit: string;
            } | undefined;
            ref?: string | undefined;
            state: "verified";
            reference: import("./task-evidence.js").TaskEvidenceCustodyReference;
            receipt: string;
            reason?: never;
            retainOriginal?: never;
            previousReceipt?: never;
            stage_id: string;
        })[];
    } | {
        state: "blocked";
        reason: string;
    } | {
        state: "reconciling";
    } | undefined;
    native_issue?: import("./issue-publication.js").IssuePublicationResult | {
        state: "local_only" | "unavailable";
    } | {
        state: "blocked";
        reason: string;
    } | {
        readonly state: "unavailable";
    } | {
        state: "unassociated";
    } | {
        issue: IssueIdentity;
        issue_identity_source: "signed_publication_receipt";
        state: "local-only" | "blocked" | "open" | "offline" | "pending" | "closed" | "denied" | "awaiting-verification";
        operationId?: string;
        reason?: string;
    } | {
        issue: IssueIdentity;
        issue_identity_source: "signed_publication_receipt";
        state: "unavailable";
    } | {
        lineage?: {
            split_from_task_id?: string | undefined;
            parent_task_id?: string | undefined;
            selected_key: {
                key: string;
                state: "retired" | "current";
            };
            plan: {
                path: string;
                sha256: string;
                commit: string;
            };
        } | undefined;
        progress?: import("./issue-progress.js").IssueProgressResult[] | {
            state: "blocked";
            reason: string;
        }[] | undefined;
        membership?: import("./project-membership.js").ProjectMembershipResult | undefined;
        project?: import("./github-native-project.js").GitHubNativeProjectObservation | {
            readonly state: "pending";
            readonly reason: "provider-unavailable";
        } | undefined;
        state: "observed";
        repository: import("./hosted-squash.js").HostedRepository;
        visibility: import("./github-host-transport.js").GitHubTaskVisibility;
        number: number;
        nodeId: string;
        issueState: "open" | "closed";
        milestoneNumber: number | null;
    } | undefined;
    reconciliation?: {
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
            local_checkpoint?: ReturnType<typeof checkpointStatus>;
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
                local_checkpoint?: ReturnType<typeof checkpointStatus>;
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
    } | undefined;
    checkpoint?: import("./lifecycle.js").CheckpointStatus;
    user_request?: import("./user-request.js").UserRequestStatus;
    schemaVersion: 1 | 2;
    revision: number;
    previousRevisionSha256?: string;
    runId: string;
    operationToken: string;
    intentId: string;
    sessionId: string;
    turnId: string;
    activationToken?: string;
    taskId?: string;
    objective: string;
    projectRoot: string;
    worktreePath: string;
    baseHead: string;
    branch: string;
    targetBranch?: string;
    commonGitDir: string;
    gitDir: string;
    leaseId?: string;
    leaseToken?: string;
    sessionLeaseId?: string;
    sessionLeaseToken?: string;
    profile: import("./lifecycle.js").Profile;
    visualRequired: boolean;
    startedAt: string;
    phase: "tdd_red" | "implement" | "prove" | "hitl" | "complete";
    status: "running" | "paused" | "green" | "red";
    policy: import("./lifecycle.js").ProjectPolicy;
    documentationScope?: import("./documentation-scope.js").DocumentationScope;
    taskTicket?: import("./lifecycle.js").TaskTicket;
    preparedMerges?: import("./workspace.js").PreparedMerge[];
    mutationOperation?: import("./lifecycle.js").WorktreeMutationOperation;
    commitOperation?: import("./lifecycle.js").CommitOperation;
    preparedCommit?: import("./lifecycle.js").PreparedCommit;
    terminalCommit?: import("./lifecycle.js").TerminalCommit;
    committedState?: import("./lifecycle.js").SourceState;
    accountedCommit?: import("./lifecycle.js").AccountedCommit;
    continuityState?: import("./lifecycle.js").SourceState;
    evidence: Array<Record<string, unknown>>;
}>;
export type CaptainCommitDependencies = {
    applyPreparedCommit: typeof applyPreparedCommit;
    assertWorktreeBinding: typeof assertWorktreeBinding;
    commitAtomic: typeof commitAtomic;
    commitEvidence: typeof commitEvidence;
    reconcilePreparedCommit: typeof reconcilePreparedCommit;
};
export declare function captainCommit(store: LifecycleStore, { intent_id, paths, subject, task_outcome, final, breaking_description }: CaptainCommitArgs, dependencies?: CaptainCommitDependencies): Promise<Run>;
export type CaptainMergeDependencies = {
    prepareMerge: typeof prepareMerge;
    abortMerge: typeof abortMerge;
    preparedMergeState: typeof preparedMergeState;
    assertWorktreeBinding: typeof assertWorktreeBinding;
    reconcilePreparedMerge: typeof reconcilePreparedMerge;
};
export declare function captainReconcileAuthorizedCommit(store: LifecycleStore, { intent_id, paths, subject, task_outcome, final, breaking_description }: CaptainCommitArgs, dependencies?: Pick<CaptainCommitDependencies, "assertWorktreeBinding" | "commitEvidence"> & {
    git?: typeof git;
}): Promise<Run>;
export declare function captainPrepareMerge(store: LifecycleStore, { intent_id, commit_oid, strategy }: {
    intent_id: string;
    commit_oid: string;
    strategy: "ort" | "ours";
}, dependencies?: CaptainMergeDependencies): Promise<{
    commitOid: string;
    preMergeHead: string;
    strategy: "ort" | "ours";
    status: "conflicts";
    conflicts: string[];
} | {
    commitOid: string;
    preMergeHead: string;
    strategy: "ort" | "ours";
    status: "ready";
    conflicts: string[];
}>;
export declare function captainAbortMerge(store: LifecycleStore, { intent_id }: {
    intent_id: string;
}, dependencies?: CaptainMergeDependencies): Promise<Run>;
export declare function captainProve(root: string, lifecycle: LifecycleStore, intentId: string, refresh?: (dataRoot: string, store: LifecycleStore, run: Run, checkpoint?: import("./draft-publication.js").DraftCheckpoint) => Promise<import("./draft-publication.js").DraftPublicationResult | {
    state: string;
    reason: string;
} | undefined>): Promise<{
    draft_publication?: import("./draft-publication.js").DraftPublicationResult | {
        state: string;
        reason: string;
    } | undefined;
    storage_compaction?: import("./lifecycle-storage.js").RetainedStorageReport;
    user_request?: import("./user-request.js").UserRequestStatus;
    checkpoint?: import("./lifecycle.js").CheckpointStatus;
    schemaVersion: 1 | 2;
    revision: number;
    previousRevisionSha256?: string;
    runId: string;
    operationToken: string;
    intentId: string;
    sessionId: string;
    turnId: string;
    activationToken?: string;
    taskId?: string;
    objective: string;
    projectRoot: string;
    worktreePath: string;
    baseHead: string;
    branch: string;
    targetBranch?: string;
    commonGitDir: string;
    gitDir: string;
    leaseId?: string;
    leaseToken?: string;
    sessionLeaseId?: string;
    sessionLeaseToken?: string;
    profile: import("./lifecycle.js").Profile;
    visualRequired: boolean;
    startedAt: string;
    phase: "tdd_red" | "implement" | "prove" | "hitl" | "complete";
    status: "running" | "paused" | "green" | "red";
    policy: import("./lifecycle.js").ProjectPolicy;
    documentationScope?: import("./documentation-scope.js").DocumentationScope;
    taskTicket?: import("./lifecycle.js").TaskTicket;
    preparedMerges?: import("./workspace.js").PreparedMerge[];
    mutationOperation?: import("./lifecycle.js").WorktreeMutationOperation;
    commitOperation?: import("./lifecycle.js").CommitOperation;
    preparedCommit?: import("./lifecycle.js").PreparedCommit;
    terminalCommit?: import("./lifecycle.js").TerminalCommit;
    committedState?: import("./lifecycle.js").SourceState;
    accountedCommit?: import("./lifecycle.js").AccountedCommit;
    continuityState?: import("./lifecycle.js").SourceState;
    evidence: Array<Record<string, unknown>>;
}>;
export declare function startCaptainMcp(): Promise<void>;
