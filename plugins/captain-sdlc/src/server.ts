import { verifiedHostedBase, type HostedBase } from "./workspace.js";
import { readUserRequestSource } from "./user-request-source.js";
import { createCheckpointObserver } from "./metrics/checkpoint-runtime.js";
import { captainCancelFailedBegin } from "./failed-begin-cancellation.js";
import { projectCaptainEvidenceAttempt } from "./captain-evidence-projection.js";
import { readNativeTaskIssue } from "./configured-native-task.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { BookkeepingFinalizationError, BookkeepingFinalizationStore } from "./bookkeeping-finalization.js";
import { recordExternalRetirement, resumeExternalRetirements } from "./external-retirement.js";
import { MergeWorkflowError, MergeWorkflowStore, type MergeStatus } from "./merge-workflow.js";
import { z } from "zod";
import { captureClientSessionOwner, probeSessionOwner } from "./session-interruption.js";
import { LifecycleStore, checkpointScopes, checkpointStatus, commitRequestSha256, effectiveGateDisclosure, executionHead, isPendingPlanReview, preparedRequest, scopedTaskIntentId,
  type ExternalTaskReference, type HitlCheck, type PlanReference, type Run } from "./lifecycle.js";
import { directInstructionLines } from "./user-authorization.js";
import { hookIntentId } from "./user-request-source.js";
import { boundInstructionIntent } from "./user-request.js";
import { classifyImplementationIntent, extractAuthorizedTargetBranch, extractCaptainResumeIntent } from "./intent.js";
import { git } from "./workspace.js";
import { abortMerge, applyPreparedCommit, assertWorktreeBinding, commitAtomic, commitEvidence, ensureWorktree, gateRunner, hasPendingCommitChanges, loadPolicy, prepareMerge, PreparedCommitCleanError, preparedMergeState, reconcilePreparedCommit, reconcilePreparedMerge, repositoryIdentity, sourceState } from "./workspace.js";
import { BranchLeaseRecoveryStore } from "./branch-lease-recovery.js";
import { diagnoseMergeTarget } from "./target-diagnostics.js";
import { formatIntentDisplay, isNamedIntentBranch, newIntentDisplay, safeTaskTitle } from "./intent-display.js";
import { lookupRepositoryIntent } from "./intent-lookup.js";
import { createRetainedLifecycleStorage } from "./worktree-compaction-driver.js";
import { invalidateRepositoryContinuity } from "./continuity-summary.js";
import { observeStartupContinuity, reconcileRepository } from "./reconcile-repository.js";
import { previewDraftPublication, publishTaskDraft, refreshTaskDraft } from "./draft-publication-binding.js";
import { readRepositoryDraftPublications } from "./draft-publication.js";
import { createGitHubHostTransport } from "./github-host-transport.js";
import { createIssuePublicationBindings, reconcilePublishedTaskIssue } from "./issue-publication-binding.js";
import { lookupPublishedIssueTask, readPublishedTaskIssue } from "./issue-publication.js";
import { createProjectMembershipBindings, reconcileTaskProjectMembership } from "./project-membership-binding.js";
import { createIssueProgressBindings, reconcileTaskIssueProgress } from "./issue-progress-binding.js";
import { configuredIssueTaskId, configuredTaskIssueNumber } from "./repository-native-policy.js";
import { resolveRepositoryNativeLineageBinding } from "./repository-native-lineage-binding.js";
import type { IssueIdentity } from "./task-association.js";
import { archiveTaskEvidence } from "./task-evidence-archive.js";
import { createTaskEvidenceBindings } from "./task-evidence-binding.js";
import { recoverTaskEvidence } from "./task-evidence-recovery.js";
export const taskIdSchema = z.string().regex(/^[A-Za-z0-9._#-]+$/);
export type CaptainBeginStage = "reservation" | "lease-acquired" | "worktree-created" | "run" | "permit" | "active";
export type ClientOwnerArgs = { client_pid?: number; close_token_hash?: string };
export type CaptainBeginArgs = ClientOwnerArgs & { intent_id: string; objective: string; project_root: string; task_id?: string; plan_paths?: string[]; hitl_checks?: HitlCheck[] };
export type CaptainIssueIntentArgs = { session_id: string; turn_id: string; project_root: string; prompt: string; task_id?: string; task_title?: string; milestone?: string; resume_of?: string; target_branch?: string; hosted_base?: HostedBase; action?: "start" | "resume"; request_kind?: "instruction" | "goal"; source_request_id?: string; plan_reference?: PlanReference; external_task_ref?: ExternalTaskReference };
const nativeGitHub = createGitHubHostTransport();
const nativeTaskReaders = nativeGitHub.tasks;
const defaultNativeIssueReader = nativeTaskReaders.readIssue;
type NativeIssueReader = typeof defaultNativeIssueReader;
type NativeProjectReader = typeof nativeTaskReaders.readProject;

async function observeNativeEvidence(store: LifecycleStore, run: Run, authorityRoot?: string) {
  if (!authorityRoot || !run.policy.repositoryNative?.evidence) return undefined;
  const timeout = new AbortController();
  try {
    return await Promise.race([
      createTaskEvidenceBindings(authorityRoot, store).resume(run)
        .catch(() => ({ state: "blocked" as const, reason: "evidence_reconciliation_unverified" })),
      delay(1_500, { state: "reconciling" as const }, { signal: timeout.signal, ref: false }),
    ]);
  } finally {
    timeout.abort();
  }
}

async function observeSignedTaskProject(run: Run, issue: IssueIdentity, readProject: NativeProjectReader, authorityRoot?: string) {
  const policy = run.policy.repositoryNative;
  if (!policy || (!policy.project && !authorityRoot)) return {};
  const timeout = new AbortController();
  const pending = { state: "pending", reason: "provider-unavailable" } as const;
  try {
    const observed = Promise.all([
      policy.project ? readProject({ repository: policy.repository, repositoryVisibility: policy.visibility, issue,
        project: policy.project }).catch(() => pending) : undefined,
      authorityRoot && policy.project ? reconcileTaskProjectMembership(authorityRoot, run, issue).catch(() => undefined) : undefined,
      authorityRoot ? reconcileTaskIssueProgress(authorityRoot, run, issue, nativeGitHub.issueProgress)
        .catch(() => [{ state: "blocked" as const, reason: "issue_progress_journal_unverified" }]) : undefined,
    ]).then(([project, membership, progress]) => ({ ...(project ? { project } : {}), ...(membership ? { membership } : {}),
      ...(progress ? { progress } : {}) }));
    return await Promise.race([observed, delay(1_500, policy.project ? { project: pending } : {},
      { signal: timeout.signal, ref: false })]);
  } finally {
    timeout.abort();
  }
}

async function observeSignedTaskIssue(store: LifecycleStore, run: Run, readIssue: NativeIssueReader = defaultNativeIssueReader,
    authorityRoot?: string, readProject: NativeProjectReader = nativeTaskReaders.readProject) {
  const policy = run.policy.repositoryNative;
  if (!policy) return undefined;
  const selector = (await store.intentRecord(run.intentId))?.externalTaskReference;
  if (!selector && !authorityRoot) return { state: "unassociated" as const };
  const timeout = new AbortController();
  try {
    const unavailable = delay(1_500, { state: "unavailable" } as const, { signal: timeout.signal, ref: false });
    if (!selector) {
      const publication = authorityRoot
        ? await Promise.race([reconcilePublishedTaskIssue(authorityRoot, run), unavailable])
        : undefined;
      if (publication && "issue" in publication && publication.issue) {
        return { ...publication, ...await observeSignedTaskProject(run, publication.issue, readProject, authorityRoot) };
      }
      if (publication && authorityRoot && run.taskId &&
          (publication.state === "unavailable" || publication.state === "offline" || publication.state === "denied")) {
        const issue = await readPublishedTaskIssue(authorityRoot, { repository: policy.repository,
          visibility: policy.visibility, taskId: run.taskId, targetRef: policy.targetRef }).catch(() => undefined);
        if (issue) return { ...publication, issue, issue_identity_source: "signed_publication_receipt" as const };
      }
      return publication ?? { state: "unassociated" as const };
    }
    const observed = await Promise.race([
      readNativeTaskIssue(run, selector, readIssue),
      unavailable,
    ]);
    if (observed.state !== "observed") return observed;
    const { repository, visibility, number, nodeId, state, milestoneNumber } = observed.issue;
    const project = await observeSignedTaskProject(run, { repositoryId: repository.id, number, nodeId }, readProject, authorityRoot);
    return { state: "observed" as const, repository, visibility, number, nodeId, issueState: state, milestoneNumber, ...project,
      ...("lineage" in observed && observed.lineage ? { lineage: observed.lineage } : {}) };
  } finally {
    timeout.abort();
  }
}
export type CaptainBeginDependencies = { repositoryIdentity: typeof repositoryIdentity; loadPolicy: typeof loadPolicy; ensureWorktree: typeof ensureWorktree; storageDataRoot?: string; afterStage?: (stage: CaptainBeginStage) => Promise<void>; readNativeIssue?: NativeIssueReader; readNativeProject?: NativeProjectReader };
const beginDependencies: CaptainBeginDependencies = { repositoryIdentity, loadPolicy, ensureWorktree };
async function verifyNativePlanReference(store: LifecycleStore, intentId: string, policy: Run["policy"]) {
  if (!policy.repositoryNative) return;
  const reference = (await store.intentRecord(intentId))?.planReference;
  if (reference && !policy.approvedPlans?.some(plan => plan.sha256 === reference.sha256)) {
    throw new Error("Selected committed plan does not match the signed plan reference");
  }
}
export async function captainBegin(store: LifecycleStore, { intent_id, objective, project_root, task_id, plan_paths, hitl_checks, client_pid, close_token_hash }: CaptainBeginArgs, dependencies: CaptainBeginDependencies = beginDependencies) {
  if (close_token_hash && client_pid === undefined) throw new Error("client close capability requires a real client PID");
  return store.withSerializedBeginAttempt(intent_id, async () => {
  const operation = await store.reserveBegin({ intentId: intent_id, objective, projectRoot: project_root, taskId: task_id }); await dependencies.afterStage?.("reservation"); const activated = await store.activatedBeginRun(operation);
  if (activated) {
    const requestedPolicy = await dependencies.loadPolicy(activated.projectRoot, activated.baseHead, plan_paths, hitl_checks);
    await verifyNativePlanReference(store, operation.intentId, requestedPolicy);
    if (JSON.stringify(requestedPolicy.approvedPlans ?? []) !== JSON.stringify(activated.policy.approvedPlans ?? [])) throw new Error("begin retry changes the frozen plan selection");
    if (JSON.stringify(requestedPolicy.hitlChecks ?? []) !== JSON.stringify(activated.policy.hitlChecks ?? [])) throw new Error("begin retry changes the frozen HITL checks");
    await bindClientOwner(store, activated, { client_pid, close_token_hash });
    const result = await store.status(activated.intentId);
    const reconciliation = dependencies.storageDataRoot ? await observeStartupContinuity(dependencies.storageDataRoot, activated.projectRoot) : undefined;
    const [nativeIssue, nativeEvidence] = await Promise.all([
      observeSignedTaskIssue(store, result, dependencies.readNativeIssue, dependencies.storageDataRoot, dependencies.readNativeProject),
      observeNativeEvidence(store, result, dependencies.storageDataRoot),
    ]);
    return { ...result, ...(reconciliation ? { reconciliation } : {}), ...(nativeIssue ? { native_issue: nativeIssue } : {}),
      ...(nativeEvidence ? { native_evidence: nativeEvidence } : {}) };
  }
  const identified = await dependencies.repositoryIdentity(project_root, operation.targetBranch, operation.targetOid);
  const policy = await dependencies.loadPolicy(identified.projectRoot, identified.baseHead, plan_paths, hitl_checks);
  await verifyNativePlanReference(store, operation.intentId, policy);
  const repository = await store.checkpointBeginRepository(operation, identified, policy);
  const reconciliation = dependencies.storageDataRoot ? await observeStartupContinuity(dependencies.storageDataRoot, identified.projectRoot) : undefined;
  const compactionRecovery = await store.resumeRepositoryCompactions(repository.commonGitDir)
    .then(operations => operations.length ? { operations } : undefined)
    .catch(error => ({ error: (error as Error).message }));
  const externalRetirement = dependencies.storageDataRoot
    ? await resumeExternalRetirements(dependencies.storageDataRoot, identified.invocationWorktree ?? identified.projectRoot, repository.commonGitDir, intent_id)
      .catch(error => [{ state: "blocked", reason: (error as Error).message }])
    : [];
  const retirementRecovery = dependencies.storageDataRoot
    ? await new MergeWorkflowStore(dependencies.storageDataRoot).resumeRepositoryRetirements(repository.commonGitDir, identified.invocationWorktree ?? identified.projectRoot)
      .then(operations => operations.length ? { operations } : undefined)
      .catch(error => ({ error: (error as Error).message }))
    : undefined;
  const lease = await store.ensureBeginTargetLease(operation, repository); await dependencies.afterStage?.("lease-acquired"); await store.checkpointBeginLease(operation, repository, lease);
  const workspace = await dependencies.ensureWorktree(repository.projectRoot, repository.baseHead, intent_id, operation.targetBranch, repository.commonGitDir, dependencies.storageDataRoot, identified.invocationWorktree ?? project_root, operation.generatedBranch);
  if (!operation.targetBranch && operation.generatedBranch && !isNamedIntentBranch(workspace.branch, operation.generatedBranch)) {
    throw new Error("allocated branch differs from the signed Begin reservation");
  }
  await dependencies.afterStage?.("worktree-created");
  await store.checkpointBeginWorkspace(operation, workspace);
  const run = await store.checkpointBeginRun(operation, policy); await dependencies.afterStage?.("run"); await store.checkpointBeginActive(operation); await dependencies.afterStage?.("active"); const activatedRun = await store.checkpointBeginActivated(operation); await store.checkpointBeginPermit(operation, activatedRun); await dependencies.afterStage?.("permit"); const result = await store.status(operation.intentId); await bindClientOwner(store, result, { client_pid, close_token_hash });
  if (dependencies.storageDataRoot) invalidateRepositoryContinuity(dependencies.storageDataRoot, repository.commonGitDir);
  const [nativeIssue, nativeEvidence] = await Promise.all([
    observeSignedTaskIssue(store, result, dependencies.readNativeIssue, dependencies.storageDataRoot, dependencies.readNativeProject),
    observeNativeEvidence(store, result, dependencies.storageDataRoot),
  ]);
  return { ...result, ...(reconciliation ? { reconciliation } : {}), ...(nativeIssue ? { native_issue: nativeIssue } : {}), ...(retirementRecovery ? { retirement_recovery: retirementRecovery } : {}),
    ...(nativeEvidence ? { native_evidence: nativeEvidence } : {}),
    ...(compactionRecovery ? { compaction_recovery: compactionRecovery } : {}),
    ...(externalRetirement.length ? { external_retirement_recovery: externalRetirement } : {}) };
  });
}
export { captainCancelFailedBegin };
export async function captainPrepareDependencies(store: LifecycleStore, args: {
  intent_id: string; session_id: string; package_root: string;
}) {
  return store.prepareDependencies(args.intent_id, args.session_id, args.package_root);
}

export async function captainDoctor(store: Pick<LifecycleStore, "doctor"> & Partial<Pick<LifecycleStore, "intentRecord">>, offset = 0) {
  const discovery = await store.doctor(undefined, "diagnostic");
  const display = async (item: Parameters<typeof formatIntentDisplay>[0]) =>
    formatIntentDisplay({ ...item, ...await store.intentRecord?.(item.intentId), ...(item.taskId ? { taskId: item.taskId } : {}) });
  const activeRuns = store.intentRecord ? await Promise.all(discovery.activeRuns.map(async run => ({ ...run, intent: await display(run) }))) : discovery.activeRuns;
  // MCP transmits both a text and a structured copy. Leave the full request
  // ledger in the signed handoff and fetch it separately for a selected task.
  const page = discovery.pausedHandoffs.slice(offset, offset + 25);
  const next = offset + page.length;
  return { ...discovery, activeRuns,
    ...(next < discovery.pausedHandoffs.length ? { next_handoff_offset: next } : {}),
    pausedHandoffs: await Promise.all(page.map(async handoff => {
    const { worktreeState, evidence, user_request, storage_compaction, ...summary } = handoff;
    return { ...summary, intent: await display(handoff), handoffId: `${handoff.intentId}-${handoff.revision}`,
      ...(user_request ? { user_request_status: user_request.status } : {}),
      evidenceCount: evidence.length,
      ...(worktreeState ? { worktreeState: { head: worktreeState.head, tree: worktreeState.tree } } : {}) };
  })) };
}


export async function captainIssueIntent(store: LifecycleStore, { session_id, turn_id, project_root, prompt, task_id, task_title, milestone, resume_of, target_branch, hosted_base, action, request_kind, source_request_id, plan_reference, external_task_ref }: CaptainIssueIntentArgs, authorityRoot?: string, transport: "trusted-adapter" | "mcp" = "trusted-adapter") {
  if (task_title !== undefined && !safeTaskTitle(task_title)) throw new Error("task_title must be a concise public label without sensitive text or paths");
  if (milestone !== undefined && !safeTaskTitle(milestone)) throw new Error("milestone must be a concise public label");
  const source = await store.userRequestSource({ projectRoot: project_root, sessionId: session_id, turnId: turn_id, sourceId: source_request_id });
  if (source_request_id && !source) throw new Error("Original user request source is unavailable for these exact selectors");
  // Only process-local adapters may attest to a human message. MCP arguments are model output.
  if (transport === "mcp" && !source) throw new Error("Select an authenticated UserPromptSubmit instruction. Check hook status and the existing source selectors.");
  if (source) {
    prompt = source.originalText; request_kind = source.requestKind; source_request_id = source.id;
    if (transport === "mcp") {
      const lines = directInstructionLines(prompt);
      const start = classifyImplementationIntent(prompt) || lines.some(line => /^(?:(?:please|finally|then)\s+)*(?:initialize|create|start|make|change)\s+[^?]+$/i.test(line.trim()));
      const continuation = lines.some(line => /^(?:please\s+)?(?:restart (?:this task|the task|the same task)|(?:resume|continue|pick up)(?:\s+[^?]+)?|do it|keep going|carry on)[.!]*$/i.test(line.trim()));
      if (!start && !(continuation && action !== "start" && (resume_of || task_id || external_task_ref)))
        throw new Error("The selected instruction does not authorize implementation. Select the authenticated task instruction or use status for inspection.");
      if (!start && action !== "resume" && !external_task_ref) action = "resume";
    }
  }
  const directiveTarget = extractAuthorizedTargetBranch(prompt), directiveResume = extractCaptainResumeIntent(prompt);
  if (target_branch !== undefined && (!/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(target_branch) || extractAuthorizedTargetBranch(`[Captain target: ${target_branch}]`) !== target_branch)) throw new Error("target_branch is invalid");
  if (target_branch && directiveTarget && target_branch !== directiveTarget) throw new Error("target branch selectors conflict");
  if (resume_of && directiveResume && resume_of !== directiveResume) throw new Error("resume selectors conflict");
  target_branch ??= directiveTarget; resume_of ??= directiveResume;
  if (source && transport === "mcp") {
    const own = directInstructionLines(prompt);
    const words = own.join(" ").split(/[\s,;:()"\']+/).map(word => word.replace(/[.!?]$/, ""));
    const hosted = [...new Set(words.filter(word => /^origin\/[a-z0-9][a-z0-9._/-]*$/i.test(word)))];
    if (hosted.length && action !== "resume" && !resume_of && (!hosted_base || hosted.length !== 1))
      throw new Error("The signed instruction names a hosted target. Verify its head and supply the exact hosted_base.");
    if (target_branch && !directiveTarget && !own.some(line => [...line.matchAll(/\b(?:on|against|target(?:ing)?)\s+(?:branch\s+)?(\S+)/ig)].some(m => m[1].replace(/[.!?,]$/, "") === target_branch)))
      throw new Error("The signed instruction does not name this target branch. Use the recorded branch or omit target_branch for an isolated task.");
  }
  if (action === "start" && resume_of) throw new Error("start action conflicts with resume selector");
  if (hosted_base) {
    const branch = hosted_base.ref.replace(/^refs\/heads\//, "");
    if (!source || !source_request_id || action !== "start" || target_branch || resume_of ||
        !directInstructionLines(source.originalText).join(" ").split(/[\s,;:()"']+/).some(word => word.replace(/[.!?]$/, "") === "origin/" + branch))
      throw new Error("Hosted bootstrap requires a signed start naming origin/<branch> without a local target or resume");
  }
  let verified: Promise<string> | undefined;
  const hostedHead = () => verified ??= verifiedHostedBase(project_root, hosted_base!);
  const intakeRepository = async () => {
    const head = hosted_base ? await hostedHead() : target_branch ? await git(["rev-parse", "--verify", `refs/heads/${target_branch}^{commit}`], project_root) : undefined;
    const pinned = await repositoryIdentity(project_root, target_branch, head);
    const hasPolicy = await git(["ls-tree", pinned.baseHead, "--", ".captain-sdlc/codex-policy.json"], pinned.projectRoot);
    const policy = hasPolicy ? (await loadPolicy(pinned.projectRoot, pinned.baseHead)).repositoryNative : undefined;
    return { ...pinned, policy };
  };
  let lineagePlanPath: string | undefined;
  if (!resume_of && external_task_ref && ["taskout", "flay", "interrogate"].includes(external_task_ref.provider)) {
    const pinned = await intakeRepository();
    const result = await resolveRepositoryNativeLineageBinding({ ...pinned, selector: external_task_ref, expectedTaskId: task_id });
    if (result.status === "blocked" || result.status === "not_found") {
      throw new Error(`Repository-native lineage could not reconcile the selected task key (${result.status === "blocked" ? result.reason : result.status})`);
    }
    if (result.status === "mapped") {
      if (!taskIdSchema.safeParse(result.scope.taskId).success) throw new Error("Lineage task ID is invalid for Captain intake");
      task_id = result.scope.taskId;
      if (plan_reference && plan_reference.sha256 !== result.plan.sha256) throw new Error("Selected lineage differs from the signed plan reference");
      plan_reference ??= { label: "Approved lineage plan", sha256: result.plan.sha256 };
      lineagePlanPath = result.plan.path;
    }
  }
  if (!resume_of && external_task_ref?.provider === "github" && external_task_ref.key.includes("/")) {
    const { policy } = await intakeRepository();
    if (policy) {
      const number = configuredTaskIssueNumber(policy, external_task_ref);
      if (number === undefined) throw new Error("Issue selector does not match the committed repository-native policy");
      const linked = authorityRoot ? await lookupPublishedIssueTask(authorityRoot, {
        repository: policy.repository, targetRef: policy.targetRef, visibility: policy.visibility, number,
      }) : undefined;
      if (linked && task_id && linked.taskId !== task_id) throw new Error("Issue already belongs to a different signed Captain task");
      task_id = linked?.taskId ?? task_id ?? configuredIssueTaskId(policy, external_task_ref);
    }
  }
  const references = { ...(plan_reference ? { planReference: plan_reference } : {}), ...(external_task_ref ? { externalTaskReference: external_task_ref } : {}) };
  const issued = await store.issueIdempotentIntent({ sessionId: session_id, turnId: turn_id, projectRoot: project_root, prompt, taskId: task_id, taskTitle: safeTaskTitle(task_title), milestone: safeTaskTitle(milestone), resumeOf: resume_of, targetBranch: target_branch, ...(hosted_base ? { hostedBase: hosted_base } : {}), action, requestKind: request_kind, sourceRequestId: source_request_id, ...references }, async () => {
  if (source) {
    // A hook-issued intent already owns this event. A retry through MCP must neither fork nor retarget it.
    const sourceIntentId = hookIntentId(source.id);
    if (authorityRoot) {
      const bound = await boundInstructionIntent(authorityRoot, { sessionId: session_id, turnId: turn_id, sourceIntentId });
      if (bound && bound !== sourceIntentId && bound !== resume_of)
        throw new Error("This signed instruction already extends task " + bound + ". Continue the existing task.");
    }
    const existing = await store.intentRecord(sourceIntentId);
    if (existing) {
      if (existing.sourceRequestId !== source.id || existing.prompt !== prompt || existing.sessionId !== session_id || existing.turnId !== turn_id ||
          path.resolve(existing.projectRoot) !== path.resolve(project_root) || hosted_base || plan_reference || external_task_ref ||
          (existing.taskId && task_id && existing.taskId !== task_id) || (target_branch && target_branch !== existing.targetBranch) ||
          (resume_of && resume_of !== existing.resumeOf) || (action === "resume" && !existing.resumeOf) || (action === "start" && existing.resumeOf))
        throw new Error("The signed hook intent already binds this instruction to another scope. Continue the original binding.");
      return existing;
    }
  }
  if (!resume_of && task_id && action !== "start") {
    const commonGitDir = path.resolve(await git(["--no-optional-locks", "rev-parse", "--path-format=absolute", "--git-common-dir"], project_root));
    const selected = (await store.doctor(commonGitDir)).activeRuns.filter(run => run.taskId === task_id && path.resolve(run.projectRoot) === path.resolve(project_root));
    const candidates = await Promise.all(selected.map(run => store.status(run.intentId)));
    const matching = candidates.filter(run => (run.status !== "green" || isPendingPlanReview(run)) && run.taskId === task_id && path.resolve(run.projectRoot) === path.resolve(project_root));
    if (matching.length > 1) throw new Error("task resume is ambiguous; supply resume_of for the intended run");
    resume_of = matching[0]?.intentId;
  }
  if (action === "resume" && !resume_of) throw new Error("no unfinished run found; supply task_id or resume_of");
  if (resume_of) {
    const run = await store.status(resume_of);
    if ((run.status === "green" && !isPendingPlanReview(run)) || path.resolve(run.projectRoot) !== path.resolve(project_root)) throw new Error("resume target is completed or belongs to a different project");
    if (task_id && run.taskId !== task_id) throw new Error("resume task_id conflicts with the existing run");
    if (external_task_ref) {
      const previousSelector = (await store.intentRecord(run.intentId))?.externalTaskReference;
      if (previousSelector?.provider !== external_task_ref.provider || previousSelector.key !== external_task_ref.key) {
        const policy = run.policy.repositoryNative;
        const number = policy && configuredTaskIssueNumber(policy, external_task_ref);
        const existingIssue = !previousSelector && policy && number !== undefined && authorityRoot
          ? await lookupPublishedIssueTask(authorityRoot, { repository: policy.repository, targetRef: policy.targetRef,
            visibility: policy.visibility, number }) : undefined;
        const scope = { projectRoot: run.projectRoot, baseHead: run.baseHead, policy, expectedTaskId: run.taskId };
        const [previous, next] = await Promise.all([
          previousSelector ? resolveRepositoryNativeLineageBinding({ ...scope, selector: previousSelector }) : undefined,
          resolveRepositoryNativeLineageBinding({ ...scope, selector: external_task_ref }),
        ]);
        const sameLineage = previous?.status === "mapped" && next.status === "mapped" && previous.selector.key === next.selector.key &&
          previous.expectedIssueNodeId === next.expectedIssueNodeId && previous.plan.sha256 === next.plan.sha256;
        if (!sameLineage && (!existingIssue || existingIssue.taskId !== run.taskId)) {
          throw new Error("resume issue selector conflicts with the existing task association");
        }
      }
    }
    if (plan_reference && run.policy.repositoryNative) {
      const previousPlan = (await store.intentRecord(run.intentId))?.planReference;
      if (previousPlan?.sha256 !== plan_reference.sha256) throw new Error("resume plan reference conflicts with the existing signed plan");
    }
    if (target_branch && run.branch !== target_branch) throw new Error("resume target branch conflicts with the existing worktree");
    if (run.status !== "paused" && run.status !== "green" && run.sessionId !== session_id) {
      const interruption = await store.sessionInterruptionStatus(run.intentId, run.sessionId);
      if (!interruption.canRecover || !interruption.selectors) throw new Error("run is active in another session; its owner must pause before handoff (no verified interruption)");
      await store.recoverInterruptedSession({ ...interruption.selectors,
        summary: "Client interruption detected while resuming the retained task",
        nextSteps: ["Resume the same run and worktree from its signed handoff; preserve unfinished task work and prior evidence"] });
    }
  }
  let targetOid: string | undefined = hosted_base ? await hostedHead() : undefined;
  if (target_branch && !resume_of) {
    targetOid = await git(["rev-parse", "--verify", `refs/heads/${target_branch}^{commit}`], project_root);
    await repositoryIdentity(project_root, target_branch, targetOid);
  }
  const commonGitDir = task_id && !resume_of ? path.resolve(await git(["rev-parse", "--path-format=absolute", "--git-common-dir"], project_root)) : undefined;
  const intentId = commonGitDir && task_id ? scopedTaskIntentId(commonGitDir, task_id, target_branch) : source ? hookIntentId(source.id) : `intent-${randomUUID()}`;
  const selected = { intentId, ...(source ? { sourceRequestId: source.id } : {}), issuedAt: source?.recordedAt ?? new Date().toISOString(), sessionId: session_id, turnId: turn_id, projectRoot: path.resolve(project_root), prompt,
    ...(task_id ? { taskId: task_id } : {}), ...(resume_of ? { resumeOf: resume_of } : newIntentDisplay(intentId, task_id, task_title, milestone)),
    ...(hosted_base ? { hostedRef: hosted_base.ref, targetOid } : targetOid ? { targetBranch: target_branch, targetOid } : {}), ...references };
  return commonGitDir ? store.claimScopedTaskIntent({ ...selected, commonGitDir }) : selected;
  });
  const intentId = issued.intentId; resume_of = issued.resumeOf;
  // Pre-instruction receipts bound the first source through the signed turn receipt and issuance time.
  const legacySource = source && !source.parentSourceId && issued.sourceRequestId === undefined &&
    issued.issuedAt === source.recordedAt && issued.prompt === source.originalText;
  if (!resume_of && (issued.sessionId !== session_id || issued.turnId !== turn_id || (source && !legacySource && issued.sourceRequestId !== source.id))) {
    return { intent_id: intentId, intent: formatIntentDisplay(issued), existing_owner: true,
      next_action: issued.consumed ? "Resume the existing task through its signed handoff when ownership allows." :
        "The initial Begin belongs to the recorded owner. Continue its original request or establish an authorized handoff." };
  }
  const prior = resume_of ? await store.status(resume_of) : undefined;
  await store.recordUserRequest({ projectRoot: issued.projectRoot, sessionId: issued.sessionId, turnId: issued.turnId, prompt: issued.prompt, source: source ? "UserPromptSubmit" : "client-adapter", sourceRecordedAt: source?.recordedAt ?? issued.issuedAt, sourceIntentId: intentId, intentId: resume_of ?? intentId, taskId: prior?.taskId ?? issued.taskId, targetBranch: prior?.targetBranch ?? issued.targetBranch, requestKind: request_kind });
  const user_request = await store.userRequests({ projectRoot: issued.projectRoot, intentId: resume_of ?? intentId });
  if (!legacySource) await store.recordUserAuthorization({ projectRoot: project_root, sessionId: session_id, turnId: turn_id, prompt, intentId: resume_of ?? intentId,
    taskId: prior?.taskId ?? issued.taskId ?? task_id, ...(source ? { source: source.source, sourceRequestId: source.id, recordedAt: source.recordedAt,
      instructionSequence: source.instructionSequence } : { source: "client-adapter" }) });
  const displayed = resume_of ? await store.intentRecord?.(resume_of) : issued;
  return { intent_id: intentId, intent: formatIntentDisplay(displayed ?? { intentId: resume_of ?? intentId, projectRoot: issued.projectRoot, taskId: prior?.taskId }), user_request,
    ...(lineagePlanPath && !resume_of ? { plan_paths: [lineagePlanPath] } : {}),
    ...(resume_of ? { resume_instruction: `Call captain_resume_implementation with resume_intent_id=${intentId}.` } : { begin_instruction: `Call captain_begin_implementation with intent_id=${intentId}.` }) };
}
async function bindClientOwner(store: LifecycleStore, run: { intentId: string; sessionId: string }, client: ClientOwnerArgs) {
  if (client.client_pid !== undefined) {
    const owner = await captureClientSessionOwner(client.client_pid, client.close_token_hash);
    await store.bindSessionOwner(run.intentId, run.sessionId, owner);
  }
}
export type CaptainCommitArgs = { intent_id: string; paths: string[]; subject: string; task_outcome?: "Implements" | "Completes" | "Needs-QA"; final: boolean; breaking_description?: string };
export type CaptainResumeDependencies = { assertWorktreeBinding: typeof assertWorktreeBinding; git: typeof git; commitEvidence: typeof commitEvidence; continuityDataRoot?: string; readNativeIssue?: NativeIssueReader; readNativeProject?: NativeProjectReader };
const resumeDependencies: CaptainResumeDependencies = { assertWorktreeBinding, git, commitEvidence };
export async function captainResume(store: LifecycleStore, resumeIntentId: string, dependencies: CaptainResumeDependencies = resumeDependencies, client: ClientOwnerArgs = {}) {
  if (client.close_token_hash && client.client_pid === undefined) throw new Error("client close capability requires a real client PID");
  const run = await store.resumeTarget(resumeIntentId), prepared = run.preparedCommit;
  const reconciliation = dependencies.continuityDataRoot ? await observeStartupContinuity(dependencies.continuityDataRoot, run.projectRoot) : undefined;
  let recoverCandidate = false;
  if (run.terminalCommit && prepared) {
    await store.completedCommitFor(run.intentId, preparedRequest(prepared));
  } else if (prepared) {
    const binding = await dependencies.assertWorktreeBinding(run.worktreePath, run.branch, run.commonGitDir, undefined, false, run.gitDir);
    recoverCandidate = binding.head === prepared.candidate;
    if (binding.head !== prepared.preCommitHead && binding.head !== prepared.candidate) {
      const firstParent = (await dependencies.git(["rev-list", "--first-parent", "--reverse", `${run.baseHead}..${binding.head}`], run.worktreePath)).split(/\r?\n/).filter(Boolean);
      if (!firstParent.includes(prepared.candidate)) throw new Error("prepared candidate is not retained in the advanced first-parent history");
      const candidateVerification = {
        tree: await dependencies.git(["rev-parse", `${prepared.candidate}^{tree}`], run.worktreePath),
        subject: await dependencies.git(["show", "-s", "--format=%s", prepared.candidate], run.worktreePath)
      };
      const evidence = await dependencies.commitEvidence(run.worktreePath, run.baseHead, run.policy, run.taskId, run.preparedMerges, run.committedState?.head);
      await store.recoverAdvancedPreparedCommit(run.intentId, evidence, firstParent, candidateVerification);
    }
  }
  const resumed = await store.resume(resumeIntentId);
  await bindClientOwner(store, resumed, client);
  const current = recoverCandidate && prepared && resumed.preparedCommit ? await captainCommit(store, {
    intent_id: resumed.intentId, paths: prepared.paths, subject: prepared.subject,
    task_outcome: prepared.taskOutcome, final: prepared.final, breaking_description: prepared.breakingDescription,
  }) : await store.status(resumed.intentId);
  const observed = resumed.checkpoint;
  const checkpoint = current.revision === resumed.revision ? observed ?? current.checkpoint : checkpointStatus(current,
    observed?.observed_head && observed.observed_tree ? { head: observed.observed_head, tree: observed.observed_tree,
      status: observed.worktree === "dirty" ? "dirty" : "" } : undefined);
  if (dependencies.continuityDataRoot) invalidateRepositoryContinuity(dependencies.continuityDataRoot, run.commonGitDir);
  const [nativeIssue, nativeEvidence] = await Promise.all([
    observeSignedTaskIssue(store, current, dependencies.readNativeIssue, dependencies.continuityDataRoot, dependencies.readNativeProject),
    observeNativeEvidence(store, current, dependencies.continuityDataRoot),
  ]);
  return { ...current, ...(checkpoint ? { checkpoint } : {}), ...(reconciliation ? { reconciliation } : {}), ...(nativeIssue ? { native_issue: nativeIssue } : {}),
    ...(nativeEvidence ? { native_evidence: nativeEvidence } : {}),
    ...(resumed.storage_compaction ? { storage_compaction: resumed.storage_compaction } : {}) };
}
export type CaptainCommitDependencies = { applyPreparedCommit: typeof applyPreparedCommit; assertWorktreeBinding: typeof assertWorktreeBinding; commitAtomic: typeof commitAtomic; commitEvidence: typeof commitEvidence; reconcilePreparedCommit: typeof reconcilePreparedCommit };
const commitDependencies: CaptainCommitDependencies = { applyPreparedCommit, assertWorktreeBinding, commitAtomic, commitEvidence, reconcilePreparedCommit };
export async function captainCommit(store: LifecycleStore, { intent_id, paths, subject, task_outcome, final, breaking_description }: CaptainCommitArgs, dependencies: CaptainCommitDependencies = commitDependencies) {
  if (!final && task_outcome === "Completes") throw new Error("an intermediate phase commit cannot complete the governed task");
  const request = { paths, subject, taskOutcome: task_outcome, final, ...(breaking_description !== undefined ? { breakingDescription: breaking_description } : {}) }, completed = await store.completedCommitFor(intent_id, request);
  if (completed) return completed;
  let run = await store.status(intent_id);
  if (run.preparedCommit && run.status === "paused") throw new Error("resume the signed task before reconciling its prepared commit");
  if (run.preparedCommit && JSON.stringify(preparedRequest(run.preparedCommit)) !== JSON.stringify(request))
    throw new Error("a prepared commit is already active; recover it with the exact approved commit request before committing new work");
  const operationToRecover = run.preparedCommit ? await store.commitOperationFor(intent_id, request) : undefined;
  if (run.preparedCommit && operationToRecover) {
    const bound = await dependencies.assertWorktreeBinding(run.worktreePath, run.branch, run.commonGitDir, undefined, false, run.gitDir);
    if (![run.preparedCommit.preCommitHead, run.preparedCommit.candidate].includes(bound.head))
      throw new Error("prepared commit recovery found a branch HEAD outside the signed transition");
  }
  const mutation = run.preparedCommit && run.mutationOperation
    ? run.mutationOperation
    : await store.acquireWorktreeMutation(intent_id, "commit", request);
  if (mutation.kind !== "commit") throw new Error("prepared commit recovery is fenced by another worktree operation");
  await store.assertWorktreeMutation(intent_id, mutation);
  run = await store.status(intent_id);
  if (!run.preparedCommit) {
    const settled = await store.completedCommitFor(intent_id, request);
    if (settled) {
      if (settled.mutationOperation?.leaseToken === mutation.leaseToken) return store.releaseWorktreeMutation(intent_id, mutation);
      return settled;
    }
    if (operationToRecover) throw new Error("prepared commit changed during recovery; inspect authoritative status before retrying");
  }
  const evidence = () => dependencies.commitEvidence(run.worktreePath, run.baseHead, run.policy, run.taskId, run.preparedMerges, run.accountedCommit?.head ?? run.committedState?.head);
  let ownedCommitLeaseToken: string | undefined;
  try {
    if (run.preparedCommit) {
      const prepared = run.preparedCommit, operation = operationToRecover ?? await store.commitOperationFor(intent_id, request);
      if (JSON.stringify(prepared.paths) !== JSON.stringify(paths) || prepared.subject !== subject || prepared.taskOutcome !== task_outcome || prepared.final !== final || prepared.breakingDescription !== breaking_description) throw new Error("prepared commit recovery requires the exact approved commit request");
      const binding = await dependencies.assertWorktreeBinding(run.worktreePath, run.branch, run.commonGitDir, undefined, false, run.gitDir);
      if (binding.head === prepared.preCommitHead) await dependencies.applyPreparedCommit(run.worktreePath, prepared, run.branch, run.commonGitDir, run.gitDir, async value => { await store.assertWorktreeMutation(intent_id, mutation); await store.assertPreparedCommitAuthority(intent_id, value, operation); });
      else if (binding.head === prepared.candidate) {
        const inspect = () => dependencies.reconcilePreparedCommit(run.worktreePath, prepared, run.branch, run.commonGitDir, run.gitDir, true);
        const pending = await inspect();
        const commit = await evidence();
        if (!prepared.scopedPaths && pending && hasPendingCommitChanges(pending)) {
          return await store.recoverDirtyPreparedCommit(intent_id, operation, mutation, commit, inspect);
        }
        return await store.recordCommit(intent_id, commit, prepared.final);
      }
      else throw new Error("prepared commit recovery found a branch HEAD outside the signed transition");
      return await store.recordCommit(intent_id, await evidence(), prepared.final);
    }
    const operation = await store.acquireCommitOperation(intent_id, request);
    ownedCommitLeaseToken = operation.leaseToken;
    run = await store.status(intent_id); const expectedHead = executionHead(run);
    const written = await dependencies.commitAtomic(run.worktreePath, paths, subject, task_outcome, run.taskId, run.policy.commit, run.preparedMerges, run.branch, run.commonGitDir, expectedHead, run.gitDir, prepared => store.recordPreparedCommit(intent_id, { ...prepared, paths, subject, taskOutcome: task_outcome, final, ...(breaking_description !== undefined ? { breakingDescription: breaking_description } : {}) }, operation).then(() => undefined), prepared => store.discardPreparedCommit(intent_id, prepared.candidate).then(() => undefined), undefined, async prepared => { await store.assertWorktreeMutation(intent_id, mutation); await store.assertPreparedCommitAuthority(intent_id, prepared, await store.commitOperationFor(intent_id, request)); }, breaking_description, true, run.policy.commit?.mode === "branch_driven" ? run.runId : undefined, !final);
    const commit = await evidence();
    if (written && !written.scopedPaths && !commit.clean && written.candidate === commit.head && written.tree === commit.tree)
      throw new PreparedCommitCleanError(written.candidate, await dependencies.reconcilePreparedCommit(run.worktreePath, written, run.branch, run.commonGitDir, run.gitDir, true));
    return await store.recordCommit(intent_id, commit, final);
  } catch (error) {
    if (error instanceof PreparedCommitCleanError) await store.recordPreparedCommitCleanFailure(intent_id, error.candidate, error.pending);
    const latest = await store.status(intent_id);
    if (ownedCommitLeaseToken && !latest.preparedCommit && latest.commitOperation?.leaseToken === ownedCommitLeaseToken)
      await store.discardCommitOperation(intent_id, latest.commitOperation);
    const afterDiscard = await store.status(intent_id); if (!afterDiscard.preparedCommit && afterDiscard.mutationOperation?.leaseToken === mutation.leaseToken) await store.releaseWorktreeMutation(intent_id, mutation);
    throw error;
  }
}
function dirtyCommitReply(run: Run, args?: CaptainCommitArgs) {
  const options = args ? { paths: args.paths, subject: args.subject, taskOutcome: args.task_outcome, final: args.final, breakingDescription: args.breaking_description } : undefined;
  const requestHash = options ? commitRequestSha256(options) : undefined;
  const recorded = run.evidence.filter(event => event.kind === "dirty_prepared_commit_recovered"
    && (requestHash ? event.requestSha256 === requestHash : event.candidate === run.accountedCommit?.head)).at(-1);
  if (!recorded) return;
  return {
    candidate: recorded.candidate, transaction: "git_write_accounted", original_clean_check: recorded.originalCleanCheck,
    recovery_clean_check: "failed", closeout_eligible: false, observed_at: recorded.observedAt, pending_changes: recorded.pending,
    next_action: "Review the preserved changes and commit only separately scoped work with captain_commit. Require a clean post-commit check before proof or closeout.",
  };
}

async function pendingCommitReply(run: Run) {
  const prepared = run.preparedCommit;
  if (!prepared) return;
  const observation = run.evidence.filter(item => item.kind === "prepared_commit_clean_check" && item.candidate === prepared.candidate).at(-1);
  const history = { candidate: prepared.candidate, expected_parent: prepared.preCommitHead, transaction: "prepared",
    original_clean_check: run.terminalCommit ? (run.terminalCommit.dirtyRecovery?.originalCleanCheck ?? (run.terminalCommit.commit.clean ? "passed" : "unobserved")) : observation?.result ?? "unobserved",
    closeout_eligible: false };
  let head: string | undefined;
  try {
    head = (await assertWorktreeBinding(run.worktreePath, run.branch, run.commonGitDir, undefined, false, run.gitDir)).head;
    if (head !== prepared.candidate && head !== prepared.preCommitHead) throw new Error("branch HEAD lies outside the signed parent/candidate transition");
    const gitWrite = head === prepared.candidate;
    const pending = gitWrite ? await reconcilePreparedCommit(run.worktreePath, prepared, run.branch, run.commonGitDir, run.gitDir, true) : undefined;
    return {
      ...history, git_write_observed: gitWrite, ...(pending ? { pending_changes: pending } : {}),
      next_action: run.status === "paused" ? { tool: "captain_issue_intent", arguments: { action: "resume", resume_of: run.intentId, project_root: run.projectRoot },
        caller_arguments: ["session_id", "turn_id", "prompt"], then: "captain_resume_implementation" }
        : { tool: "captain_commit", arguments: { intent_id: run.intentId, paths: prepared.paths, subject: prepared.subject, task_outcome: prepared.taskOutcome,
          final: prepared.final, breaking_description: prepared.breakingDescription } },
    };
  } catch (error) {
    return { ...history, actual_head: head, git_write_observed: null, binding_failure: (error as Error).message,
      next_action: "Inspect the exact bound worktree and retained preparation. Retry only after resolving the binding mismatch." };
  }
}
export type CaptainMergeDependencies = { prepareMerge: typeof prepareMerge; abortMerge: typeof abortMerge; preparedMergeState: typeof preparedMergeState; assertWorktreeBinding: typeof assertWorktreeBinding; reconcilePreparedMerge: typeof reconcilePreparedMerge };
const mergeDependencies: CaptainMergeDependencies = { prepareMerge, abortMerge, preparedMergeState, assertWorktreeBinding, reconcilePreparedMerge };
export async function captainReconcileAuthorizedCommit(store: LifecycleStore, { intent_id, paths, subject, task_outcome, final, breaking_description }: CaptainCommitArgs, dependencies: Pick<CaptainCommitDependencies, "assertWorktreeBinding" | "commitEvidence"> & { git?: typeof git } = commitDependencies) {
  const run = await store.status(intent_id);
  await dependencies.assertWorktreeBinding(run.worktreePath, run.branch, run.commonGitDir, undefined, true, run.gitDir);
  const request = { paths, subject, taskOutcome: task_outcome, final, ...(breaking_description !== undefined ? { breakingDescription: breaking_description } : {}) };
  const evidence = await dependencies.commitEvidence(run.worktreePath, run.baseHead, run.policy, run.taskId, run.preparedMerges, run.committedState?.head);
  if (run.policy.commit?.mode === "branch_driven" || breaking_description !== undefined) {
    const message = await (dependencies.git ?? git)(["show", "-s", "--format=%B", evidence.head], run.worktreePath);
    const descriptions = [...message.matchAll(/^BREAKING(?: CHANGE|-CHANGE):[ \t]*(.+)$/gm)].map(match => match[1].trim());
    if (descriptions.length !== (breaking_description === undefined ? 0 : 1) || (breaking_description !== undefined && descriptions[0] !== breaking_description)) throw new Error("reconciled commit breaking description differs from signed request");
  }
  return store.reconcileAuthorizedCommit(intent_id, request, evidence);
}
export async function captainPrepareMerge(store: LifecycleStore, { intent_id, commit_oid, strategy }: { intent_id: string; commit_oid: string; strategy: "ort" | "ours" }, dependencies: CaptainMergeDependencies = mergeDependencies) {
  const mutation = await store.acquireWorktreeMutation(intent_id, "merge", { commitOid: commit_oid, strategy });
  try {
    const run = await store.status(intent_id); if (run.phase !== "implement") throw new Error(`merge preparation requires implement phase, found ${run.phase}`); const expectedHead = executionHead(run);
    const result = await dependencies.prepareMerge(run.worktreePath, commit_oid, strategy, prepared => store.recordPreparedMerge(intent_id, prepared).then(() => undefined), prepared => store.discardPreparedMerge(intent_id, prepared).then(() => undefined), run.branch, run.commonGitDir, expectedHead, run.gitDir, undefined, mutation.leaseToken, prepared => store.assertPreparedMergeAuthority(intent_id, prepared, mutation));
    await store.releaseWorktreeMutation(intent_id, mutation); return result;
  } catch (error) { const latest = await store.status(intent_id); if (!latest.preparedMerges?.some(value => value.operationToken === mutation.leaseToken) && latest.mutationOperation?.leaseToken === mutation.leaseToken) await store.releaseWorktreeMutation(intent_id, mutation); throw error; }
}
export async function captainAbortMerge(store: LifecycleStore, { intent_id }: { intent_id: string }, dependencies: CaptainMergeDependencies = mergeDependencies) {
  const run = await store.status(intent_id), prepared = run.preparedMerges?.at(-1); if (!prepared) throw new Error("no signed prepared merge is available to abort");
  await dependencies.assertWorktreeBinding(run.worktreePath, run.branch, run.commonGitDir, prepared.preMergeHead, false, run.gitDir); const state = await dependencies.preparedMergeState(run.worktreePath, prepared); if (state === "clean") throw new Error("signed merge is still at clean pre-merge recovery; retry the exact captain_prepare_merge request before aborting"); if (state !== "pinned") throw new Error("prepared merge worktree state diverged from its signed authority");
  const mutation = await store.takeOverPreparedMergeForAbort(intent_id, prepared, true);
  await dependencies.abortMerge(run.worktreePath, prepared, value => store.assertPreparedMergeAuthority(intent_id, value, mutation, "abort"));
  const discarded = await store.discardPreparedMerge(intent_id, prepared); await store.releaseWorktreeMutation(intent_id, mutation); return discarded;
}
export async function startCaptainMcp() {
const loadedAt = new Date().toISOString();
const entrySha256 = "sha256:" + createHash("sha256").update(readFileSync(fileURLToPath(import.meta.url))).digest("hex");
const { authorityRoot } = await import(new URL("../scripts/hook-control.mjs", import.meta.url).href);
const dataRoot: string = authorityRoot();
const operatorDiagnostics = process.env.CAPTAIN_DIAGNOSTIC_SCOPE === "operator";
const checkpointMetrics = createCheckpointObserver(process.env.CAPTAIN_METRICS_CONFIG, dataRoot);
const store = new LifecycleStore(dataRoot, gateRunner, sourceState, {
  probeSessionOwner, retainedStorage: createRetainedLifecycleStorage(dataRoot),
  ...(checkpointMetrics ? { metrics: checkpointMetrics, afterRunCompleted: checkpointMetrics.task } : {}),
});
const merges = new MergeWorkflowStore(dataRoot, gateRunner);
const branchLeases = new BranchLeaseRecoveryStore(dataRoot);
const finalizations = new BookkeepingFinalizationStore(dataRoot);
const server = new McpServer({ name: "captain-sdlc", version: "0.25.12" });
const runDisplay = async (run: Parameters<typeof formatIntentDisplay>[0]) => {
  const intent = await store.intentRecord(run.intentId).catch(() => undefined);
  return formatIntentDisplay({ ...run, taskTitle: intent?.taskTitle, milestone: intent?.milestone });
};
const reply = (value: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }], structuredContent: value as Record<string, unknown> });
const guarded = <T>(operation: () => Promise<T>) => operation().then(reply).catch((error: Error) => ({ isError: true, content: [{ type: "text" as const, text: error.message }] }));
server.registerTool("captain_runtime_identity", {
  description: "Identify this live Captain MCP process, its package and authority directory.",
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  inputSchema: { include_local_paths: z.boolean().default(false) },
}, async ({ include_local_paths }) => guarded(async () => {
  const { packageIdentity } = await import(new URL("../scripts/release-package.mjs", import.meta.url).href);
  const identity = await packageIdentity(fileURLToPath(new URL("..", import.meta.url)));
  if (identity.serverSha256 !== entrySha256) throw new Error("Captain package changed after this MCP process started. Reconnect to the qualified installation.");
  const { root, ...fingerprints } = identity;
  return { ...fingerprints, pid: process.pid, loadedAt,
    ...(include_local_paths ? { root, authorityRoot: path.resolve(dataRoot) } : {}) };
}));
server.registerTool("captain_runtime_task_compatibility", {
  description: "Check whether this runtime understands an existing signed task. Verify the retained revision chain without changing task ownership, policy or evidence.",
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  inputSchema: { intent_id: z.string().regex(/^[A-Za-z0-9_-]+$/), project_root: z.string().min(1) },
}, async ({ intent_id, project_root }) => guarded(async () => {
  const actual = path.resolve(await git(["rev-parse", "--path-format=absolute", "--git-common-dir"], project_root));
  const run = await store.readRuntimeCompatibleRun(intent_id);
  const expected = path.resolve(run.commonGitDir);
  const matches = process.platform === "win32" ? actual.toLowerCase() === expected.toLowerCase() : actual === expected;
  if (!matches) throw new Error("Signed task belongs to a different repository");
  return { compatible: true, intentId: run.intentId, taskId: run.taskId, runId: run.runId, revision: run.revision,
    schemaVersion: run.schemaVersion, phase: run.phase, status: run.status, worktree: run.worktreePath,
    policySha256: createHash("sha256").update(JSON.stringify(run.policy)).digest("hex") };
}));
server.registerTool("captain_record_external_retirement", {
  description: "Record a captured, signed user approval to retire one registered source integrated outside Captain. Verify exact source, destination and selected local evidence. Startup carries out the signed obligation.",
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  inputSchema: { source_worktree: z.string().min(1), source_head: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/),
    target_worktree: z.string().min(1), target_branch: z.string().min(1), integrated_head: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/),
    authorization_id: z.string().regex(/^[a-f0-9]{64}$/), evidence_paths: z.array(z.string().min(1)).max(32).optional() },
}, async args => guarded(async () => {
  if (!operatorDiagnostics) throw new Error("External retirement reconciliation requires the OS-authorized local operator server.");
  return recordExternalRetirement(dataRoot, args);
}));
const guardedFinalization = <T>(operation: () => Promise<T>, args: { finalization_id?: string; session_id: string; worktree: string }) => operation().then(reply).catch((error: Error) => {
  const finalization_id = args.finalization_id ?? (error instanceof BookkeepingFinalizationError ? error.finalization_id : undefined);
  const next_step = finalization_id ? { tool: "captain_bookkeeping_status", arguments: { finalization_id, session_id: args.session_id, worktree: args.worktree },
    guidance: "Read the retained journal; repair the diagnosed cause and retry the same selection/id. A preflight refusal may have no durable record. Never drop a retained stash automatically." } : undefined;
  return { isError: true, content: [{ type: "text" as const, text: error.message }], structuredContent: { error: error.message,
    ...(finalization_id ? { finalization_id } : {}), ...(next_step ? { next_step } : {}) } };
});
const guardedMerge = <T>(operation: () => Promise<T>, args: { merge_id?: string; session_id: string; target_worktree?: string; target_branch?: string }) => operation().then(reply).catch((error: Error) => {
  const merge_id = args.merge_id ?? (error instanceof MergeWorkflowError ? error.merge_id : undefined);
  const next_step = merge_id ? {
    tool: "captain_merge_status",
    arguments: { merge_id, session_id: args.session_id },
    guidance: "Read the signed source/target bindings and operation_lease recovery context. Repair the diagnosed cause and continue the same authorized operation; lease recovery is separate from abort/reset.",
  } : undefined;
  const target_diagnostic = args.target_worktree && args.target_branch && /target .*(?:leased|clean|dirty|unfinished)/i.test(error.message) ? {
    tool: "captain_merge_target_diagnose",
    arguments: { target_worktree: args.target_worktree, target_ref: `refs/heads/${args.target_branch}`, session_id: args.session_id },
  } : undefined;
  return { isError: true, content: [{ type: "text" as const, text: error.message + (next_step ? "\nInspect captain_merge_status with this same merge_id and session_id." : "") },
    ...(target_diagnostic ? [{ type: "text" as const, text: "Use captain_merge_target_diagnose before trying additional sources for this destination." }] : [])],
    structuredContent: { error: error.message, ...(merge_id ? { merge_id } : {}), ...(next_step ? { next_step } : {}),
      ...(target_diagnostic ? { target_diagnostic } : {}) } };
});
server.registerTool("captain_begin_implementation", { description: "Mandatory first action for implementation requests. Consumes the hook-issued intent and creates or adopts its signed canonical target worktree.", inputSchema: { intent_id: z.string(), objective: z.string(), project_root: z.string(), client_pid: z.number().int().positive().optional(), close_token_hash: z.string().regex(/^[0-9a-f]{64}$/i).optional(), task_id: taskIdSchema.optional(), plan_paths: z.array(z.string().min(1)).optional(), hitl_checks: z.array(z.object({ id: z.string().trim().min(1), criterionId: z.string().trim().min(1), setup: z.string().trim().min(1), action: z.string().trim().min(1), expected: z.string().trim().min(1), evidence: z.string().trim().min(1) })).optional() } }, async args => guarded(async () => {
  const run = await captainBegin(store, args, { ...beginDependencies, storageDataRoot: dataRoot });
  return { ...run, intent: await runDisplay(run), effective_gates: effectiveGateDisclosure(run),
    local_checkpoint: run.checkpoint ?? checkpointStatus(run) };
}));
const externalTaskReferenceSchema = z.object({
  provider: z.string().regex(/^[A-Za-z0-9_-]{1,40}$/), key: z.string().min(1).max(160),
}).strict().refine(({ provider, key }) => provider === "github" && key.includes("/")
  ? /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}#[1-9][0-9]{0,15}$/.test(key)
  : /^[A-Za-z0-9._#-]{1,120}$/.test(key), "Invalid external task selector");
server.registerTool("captain_issue_intent", { description: "Issue or recover an intent for one authenticated instruction. Select source_request_id for a later instruction in the same turn. The signed source supplies the prompt. Supply a concise public task_title suitable for display and a generated Git ref. Use task_id, a canonical configured GitHub issue or resume_of to resume the existing run.", inputSchema: { session_id: z.string().min(1).max(256), turn_id: z.string().min(1).max(256), project_root: z.string().min(1), prompt: z.string().min(1).max(65_536).default("Use signed source"), plan_reference: z.object({ label: z.string().min(1).max(180), sha256: z.string().regex(/^[a-f0-9]{64}$/) }).strict().optional(), external_task_ref: externalTaskReferenceSchema.optional(), task_id: taskIdSchema.optional(), task_title: z.string().max(72).optional(), milestone: z.string().max(72).optional(), resume_of: z.string().optional(), target_branch: z.string().min(1).optional(), hosted_base: z.object({ ref: z.string().min(1), expected_oid: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/) }).strict().optional(), action: z.enum(["start", "resume"]).optional(), request_kind: z.enum(["instruction", "goal"]).optional(), source_request_id: z.string().regex(/^[a-f0-9]{64}$/).optional() } }, async args => guarded(() => captainIssueIntent(store, args, dataRoot, "mcp")));
const interruptionSchema = {
  intent_id: z.string(), session_id: z.string().min(1).max(256),
  expected_run_revision: z.number().int().nonnegative(),
  expected_session_lease_revision: z.number().int().nonnegative(),
  resource_generation: z.string().regex(/^[0-9a-f]{64}$/i),
  summary: z.string().trim().min(1).max(12000),
  next_steps: z.array(z.string().trim().min(1)).min(1),
};
function interruptionArgs(args: { intent_id: string; session_id: string; expected_run_revision: number; expected_session_lease_revision: number; resource_generation: string; summary: string; next_steps: string[] }) {
  return { intentId: args.intent_id, sessionId: args.session_id,
    expectedRunRevision: args.expected_run_revision,
    expectedSessionLeaseRevision: args.expected_session_lease_revision,
    resourceGeneration: args.resource_generation, summary: args.summary, nextSteps: args.next_steps };
}
server.registerTool("captain_bind_session_owner", {
  description: "Bind the current owned logical session to its actual client process, capturing host and process start from the OS. The adapter must supply the client PID, never a temporary MCP/helper PID. Optionally bind a private client-close capability by its SHA256; no owner is inferred from server lifetime.",
  inputSchema: { intent_id: z.string(), session_id: z.string().min(1).max(256), client_pid: z.number().int().positive(), close_token_hash: z.string().regex(/^[0-9a-f]{64}$/i).optional() },
}, async ({ intent_id, session_id, client_pid, close_token_hash }) => guarded(async () => {
  const owner = await captureClientSessionOwner(client_pid, close_token_hash);
  await store.bindSessionOwner(intent_id, session_id, owner);
  return store.sessionInterruptionStatus(intent_id, session_id);
}));
server.registerTool("captain_session_interruption_status", {
  description: "Read-only signed session interruption diagnosis. Return exact recovery selectors and verified client liveness without exposing close tokens or modifying ownership. Unknown, legacy, and foreign host states never mean crashed.",
  inputSchema: { intent_id: z.string(), session_id: z.string().min(1).max(256) },
}, async ({ intent_id, session_id }) => guarded(() => store.sessionInterruptionStatus(intent_id, session_id)));
server.registerTool("captain_recover_interrupted_session", {
  description: "Convert a positively verified stopped client session into a signed pause handoff. Fence the exact run and lease generation; retain run, worktree, dirty work, phase and evidence. Use ordinary resume afterward. Live, foreign, unknown and legacy owners are protected.",
  inputSchema: interruptionSchema,
}, async args => guarded(() => store.recoverInterruptedSession(interruptionArgs(args))));
server.registerTool("captain_record_session_closed", {
  description: "Client adapter notification of logical session close or crash, authenticated by its private pre-bound close token and exact signed ownership generation. This supports closed panels whose host process remains alive and writes the same signed pause handoff.",
  inputSchema: { ...interruptionSchema, owner_token: z.string().min(16).max(1024), reason: z.enum(["closed", "crashed"]) },
}, async args => guarded(() => store.recordSessionClosed({ ...interruptionArgs(args), ownerToken: args.owner_token, reason: args.reason })));

server.registerTool("captain_user_request_status", { annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }, description: "Recollect signed original human objectives and expressed task consent. Reports ambiguity, withdrawal or scope/target mismatch; ordinary session changes do not expire approval. This evidence does not bypass ownership guards or extend consent to unrelated operations.", inputSchema: { project_root: z.string().min(1), intent_id: z.string().min(1), session_id: z.string().optional(), expected_scope_sha256: z.string().regex(/^[a-f0-9]{64}$/).optional(), expected_target_branch: z.string().optional() } }, async args => guarded(() => store.userRequests({ projectRoot: args.project_root, intentId: args.intent_id, sessionId: args.session_id, expectedScopeSha256: args.expected_scope_sha256, expectedTargetBranch: args.expected_target_branch })));
server.registerTool("captain_user_authorization_status", { description: "Retrieve durable approval and revocation receipts, including original user wording, source turn, repository, task and target. External retirement lookup requires the OS-authorized local operator server.", inputSchema: { project_root: z.string().min(1), session_id: z.string().optional(), intent_id: z.string().optional(), operation: z.enum(["implement", "resume", "commit", "merge", "supersede-merge-prep", "external-worktree-retirement", "publish-task-issue", "link-task-project", "publish-task-evidence", "publish-issue-progress"]).optional(), source_branch: z.string().optional(), target_branch: z.string().optional() } }, async args => guarded(async () => {
  if (args.operation === "external-worktree-retirement" && !operatorDiagnostics) throw new Error("External retirement approval lookup requires the OS-authorized local operator server.");
  const result = await store.userAuthorizations({ projectRoot: args.project_root, sessionId: args.session_id, intentId: args.intent_id, operation: args.operation, sourceBranch: args.source_branch, targetBranch: args.target_branch });
  return operatorDiagnostics ? result : { ...result, receipts: result.receipts.filter(receipt => receipt.operation !== "external-worktree-retirement") };
}));
server.registerTool("captain_prepare_documentation", {
  description: "Classify an exact planned or already-dirty documentation scope on the existing owned run. Pin HEAD, preserve captured policy and every proof gate, and record documentation evidence instead of fabricating a failing code test. Code/control changes remain prohibited.",
  inputSchema: { intent_id: z.string(), paths: z.array(z.string().min(1).max(2000)).min(1).max(100), reason: z.string().min(1).max(4000), expected_head: z.string().regex(/^[0-9a-f]{40,64}$/) }
}, async ({ intent_id, paths, reason, expected_head }) => guarded(() => store.prepareDocumentation(intent_id, paths, reason, expected_head)));
server.registerTool("captain_prepare_dependencies", {
  description: "Prepare exact npm dependencies from the owned worktree's committed lockfile before Red. The captured policy selects eligible package roots. Returns a signed verification receipt.",
  inputSchema: {
    intent_id: z.string().regex(/^[A-Za-z0-9_-]+$/),
    session_id: z.string().min(1).max(256),
    package_root: z.string().min(1).max(512),
  },
}, async args => guarded(() => captainPrepareDependencies(store, args)));
const iterationTicketFilter = z.string().min(1).max(512)
  .regex(/^(?:[A-Za-z_][A-Za-z0-9_.]*|node:[A-Za-z0-9][A-Za-z0-9_-]*\.test\.ts:[A-Za-z0-9][A-Za-z0-9 _.,-]{0,239})$/)
  .describe("LOW PowerShell selector or feature node:file.test.ts:exact test title. The signed policy selects the runner.")
  .optional();
server.registerTool("captain_record_red", { description: "Run the trusted ticket test and require it to fail before implementation. Captain feature work requires ticket_filter=node:<file>.test.ts:<exact top-level test title>. Green reuses this selection.", inputSchema: { intent_id: z.string(), ticket_filter: iterationTicketFilter } }, async ({ intent_id, ticket_filter }) => guarded(() => store.recordRed(intent_id, undefined, ticket_filter)));
server.registerTool("captain_run_check", { description: "Run a trusted ticket/smoke/regression check during the implementation loop.", inputSchema: { intent_id: z.string(), scope: z.enum(["ticket", "feature-smoke", "affected-regression"]), ticket_filter: iterationTicketFilter } }, async ({ intent_id, scope, ticket_filter }) => guarded(() => store.runCheck(intent_id, scope, ticket_filter)));
server.registerTool("captain_verify_checkpoint", {
  description: "Verify the exact signed local checkpoint with a captured trusted check. An eligible checkpoint continues the existing authorized draft publication workflow. Full proof, review and integration still require their own gates.",
  inputSchema: { intent_id: z.string(), expected_head: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/),
    scope: z.enum(checkpointScopes),
    ticket_filter: z.string().min(1).max(512).regex(/^[A-Za-z_][A-Za-z0-9_.]*$/).optional() },
}, async ({ intent_id, expected_head, scope, ticket_filter }) => guarded(async () => {
  const run = await store.verifyCheckpoint(intent_id, expected_head, scope, ticket_filter);
  const local_checkpoint = run.checkpoint ?? checkpointStatus(run);
  invalidateRepositoryContinuity(dataRoot, run.commonGitDir);
  const draft = local_checkpoint.verification === "passed" ? await refreshTaskDraft(dataRoot, store, run) : undefined;
  return { ...run, local_checkpoint, ...(draft ? { draft_publication: draft } : {}) };
}));
  server.registerTool("captain_resume_implementation", { description: "Consume a hook-issued resume token for the same governed run. Account for an exact already-written prepared commit and report an outstanding clean check while preserving later edits.", inputSchema: { resume_intent_id: z.string(), client_pid: z.number().int().positive().optional(), close_token_hash: z.string().regex(/^[0-9a-f]{64}$/i).optional() } }, async ({ resume_intent_id, client_pid, close_token_hash }) => guarded(async () => {
    const run = await captainResume(store, resume_intent_id, { ...resumeDependencies, continuityDataRoot: dataRoot }, { client_pid, close_token_hash });
    const recovery = dirtyCommitReply(run) ?? await pendingCommitReply(run);
    const draft = await refreshTaskDraft(dataRoot, store, run, { progress: "resumed", verifiedHead: null });
    return { ...run, intent: await runDisplay(run), effective_gates: effectiveGateDisclosure(run),
      local_checkpoint: run.checkpoint ?? checkpointStatus(run),
      ...(draft ? { draft_publication: draft } : {}), ...(recovery ? { commit_recovery: recovery } : {}) };
  }));
  server.registerTool("captain_pause_implementation", { description: "Write a signed handoff and release session ownership only for an actual execution limit, explicit human stop, pending human review, or demonstrated external blocker. Keep working when an authorized next action exists; do not self-pause after one rejected tool call. Optionally supply a blocker task to start next.", inputSchema: { intent_id: z.string(), summary: z.string().min(1).max(4000), next_steps: z.array(z.string().min(1).max(1000)).min(1).max(20), blockers: z.array(z.string().min(1).max(1000)).max(20).optional(), plan_path: z.string().max(2000).optional(), phase_label: z.string().max(500).optional(), completed_steps: z.array(z.string().min(1).max(1000)).max(50).optional(), context: z.string().max(12000).optional(), redirect_task: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._#-]*$/).optional() } }, async ({ intent_id, summary, next_steps, blockers, plan_path, phase_label, completed_steps, context, redirect_task }) => guarded(async () => {
    const handoff = await store.pause(intent_id, { summary, nextSteps: next_steps, blockers, planPath: plan_path,
      phaseLabel: phase_label, completedSteps: completed_steps, context, redirectTask: redirect_task });
    const run = await store.status(intent_id);
    invalidateRepositoryContinuity(dataRoot, run.commonGitDir);
    const draft = await refreshTaskDraft(dataRoot, store, run, { progress: "paused", verifiedHead: null });
    return { ...handoff, local_checkpoint: handoff.checkpoint ?? checkpointStatus(run, handoff.worktreeState),
      ...(draft ? { draft_publication: draft } : {}) };
  }));
server.registerTool("captain_link_blocker", {
  description: "As the active blocker owner, associate the exact paused parent and active same-repository blocker. Reuses an existing signed link on retry.",
  inputSchema: {
    blocked_intent_id: z.string().regex(/^[A-Za-z0-9_-]+$/),
    blocker_intent_id: z.string().regex(/^[A-Za-z0-9_-]+$/),
    session_id: z.string().min(1).max(256),
  },
}, async args => guarded(() => store.linkBlocker(args.blocked_intent_id, args.blocker_intent_id, args.session_id)));
server.registerTool("captain_doctor", {
  description: "List unfinished Captain runs and a page of paused handoffs. Pass next_handoff_offset as handoff_offset for more. Use captain_user_request_status for a selected task's original request.",
  inputSchema: { handoff_offset: z.number().int().nonnegative().optional() },
}, async ({ handoff_offset }) => guarded(() => captainDoctor(store, handoff_offset)));
server.registerTool("captain_migrate_plan_state", { description: "Migrate explicitly selected Markdown plans to Captain's bounded work-state block. This is the same backend used by the Captain dashboard and Codex skill.", inputSchema: { intent_id: z.string(), plan_paths: z.array(z.string().min(1).max(2000)).min(1).max(100) } }, async ({ intent_id, plan_paths }) => guarded(() => store.migratePlanState(intent_id, plan_paths)));
server.registerTool("captain_begin_diagnose", {
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  description: "Read-only diagnosis of an exact caller-owned Begin intent and target lease. Authenticates existing signed records without migration, repair, key creation or lease release; foreign/missing ownership is generic and legacy owners require separate supported recovery.",
  inputSchema: { intent_id: z.string().regex(/^[A-Za-z0-9_-]+$/), session_id: z.string().min(1).max(256), project_root: z.string().min(1), target_worktree: z.string().min(1), target_branch: z.string().min(1) }
}, async args => guarded(() => store.diagnoseBegin(args)));
server.registerTool("captain_cancel_failed_begin", {
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  description: "Cancel only an exact authenticated terminal pre-workspace Begin after its logical request has returned and the caller confirms no same-intent attempt is active or planned. Uses a shared signed attempt gate and exact target-lease generation; never changes Git refs or retires progressed work.",
  inputSchema: {
    intent_id: z.string().regex(/^[A-Za-z0-9_-]+$/),
    session_id: z.string().min(1).max(256),
    project_root: z.string().min(1),
    target_worktree: z.string().min(1),
    target_branch: z.string().min(1),
    expected_lease_revision: z.number().int().nonnegative(),
    resource_generation: z.string().regex(/^[0-9a-f]{64}$/i),
    confirm_owner_stopped: z.boolean(),
  },
}, async args => guarded(() => captainCancelFailedBegin(store, args)));
const branchLeaseBindingSchema = {
  project_root: z.string().min(1), target_worktree: z.string().min(1),
  target_branch: z.string().min(1), session_id: z.string().min(1).max(256)
};
server.registerTool("captain_branch_lease_diagnose", {
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  description: "Authenticate an exact target branch lease and diagnose strict orphan eligibility without writes. Return opaque generation/HEAD selectors; surviving authority, task workspaces, active/foreign owners and unfinished Git operations remain protected.",
  inputSchema: branchLeaseBindingSchema
}, async args => guarded(() => branchLeases.diagnose(args)));
server.registerTool("captain_failed_begin_lease_diagnose", {
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  description: "Read-only full verification of a failed pre-workspace Begin reservation using its original signed root/session graph and the actual current target binding separately. Return exact operator-revocation selectors only when no task worktree, progressed work or active attempt exists.",
  inputSchema: branchLeaseBindingSchema
}, async args => guarded(() => branchLeases.diagnoseFailedBegin(args)));
server.registerTool("captain_repossess_failed_begin", {
  description: "Under explicit operator repossession direction, revoke only a fully verified unstarted failed Begin reservation and release its exact branch-lease generation. Preserve original records and both existing worktrees; never assert the original client stopped or adopt progressed/active work. Publish the standard cancellation fence for older supported runtimes.",
  inputSchema: { ...branchLeaseBindingSchema,
    old_intent_id: z.string().regex(/^[A-Za-z0-9_-]+$/),
    expected_lease_revision: z.number().int().nonnegative().nullable(),
    resource_generation: z.string().regex(/^[0-9a-f]{64}$/i),
    expected_head: z.string().regex(/^[0-9a-f]{40,64}$/i),
    reason: z.string().trim().min(1).max(4000), user_authorization: z.string().trim().min(1).max(4096)
  }
}, async args => guarded(() => {
  if (!operatorDiagnostics) throw new Error("Failed Begin repossession requires the operator server and explicit direction.");
  return branchLeases.repossessFailedBegin(args);
}));
server.registerTool("captain_repossess_branch_lease", {
  description: "Record explicit operator-directed repossession and release only the diagnosed orphan legacy branch reservation generation. Preserve the same worktrees, Git refs/files and old evidence. Never assert an unknown owner stopped; refuse surviving ownership and stale selectors, and fence the retired intent from later Begin.",
  inputSchema: { ...branchLeaseBindingSchema,
    old_intent_id: z.string().regex(/^[A-Za-z0-9_-]+$/),
    expected_lease_revision: z.number().int().nonnegative().nullable(),
    resource_generation: z.string().regex(/^[0-9a-f]{64}$/i),
    expected_head: z.string().regex(/^[0-9a-f]{40,64}$/i),
    reason: z.string().trim().min(1).max(4000), user_authorization: z.string().trim().min(1).max(4096)
  }
}, async args => guarded(() => {
  if (!operatorDiagnostics) throw new Error("Branch repossession requires the operator server and explicit direction.");
  return branchLeases.repossess(args);
}));

server.registerTool("captain_merge_diagnose", {
  description: "Find this caller session's signed merge operations for one exact source/target pair. Use captain_merge_target_diagnose first for a blocked destination or a queue sharing one destination. A miss here does not establish absence of an owning operation.",
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  inputSchema: { session_id: z.string().min(1).max(256), source_worktree: z.string().min(1), target_worktree: z.string().min(1), target_branch: z.string().min(1) }
}, async args => guarded(() => merges.diagnose(args)));
server.registerTool("captain_merge_target_diagnose", {
  description: "Read-only destination preflight. Start with the target checkout and full refs/heads/ ref. Optionally include the waiting source refs once. Report the authenticated branch lease, coverage and independent checkout dirt. Private task details require the OS-authorized local operator diagnostic.",
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  inputSchema: { target_worktree: z.string().min(1), target_ref: z.string().min(1),
    session_id: z.string().min(1).max(256).optional(), source_refs: z.array(z.string().min(1)).max(256).optional() },
}, async args => guarded(() => diagnoseMergeTarget(dataRoot, args, { operator: operatorDiagnostics })));
server.registerTool("captain_repository_audit", {
  description: "Reconcile authorized Git, signed task, publication and retirement evidence without an implementation intent. Use an operator-owned transport for repository-wide access. Restricted or unavailable sources report null inventories and explicit coverage. Supply the full integration ref when known. Hosted inspection queries the configured GitHub origin.",
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  inputSchema: { checkout: z.string().min(1), target_ref: z.string().min(1).optional(), session_id: z.string().min(1).max(256).optional(),
    hosted: z.boolean().optional(), inventory_roots: z.array(z.string().min(1)).max(20).optional() },
}, async ({ hosted, inventory_roots, ...args }) => guarded(() => reconcileRepository(dataRoot, args, { operator: operatorDiagnostics, hosted, recoveryRoots: inventory_roots })));
server.registerTool("captain_intent_lookup", {
  description: "Resolve an intent in its repository by full ID, unique prefix, task label, branch or worktree. Cross-session evidence requires an operator-owned server or the local CLI.",
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  inputSchema: { checkout: z.string().min(1), query: z.string().min(1).max(512) },
}, async args => guarded(() => lookupRepositoryIntent(dataRoot, args, operatorDiagnostics)));
const draftOid = z.string().regex(/^[a-f0-9]{40}$/);
const sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);
const nativeCheckpointSchema = z.object({ head: draftOid, tree: draftOid, command_sha256: z.string().regex(/^[a-f0-9]{64}$/) }).strict();
const nativeCheckpoint = (checkpoint: z.infer<typeof nativeCheckpointSchema>) =>
  ({ head: checkpoint.head, tree: checkpoint.tree, commandSha256: checkpoint.command_sha256 });
server.registerTool("captain_project_task_evidence", {
  description: "Read a compact projection of an exact signed Captain verification attempt from a retained checkout of the same repository.",
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  inputSchema: { checkout: z.string().min(1), intent_id: z.string().min(1), receipt_index: z.number().int().nonnegative() },
}, async args => guarded(async () => {
  const run = await store.readHistoricalRun(args.intent_id);
  const common = await git(["--no-optional-locks", "rev-parse", "--path-format=absolute", "--git-common-dir"], args.checkout);
  const sameRepository = process.platform === "win32"
    ? path.resolve(common).toLowerCase() === path.resolve(run.commonGitDir).toLowerCase()
    : path.resolve(common) === path.resolve(run.commonGitDir);
  if (!sameRepository) throw new Error("Evidence attempt belongs to another local Git repository");
  return projectCaptainEvidenceAttempt(run, args.receipt_index, "1");
}));
const issuePublicationBindings = createIssuePublicationBindings(dataRoot, store);
const projectMembershipBindings = createProjectMembershipBindings(dataRoot, store);
const issueProgressBindings = createIssueProgressBindings(dataRoot, store, { host: nativeGitHub.issueProgress });
const evidenceBindings = createTaskEvidenceBindings(dataRoot, store);
const captureFileSchema = z.object({ path: z.string().min(1).max(240), source_path: z.string().min(1).max(240),
  sha256: sha256Schema, byte_length: z.number().int().nonnegative().max(9_000_000), media_type: z.string().min(1).max(96),
  encoding: z.string().min(1).max(32), visibility: z.enum(["public-safe", "private", "local-only"]), required: z.boolean() }).strict();
server.registerTool("captain_archive_task_evidence", {
  description: "Preserve exact selected task evidence through the configured local CAP-001 reference archive.",
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  inputSchema: { intent_id: z.string().min(1), session_id: z.string().min(1).max(256),
    captures: z.array(z.object({ source_path: z.string().min(1).max(240), sha256: sha256Schema,
      byte_length: z.number().int().nonnegative().max(9_000_000) }).strict()).min(1).max(32) },
}, async args => guarded(() => archiveTaskEvidence(dataRoot, store, { intentId: args.intent_id, sessionId: args.session_id,
  captures: args.captures.map(({ source_path, sha256, byte_length }) => ({ sourcePath: source_path, sha256, byteLength: byte_length })),
})));
server.registerTool("captain_stage_task_evidence", {
  description: "Stage selected exact evidence bytes and their signed Captain proof projection under the repository's local budget.",
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  inputSchema: { intent_id: z.string().min(1), session_id: z.string().min(1).max(256), receipt_index: z.number().int().nonnegative(),
    captures: z.array(captureFileSchema).max(32).default([]),
    scope_summary: z.object({ text: z.string().min(1).max(240), visibility: z.enum(["public-safe", "private"]) }).strict().optional(),
    merge: z.object({ id: z.string().min(1).max(128), target_base: draftOid }).strict().optional() },
}, async args => guarded(() => evidenceBindings.stage({ intentId: args.intent_id, sessionId: args.session_id,
  receiptIndex: args.receipt_index, scopeSummary: args.scope_summary,
  merge: args.merge ? { id: args.merge.id, targetBase: args.merge.target_base } : undefined,
  captures: args.captures.map(capture => ({
    path: capture.path, sourcePath: capture.source_path, sha256: capture.sha256, byteLength: capture.byte_length,
    mediaType: capture.media_type, encoding: capture.encoding, visibility: capture.visibility, required: capture.required,
  })),
})));
server.registerTool("captain_publish_task_evidence", {
  description: "Preview or transfer the exact staged evidence to its configured repository and verify custody through independent readback.",
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  inputSchema: { preview: z.boolean().default(true), intent_id: z.string().min(1), session_id: z.string().min(1).max(256),
    stage_id: sha256Schema, actor_id: z.number().int().positive().optional() },
}, async args => guarded(async () => {
  const selection = { intentId: args.intent_id, sessionId: args.session_id, stageId: args.stage_id };
  if (args.preview) return evidenceBindings.preview(selection);
  if (args.actor_id === undefined) throw new Error("Evidence publication requires the authenticated actor from its exact preview");
  return evidenceBindings.publish({ ...selection, actorId: args.actor_id });
}));
server.registerTool("captain_read_task_evidence", {
  description: "Verify an immutable published evidence reference from a retained repository checkout and recover the portable task record.",
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  inputSchema: { checkout: z.string().min(1), ref: z.string().regex(/^refs\/heads\/captain\/evidence\/[a-f0-9]{64}$/),
    reference: z.object({ repository: z.object({ id: z.number().int().positive(), fullName: z.string().min(3).max(150) }).strict(),
      commit: draftOid, path: z.literal(".captain/evidence-manifest.json"), sha256: sha256Schema,
      byteLength: z.number().int().positive().max(64000) }).strict() },
}, async args => guarded(async () => {
  const source = await repositoryIdentity(args.checkout);
  const { repositoryNative: policy } = await loadPolicy(source.projectRoot, source.baseHead);
  if (!policy?.evidence) return { state: "local-only" };
  const { reference, ref } = args;
  if (policy.repository.id !== reference.repository.id || policy.repository.fullName !== reference.repository.fullName) {
    return { state: "blocked", reason: "evidence_repository_changed" };
  }
  return recoverTaskEvidence({ reference, ref, visibility: policy.visibility, maxBytes: policy.evidence.maxSelectedBytes },
    { ...nativeGitHub.evidenceReader(ref), readRef: nativeGitHub.readTopicHead });
}));
server.registerTool("captain_publish_issue_progress", {
  description: "Preview or append one explicitly approved progress comment for the exact signed lifecycle checkpoint.",
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  inputSchema: { preview: z.boolean().default(true), intent_id: z.string().min(1), session_id: z.string().min(1).max(256),
    public_text: z.string().min(1).max(8192), actor_id: z.number().int().positive().optional() },
}, async args => guarded(async () => {
  const selection = { intentId: args.intent_id, sessionId: args.session_id, publicBody: args.public_text };
  if (args.preview) return issueProgressBindings.preview(selection);
  if (args.actor_id === undefined) throw new Error("Issue progress requires the authenticated actor from its exact preview");
  return issueProgressBindings.publish({ ...selection, actorId: args.actor_id });
}));
server.registerTool("captain_link_task_project", {
  description: "Preview or add the existing verified task issue to the configured GitHub Project under exact native authorization.",
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  inputSchema: { preview: z.boolean().default(true), intent_id: z.string().min(1), session_id: z.string().min(1).max(256),
    checkpoint: nativeCheckpointSchema, actor_id: z.number().int().positive().optional(),
  },
}, async args => guarded(async () => {
  const selection = { intentId: args.intent_id, sessionId: args.session_id, checkpoint: nativeCheckpoint(args.checkpoint) };
  if (args.preview) return projectMembershipBindings.preview(selection);
  if (args.actor_id === undefined) throw new Error("Project membership requires the authenticated actor from its exact preview");
  return projectMembershipBindings.link({ ...selection, actorId: args.actor_id });
}));
server.registerTool("captain_publish_task_issue", {
  description: "Preview or create the exact approved GitHub issue for an owned task with a locally verified checkpoint. Reconcile the existing issue across sessions while preserving human edits and closures.",
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  inputSchema: { preview: z.boolean().default(true), intent_id: z.string().min(1), session_id: z.string().min(1).max(256),
    checkpoint: nativeCheckpointSchema,
    public_text: z.object({ title: z.string().min(1).max(256), body: z.string().min(1).max(32768) }).strict(),
    actor_id: z.number().int().positive().optional(),
  },
}, async args => guarded(async () => {
  const selection = { intentId: args.intent_id, sessionId: args.session_id,
    checkpoint: nativeCheckpoint(args.checkpoint),
    publicText: args.public_text };
  if (args.preview) return issuePublicationBindings.preview(selection);
  if (args.actor_id === undefined) throw new Error("Issue publication requires the authenticated actor from its exact preview");
  return issuePublicationBindings.publish({ ...selection, actorId: args.actor_id });
}));
server.registerTool("captain_publish_draft", {
  description: "Preview or apply the exact draft publication selection for an owned task under its committed policy and authenticated user authority. Reuse the same selection to reconcile a lost response.",
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  inputSchema: { preview: z.boolean().default(true), intent_id: z.string().min(1), session_id: z.string().min(1).max(256),
    repository: z.object({ id: z.number().int().positive(), full_name: z.string().min(3).max(150) }),
    target_ref: z.string().min(1).max(1024), source_head: draftOid, target_head: draftOid, expected_remote_head: draftOid.nullable(),
    public_text: z.object({ title: z.string().min(1).max(120), scope: z.string().min(1).max(512),
      acceptance: z.array(z.string().min(1).max(240)).min(1).max(12), next_action: z.string().min(1).max(240) }),
    existing_pull_number: z.number().int().positive().optional(),
    checkpoint: z.object({ progress: z.enum(["implementing", "verification-failed", "paused", "resumed", "verified", "handoff"]),
      verified_head: draftOid.nullable(), blocker: z.string().min(1).max(240).optional() }).optional(),
  },
}, async args => guarded(async () => {
  const selection = { intentId: args.intent_id, sessionId: args.session_id,
    repository: { id: args.repository.id, fullName: args.repository.full_name }, targetRef: args.target_ref,
    sourceHead: args.source_head, targetHead: args.target_head, expectedRemoteHead: args.expected_remote_head,
    publicText: { title: args.public_text.title, scope: args.public_text.scope, acceptance: args.public_text.acceptance,
      nextAction: args.public_text.next_action }, existingPullNumber: args.existing_pull_number,
    checkpoint: args.checkpoint ? { progress: args.checkpoint.progress, verifiedHead: args.checkpoint.verified_head, blocker: args.checkpoint.blocker } : undefined };
  return args.preview ? previewDraftPublication(store, selection) : publishTaskDraft(dataRoot, store, selection);
}));
const finalizationSelectionSchema = z.object({
  paths: z.array(z.string().min(1)).min(1), subject: z.string().min(1), task_id: taskIdSchema,
  disposition: z.enum(["commit", "stash"]), finalization_id: z.string().regex(/^[A-Za-z0-9_-]+$/).optional()
}).strict();
const mergeFinalizationSchema = z.object({ source: finalizationSelectionSchema.optional(), target: finalizationSelectionSchema.optional() }).strict().optional();
server.registerTool("captain_finalize_bookkeeping", {
  description: "Finalize exact Captain records using the committed captain.ignore opt-in. Create a version-neutral docs(captain) commit or a correlated retained stash with a separate signed receipt. Preserve completed implementation proof and all foreign ownership; reuse finalization_id after interruption.",
  inputSchema: { ...finalizationSelectionSchema.shape, worktree: z.string().min(1), session_id: z.string().min(1).max(256),
    expected_snapshot: z.object({
      head: z.string().regex(/^[0-9a-f]{40,64}$/), branch: z.string().min(1),
      common_git_dir: z.string().min(1), git_dir: z.string().min(1),
      files: z.array(z.object({ path: z.string().min(1), working_sha256: z.string().regex(/^[0-9a-f]{64}$/).nullable(),
        index_oid: z.string().regex(/^[0-9a-f]{40,64}$/).nullable() }).strict()).min(1),
    }).strict().optional(),
  }
}, async args => guardedFinalization(() => finalizations.finalize(args), args));
server.registerTool("captain_bookkeeping_status", {
  description: "Read the independent signed bookkeeping finalization receipt without modifying implementation proof.",
  inputSchema: { finalization_id: z.string().regex(/^[A-Za-z0-9_-]+$/), session_id: z.string().min(1).max(256), worktree: z.string().optional() }
}, async args => guarded(() => finalizations.status(args)));
const mergePrepConfig = {
  description: "Merge Prep: temporarily stash ordinary untracked files, pin and pull the local target into the existing source worktree, retain conflicts for resolution, run captured merge-policy checks, and stop at signed readiness before integration. Reuse merge_id to continue.",
  inputSchema: {
    session_id: z.string().min(1).max(256), source_worktree: z.string().min(1), target_worktree: z.string().min(1), target_branch: z.string().min(1), merge_id: z.string().optional(), finalization: mergeFinalizationSchema,
    commit: z.object({ paths: z.array(z.string().min(1)).min(1), subject: z.string().min(1), task_outcome: z.enum(["Implements", "Completes", "Needs-QA"]).optional(), task_id: taskIdSchema.optional() }).optional()
  }
};
async function preparedDrafts(merge: MergeStatus) {
  const repository = merge.hosted_repository;
  if (!repository) return [];
  const source = merge.source_binding, target = merge.target_binding;
  const drafts = await readRepositoryDraftPublications(dataRoot, source.commonGitDir);
  return drafts.filter(({ scope }) => scope.repository.id === repository.id && scope.repository.fullName === repository.fullName &&
    scope.sourceRef === `refs/heads/${source.branch}` && scope.targetRef === `refs/heads/${target.branch}`);
}
for (const name of ["captain_merge_prep", "captain_merge_begin"]) {
  server.registerTool(name, mergePrepConfig, async args => guardedMerge(async () => {
    const prepared = await merges.prep(args);
    if (prepared.state !== "ready" || !prepared.hosted_repository) return prepared;
    const drafts = await preparedDrafts(prepared).catch(() => null);
    if (!drafts) return { ...prepared, draft_publication: { state: "unknown", next_action: "Reconcile the existing signed draft binding before hosted integration." } };
    if (drafts.length > 1) return { ...prepared, draft_publication: { state: "ambiguous", next_action: "Resolve the competing signed draft bindings before hosted integration." } };
    const draft = drafts[0];
    if (!draft) return prepared;
    const readyHead = prepared.ready_inputs?.source.head ?? prepared.source_binding.head;
    const matches = draft.publishedHead === readyHead;
    return { ...prepared, draft_publication: { state: matches ? draft.state : "unpushed", pull_request: draft.pullNumber,
      published_head: draft.publishedHead, prepared_head: readyHead, next_action: matches
        ? "Reuse this pull request in the authorized hosted review and integration workflow. Verify its current readiness and head."
        : "Publish the exact prepared revision to the already-bound draft through the approved publication route." } };
  }, args));
}
const mergeBackConfig = {
  description: "Under matching user integration authorization, verify signed Merge Prep and integrate the prepared source. A destination policy may opt into a specified GitHub squash. Retain Prep gates at their tested revision and resume existing retirement from the signed operation.",
  inputSchema: { merge_id: z.string().min(1), session_id: z.string().min(1).max(256), source_worktree: z.string().optional(), target_worktree: z.string().optional(), target_branch: z.string().optional(), finalization: mergeFinalizationSchema,
    hosted: z.union([
      z.object({ mode: z.literal("prepare-external"), pull_request: z.number().int().positive() }).strict(),
      z.object({ mode: z.literal("submit").optional(), pull_request: z.number().int().positive(),
        title: z.string().min(1).max(256), message: z.string().max(12000) })
    ]).optional() }
};
for (const name of ["captain_merge_back", "captain_merge_finish"]) {
  server.registerTool(name, mergeBackConfig, async args => guardedMerge(async () => {
    if (args.hosted) {
      const operation = await merges.status(args);
      const drafts = await preparedDrafts(operation);
      if (drafts.length > 1 || (drafts.length === 1 && drafts[0].pullNumber !== args.hosted.pull_request)) {
        throw new Error("Reuse the exact signed draft pull request or resolve its ambiguous binding before hosted Merge Back.");
      }
    }
    const result = await merges.back(args);
    invalidateRepositoryContinuity(dataRoot, result.source_binding.commonGitDir);
    return result;
  }, args));
}
server.registerTool("captain_reconcile_merge_implementation", {
  description: "Associate an exact authenticated standalone Merge Prep candidate with its same-session active implementation as an intermediate phase. Derive authority from signed merge history; preserve prior proof and human feedback without granting completion or green proof.",
  inputSchema: { merge_id: z.string().min(1), session_id: z.string().min(1).max(256), intent_id: z.string().min(1) }
}, async args => guardedMerge(() => merges.reconcileImplementation(args), args));
server.registerTool("captain_merge_status", {
  description: "Read the signed Merge Prep/Back operation, source/target bindings, retained gate evidence, and authenticated operation lease owner/recovery context. Use operation_lease.recovery.args for exact-generation recovery after verifying its owner is stopped; no internal storage inspection is needed. Merge readiness and integration are separate from implementation complete/green.",
  inputSchema: { merge_id: z.string().min(1), session_id: z.string().min(1).max(256), source_worktree: z.string().optional(), target_worktree: z.string().optional(), target_branch: z.string().optional() }
}, async args => guarded(() => merges.status(args)));
if (operatorDiagnostics) {
  server.registerTool("captain_supersede_merge_prep", {
    description: "Under a signed exact approval from the current operator session, verify that a released historical standalone Merge Prep was superseded by retained integration. Record one terminal supersession revision with its Git proof and optional authenticated PR result. This administrative tool leaves Git and host state untouched.",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    inputSchema: { merge_id: z.string().min(1), session_id: z.string().min(1).max(256),
      expected_revision: z.number().int().nonnegative(), operator_session_id: z.string().min(1).max(256),
      authorization_id: z.string().regex(/^[a-f0-9]{64}$/), retained_worktree: z.string().min(1),
      integration_branch: z.string().min(1), integrated_head: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/),
      reason: z.string().trim().min(1).max(4000), pull_request: z.number().int().positive().optional(),
      repository: z.string().optional(), repository_id: z.number().int().positive().optional(),
      archived_replacement: z.object({ archived_ref: z.string().min(1), archived_head: z.string().min(1),
        replacement_head: z.string().min(1), historical_common_git_dir: z.string().min(1) }).strict().optional() },
  }, async args => guarded(() => merges.supersedeHistoricalPrep(args, { operator: operatorDiagnostics })));
}
server.registerTool("captain_recover_merge_lease", {
  description: "Finish releasing the exact generations covered by a signed completed Merge Back, or recover an interrupted merge from verified stopped-owner evidence. Verify the signed revision, worktree bindings, session and operation token. Preserve competing and replacement generations. Legacy interruption recovery requires independent owner-stop verification. Use the recovery arguments returned by captain_merge_status.",
  inputSchema: {
    merge_id: z.string().min(1), session_id: z.string().min(1).max(256), source_worktree: z.string().min(1), target_worktree: z.string().min(1), target_branch: z.string().min(1),
    expected_revision: z.number().int().nonnegative(), expected_lease_token: z.string().min(1), confirm_owner_stopped: z.boolean().optional()
  }
}, async args => guardedMerge(() => merges.recoverStaleLease(args), args));
server.registerTool("captain_prepare_merge", { description: "Low-level audited no-commit implementation merge from a pinned full commit object id. Use captain_merge_prep for the complete Merge Prep workflow; this tool does not certify readiness or perform Merge Back.", inputSchema: { intent_id: z.string(), commit_oid: z.string().regex(/^[0-9a-f]{40,64}$/i), strategy: z.enum(["ort", "ours"]).default("ort") } }, async args => guarded(() => captainPrepareMerge(store, args)));
server.registerTool("captain_abort_merge", { description: "Abort the latest signed merge, or reconcile an authorization left before Git started, and restore its clean pre-merge state.", inputSchema: { intent_id: z.string() } }, async args => guarded(() => captainAbortMerge(store, args)));
server.registerTool("captain_commit", { description: "After explicit user approval, preflight and create one atomic Conventional Commit. Set final=false for an intermediate phase. If Git advanced before the reply, use the exact signed request once to reconcile it. Dirty recovery accounts for the Git write and keeps the clean gate open.", inputSchema: { intent_id: z.string(), paths: z.array(z.string()).min(1), subject: z.string(), task_outcome: z.enum(["Implements", "Completes", "Needs-QA"]).optional(), breaking_description: z.string().min(1).max(2000).regex(/^[^\r\n\x00-\x1f\x7f]+$/).optional(), final: z.boolean().default(true) } }, async args => {
  try {
    const run = await captainCommit(store, args), recovery = dirtyCommitReply(run, args);
    if (recovery) return { ...reply({ ...run, commit_recovery: recovery }), isError: true };
    invalidateRepositoryContinuity(dataRoot, run.commonGitDir);
    const draft = await refreshTaskDraft(dataRoot, store, run);
    return reply({ ...run, local_checkpoint: run.checkpoint ?? checkpointStatus(run), ...(draft ? { draft_publication: draft } : {}) });
  } catch (error) {
    const recovery = await store.status(args.intent_id).then(pendingCommitReply).catch(() => undefined);
    const message = (error as Error).message;
    return recovery ? { ...reply({ error: message, commit_recovery: recovery }), isError: true }
      : { isError: true, content: [{ type: "text" as const, text: message }] };
  }
});
server.registerTool("captain_record_commit", { description: "Validate the exact clean atomic Conventional Commit, SemVer, changelog, task-trailer, and first-parent phase boundary.", inputSchema: { intent_id: z.string() } }, async ({ intent_id }) => guarded(async () => { const run = await store.status(intent_id); if (run.targetBranch) throw new Error("governed target integrations must create commits through captain_commit"); await assertWorktreeBinding(run.worktreePath, run.branch, run.commonGitDir, undefined, true, run.gitDir); return store.recordCommit(intent_id, await commitEvidence(run.worktreePath, run.baseHead, run.policy, run.taskId, run.preparedMerges, run.committedState?.head)); }));
server.registerTool("captain_reconcile_authorized_commit", { description: "Reconcile one externally-created commit only when the same active task has a signed discarded Captain commit operation and matching expressed user request. Accepts only an exact clean single-parent task commit on its own task branch; unprepared merge-target commits remain forbidden.", inputSchema: { intent_id: z.string(), paths: z.array(z.string()).min(1), subject: z.string().min(1), task_outcome: z.enum(["Implements", "Completes", "Needs-QA"]).optional(), breaking_description: z.string().min(1).max(2000).regex(/^[^\r\n\x00-\x1f\x7f]+$/).optional(), final: z.boolean().default(true) } }, async args => guarded(() => captainReconcileAuthorizedCommit(store, args)));
server.registerTool("captain_adjudicate_compatibility", {
  description: "Record actual human compatibility feedback for the latest exact needs_human release report. Reuse the pinned native host and existing signed decision authority; never infer human acceptance from tests. Repeated unchanged feedback is idempotent and stale revisions are rejected.",
  inputSchema: { intent_id: z.string(), source_request_id: z.string().regex(/^[0-9a-f]{64}$/), turn_id: z.string().min(1),
    choice: z.enum(["confirm-major", "reject-major", "revise"]), actor: z.string().trim().min(1).max(200),
    human_feedback: z.string().trim().min(1).max(12000), all_findings: z.boolean(), report_digest: z.string().regex(/^[0-9a-f]{64}$/i), finding_digest: z.string().regex(/^[0-9a-f]{64}$/i), reviewed_revision: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i), compatibility_base: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i) }
}, async ({ intent_id, source_request_id, turn_id, choice, actor, human_feedback, all_findings, report_digest, finding_digest, reviewed_revision, compatibility_base }) => guarded(async () => {
  const owner = await store.status(intent_id);
  const source = await readUserRequestSource(dataRoot, {
    sourceId: source_request_id, turnId: turn_id, sessionId: owner.sessionId, projectRoot: owner.projectRoot,
  });
  const instruction = ["Captain compatibility", intent_id, choice, actor, report_digest, finding_digest,
    reviewed_revision, compatibility_base, all_findings ? "all" : "selected"].join(" ") + "\n" + human_feedback;
  if (!source || source.originalText.trim() !== instruction)
    throw new Error("Obtain the exact human compatibility decision for this report and revision. Expected UserPromptSubmit format: " + instruction);
  const run = await store.adjudicateCompatibility(intent_id, { choice, actor, humanFeedback: human_feedback, allFindings: all_findings, reportDigest: report_digest, findingDigest: finding_digest, reviewedRevision: reviewed_revision, compatibilityBase: compatibility_base });
  return { ...run, intent: await runDisplay(run), effective_gates: effectiveGateDisclosure(run) };
}));
server.registerTool("captain_prove", { description: "Run captured proof on the exact signed candidate. After a failed proof gate, recover the unchanged candidate using applicable signed receipts and run outstanding checks.", inputSchema: { intent_id: z.string() } }, async (args) => guarded(async () => {
  const run = await store.prove(args.intent_id);
  invalidateRepositoryContinuity(dataRoot, run.commonGitDir);
  const draft = await refreshTaskDraft(dataRoot, store, run, { progress: run.status === "green" ? "verified" : "verification-failed",
    verifiedHead: run.status === "green" ? run.committedState?.head ?? null : null });
  return { ...run, ...(draft ? { draft_publication: draft } : {}) };
}));
server.registerTool("captain_record_hitl_feedback", { description: "Retain actual human feedback for declared HITL checks independently of automated proof. Does not complete the run or waive failed gates; recorded_source is receipt-time provenance, not a claim about the earlier reviewed state.", inputSchema: { intent_id: z.string(), decision: z.enum(["accept", "needs_changes"]), human_feedback: z.string().min(1).max(12000), check_ids: z.array(z.string()).min(1).max(50), evidence_references: z.array(z.string().min(1).max(2000)).max(50), reviewed_revision: z.string().regex(/^[0-9a-f]{40,64}$/i).optional() } }, async ({ intent_id, decision, human_feedback, check_ids, evidence_references, reviewed_revision }) => guarded(async () => { const run = await store.recordHitlFeedback(intent_id, { decision, humanFeedback: human_feedback, checkIds: check_ids, evidenceReferences: evidence_references, ...(reviewed_revision ? { reviewedRevision: reviewed_revision } : {}) }); return { ...run, effective_gates: effectiveGateDisclosure(run) }; }));
server.registerTool("captain_record_plan_review", { description: "Record actual human feedback after signed proof is green. Copy the human feedback faithfully; never infer acceptance from agent tests or demonstrations. needs_changes retains HITL and records a bounded repair handoff.", inputSchema: { intent_id: z.string(), decision: z.enum(["accept", "needs_changes"]), human_feedback: z.string().trim().min(1) } }, async ({ intent_id, decision, human_feedback }) => guarded(async () => { const run = await store.recordPlanReview(intent_id, { decision, humanFeedback: human_feedback }); return { ...run, effective_gates: effectiveGateDisclosure(run) }; }));
server.registerTool("captain_status", { description: "Return the task display name, authoritative lifecycle phase, evidence ledger, and any prepared commit recovery action or unresolved clean gate.", inputSchema: { intent_id: z.string() } }, async ({ intent_id }) => guarded(async () => {
  const run = await store.status(intent_id);
  const recovery = await pendingCommitReply(run) ?? dirtyCommitReply(run);
  return { ...run, intent: await runDisplay(run),
    effective_gates: effectiveGateDisclosure(run), local_checkpoint: await store.checkpointProjection(run),
    ...(recovery ? { commit_recovery: recovery } : {}) };
}));
await server.connect(new StdioServerTransport());
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await startCaptainMcp();
