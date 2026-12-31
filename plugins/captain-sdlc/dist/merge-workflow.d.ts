import { type WorkerKey, type WorkerPlan, type WorkerProvider } from "./worker-integration.js";
import { type FinalizationArgs, type FinalizationReceipt } from "./bookkeeping-finalization.js";
import { type GateRunner, type ProjectPolicy, type Run } from "./lifecycle.js";
import { assertWorktreeBinding, sourceState, type PreparedCommitCore, type PreparedMerge } from "./workspace.js";
import { type EvidenceFile, type WorktreeCleanupResult } from "./worktree-cleanup.js";
import { type TemporaryMergeStash } from "./merge-strays.js";
import { type GitHubHostTransport, type GitHubRequiredCheck, type VerifiedGitHubCheck } from "./github-host-transport.js";
import { type HostedMergeAttempt, type HostedMergeReceipt, type HostedRepository, type HostedSquashProof, type HostedSquashRequest } from "./hosted-squash.js";
import { type TopicRefRetirementResult } from "./topic-ref-retirement.js";
import { type ReferenceArchiveRequest, type ReferenceArchiveResult } from "./reference-archive.js";
import { type PrepSupersessionArgs, type SupersedingIntegration } from "./merge-prep-supersession.js";
import { type TaskEvidenceIntegrationSelection } from "./task-evidence-integration.js";
export type MergeCommitInput = {
    paths: string[];
    subject: string;
    task_outcome?: "Implements" | "Completes" | "Needs-QA";
    task_id?: string;
};
export type MergeFinalizationSelection = Omit<FinalizationArgs, "worktree" | "session_id">;
export type MergeFinalizationInput = {
    source?: MergeFinalizationSelection;
    target?: MergeFinalizationSelection;
};
export type MergePrepArgs = {
    source_worktree: string;
    target_worktree: string;
    target_branch: string;
    session_id: string;
    merge_id?: string;
    commit?: MergeCommitInput;
    finalization?: MergeFinalizationInput;
};
type HostedSelection = {
    mode?: "submit";
    pull_request: number;
    title: string;
    message: string;
} | {
    mode: "prepare-external";
    pull_request: number;
};
export type MergeBackArgs = {
    merge_id: string;
    session_id: string;
    source_worktree?: string;
    target_worktree?: string;
    target_branch?: string;
    finalization?: MergeFinalizationInput;
    hosted?: HostedSelection;
};
export type MergeLeaseRecoveryArgs = MergeBackArgs & {
    source_worktree: string;
    target_worktree: string;
    target_branch: string;
    expected_revision: number;
    expected_lease_token: string;
    confirm_owner_stopped?: boolean;
};
export type MergeState = "preparing" | "needs_resolution" | "needs_commit" | "verifying" | "failed" | "ready" | "integrating" | "merged" | "superseded";
type Binding = Awaited<ReturnType<typeof assertWorktreeBinding>>;
type Inputs = {
    source: Awaited<ReturnType<typeof sourceState>>;
    metadata: string;
    dependencies: Array<Record<string, unknown>>;
    lfs_objects?: Array<{
        oid: string;
        size: number;
    }>;
};
type GateEvidence = {
    scope: string;
    commandSha256: string;
    exitCode: number;
    stdoutSha256: string;
    stderrSha256: string;
};
type HistoricalPrepSupersession = SupersedingIntegration & {
    schema_version: 1;
    merge_revision: number;
    merge_sha256: string;
    request_sha256: string;
    operator_session_id: string;
    authorization_id: string;
    integrated_head: string;
    integration_branch: string;
    retained_worktree: string;
    reason: string;
    released_operation: {
        revision: number;
        generation: string;
    };
};
type RetirementAuthorization = {
    schema_version: 1;
    kind: "merge-back";
    approved_revision: number;
    source_head: string;
    target_head: string;
    hosted?: HostedSquashRequest & {
        mergeAttempt: HostedMergeAttempt;
        approvalId: string;
        checks: VerifiedGitHubCheck[];
        worker?: WorkerPlan;
        external_handoff?: true;
    };
};
export type RetirementRecovery = {
    merge_id: string;
    state: "pending" | "blocked" | "complete";
    reason?: string;
    next_action?: string;
};
export type MergeRecord = {
    schema_version: 1;
    merge_id: string;
    revision: number;
    previous_sha256?: string;
    session_id: string;
    state: MergeState;
    recorded_at?: string;
    source_worktree: string;
    target_worktree: string;
    target_branch: string;
    source_binding: Binding;
    target_binding: Binding;
    captured_policy: ProjectPolicy;
    policy_sha256: string;
    strictness: "low" | "standard" | "strict";
    scopes: string[];
    prepared_merge?: PreparedMerge;
    prepared_commit?: PreparedCommitCore;
    prepared_commit_request?: MergeCommitInput;
    conflicts: string[];
    gates: GateEvidence[];
    finalizations?: FinalizationReceipt[];
    temporary_stashes?: TemporaryMergeStash[];
    finalization_requests?: Partial<Record<"source" | "target", {
        selection: MergeFinalizationSelection;
        expected_head: string;
    }>>;
    bookkeeping_extensions?: Array<{
        kind: "source" | "target";
        from_head: string;
        to_head: string;
    }>;
    integration_inputs?: Inputs;
    retirement_authorization?: RetirementAuthorization;
    hosted_repository?: HostedRepository;
    hosted_automation?: true;
    hosted_external_handoff?: true;
    hosted_checks?: GitHubRequiredCheck[];
    hosted_pruning?: {
        local: boolean;
        remote: boolean;
    };
    ref_retirement?: {
        local?: TopicRefRetirementResult;
        remote?: TopicRefRetirementResult;
    };
    reference_policy?: {
        files: string[];
        required: boolean;
    };
    reference_archive?: {
        request: ReferenceArchiveRequest;
        result?: ReferenceArchiveResult;
        failure?: string;
    };
    hosted_receipt?: HostedMergeReceipt;
    hosted_integration?: HostedSquashProof;
    hosted_refusal?: string;
    attempted_inputs?: Inputs;
    ready_inputs?: Inputs;
    failure?: string;
    integrated_head?: string;
    lfs_fast_forward?: {
        id: string;
        sha256: string;
    };
    lfs_merge?: {
        id: string;
        sha256: string;
    };
    cleanup?: WorktreeCleanupResult;
    supersession?: HistoricalPrepSupersession;
};
export type MergeLeaseOwner = {
    pid?: number;
    host?: string;
    state: "stopped" | "live" | "foreign_host" | "unknown" | "legacy";
};
export type MergeOperationLeaseStatus = {
    state: "absent" | "held" | "released";
    owner?: MergeLeaseOwner;
    recovery?: {
        next_tool: "captain_recover_merge_lease";
        args: MergeLeaseRecoveryArgs;
        eligible: boolean;
        requires_owner_stop_verification: boolean;
        reason: string;
    };
};
export type MergeStatus = MergeRecord & {
    receipt_valid?: boolean;
    stale_reason?: string;
    captain_green: false;
    operation_lease?: MergeOperationLeaseStatus;
    retirement?: RetirementRecovery;
    hosted_handoff?: {
        pull_request: number;
        append_to_squash_body: string;
    };
};
export type MergeDiagnosticArgs = Pick<MergePrepArgs, "session_id" | "source_worktree" | "target_worktree" | "target_branch">;
export type MergeDiagnostic = {
    read_only: true;
    captain_green: false;
    operations: Array<Pick<MergeRecord, "merge_id" | "revision" | "state" | "source_worktree" | "target_worktree" | "target_branch"> & {
        source_head: string;
        target_head: string;
    }>;
    target_lease: {
        state: "absent" | "held" | "released";
        intent_id?: string;
        operation?: string;
        owner?: MergeLeaseOwner;
        session_match?: "same" | "other" | "unknown";
    };
};
/** Context is attached only after Prep has established its caller-owned signed record. */
export declare class MergeWorkflowError extends Error {
    readonly merge_id: string;
    constructor(merge_id: string, cause: unknown);
}
export declare function recordedRetirement(record: MergeRecord): RetirementRecovery | undefined;
/** Independent integration ledger. Signed candidates may append intermediate phase evidence; prior proof is retained. */
export declare class MergeWorkflowStore {
    private readonly dataRoot;
    private readonly runner;
    private readonly host;
    private readonly activeOperations;
    constructor(dataRoot: string, runner?: GateRunner, host?: GitHubHostTransport);
    readTaskEvidenceIntegration(selection: TaskEvidenceIntegrationSelection): Promise<import("./task-evidence-integration.js").TaskEvidenceIntegrationResult>;
    private fastForwardCheckpoint;
    private lfsMergeCheckpoint;
    assertExternalSourceAvailable(source: Binding, approvedEvidence: EvidenceFile[]): Promise<void>;
    diagnose(args: MergeDiagnosticArgs): Promise<MergeDiagnostic>;
    prep(args: MergePrepArgs): Promise<MergeStatus>;
    /** Recover an older signed Prep candidate without trusting caller-supplied source evidence. */
    reconcileImplementation(args: {
        merge_id: string;
        session_id: string;
        intent_id: string;
    }): Promise<{
        merge_id: string;
        implementation: Run;
        captain_green: false;
    }>;
    private reconcileOwnedImplementation;
    /** Process-local adapter. No tool parameter can select the worker grant,
     * supply its proofs or replace the GitHub submitter. */
    reconcileWorker(provider: WorkerProvider, key: WorkerKey): Promise<{
        state: "pending";
        reason: string;
    } | {
        state: "blocked";
        reason: string;
    } | {
        state: "verified";
        head: string;
    }>;
    private checkWorkerPrep;
    back(args: MergeBackArgs): Promise<MergeStatus>;
    resumeRepositoryRetirements(commonGitDir: string, invocationWorktree?: string): Promise<RetirementRecovery[]>;
    private performBack;
    private assertRetirementAuthorization;
    private hostedBack;
    private verifyHosted;
    private assertOpenExternalHandoff;
    private readHostedTargetCommit;
    private assertHostedTopicUnencumbered;
    private hostedApproval;
    status(args: MergeBackArgs): Promise<MergeStatus>;
    supersedeHistoricalPrep(args: PrepSupersessionArgs, authority: {
        operator: boolean;
    }): Promise<MergeStatus>;
    private assertHistoricalMerge;
    private historicalRepository;
    private cleanedHead;
    private compactEvidence;
    private cleanupCandidates;
    private cleanupMergedChain;
    private preserveReferenceForMerge;
    private pruneHostedRefs;
    private closeCompletedActivity;
    private operationLeaseStatus;
    recoverStaleLease(args: MergeLeaseRecoveryArgs, retirementOnly?: boolean): Promise<{
        merge_id: string;
        released: boolean;
        released_resource_leases: number;
        preserved_replacement_resources: number;
        merge_revision: number;
        resumed_operation: string;
    } | {
        merge_id: string;
        released: boolean;
        released_resource_leases: number;
        merge_revision: number;
        resumed_operation: string;
    }>;
    private completedActivity;
    private releaseCompletedActivity;
    private assertMergeLease;
    private assertLeaseOwnerStopped;
    private leaseOwnerStatus;
    private readHeldLease;
    private session;
    private match;
    private output;
    private bindings;
    private inspectLfsBack;
    private validateLfsFastForwardInputs;
    private lfsTargetManifestPolicy;
    private resumeLfsMerge;
    private assertTargetLfsCompatibility;
    private assertInputs;
    private assertReady;
    private deliveryInputs;
    private parkInitialStrays;
    private restoreParkedStrays;
    private updateTemporaryStash;
    /** Rules captured by Prep can excuse records, never new product or dependency inputs. */
    private associateBookkeepingInputs;
    private advanceBookkeepingTarget;
    private finalizeSelected;
    private retireFinalizationRequest;
    private assertRecordContinuity;
    private lock;
    private releaseOwnGeneration;
    private resources;
    private initial;
    private update;
    private watermark;
    /** Verify existing history and watermarks; never repair a checkpoint while diagnosing. */
    private readForDiagnosis;
    private read;
}
export {};
