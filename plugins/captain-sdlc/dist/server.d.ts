import { captainCancelFailedBegin } from "./failed-begin-cancellation.js";
import { z } from "zod";
import { LifecycleStore, type HitlCheck, type Run } from "./lifecycle.js";
import { git } from "./workspace.js";
import { abortMerge, applyPreparedCommit, assertWorktreeBinding, commitAtomic, commitEvidence, ensureWorktree, loadPolicy, prepareMerge, preparedMergeState, reconcilePreparedCommit, reconcilePreparedMerge, repositoryIdentity } from "./workspace.js";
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
    action?: "start" | "resume";
    request_kind?: "instruction" | "goal";
    source_request_id?: string;
};
export type CaptainBeginDependencies = {
    repositoryIdentity: typeof repositoryIdentity;
    loadPolicy: typeof loadPolicy;
    ensureWorktree: typeof ensureWorktree;
    storageDataRoot?: string;
    afterStage?: (stage: CaptainBeginStage) => Promise<void>;
};
export declare function captainBegin(store: LifecycleStore, { intent_id, objective, project_root, task_id, plan_paths, hitl_checks, client_pid, close_token_hash }: CaptainBeginArgs, dependencies?: CaptainBeginDependencies): Promise<Run | {
    retirement_recovery: {
        operations: import("./merge-workflow.js").RetirementRecovery[];
    } | {
        error: string;
    };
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
export { captainCancelFailedBegin };
export declare function captainPrepareDependencies(store: LifecycleStore, args: {
    intent_id: string;
    session_id: string;
    package_root: string;
}): Promise<import("./dependency-preparation.js").DependencyReceipt>;
export declare function captainDoctor(store: Pick<LifecycleStore, "doctor"> & Partial<Pick<LifecycleStore, "intentRecord">>): Promise<{
    activeRuns: Pick<Run, "status" | "intentId" | "branch" | "projectRoot" | "worktreePath" | "phase" | "sessionId" | "turnId" | "taskId">[];
    pausedHandoffs: {
        worktreeState?: {
            head: string;
            tree: string;
        } | undefined;
        intent: {
            intent_id: string;
            short_id: string;
            project: string;
            title: string;
            milestone: string | undefined;
            label: string;
        };
        handoffId: string;
        evidenceCount: number;
        user_request?: import("./user-request.js").UserRequestStatus;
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
}>;
export declare function captainIssueIntent(store: LifecycleStore, { session_id, turn_id, project_root, prompt, task_id, task_title, milestone, resume_of, target_branch, action, request_kind, source_request_id }: CaptainIssueIntentArgs): Promise<{
    resume_instruction: string;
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
} | {
    begin_instruction: string;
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
};
export declare function captainResume(store: LifecycleStore, resumeIntentId: string, dependencies?: CaptainResumeDependencies, client?: ClientOwnerArgs): Promise<Run>;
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
export declare function startCaptainMcp(): Promise<void>;
