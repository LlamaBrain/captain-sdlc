import { focusedNodeTicket, isCaptainPackageTicket, requireFocusedGreen } from "./focused-node-ticket.js";
import { isDeepStrictEqual } from "node:util";
import type { CheckpointGate } from "./metrics/checkpoint-observer.js";
import { runReleaseIntentChecker, type ReleaseIntentChecker, type NativeCompatibilityDecision } from "./release-intent.js";
import { createHash, randomUUID } from "node:crypto";
import { lstat, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { hostname } from "node:os";
import path from "node:path";
import { readRunCheckpoints, runAuthorizedNativeReleaseIntentChecker, acquireAuthorizedLease, assertIntentNotRepossessed, ensureAuthorizedLease, putAuthorizedOnceExact, readAuthorized, readAuthorizedLease, readAuthorizedLeaseSnapshotReadOnly, readAuthorizedReadOnly, releaseAuthorizedLease, releaseAuthorizedLeaseAtGeneration, writeAuthorized } from "./authority.js";
import { createBeginDiagnosticAdapter } from "./begin-diagnostic-adapter.js";
import { probeSessionOwner, validateSessionOwner, type SessionOwner, type SessionOwnerProbe } from "./session-interruption.js";
import type { BeginDiagnosticArgs } from "./begin-diagnostics.js";
import type { PreparedCommitCore, PreparedMerge } from "./workspace.js";
import type { MergeRecord } from "./merge-workflow.js";
import { compileSafeRegex, subjectVersion } from "./validation.js";
import { bookkeepingCaptured, bookkeepingSubjectAllowed, type BookkeepingPolicy } from "./bookkeeping.js";
import { recordUserAuthorizations, userAuthorizationStatus, type AuthorizationQuery } from "./user-authorization.js";
import { recordUserRequest, userRequestStatus, type UserRequestInput, type UserRequestQuery, type UserRequestStatus } from "./user-request.js";
import { assertInstructionEligible } from "./instruction-queue.js";
import { hookIntentId, readUserRequestSource, type UserRequestSourceQuery } from "./user-request-source.js";
import { prepareScopeOutputs, type OutputRetention } from "./output-retention.js";
import { captureProducerOutputs, retainedStorageOptions, type RetainedLifecycleStorage, type RetainedStoragePolicy, type RetainedStorageReport, type StorageCheckpoint } from "./lifecycle-storage.js";
import { readWorktreeRegistration, storageRegistrationId, type WorktreeRegistration } from "./worktree-storage.js";
import { assertDocumentationScope, captureDocumentationScope, type DocumentationScope } from "./documentation-scope.js";
import { isPendingPlanReview, assertOwnershipRunTail, assertHistoricalOwnershipRunRevisionTransition, assertRunRevisionTransition, isSupportedRunSchema, executionHead } from "./run-validation.js";
import { namedIntentBranch } from "./intent-display.js";
import type { RepositoryNativePolicy } from "./repository-native-policy.js";
import {
  dependencyPreparationInput, matchesDependencyInput, prepareLockedDependencies, verifyPreparedDependencies,
  type DependencyPreparationPolicy, type DependencyReceipt,
} from "./dependency-preparation.js";
export type Profile = "low" | "feature" | "pre-release";
function deterministicIntentId(binding: readonly unknown[]) {
  const scope = digest(JSON.stringify(binding));
  return `intent-${scope.slice(0, 8)}-${scope.slice(8, 12)}-${scope.slice(12, 16)}-${scope.slice(16, 20)}-${scope.slice(20, 32)}`;
}
export function scopedTaskIntentId(commonGitDir: string, taskId: string, targetBranch?: string) {
  const repository = path.resolve(commonGitDir);
  return deterministicIntentId([process.platform === "win32" ? repository.toLowerCase() : repository, taskId, targetBranch ?? null]);
}
export type GateResult = { exitCode: number; stdout: string; stderr: string };
type SignedWindowsTicket = { progress: string; producerId: string; buildSha256: string };
export type GateRunner = (command: string, cwd: string, signedTicket?: SignedWindowsTicket) => Promise<GateResult>;

// This opt-in applies only to the self-host feature contract. A current signed
// scope supplies the preceding build. An environment request alone cannot
// substitute for that artifact, change the policy or supply a passing verdict.
function signedWindowsProducer(run: Run) {
  const progress = process.env.CAPTAIN_SIGNED_WINDOWS_PROGRESS;
  if (progress === undefined) return;
  const producerId = process.env.CAPTAIN_QUALIFICATION_PRODUCER ?? "";
  const { commands, artifactPaths } = run.policy;
  const prefix = "npm --prefix plugins/captain-sdlc ";
  const folder = path.dirname(progress);
  const scratch = path.resolve(run.worktreePath, "plugins/captain-sdlc/Temp/automation-scratch");
  if (process.platform !== "win32" || run.profile !== "feature" || run.policy.profile !== "feature" ||
      run.visualRequired || run.policy.commit?.mode === "branch_driven" ||
      commands.build !== prefix + "run build" || !isCaptainPackageTicket(commands.ticket) ||
      commands["feature-smoke"] !== prefix + "run smoke" || commands["affected-regression"] !== prefix + "run typecheck" ||
      artifactPaths?.build !== "plugins/captain-sdlc/dist" || artifactPaths.smoke !== "plugins/captain-sdlc/.captain-proof/smoke.json" ||
      !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(producerId) ||
      !path.isAbsolute(progress) || path.relative(scratch, path.dirname(folder)) ||
      !/^qualification-[a-zA-Z0-9-]+$/.test(path.basename(folder)) || path.basename(progress) !== "progress.json")
    throw new Error("Signed Windows qualification requires the exact Captain feature policy and owned scratch directory");
  return { progress, producerId };
}

type StorageProducerAuthority = { registration: WorktreeRegistration; assertOwner: () => Promise<void> };
type ProofArtifact = { path: string; sha256: string; priorSha256: string | null; producedBy: string };
type ProofStepResult = { run: Run; artifact?: ProofArtifact; reuse?: Record<string, unknown>; storageIssue?: RetainedStorageReport };
const proofArtifactRoles: Readonly<Record<string, string | undefined>> = { build: "build", "feature-smoke": "smoke", visual: "visual" };
const proofArtifactRole = (scope: string) => proofArtifactRoles[scope];
export type SourceState = { head: string; tree: string; status: string; manifest?: string; productManifest?: string; branch?: string; branchHead?: string; commonGitDir?: string; topLevel?: string; gitDir?: string };
export type StateProbe = (cwd: string, policy?: ProjectPolicy) => Promise<SourceState>;
type ProofSourceRepairFence = { runId: string; runRevision: number; committedStateSha256: string; activationToken: string; sessionLeaseRevision: number; sessionLeaseSha256: string };
class ProofSourceDivergenceError extends Error {
  constructor(readonly fence: ProofSourceRepairFence) {
    super("proof source state diverged from the clean committed tree or ignored-input manifest");
  }
}
export type CommitPolicy = { mode?: "per_commit" | "branch_driven"; type_impacts?: Record<string, "none" | "patch" | "minor">; conventional?: boolean; require_version_suffix?: boolean; require_task_trailer?: boolean; version_file: string; version_surfaces?: Array<{ path: string; pattern: string; json_pointers?: string[] }>; changelog_files: string[]; bookkeeping?: BookkeepingPolicy };
export type CompatibilityFeedbackInput = { choice: "confirm-major" | "reject-major" | "revise"; actor: string; humanFeedback: string; allFindings: boolean; reportDigest: string; findingDigest: string; reviewedRevision: string; compatibilityBase: string };
export type HitlCheck = { id: string; criterionId: string; setup: string; action: string; expected: string; evidence: string };
export type HitlFeedbackInput = { decision: "accept" | "needs_changes"; humanFeedback: string; checkIds: string[]; evidenceReferences: string[]; reviewedRevision?: string };
export type HitlFeedback = HitlFeedbackInput & { kind: "hitl_feedback"; recordedAt: string; recordedSource: SourceState };
export type ProjectPolicy = { releaseIntentChecker?: ReleaseIntentChecker; hitlChecks?: HitlCheck[]; approvedPlans?: Array<{ path: string; sha256: string }>; profile: Profile; profiles?: Profile[]; visualRequired: boolean; commands: Record<string, string>; artifactPaths?: Record<string, string>; outputRetention?: OutputRetention; retainedStorage?: RetainedStoragePolicy; redGate?: { expectedExitCodes: number[]; outputPattern: string }; dependencyPreparation?: DependencyPreparationPolicy; commitPolicyPath?: string; commitPolicySha256?: string; commit?: CommitPolicy; sourceManifestExcludes?: string[]; sourceManifestRootFileExcludes?: string[]; repositoryNative?: RepositoryNativePolicy };
export type PlanReference = { label: string; sha256: string };
export type ExternalTaskReference = { provider: string; key: string };
export type Intent = { sourceRequestId?: string; issuedAt?: string; intentId: string; sessionId: string; turnId: string; projectRoot: string; prompt: string; taskId?: string; taskTitle?: string; milestone?: string; generatedBranch?: string; requestedProfile?: Profile; capability?: string; consumed?: boolean; resumeOf?: string; targetBranch?: string; targetOid?: string; hostedRef?: string; commonGitDir?: string; planReference?: PlanReference; externalTaskReference?: ExternalTaskReference };
export type BeginOperation = { schemaVersion: 1; intentId: string; operationToken: string; leaseToken: string; runId: string; startedAt: string; sessionId: string; turnId: string; projectRoot: string; objective: string; taskId?: string; generatedBranch?: string; targetBranch?: string; targetOid?: string };
export type BeginRepository = { schemaVersion: 1; operationToken: string; projectRoot: string; baseHead: string; commonGitDir: string; policySha256: string };
export type BeginLease = { schemaVersion: 1; operationToken: string; leaseId?: string; leaseToken?: string; leaseRevision?: number; resourceGeneration?: string; commonGitDir?: string; targetBranch?: string; targetOid?: string };
export type BeginCancellationMarker = { schemaVersion: 1; kind: "failed_begin_cancelled"; intentId: string; sessionId: string; turnId: string; operationToken: string; projectRoot: string; targetWorktree: string; targetBranch: string; leaseId: string; leaseToken: string; expectedLeaseRevision: number; resourceGeneration: string };
export type BeginWorkspace = { schemaVersion: 1; operationToken: string; projectRoot: string; worktreePath: string; baseHead: string; branch: string; commonGitDir: string; gitDir: string; targetBranch?: string };
export type ResumeOperation = { schemaVersion: 1; resumeIntentId: string; operationToken: string; intentId: string; runId: string; sessionId: string; turnId: string };
export type PauseHandoff = { storage_compaction?: RetainedStorageReport; user_request?: UserRequestStatus; checkpoint?: CheckpointStatus; schemaVersion: 1; intentId: string; runId: string; revision: number; sessionId: string; turnId: string; projectRoot: string; worktreePath: string; branch: string; taskId?: string; objective: string; phase: Run["phase"]; status: Run["status"]; planPath?: string; phaseLabel?: string; completedSteps: string[]; summary: string; nextSteps: string[]; blockers: string[]; context?: string; worktreeState?: SourceState; evidence: Array<Record<string, unknown>>; resumeDirective: string; redirectPrompt?: string };
export type BlockerLink = { schemaVersion: 1; blockedIntentId: string; blockerIntentId: string; blockedRunId: string; blockerRunId: string; projectRoot: string; createdAt: string };
export type CommitOperationRequest = { paths: string[]; subject: string; taskOutcome?: "Implements" | "Completes" | "Needs-QA"; final: boolean; breakingDescription?: string };
export type CommitOperation = { leaseId: string; leaseToken: string; requestSha256: string; request?: CommitOperationRequest; stage: "reserved" | "authorized" | "prepared" };
export type WorktreeMutationOperation = { leaseId: string; leaseToken: string; kind: "commit" | "merge" | "abort" | "recovery"; requestSha256: string; stage: "reserved" | "authorized" };
export type PreparedCommit = PreparedCommitCore & { paths: string[]; subject: string; taskOutcome?: "Implements" | "Completes" | "Needs-QA"; final: boolean; breakingDescription?: string };
export type TerminalCommit = { requestSha256: string; commitLeaseId: string; commitLeaseToken: string; mutationOperation?: WorktreeMutationOperation; candidate: string; outcome: "committed"; final: boolean; commit: CommitEvidence; dirtyRecovery?: DirtyCommitRecovery };
type DirtyCommitRecovery = { originalCleanCheck: "failed" | "unobserved"; observedAt: string; pending: import("./workspace.js").PendingCommitChanges };
export type AccountedCommit = { head: string; tree: string; commitCount: number };
export type TaskTicket = { filter: string; command: string; commandSha256: string; policyCommandSha256: string };
export type Run = { storage_compaction?: RetainedStorageReport; user_request?: UserRequestStatus; checkpoint?: CheckpointStatus; schemaVersion: 1 | 2; revision: number; previousRevisionSha256?: string; runId: string; operationToken: string; intentId: string; sessionId: string; turnId: string; activationToken?: string; taskId?: string; objective: string; projectRoot: string; worktreePath: string; baseHead: string; branch: string; targetBranch?: string; commonGitDir: string; gitDir: string; leaseId?: string; leaseToken?: string; sessionLeaseId?: string; sessionLeaseToken?: string; profile: Profile; visualRequired: boolean; startedAt: string; phase: "tdd_red" | "implement" | "prove" | "hitl" | "complete"; status: "running" | "paused" | "green" | "red"; policy: ProjectPolicy; documentationScope?: DocumentationScope; taskTicket?: TaskTicket; preparedMerges?: PreparedMerge[]; mutationOperation?: WorktreeMutationOperation; commitOperation?: CommitOperation; preparedCommit?: PreparedCommit; terminalCommit?: TerminalCommit; committedState?: SourceState; accountedCommit?: AccountedCommit; continuityState?: SourceState; evidence: Array<Record<string, unknown>> };
export type BeginInput = Omit<Run, "storage_compaction" | "documentationScope" | "user_request" | "checkpoint" | "schemaVersion" | "revision" | "runId" | "operationToken" | "sessionId" | "turnId" | "sessionLeaseId" | "sessionLeaseToken" | "startedAt" | "phase" | "status" | "committedState" | "accountedCommit" | "continuityState" | "mutationOperation" | "commitOperation" | "taskTicket" | "evidence" | "profile" | "visualRequired">;
export type CommitEvidence = { head: string; tree?: string; firstParent?: string; changedPaths?: string[]; commitCount: number; clean: boolean; subject: string; versionChanged: boolean; changelogChanged: boolean; bookkeepingOnly?: boolean; taskTrailerValid?: boolean; taskTrailerPresent?: boolean; versionSurfacesValid?: boolean; preparedMergesValid?: boolean; phaseCommitsValid?: boolean; previousPhaseHead?: string; previousPhaseRetained?: boolean };
export type SessionInterruptionArgs = { intentId: string; sessionId: string; expectedRunRevision: number; expectedSessionLeaseRevision: number; resourceGeneration: string; summary: string; nextSteps: string[] };
type SessionInterruptionDraft = { handoff: Omit<PauseHandoff, "evidence">; selectors: Omit<SessionInterruptionArgs, "summary" | "nextSteps"> };
export type SessionOwnerBinding = { schemaVersion: 1; intentId: string; runId: string; sessionId: string; activationToken: string; sessionLeaseId: string; sessionLeaseToken: string; owner: SessionOwner };
export type LifecycleHooks = { metrics?: { gate(event: CheckpointGate & { run: Run }): Promise<void> }; retainedStorage?: RetainedLifecycleStorage; sessionOwner?: (sessionId: string) => Promise<SessionOwner | undefined>; probeSessionOwner?: (owner: SessionOwner) => Promise<SessionOwnerProbe>; afterTerminalCommit?: (run: Run) => Promise<void>; afterRunCompleted?: (run: Run) => Promise<void>; afterResumeReserved?: (operation: ResumeOperation) => Promise<void>; afterRunRevision?: (run: Run) => Promise<void> };
export function approvedPlanDigest(content: string): string { return digest(content.replaceAll("\r\n", "\n")); }
export function proofScopes(run: Pick<Run, "profile" | "visualRequired"> & { policy?: ProjectPolicy }): string[] { return [...(run.profile === "low" ? ["build"] : ["build", "ticket", "feature-smoke", "affected-regression", ...(run.profile === "pre-release" ? ["super-smoke"] : [])]), ...(run.visualRequired ? ["visual"] : []), ...(run.policy?.commit?.mode === "branch_driven" ? ["release-intent"] : [])]; }
export { executionHead, isPendingPlanReview } from "./run-validation.js";
export function effectiveGateDisclosure(run: Run) {
  const bindings: Record<string, string> = { build: "build", "feature-smoke": "smoke", visual: "visual" };
  const planReview = run.evidence.filter(item => item.kind === "plan_review").at(-1);
  const pendingReview = isPendingPlanReview(run);
  const humanReview = run.evidence.filter(item => item.kind === "hitl_feedback").at(-1) as HitlFeedback | undefined;
  const reviewDecisions = new Map<string, string>();
  for (const item of run.evidence) {
    if (!["hitl_feedback", "plan_review"].includes(String(item.kind)) || !["accept", "needs_changes"].includes(String(item.decision)) || !Array.isArray(item.checkIds)) continue;
    for (const id of item.checkIds) if (typeof id === "string") reviewDecisions.set(id, String(item.decision));
  }
  const declaredIds = (run.policy.hitlChecks ?? []).map(check => check.id);
  const humanReviewStatus = { acceptedCheckIds: declaredIds.filter(id => reviewDecisions.get(id) === "accept"), needsChangesCheckIds: declaredIds.filter(id => reviewDecisions.get(id) === "needs_changes"), unreviewedCheckIds: declaredIds.filter(id => !reviewDecisions.has(id)) };
  return {
    hitlChecks: run.policy.hitlChecks ?? [], planReview: planReview ?? null, humanReview: humanReview ?? null, humanReviewStatus,
    planState: !run.policy.approvedPlans?.length ? "unbound" : pendingReview ? "hitl" : run.phase === "complete" && run.status === "green" ? "completed" : "working",
    approvalAccepted: Boolean(run.policy.approvedPlans?.length), scopeBinding: run.policy.approvedPlans?.length ? "frozen" : "unbound",
    approvedPlans: run.policy.approvedPlans ?? [], baseHead: run.baseHead, policySource: ".captain-sdlc/codex-policy.json",
    progressLocation: "signed run evidence and pause handoffs; approved plans are immutable",
    proofStatus: pendingReview ? { phase: "complete", status: "green" } : { phase: run.phase, status: run.status },
    phaseAcceptance: humanReviewStatus.needsChangesCheckIds.length ? `human requested changes for ${humanReviewStatus.needsChangesCheckIds.length}/${declaredIds.length} declared checks; automated proof status remains separate` : humanReviewStatus.acceptedCheckIds.length ? `human accepted ${humanReviewStatus.acceptedCheckIds.length}/${declaredIds.length} declared checks; automated proof status remains separate` : pendingReview ? "awaiting declared human review" : "not inferred from proof status",
    ...(run.documentationScope ? { workKind: "documentation", documentationScope: run.documentationScope } : {}),
    taskTicket: run.taskTicket ?? null,
    ticketCommand: run.taskTicket?.command ?? run.policy.commands.ticket ?? null,
    gates: proofScopes(run).map(scope => ({ scope, command: run.policy.commands[scope] ?? null, artifactPath: run.policy.artifactPaths?.[bindings[scope]] ?? null }))
  };
}

async function iterationTicket(run: Run, scope: string, requested?: string): Promise<{command:string; binding?:TaskTicket; execute?:() => Promise<GateResult>}> {
  if (scope === "ticket" && (run.taskTicket?.filter.startsWith("node:") || requested?.startsWith("node:"))) {
    if (run.taskTicket && requested !== undefined && requested !== run.taskTicket.filter)
      throw new Error("the focused ticket selector is immutable once bound");
    return focusedNodeTicket(run, requested ?? run.taskTicket!.filter);
  }
  return taskTicketCommand(run, scope, requested);
}

/** Derive a task-owned scalar selector while preserving the captured policy command. */
function taskTicketCommand(run: Run, scope: string, requestedFilter?: string): { command: string; binding?: TaskTicket } {
  const configured = run.policy.commands[scope];
  if (requestedFilter !== undefined && scope !== "ticket") throw new Error("ticket filter is only supported for the ticket scope");
  if (scope !== "ticket" || (requestedFilter === undefined && (!run.taskTicket || run.taskTicket.filter.startsWith("node:")))) return { command: configured };
  if (run.profile !== "low" || run.policy.profile !== "low") throw new Error("task ticket filters are supported only by the LOW profile");
  const filter = requestedFilter ?? run.taskTicket!.filter;
  if (typeof filter !== "string" || filter.length > 512 || !/^[A-Za-z_][A-Za-z0-9_.]*$/.test(filter)) throw new Error("ticket filter must be one bounded ASCII namespace, class, or method selector");
  // Support a plain, unquoted PowerShell -File invocation only. Shell strings,
  // quotes, comments, redirects, and computed values have no safe scalar slot here.
  if (!configured || configured.length > 8192 || !/^[A-Za-z0-9_./\\:-]+(?:[ \t]+[A-Za-z0-9_./\\:-]+)*$/.test(configured)) throw new Error("ticket selector requires an unquoted plain PowerShell -File command");
  const tokens = configured.split(/[ \t]+/);
  const fileSlots = tokens.map((token, index) => /^-File$/i.test(token) ? index : -1).filter(index => index >= 0);
  const fileIndex = fileSlots[0];
  if (!/^(?:powershell|pwsh)(?:\.exe)?$/i.test(tokens[0]) || fileSlots.length !== 1 || fileIndex < 1 || !/\.ps1$/i.test(tokens[fileIndex + 1] ?? "") || tokens.findIndex(token => /^-TestFilter$/i.test(token)) <= fileIndex + 1) throw new Error("ticket selector requires one PowerShell -File script and an actual script filter argument");
  for (let index = 1; index < fileIndex; index++) {
    if (/^-(?:NoLogo|NoProfile|NonInteractive)$/i.test(tokens[index])) continue;
    if (/^-ExecutionPolicy$/i.test(tokens[index]) && index + 1 < fileIndex && /^(?:Bypass|RemoteSigned|AllSigned|Restricted|Unrestricted|Default|Undefined)$/i.test(tokens[index + 1])) { index++; continue; }
    throw new Error("ticket selector does not support this PowerShell invocation option");
  }
  const slots = configured.match(/(?:^|\s)-TestFilter(?=[\s:=]|$)/gi) ?? [];
  const slot = /(?:^|\s)-TestFilter\s+([A-Za-z_][A-Za-z0-9_.]*)(?=\s|$)/i.exec(configured ?? "");
  if (slots.length !== 1 || !slot) throw new Error("trusted ticket command must contain exactly one unquoted scalar -TestFilter slot");
  const valueStart = slot.index + slot[0].length - slot[1].length;
  const command = configured.slice(0, valueStart) + filter + configured.slice(valueStart + slot[1].length);
  const binding: TaskTicket = { filter, command, commandSha256: digest(command), policyCommandSha256: digest(configured) };
  if (run.taskTicket && (run.taskTicket.filter !== binding.filter || run.taskTicket.command !== binding.command || run.taskTicket.commandSha256 !== binding.commandSha256 || run.taskTicket.policyCommandSha256 !== binding.policyCommandSha256)) throw new Error("ticket filter or command differs from the immutable task binding");
  return { command, binding };
}

export const checkpointScopes = ["ticket", "feature-smoke", "affected-regression"] as const;
type CheckpointScope = typeof checkpointScopes[number];
type CheckpointKind = "phase" | "final_candidate";
type ObservedCheckpointSource = Pick<SourceState, "head" | "tree" | "status">;
export type CheckpointVerification = { kind: "checkpoint_verification"; checkpointKind: CheckpointKind; head: string; tree: string;
  scope: CheckpointScope; commandSha256: string; exitCode: number; sourceManifest?: string; ticketFilter?: string; policyCommandSha256?: string;
  recordedAt?: string; productManifest?: string; artifact?: ProofArtifact;
  inputArtifacts?: Record<string, string | null>; producerGeneration?: string };
export type CheckpointStatus = { kind: CheckpointKind | "none"; head?: string; tree?: string;
  verification: "unverified" | "failed" | "passed"; full_proof: boolean;
  worktree: "unobserved" | "clean" | "dirty" | "different"; observed_head?: string; observed_tree?: string; operation_pending: boolean;
  verification_receipt?: CheckpointVerification; next_action: string };

function checkpointScope(scope: unknown): scope is CheckpointScope {
  return checkpointScopes.some(allowed => allowed === scope);
}

function checkpointCommit(run: Run) {
  const evidence = run.evidence.filter(entry => (entry.kind === "phase_commit" || entry.kind === "commit") && entry.bookkeepingOnly !== true).at(-1);
  const oid = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i;
  if (!evidence || typeof evidence.head !== "string" || !oid.test(evidence.head) ||
      typeof evidence.tree !== "string" || !oid.test(evidence.tree) || evidence.head === run.baseHead) return;
  return { kind: evidence.kind === "phase_commit" ? "phase" as const : "final_candidate" as const, head: evidence.head, tree: evidence.tree };
}

function recordedResumeCheckpointSource(run: Run, token: string): ObservedCheckpointSource | undefined {
  const entry = run.evidence.filter(item => item.kind === "checkpoint_resume_source" && item.operationToken === token).at(-1);
  if (!entry || typeof entry.head !== "string" || typeof entry.tree !== "string" || typeof entry.dirty !== "boolean") return;
  return { head: entry.head, tree: entry.tree, status: entry.dirty ? "dirty" : "" };
}

function trustedCheckpointReceipt(run: Run, entry: Record<string, unknown>): entry is CheckpointVerification {
  if (!checkpointScope(entry.scope) || !Number.isInteger(entry.exitCode) ||
      (entry.ticketFilter !== undefined && typeof entry.ticketFilter !== "string")) return false;
  try {
    const { command } = taskTicketCommand(run, entry.scope, entry.ticketFilter);
    return Boolean(command) && entry.commandSha256 === digest(command);
  } catch { return false; }
}

export function checkpointStatus(run: Run, source?: ObservedCheckpointSource): CheckpointStatus {
  const checkpoint = checkpointCommit(run);
  const entry = checkpoint && run.evidence.filter(item => item.kind === "checkpoint_verification" && item.checkpointKind === checkpoint.kind &&
    item.head === checkpoint.head && item.tree === checkpoint.tree).at(-1);
  const receipt = entry && trustedCheckpointReceipt(run, entry) ? entry : undefined;
  const fullProof = Boolean(checkpoint && (run.phase === "hitl" || run.phase === "complete") &&
    run.evidence.some(item => item.kind === "proof_passed" && item.head === checkpoint.head && item.tree === checkpoint.tree));
  const worktree = !source ? "unobserved" : source.status ? "dirty" : checkpoint &&
    (source.head !== checkpoint.head || source.tree !== checkpoint.tree) ? "different" : "clean";
  const operationPending = Boolean(run.preparedCommit || run.commitOperation || run.terminalCommit || run.mutationOperation);
  let nextAction: string;
  if (operationPending) nextAction = "Reconcile the pending signed worktree operation and preserve local changes before continuing.";
  else if (run.phase === "tdd_red") nextAction = "Record the required failing test before creating a substantive implementation checkpoint.";
  else if (worktree === "dirty") nextAction = "Preserve the authored changes and continue the original task before verifying a clean signed checkpoint.";
  else if (worktree === "different") nextAction = "Reconcile the observed source and the signed checkpoint before verification or publication.";
  else if (!checkpoint) nextAction = "Create a substantive signed local checkpoint before prolonged verification or handoff.";
  else if (fullProof) nextAction = "Continue the required review or release workflow using the full proof for this exact checkpoint.";
  else if (!receipt) nextAction = "Run a trusted focused local check at this exact signed checkpoint.";
  else if (receipt.exitCode !== 0) nextAction = "Investigate the failed local check and verify the exact source before publication.";
  else if (checkpoint.kind === "final_candidate") nextAction = "Run captain_prove on this exact candidate and follow the applicable publication policy.";
  else nextAction = "Publish this exact verified checkpoint under existing authority or continue the task locally.";
  return { ...(checkpoint ?? { kind: "none" }), verification: !receipt ? "unverified" : receipt.exitCode === 0 ? "passed" : "failed",
    full_proof: fullProof, worktree, ...(source ? { observed_head: source.head, observed_tree: source.tree } : {}),
    operation_pending: operationPending, ...(receipt ? { verification_receipt: receipt } : {}), next_action: nextAction };
}

const beginAttemptQueues = new Map<string, Promise<void>>();
export class LifecycleStore {
  constructor(private readonly dataRoot: string, private readonly runner: GateRunner, private readonly probe?: StateProbe, private readonly hooks?: LifecycleHooks) {}

  async resumeRepositoryCompactions(commonGitDir: string) {
    const storage = this.hooks?.retainedStorage;
    if (!storage) return [];
    const reports: Array<{ intentId: string; report: RetainedStorageReport }> = [];
    for (const pending of await storage.pendingOwners(commonGitDir)) {
      try {
        const run = await this.run(pending.ownerId);
        if (!samePath(run.commonGitDir, commonGitDir) || !samePath(run.worktreePath, pending.worktreePath) || !run.policy.retainedStorage) {
          throw new Error("Pending compaction has no exact enrolled owner in this repository.");
        }
        const report = await this.compactRetainedStorage(run, "startup");
        if (report) reports.push({ intentId: run.intentId, report });
      } catch (error) {
        reports.push({ intentId: pending.ownerId, report: this.storageBlocker(error) });
      }
    }
    return reports;
  }

  private storageBlocker(error: unknown): RetainedStorageReport {
    return { blocker: (error as Error).message,
      next_action: "Resolve the retained-storage blocker before retrying at a lifecycle checkpoint." };
  }

  private async compactRetainedStorage(run: Run, checkpoint: StorageCheckpoint): Promise<RetainedStorageReport | undefined> {
    const storage = this.hooks?.retainedStorage;
    if (!storage || !run.policy.retainedStorage) return;
    try {
      const assertStartupOwnerStopped = async () => {
        if (checkpoint !== "startup" || run.status === "paused" || run.phase === "complete") return;
        const ownership = await this.sessionInterruptionStatus(run.intentId, run.sessionId);
        if (!ownership.canRecover || ownership.selectors?.expectedRunRevision !== run.revision) {
          throw new Error(`The retained task has an active owner or unverified stopped ownership (${ownership.owner.state}).`);
        }
      };
      await assertStartupOwnerStopped();
      return await this.withRetainedStorageLease(run, "retained-compaction", async (registration, assertOwner) => {
        for (const owner of (await this.doctor(run.commonGitDir)).activeRuns) {
          if (owner.intentId === run.intentId) continue;
          if (samePath(owner.worktreePath, run.worktreePath)) throw new Error("Another active task owns the retained worktree.");
          const dependency = await readWorktreeRegistration(this.dataRoot, run.commonGitDir, owner.worktreePath);
          if (dependency?.parent_worktree?.registration_id === storageRegistrationId(run.commonGitDir, run.worktreePath)) {
            throw new Error("A retained active task depends on this worktree's enrolled parent.");
          }
        }
        const assertCompactionOwner = async () => { await assertOwner(); await assertStartupOwnerStopped(); };
        return storage.compact({ run, registration, checkpoint, options: retainedStorageOptions(run), assertOwner: assertCompactionOwner });
      });
    } catch (error) { return this.storageBlocker(error); }
  }

  private async retainedStorageResult<T extends Run | PauseHandoff>(result: T, run: Run, checkpoint: StorageCheckpoint): Promise<T & { storage_compaction?: RetainedStorageReport }> {
    const report = await this.compactRetainedStorage(run, checkpoint);
    return report ? { ...result, storage_compaction: report } : result;
  }

  private async withRetainedStorageLease<T>(run: Run, operation: "retained-compaction" | "retained-output-producer",
    action: (registration: WorktreeRegistration, assertOwner: () => Promise<void>, producerGeneration: string) => Promise<T>): Promise<T> {
    if (!this.probe || run.mutationOperation || run.commitOperation || run.preparedCommit) throw new Error("The worktree has an unfinished mutation or unavailable binding.");
    const registration = await readWorktreeRegistration(this.dataRoot, run.commonGitDir, run.worktreePath);
    if (!registration || registration.intent_id !== run.intentId || registration.branch !== run.branch || !samePath(registration.git_dir, run.gitDir)) {
      throw new Error("Retained storage requires an exact signed worktree registration and owner.");
    }
    const assertRun = async () => {
      const current = await this.run(run.intentId);
      if (current.runId !== run.runId || current.revision !== run.revision) throw new Error("The retained worktree owner changed during storage activity.");
      const branch = await readAuthorizedLeaseSnapshotReadOnly(this.dataRoot,
        digest(`${path.resolve(run.commonGitDir)}\0refs/heads/${run.branch}`.toLowerCase()));
      if (branch?.state === "held" && branch.payload.intentId !== run.intentId) {
        throw new Error("The retained worktree branch has another active integration or task owner.");
      }
      if (run.status === "running" || run.status === "red") await this.assertSessionLease(run);
      else if (run.sessionLeaseId) {
        const session = await readAuthorizedLeaseSnapshotReadOnly(this.dataRoot, run.sessionLeaseId);
        if (session?.state === "held" && session.payload.intentId === run.intentId) throw new Error("Retained worktree session transition is still active.");
      }
    };
    const { assertWorktreeBinding } = await import("./workspace.js");
    const assertGit = () => assertWorktreeBinding(run.worktreePath, run.branch, run.commonGitDir, this.expectedHead(run), false, run.gitDir);
    await assertRun();
    await assertGit();
    const leaseId = digest(`worktree-mutation\0${run.runId}`);
    const existing = await readAuthorizedLeaseSnapshotReadOnly(this.dataRoot, leaseId);
    if (existing?.state === "held" && !(await this.releaseSettledProofProducer(run, leaseId))) {
      const prior = existing.payload;
      if (prior.operation !== "retained-compaction" || prior.intentId !== run.intentId || prior.runId !== run.runId ||
          prior.ownerHost !== hostname() || typeof prior.ownerPid !== "number" || !Number.isSafeInteger(prior.ownerPid) || prior.ownerPid <= 0 ||
          existing.legacy || existing.revision === null) throw new Error("The retained worktree is leased by an active or unverified mutation or producer.");
      let stopped = false;
      try { process.kill(prior.ownerPid, 0); } catch (error) { stopped = (error as NodeJS.ErrnoException).code === "ESRCH"; }
      if (!stopped) throw new Error("A retained compaction owner is active or cannot be verified stopped.");
      await releaseAuthorizedLeaseAtGeneration(this.dataRoot, leaseId, run.intentId, prior.leaseToken, existing.revision,
        digest(JSON.stringify({ leaseId, revision: existing.revision, state: "held", payload: prior })));
    }
    const leaseToken = randomUUID();
    const payload = { intentId: run.intentId, leaseToken, runId: run.runId, operation, ownerPid: process.pid, ownerHost: hostname() };
    await acquireAuthorizedLease(this.dataRoot, leaseId, payload);
    try {
      const acquired = await readAuthorizedLeaseSnapshotReadOnly(this.dataRoot, leaseId);
      if (!acquired || acquired.state !== "held" || acquired.revision === null || acquired.payload.leaseToken !== leaseToken)
        throw new Error("Retained output producer lease generation is unavailable.");
      const generation = digest(JSON.stringify({ leaseId, revision: acquired.revision, state: acquired.state, payload: acquired.payload }));
      const assertOwner = async () => {
        await assertRun();
        const claimed = await readAuthorizedLeaseSnapshotReadOnly(this.dataRoot, leaseId);
        if (!claimed || claimed.state !== "held" || claimed.revision !== acquired.revision ||
            JSON.stringify(claimed.payload) !== JSON.stringify(payload)) throw new Error("Retained workspace storage lease changed.");
      };
      await assertOwner();
      const result = await action(registration, assertOwner, generation);
      if (operation === "retained-compaction") { await assertOwner(); await assertGit(); }
      return result;
    } finally { await releaseAuthorizedLease(this.dataRoot, leaseId, run.intentId, leaseToken); }
  }

  private async runOutputScope<T extends GateResult>(run: Run, scope: string, command: string, execute: () => Promise<T>,
    authority?: StorageProducerAuthority): Promise<{ result: T; storageIssue?: RetainedStorageReport }> {
    const manifest = run.policy.retainedStorage?.producerManifests[scope];
    if (!manifest) {
      await prepareScopeOutputs(run.worktreePath, run.policy, scope);
      return { result: await execute() };
    }
    let capture: Awaited<ReturnType<typeof captureProducerOutputs>> | undefined;
    let storageIssue: RetainedStorageReport | undefined;
    const storage = this.hooks?.retainedStorage;
    try {
      if (!authority || !storage?.recordProduced) throw new Error("Retained producer registration is unavailable.");
      await authority.assertOwner();
      capture = await captureProducerOutputs(run.worktreePath, manifest, run.policy.outputRetention?.roots[scope] ?? []);
    } catch (error) { storageIssue = this.storageBlocker(error); }
    const result = await execute();
    if (capture && authority && storage?.recordProduced && result.exitCode === 0) {
      try {
        const output = await capture();
        await authority.assertOwner();
        if (output.files.length || output.clones?.length) {
          await storage.recordProduced({ run, registration: authority.registration, assertOwner: authority.assertOwner,
            generation: { generationId: `${run.runId}-${run.revision}-${scope}`, revision: run.revision, scope, ...output, producerSha256: digest(command) } });
          await authority.assertOwner();
        }
      } catch (error) { storageIssue = this.storageBlocker(error); }
    }
    return { result, storageIssue };
  }

  private async withOutputProducer<T>(run: Run, action: (authority: StorageProducerAuthority | undefined,
    assertOwner: () => Promise<void>, producerGeneration?: string) => Promise<T>): Promise<T> {
    if (run.policy.retainedStorage && this.hooks?.retainedStorage) {
      return this.withRetainedStorageLease(run, "retained-output-producer",
        (registration, assertOwner, generation) => action({ registration, assertOwner }, assertOwner, generation));
    }
    if (run.mutationOperation || run.commitOperation || run.preparedCommit || run.terminalCommit)
      throw new Error("The worktree has an unfinished mutation.");
    // Use the same lease as commits, prepared merges and retained output writers.
    const leaseId = digest("worktree-mutation\0" + run.runId), leaseToken = randomUUID();
    const payload = { intentId: run.intentId, leaseToken, runId: run.runId,
      operation: "output-producer", ownerPid: process.pid, ownerHost: hostname() };
    await this.releaseSettledProofProducer(run, leaseId);
    await acquireAuthorizedLease(this.dataRoot, leaseId, payload);
    try {
      const acquired = await readAuthorizedLeaseSnapshotReadOnly(this.dataRoot, leaseId);
      if (!acquired || acquired.state !== "held" || acquired.revision === null || acquired.payload.leaseToken !== leaseToken)
        throw new Error("Output producer lease generation is unavailable.");
      const generation = digest(JSON.stringify({ leaseId, revision: acquired.revision, state: acquired.state, payload: acquired.payload }));
      const assertOwner = async () => {
        const current = await this.run(run.intentId);
        if (current.runId !== run.runId || current.revision !== run.revision)
          throw new Error("The worktree owner changed during output production.");
        await this.assertSessionLease(current);
        const owner = await readAuthorizedLeaseSnapshotReadOnly(this.dataRoot, leaseId);
        if (!owner || owner.state !== "held" || owner.revision !== acquired.revision ||
            JSON.stringify(owner.payload) !== JSON.stringify(payload)) throw new Error("Output producer lease changed.");
      };
      await assertOwner();
      return await action(undefined, assertOwner, generation);
    } finally {
      await releaseAuthorizedLease(this.dataRoot, leaseId, run.intentId, leaseToken);
    }
  }

  private async releaseSettledProofProducer(run: Run, leaseId: string): Promise<boolean> {
    const lease = await readAuthorizedLeaseSnapshotReadOnly(this.dataRoot, leaseId);
    if (!lease || lease.state !== "held" || lease.legacy || lease.revision === null) return false;
    const owner = lease.payload;
    if (owner.intentId !== run.intentId || owner.runId !== run.runId ||
        (owner.operation !== "output-producer" && owner.operation !== "retained-output-producer") ||
        owner.ownerHost !== hostname() || typeof owner.ownerPid !== "number" || !Number.isSafeInteger(owner.ownerPid) || owner.ownerPid <= 0) return false;
    const generation = digest(JSON.stringify({ leaseId, revision: lease.revision, state: lease.state, payload: owner }));
    // A stopped server alone does not prove that its child command has stopped.
    const completed = run.evidence.some(item => item.producerGeneration === generation &&
      (item.kind === "proof_passed" || item.kind === "proof_recovery_started" ||
        item.kind === "checkpoint_verification" || item.kind === undefined && item.proofReceiptVersion === 1));
    if (!completed) return false;
    let stopped = false;
    try { process.kill(owner.ownerPid, 0); }
    catch (error) { stopped = (error as NodeJS.ErrnoException).code === "ESRCH"; }
    if (stopped) await releaseAuthorizedLeaseAtGeneration(this.dataRoot, leaseId, run.intentId, owner.leaseToken, lease.revision, generation);
    return stopped;
  }
  async withSerializedBeginAttempt<T>(intentId: string, action: () => Promise<T>): Promise<T> {
    const resolvedRoot = path.resolve(this.dataRoot);
    const rootKey = process.platform === "win32" ? resolvedRoot.toLowerCase() : resolvedRoot;
    const key = rootKey + "\0" + intentId;
    const previous = beginAttemptQueues.get(key) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>(resolve => { release = resolve; });
    beginAttemptQueues.set(key, current);
    await previous;
    try { return await this.withBeginAttemptGate(intentId, action); }
    finally {
      release();
      if (beginAttemptQueues.get(key) === current) beginAttemptQueues.delete(key);
    }
  }
  async withBeginAttemptGate<T>(intentId: string, action: () => Promise<T>): Promise<T> {
    const leaseId = `begin-attempt-${digest(intentId)}`, leaseToken = randomUUID();
    await acquireAuthorizedLease(this.dataRoot, leaseId, { intentId, leaseToken, operation: "begin-attempt" });
    try { return await action(); }
    finally { await releaseAuthorizedLease(this.dataRoot, leaseId, intentId, leaseToken); }
  }
  async diagnoseBegin(args: BeginDiagnosticArgs) {
    const diagnosis = await createBeginDiagnosticAdapter(this.dataRoot)(args);
    if (diagnosis.diagnosis !== "inspected" || diagnosis.session_match !== "same" || !diagnosis.project_root_matches) return diagnosis;
    return { ...diagnosis, user_request: await this.userRequests({ projectRoot: args.project_root, intentId: args.intent_id, sessionId: args.session_id }) };
  }
  async beginCancellationFor(intentId: string): Promise<BeginCancellationMarker | undefined> {
    await readFile(path.join(this.dataRoot, "authority.key"), "utf8");
    try { return await readAuthorizedReadOnly<BeginCancellationMarker>(this.dataRoot, "begin-cancellations", safeId(intentId)); }
    catch (error: any) { if (error.code === "ENOENT") return undefined; throw error; }
  }
  async readBeginCancellationEvidence(intentId: string) {
    const operation = await readAuthorizedReadOnly<BeginOperation>(this.dataRoot, "begin-operations", safeId(intentId));
    if (operation.intentId !== intentId) throw new Error("signed Begin operation binding is invalid");
    const [intent, repository, lease, consumed] = await Promise.all([
      readAuthorizedReadOnly<Intent>(this.dataRoot, "intents", safeId(intentId)),
      readAuthorizedReadOnly<BeginRepository>(this.dataRoot, "begin-repositories", safeId(operation.operationToken)),
      readAuthorizedReadOnly<BeginLease>(this.dataRoot, "begin-leases", safeId(operation.operationToken)),
      readAuthorizedReadOnly<{ schemaVersion: number; operationToken: string; intentId: string }>(this.dataRoot, "begin-intent-consumed", safeId(operation.operationToken)),
    ]);
    let activeProjection: Record<string, any> | undefined;
    try { activeProjection = await readAuthorizedReadOnly<Record<string, any>>(this.dataRoot, "active", operation.sessionId); }
    catch (error: any) { if (error.code !== "ENOENT") throw error; }
    let completedSessionTombstone = false;
    let completedSessionOwner = false;
    let pausedSessionOwner: Pick<Run, "worktreePath" | "branch" | "commonGitDir"> | undefined;
    if (activeProjection) {
      const sessionLeaseId = digest(`session-active\0${operation.sessionId}`);
      const sessionLease = await readAuthorizedLeaseSnapshotReadOnly<any>(this.dataRoot, sessionLeaseId);
      if (JSON.stringify(Object.keys(activeProjection).sort()) === JSON.stringify(["complete", "intentId", "operationToken"]) &&
          activeProjection.intentId === "none" &&
          activeProjection.complete === true && typeof activeProjection.operationToken === "string" &&
          activeProjection.operationToken && activeProjection.operationToken !== operation.operationToken &&
          sessionLease?.state === "released" && !sessionLease.legacy &&
          Number.isSafeInteger(sessionLease.revision) && sessionLease.payload.sessionId === operation.sessionId &&
          sessionLease.payload.operation === "session-active" && typeof sessionLease.payload.intentId === "string" &&
          sessionLease.payload.intentId !== intentId && typeof sessionLease.payload.operationToken === "string" &&
          typeof sessionLease.payload.runId === "string" && typeof sessionLease.payload.leaseToken === "string") {
        const priorIntentId = sessionLease.payload.intentId;
        const [priorOperation, projectedPriorRun] = await Promise.all([
          readAuthorizedReadOnly<BeginOperation>(this.dataRoot, "begin-operations", safeId(priorIntentId)),
          readAuthorizedReadOnly<Run>(this.dataRoot, "runs", safeId(priorIntentId)),
        ]);
        const priorRun = projectedPriorRun.schemaVersion === 2 ? await this.interruptionRunReadOnly(priorIntentId) : projectedPriorRun;
        completedSessionTombstone = priorOperation.schemaVersion === 1 && priorOperation.intentId === priorIntentId &&
          priorOperation.sessionId === operation.sessionId && priorOperation.operationToken === activeProjection.operationToken &&
          priorOperation.runId === sessionLease.payload.runId && isSupportedRunSchema(priorRun) &&
          priorRun.intentId === priorIntentId && priorRun.runId === sessionLease.payload.runId &&
          priorRun.operationToken === priorOperation.operationToken && priorRun.sessionId === operation.sessionId &&
          priorRun.phase === "complete" && priorRun.status === "green";
      }
    }
    if (activeProjection?.schemaVersion === 1 &&
        JSON.stringify(Object.keys(activeProjection).sort()) === JSON.stringify(
          ["intentId", "leaseId", "leaseToken", "operationToken", "runId", "schemaVersion", "sessionId"]) &&
        typeof activeProjection.intentId === "string" && activeProjection.intentId !== intentId &&
        activeProjection.sessionId === operation.sessionId) {
      const sessionLeaseId = digest(`session-active\0${operation.sessionId}`);
      const sessionLease = await readAuthorizedLeaseSnapshotReadOnly<any>(this.dataRoot, sessionLeaseId);
      const owner = sessionLease?.payload;
      if (sessionLease?.state === "released" && !sessionLease.legacy &&
          Number.isSafeInteger(sessionLease.revision) && owner?.operation === "session-active" &&
          owner.intentId === activeProjection.intentId && owner.sessionId === operation.sessionId &&
          owner.runId === activeProjection.runId && owner.operationToken === activeProjection.operationToken &&
          owner.leaseToken === activeProjection.leaseToken && owner.leaseToken === owner.operationToken &&
          activeProjection.leaseId === sessionLeaseId && typeof owner.operationToken === "string" &&
          owner.operationToken && owner.operationToken !== operation.operationToken &&
          owner.runId !== operation.runId) {
        let priorRun: Run | undefined;
        try { priorRun = await this.interruptionRunReadOnly(owner.intentId); }
        catch (error: any) {
          const absentLegacyChain = (error.code === "ENOENT" && typeof error.path === "string" &&
            samePath(error.path, path.join(this.dataRoot, "run-revisions"))) ||
            error.message === "legacy run has no authenticated revision chain for interruption recovery";
          if (!absentLegacyChain) throw error;
          // An absent legacy chain grants no completed-owner exception. Existing paused-owner
          // recovery authenticates its own evidence independently.
        }
        // A paused task retains its task-owner projection after releasing the session.
        // Authenticate legacy paused records independently; they never gain the completed-owner exception.
        let pausedRun = priorRun;
        if (!pausedRun) {
          try {
            const legacyRun = await readAuthorizedReadOnly<Run>(this.dataRoot, "runs", safeId(owner.intentId));
            if (legacyRun.schemaVersion === 1 && !legacyRun.documentationScope && legacyRun.status === "paused") pausedRun = legacyRun;
          } catch (error: any) { if (error.code !== "ENOENT") throw error; }
        }
        const pausedActivation = pausedRun?.activationToken ?? pausedRun?.operationToken;
        if (pausedRun && isSupportedRunSchema(pausedRun) && pausedRun.status === "paused" &&
            ["tdd_red", "implement", "prove", "hitl", "complete"].includes(pausedRun.phase) &&
            pausedRun.intentId === owner.intentId && pausedRun.runId === owner.runId &&
            pausedRun.sessionId === operation.sessionId && pausedActivation === owner.operationToken &&
            typeof pausedRun.operationToken === "string" && pausedRun.operationToken.trim() &&
            pausedRun.operationToken !== operation.operationToken &&
            (pausedRun.sessionLeaseId === undefined || pausedRun.sessionLeaseId === sessionLeaseId) &&
            (pausedRun.sessionLeaseToken === undefined || pausedRun.sessionLeaseToken === owner.leaseToken) &&
            typeof pausedRun.worktreePath === "string" && pausedRun.worktreePath.trim() &&
            typeof pausedRun.branch === "string" && pausedRun.branch.trim() &&
            typeof pausedRun.commonGitDir === "string" && pausedRun.commonGitDir.trim()) {
          pausedSessionOwner = { worktreePath: pausedRun.worktreePath, branch: pausedRun.branch,
            commonGitDir: pausedRun.commonGitDir };
        }
        if (priorRun?.phase === "complete" && priorRun.status === "green") {
          const priorOperation = await readAuthorizedReadOnly<BeginOperation>(
            this.dataRoot, "begin-operations", safeId(owner.intentId));
          const activation = priorRun.activationToken ?? priorRun.operationToken;
          completedSessionOwner = priorOperation.schemaVersion === 1 &&
            priorOperation.intentId === owner.intentId && priorOperation.sessionId === operation.sessionId &&
            priorOperation.runId === owner.runId && isSupportedRunSchema(priorRun) &&
            priorRun.intentId === owner.intentId && priorRun.runId === owner.runId &&
            priorRun.operationToken === priorOperation.operationToken && priorRun.sessionId === operation.sessionId &&
            activation === owner.operationToken &&
            (priorRun.sessionLeaseId === undefined || priorRun.sessionLeaseId === sessionLeaseId) &&
            (priorRun.sessionLeaseToken === undefined || priorRun.sessionLeaseToken === owner.leaseToken) &&
            !priorRun.preparedCommit && !priorRun.commitOperation && !priorRun.mutationOperation &&
            !isPendingPlanReview(priorRun);
        }
      }
    }
    return { intent, operation, repository, lease, consumed, completedSessionTombstone, completedSessionOwner, pausedSessionOwner };
  }
  async recordBeginCancellation(marker: BeginCancellationMarker) {
    return putAuthorizedOnceExact(this.dataRoot, "begin-cancellations", safeId(marker.intentId), marker);
  }
  async releaseBeginTargetLeaseAtGeneration(leaseId: string, intentId: string, leaseToken: string, expectedRevision: number, resourceGeneration: string) {
    return releaseAuthorizedLeaseAtGeneration(this.dataRoot, leaseId, intentId, leaseToken, expectedRevision, resourceGeneration);
  }
  private async assertBeginNotCancelled(intentId: string) {
    await assertIntentNotRepossessed(this.dataRoot, intentId);
    const marker = await this.beginCancellationFor(intentId);
    if (marker && marker.schemaVersion === 1 && marker.kind === "failed_begin_cancelled" && marker.intentId === intentId) {
      throw new Error("implementation Begin was cancelled and this intent cannot be retried");
    }
    if (marker) throw new Error("signed Begin cancellation marker is invalid");
  }
  async markIntent(intent: Intent): Promise<void> { await this.save("intents", intent.intentId, intent); }
  async claimScopedTaskIntent(candidate: Intent): Promise<Intent> {
    const commonGitDir = candidate.commonGitDir;
    if (!candidate.taskId || !commonGitDir || candidate.resumeOf) throw new Error("A scoped task start requires an exact repository and task identity");
    const matchesScope = (existing: Intent) => !existing.resumeOf && existing.taskId === candidate.taskId &&
      existing.targetBranch === candidate.targetBranch && (existing.commonGitDir ? samePath(existing.commonGitDir, commonGitDir) :
        samePath(existing.projectRoot, candidate.projectRoot));
    const verify = (existing: Intent) => {
      if (!matchesScope(existing)) {
        throw new Error("Existing signed task identity conflicts with the requested repository, scope or branch");
      }
      return existing;
    };
    const cancelled = async (existing: Intent) => {
      const marker = await this.beginCancellationFor(existing.intentId);
      if (!marker) return false;
      if (marker.schemaVersion !== 1 || marker.kind !== "failed_begin_cancelled" || marker.intentId !== existing.intentId ||
          marker.sessionId !== existing.sessionId || marker.turnId !== existing.turnId) {
        throw new Error("Signed task cancellation does not match the exact previous intent");
      }
      const lease = await readAuthorizedLeaseSnapshotReadOnly(this.dataRoot, marker.leaseId);
      if (lease?.state === "held" && lease.payload?.intentId === existing.intentId) {
        throw new Error("Finish releasing the cancelled Begin target lease before retrying the task");
      }
      return true;
    };
    const previous = await this.intentRecord(candidate.intentId);
    if (previous && !await cancelled(verify(previous))) return previous;
    let names: string[] = [];
    try { names = await readdir(path.join(this.dataRoot, "intents")); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    const matches: Intent[] = [];
    const cancelledIds: string[] = previous ? [previous.intentId] : [];
    const ids = names.filter(name => /^[a-zA-Z0-9_-]+\.json$/.test(name)).map(name => name.slice(0, -5));
    for (let offset = 0; offset < ids.length; offset += 16) {
      const batch = await Promise.all(ids.slice(offset, offset + 16).map(id => this.intentRecord(id).catch(() => undefined)));
      for (const item of batch) {
        if (!item || item.intentId === previous?.intentId || !matchesScope(item)) continue;
        if (await cancelled(item)) cancelledIds.push(item.intentId);
        else matches.push(item);
      }
    }
    if (matches.length > 1) throw new Error("Multiple authenticated intents match the task. Resolve the existing ownership before starting another checkout.");
    if (matches.length === 1) return matches[0];
    const nextId = cancelledIds.includes(candidate.intentId) ? deterministicIntentId([candidate.intentId, cancelledIds.sort()]) : candidate.intentId;
    const next = nextId === candidate.intentId ? candidate : { ...candidate, intentId: nextId,
      ...(candidate.generatedBranch ? { generatedBranch: namedIntentBranch(nextId, candidate.taskTitle ?? candidate.taskId) } : {}) };
    try { return await putAuthorizedOnceExact(this.dataRoot, "intents", nextId, next); }
    catch (error) {
      const competing = await this.intentRecord(nextId);
      if (!competing) throw error;
      verify(competing);
      if (await cancelled(competing)) throw new Error("The new task selection was cancelled concurrently; resolve the signed cancellation before selecting a successor");
      return competing;
    }
  }
  async issueIdempotentIntent(request: { sessionId: string; turnId: string; projectRoot: string; prompt: string; taskId?: string; taskTitle?: string; milestone?: string; resumeOf?: string; targetBranch?: string; hostedBase?: { ref: string; expected_oid: string }; action?: string; requestKind?: "instruction" | "goal"; sourceRequestId?: string; planReference?: PlanReference; externalTaskReference?: ExternalTaskReference }, factory: () => Promise<Intent>): Promise<Intent> {
    if (request.sourceRequestId && await this.hostedAmendment(request.sourceRequestId)) throw new Error("This instruction already extends a hosted task. Continue the original binding.");
    const normalized = JSON.parse(JSON.stringify({ ...request, projectRoot: path.resolve(request.projectRoot) }));
    const key = [normalized.projectRoot, request.sessionId, request.turnId];
    const legacyId = digest(JSON.stringify(key));
    const id = request.sourceRequestId ? digest(JSON.stringify([...key, request.sourceRequestId])) : legacyId;
    type Receipt = { request: typeof normalized; intent: Intent };
    let receipt: Receipt | undefined;
    try { receipt = await this.load<Receipt>("intent-issuance", id); } catch (error: any) { if (error.code !== "ENOENT") throw error; }
    // Old receipts were keyed by turn. Use one only for its original source. Never rewrite it.
    if (!receipt && id !== legacyId) {
      let legacy: Receipt | undefined;
      try { legacy = await this.load<Receipt>("intent-issuance", legacyId); } catch (error: any) { if (error.code !== "ENOENT") throw error; }
      if (legacy && (legacy.request.sourceRequestId === request.sourceRequestId ||
          (!legacy.request.sourceRequestId && legacy.request.prompt === request.prompt && legacy.request.adapterPrompt !== undefined))) receipt = legacy;
    }
    if (!receipt) {
      const candidate = { request: normalized, intent: await factory() };
      try { receipt = await putAuthorizedOnceExact(this.dataRoot, "intent-issuance", id, candidate); }
      catch (error) { try { receipt = await this.load<Receipt>("intent-issuance", id); } catch { throw error; } }
    }
    const recorded = request.sourceRequestId ? { ...receipt.request, adapterPrompt: undefined, sourceRequestId: request.sourceRequestId } : receipt.request;
    if (!isDeepStrictEqual(recorded, request.sourceRequestId ? { ...normalized, adapterPrompt: undefined } : normalized))
      throw new Error("Signed instruction scope changed. Use its recorded task and branch, or select the applicable authenticated instruction.");
    try { const existing = await this.load<Intent>("intents", receipt.intent.intentId); if (JSON.stringify({ ...existing, consumed: undefined }) !== JSON.stringify({ ...receipt.intent, consumed: undefined })) throw new Error("issued intent differs from its signed issuance receipt"); }
    catch (error: any) { if (error.code !== "ENOENT") throw error; await putAuthorizedOnceExact(this.dataRoot, "intents", receipt.intent.intentId, receipt.intent); }
    return receipt.intent;
  }
  async recordUserAuthorization(input: Parameters<typeof recordUserAuthorizations>[1]) { return recordUserAuthorizations(this.dataRoot, input); }
  async userAuthorizations(query: AuthorizationQuery) { return userAuthorizationStatus(this.dataRoot, query); }
  async draftPublicationRun(intentId: string, sessionId: string): Promise<Run> {
    const run = await this.run(intentId);
    if (run.sessionId !== sessionId) throw new Error("Draft publication belongs to the recorded task owner");
    if (run.status !== "green" && run.status !== "paused") await this.assertSessionLease(run);
    return run;
  }
  async recordUserRequest(input: UserRequestInput) {
    const request = await recordUserRequest(this.dataRoot, input);
    if (input.source === "UserPromptSubmit" && input.sourceIntentId === input.intentId) {
      const issued = await this.intentRecord(input.intentId);
      if (issued?.hostedRef && issued.sourceRequestId) await this.applyHostedAmendments(issued);
    }
    return request;
  }

  // Rebuild from signed instruction selectors, never from adapter-provided prose.
  // Begin repeats this after interrupted issuance. Both writes are idempotent.
  private async applyHostedAmendments(intent: Intent) {
    const {sessionId,turnId,projectRoot,intentId,taskId} = intent;
    const query = {sessionId,turnId,projectRoot};
    const parent = await this.userRequestSource({...query,sourceId:intent.sourceRequestId});
    if (!parent || parent.originalText !== intent.prompt) throw new Error("Missing original hosted instruction");
    const root = parent.parentSourceId ?? parent.id;
    for (let index=(parent.instructionSequence ?? 0)+1;;index++) {
      const slot = await readAuthorizedReadOnly<{id:string;parent:string;instructionSequence:number}>(
        this.dataRoot,"instruction-order",root+"-"+index).catch(error=>{if(error.code!=="ENOENT") throw error;});
      if (!slot) break;
      if (slot.parent !== root || slot.instructionSequence !== index) throw new Error("Instruction order mismatch");
      const link = await this.hostedAmendment(slot.id);
      if (!link || link.after !== parent.id) continue;
      const source = await this.userRequestSource({...query,sourceId:slot.id});
      if (!source || source.parentSourceId !== root || source.instructionSequence !== index)
        throw new Error("Invalid signed hosted amendment");
      const binding = {...query,intentId,taskId,source:source.source,prompt:source.originalText};
      await recordUserRequest(this.dataRoot, {...binding, sourceIntentId:hookIntentId(source.id),
        sourceRecordedAt:source.recordedAt, requestKind:source.requestKind });
      await recordUserAuthorizations(this.dataRoot, {...binding, sourceRequestId:source.id, supplementId:source.id,
        instructionSequence:index, recordedAt:source.recordedAt});
    }
  }

  private async hostedAmendment(id:string) {
    const link = await readAuthorizedReadOnly<{sourceId:string;after:string}>(this.dataRoot,"hosted-amendments",id)
      .catch(error=>{if(error.code!=="ENOENT") throw error;});
    if (link && link.sourceId !== id) throw new Error("Hosted instruction binding mismatch");
    return link;
  }
  async userRequests(query: UserRequestQuery) { return userRequestStatus(this.dataRoot, query); }
  async userRequestSource(query: UserRequestSourceQuery) { return readUserRequestSource(this.dataRoot, query); }
  async validateIntent(intentId: string, projectRoot: string): Promise<Intent> { await this.assertBeginNotCancelled(intentId); const intent = await this.load<Intent>("intents", intentId); if (intent.consumed || intent.resumeOf) throw new Error("implementation intent is invalid or consumed"); if (path.resolve(intent.projectRoot) !== path.resolve(projectRoot)) throw new Error("intent project root mismatch"); return intent; }
  async intentRecord(intentId: string): Promise<Intent | undefined> {
    try {
      const intent = await readAuthorizedReadOnly<Intent>(this.dataRoot, "intents", safeId(intentId));
      if (intent.intentId !== intentId) throw new Error("signed intent identity has diverged");
      return intent;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  async beginOperationFor(intentId: string): Promise<BeginOperation> { return this.load("begin-operations", safeId(intentId)); }
  async activatedBeginRun(operation: BeginOperation): Promise<Run | undefined> { await this.assertBeginOperation(operation); try { const activated = await this.load<any>("begin-activated", operation.operationToken); if (activated.intentId !== operation.intentId || activated.runId !== operation.runId) throw new Error("activated begin checkpoint does not match its reservation"); const run = await this.run(operation.intentId); await this.assertSessionLease(run); const active = await this.load<any>("begin-active", operation.operationToken); await this.project("active", operation.sessionId, active); await this.project("runs", operation.intentId, run); await this.project("permits", `${run.sessionId}-${run.turnId}`, this.permit(run)); return run; } catch (error: any) { if (error.code === "ENOENT") return undefined; throw error; } }
  private async assertIntentSource(intent: Intent) {
    if (!intent.sourceRequestId) return; // Authenticated legacy intent or direct trusted adapter.
    const query = { projectRoot: intent.projectRoot, sessionId: intent.sessionId, turnId: intent.turnId, sourceId: intent.sourceRequestId };
    const source = await this.userRequestSource(query);
    if (!source || source.originalText !== intent.prompt) throw new Error("Signed instruction source does not match the recorded intent");
    if (intent.hostedRef) await this.applyHostedAmendments(intent);
    await assertInstructionEligible(this.dataRoot, { ...query, intentId: intent.resumeOf ?? intent.intentId });
  }
  async reserveBegin(input: { intentId: string; objective: string; projectRoot: string; taskId?: string; leaseToken?: string }): Promise<BeginOperation> {
    await this.assertBeginNotCancelled(input.intentId);
    const intent = await this.load<Intent>("intents", safeId(input.intentId)); if (intent.resumeOf) throw new Error("resume intent cannot reserve a new implementation");
    await this.assertIntentSource(intent);
    let existing: BeginOperation | undefined;
    try { existing = await this.beginOperationFor(input.intentId); } catch (error: any) { if (error.code !== "ENOENT") throw error; }
    if (existing) { this.assertBeginReservation(existing, intent, { ...input, taskId: input.taskId ?? existing.taskId }); await putAuthorizedOnceExact(this.dataRoot, "begin-intent-consumed", existing.operationToken, { schemaVersion: 1, operationToken: existing.operationToken, intentId: existing.intentId }); if (!intent.consumed) await this.project("intents", input.intentId, { ...intent, consumed: true }); return existing; }
    if (intent.consumed) throw new Error("implementation intent is consumed without a signed begin reservation");
    if (!samePath(intent.projectRoot, input.projectRoot)) throw new Error("intent project root mismatch");
    if (intent.taskId && input.taskId !== undefined && input.taskId !== intent.taskId) throw new Error("Begin task_id conflicts with the signed intent");
    input = { ...input, taskId: intent.taskId ?? input.taskId };
    // Index before publication so a crash cannot leave a new reservation unlisted.
    // A reference is only a lookup hint. The signed operation still owns recovery.
    await putAuthorizedOnceExact(this.dataRoot, path.join("begin-by-session", digest(`session-active\0${intent.sessionId}`)),
      safeId(intent.intentId), { schemaVersion: 1, sessionId: intent.sessionId, intentId: intent.intentId });
    const candidate: BeginOperation = { schemaVersion: 1, intentId: intent.intentId, operationToken: randomUUID(), leaseToken: input.leaseToken ?? randomUUID(), runId: `codex-${randomUUID()}`, startedAt: new Date().toISOString(), sessionId: intent.sessionId, turnId: intent.turnId, projectRoot: path.resolve(intent.projectRoot), objective: input.objective, ...(input.taskId ? { taskId: input.taskId } : {}), ...(intent.generatedBranch ? { generatedBranch: intent.generatedBranch } : {}), ...(intent.targetBranch ? { targetBranch: intent.targetBranch, targetOid: intent.targetOid } : intent.hostedRef ? { targetOid: intent.targetOid } : {}) };
    let operation: BeginOperation;
    try { operation = await putAuthorizedOnceExact(this.dataRoot, "begin-operations", safeId(input.intentId), candidate); }
    catch (error) { if (!String((error as Error).message).includes("checkpoint does not match")) throw error; operation = await this.beginOperationFor(input.intentId); }
    this.assertBeginReservation(operation, intent, input); const current = await this.load<Intent>("intents", input.intentId); this.assertBeginReservation(operation, current, input); await putAuthorizedOnceExact(this.dataRoot, "begin-intent-consumed", operation.operationToken, { schemaVersion: 1, operationToken: operation.operationToken, intentId: operation.intentId }); if (!current.consumed) await this.project("intents", input.intentId, { ...current, consumed: true }); return operation;
  }
  async checkpointBeginRepository(operation: BeginOperation, repository: { projectRoot: string; baseHead: string; commonGitDir: string }, policy: ProjectPolicy): Promise<BeginRepository> {
    await this.assertBeginOperation(operation); const value: BeginRepository = { schemaVersion: 1, operationToken: operation.operationToken, projectRoot: path.resolve(repository.projectRoot), baseHead: repository.baseHead, commonGitDir: path.resolve(repository.commonGitDir), policySha256: digest(JSON.stringify(policy)) };
    if (!samePath(value.projectRoot, operation.projectRoot) || !/^[0-9a-f]{40,64}$/i.test(value.baseHead) || (operation.targetOid && operation.targetOid !== value.baseHead)) throw new Error("repository checkpoint does not match the signed begin reservation");
    return putAuthorizedOnceExact(this.dataRoot, "begin-repositories", operation.operationToken, value);
  }
  async ensureBeginTargetLease(operation: BeginOperation, repository: BeginRepository): Promise<{ leaseId: string; leaseToken: string; leaseRevision: number; resourceGeneration: string } | undefined> {
    await this.assertBeginOperation(operation); if (!operation.targetBranch || !operation.targetOid) return undefined;
    const leaseId = digest(`${path.resolve(repository.commonGitDir)}\0refs/heads/${operation.targetBranch}`.toLowerCase()), payload = { intentId: operation.intentId, leaseToken: operation.leaseToken, operationToken: operation.operationToken, commonGitDir: path.resolve(repository.commonGitDir), targetBranch: operation.targetBranch, targetOid: operation.targetOid };
    try { await ensureAuthorizedLease(this.dataRoot, leaseId, payload); }
    catch (error) {
      if (!String((error as Error).message).includes("already leased")) throw error;
      const priorLease = await readAuthorizedLease<any>(this.dataRoot, leaseId); let prior: Run; try { prior = await this.run(priorLease.intentId); } catch { throw error; }
      if (prior.phase !== "complete" || prior.status !== "green" || prior.leaseId !== leaseId || prior.leaseToken !== priorLease.leaseToken) throw error;
      await releaseAuthorizedLease(this.dataRoot, leaseId, prior.intentId, priorLease.leaseToken); await ensureAuthorizedLease(this.dataRoot, leaseId, payload);
    }
    const snapshot = await readAuthorizedLeaseSnapshotReadOnly<any>(this.dataRoot, leaseId);
    if (!snapshot || snapshot.state !== "held" || snapshot.legacy || !Number.isSafeInteger(snapshot.revision) ||
        snapshot.payload.intentId !== operation.intentId || snapshot.payload.leaseToken !== operation.leaseToken ||
        snapshot.payload.operationToken !== operation.operationToken || snapshot.payload.targetBranch !== operation.targetBranch ||
        snapshot.payload.targetOid !== operation.targetOid || !samePath(snapshot.payload.commonGitDir, repository.commonGitDir)) {
      throw new Error("target lease changed before the signed Begin lease checkpoint");
    }
    const resourceGeneration = digest(JSON.stringify({ leaseId, revision: snapshot.revision, state: snapshot.state, payload: snapshot.payload }));
    return { leaseId, leaseToken: operation.leaseToken, leaseRevision: snapshot.revision!, resourceGeneration };
  }
  async checkpointBeginLease(operation: BeginOperation, repository: BeginRepository, lease?: { leaseId: string; leaseToken: string; leaseRevision?: number; resourceGeneration?: string }): Promise<BeginLease> {
    await this.assertBeginOperation(operation);
    let leaseFields: Partial<BeginLease> = {};
    if (lease) {
      const snapshot = await readAuthorizedLeaseSnapshotReadOnly<any>(this.dataRoot, lease.leaseId);
      if (!snapshot || snapshot.state !== "held" || snapshot.legacy || !Number.isSafeInteger(snapshot.revision) ||
          snapshot.payload.intentId !== operation.intentId || snapshot.payload.leaseToken !== operation.leaseToken ||
          (snapshot.payload.operationToken !== undefined && snapshot.payload.operationToken !== operation.operationToken) ||
          snapshot.payload.targetBranch !== operation.targetBranch ||
          snapshot.payload.targetOid !== operation.targetOid || !samePath(snapshot.payload.commonGitDir, repository.commonGitDir)) {
        throw new Error("target lease checkpoint does not match its signed authority");
      }
      const resourceGeneration = digest(JSON.stringify({ leaseId: lease.leaseId, revision: snapshot.revision, state: snapshot.state, payload: snapshot.payload }));
      if ((lease.leaseRevision !== undefined && lease.leaseRevision !== snapshot.revision) ||
          (lease.resourceGeneration !== undefined && lease.resourceGeneration !== resourceGeneration)) {
        throw new Error("target lease changed before the signed Begin lease checkpoint");
      }
      leaseFields = { leaseRevision: snapshot.revision!, resourceGeneration };
    }
    const value: BeginLease = { schemaVersion: 1, operationToken: operation.operationToken, ...(lease ? { leaseId: lease.leaseId, leaseToken: lease.leaseToken, ...leaseFields, commonGitDir: repository.commonGitDir, targetBranch: operation.targetBranch, targetOid: operation.targetOid } : {}) };
    if (Boolean(operation.targetBranch) !== Boolean(lease) || (lease && lease.leaseToken !== operation.leaseToken)) throw new Error("target lease checkpoint does not match the signed begin reservation");
    return putAuthorizedOnceExact(this.dataRoot, "begin-leases", operation.operationToken, value);
  }
  async checkpointBeginWorkspace(operation: BeginOperation, workspace: Omit<BeginWorkspace, "schemaVersion" | "operationToken"> & { primaryProjectRoot?: string }): Promise<BeginWorkspace> {
    await this.assertBeginOperation(operation);
    const { primaryProjectRoot, ...ownedWorkspace } = workspace;
    const value: BeginWorkspace = { schemaVersion: 1, operationToken: operation.operationToken, ...ownedWorkspace, projectRoot: path.resolve(workspace.projectRoot), worktreePath: path.resolve(workspace.worktreePath), commonGitDir: path.resolve(workspace.commonGitDir), gitDir: path.resolve(workspace.gitDir) };
    const primary = primaryProjectRoot === undefined ? operation.projectRoot : await (await import("./workspace.js")).primaryRepositoryRoot(operation.projectRoot, value.commonGitDir);
    if (primaryProjectRoot !== undefined && !samePath(primary, primaryProjectRoot)) throw new Error("workspace primary root differs from the registered Git repository");
    const canonical = path.join(primary, ".captain-sdlc", "worktrees");
    if (!samePath(path.dirname(value.worktreePath), canonical) || !samePath(value.projectRoot, operation.projectRoot) || value.targetBranch !== operation.targetBranch ||
        (operation.targetBranch && value.branch !== operation.targetBranch)) throw new Error("workspace checkpoint does not match the signed begin reservation");
    return putAuthorizedOnceExact(this.dataRoot, "begin-workspaces", operation.operationToken, value);
  }
  async checkpointBeginRun(operation: BeginOperation, policy: ProjectPolicy): Promise<Run> {
    await this.assertBeginOperation(operation); const repository = await this.load<BeginRepository>("begin-repositories", operation.operationToken), lease = await this.load<BeginLease>("begin-leases", operation.operationToken), workspace = await this.load<BeginWorkspace>("begin-workspaces", operation.operationToken);
    if (repository.policySha256 !== digest(JSON.stringify(policy)) || repository.baseHead !== workspace.baseHead || !samePath(repository.commonGitDir, workspace.commonGitDir)) throw new Error("begin checkpoints diverged before run activation");
    if (Boolean(operation.targetBranch) !== Boolean(lease.leaseId)) throw new Error("target lease checkpoint is missing or unexpected before run activation");
    if (lease.leaseId) {
      if (!lease.leaseToken || lease.leaseToken !== operation.leaseToken ||
          !Number.isSafeInteger(lease.leaseRevision) || typeof lease.resourceGeneration !== "string" ||
          !/^[0-9a-f]{64}$/i.test(lease.resourceGeneration)) {
        throw new Error("target lease generation is missing from the signed Begin checkpoint");
      }
      const current = await readAuthorizedLeaseSnapshotReadOnly<any>(this.dataRoot, lease.leaseId);
      const generation = current && typeof current.revision === "number"
        ? digest(JSON.stringify({ leaseId: lease.leaseId, revision: current.revision, state: current.state, payload: current.payload }))
        : undefined;
      if (!current || current.state !== "held" || current.legacy || current.revision !== lease.leaseRevision || generation !== lease.resourceGeneration ||
          current.payload.intentId !== operation.intentId || current.payload.leaseToken !== operation.leaseToken ||
          (current.payload.operationToken !== undefined && current.payload.operationToken !== operation.operationToken) ||
          current.payload.targetBranch !== operation.targetBranch ||
          current.payload.targetOid !== operation.targetOid || !samePath(current.payload.commonGitDir, repository.commonGitDir)) {
        throw new Error("target lease generation changed before run revision 0; Begin was fenced");
      }
    }
    const profile = (await this.load<Intent>("intents", operation.intentId)).requestedProfile ?? policy.profile; if (!(policy.profiles ?? [policy.profile]).includes(profile)) throw new Error(`requested ${profile} sequence is not allowed by trusted policy`); if (policy.commit?.require_task_trailer && (!operation.taskId || !/^[A-Za-z0-9._#-]+$/.test(operation.taskId))) throw new Error("trusted commit policy requires a safe task id");
    const run: Run = { schemaVersion: 1, revision: 0, runId: operation.runId, operationToken: operation.operationToken, intentId: operation.intentId, sessionId: operation.sessionId, turnId: operation.turnId, activationToken: operation.operationToken, ...(operation.taskId ? { taskId: operation.taskId } : {}), objective: operation.objective, projectRoot: workspace.projectRoot, worktreePath: workspace.worktreePath, baseHead: workspace.baseHead, branch: workspace.branch, ...(operation.targetBranch ? { targetBranch: operation.targetBranch } : {}), commonGitDir: workspace.commonGitDir, gitDir: workspace.gitDir, ...(lease.leaseId ? { leaseId: lease.leaseId, leaseToken: lease.leaseToken } : {}), profile, visualRequired: policy.visualRequired, startedAt: operation.startedAt, phase: "tdd_red", status: "running", policy, evidence: [] };
    await putAuthorizedOnceExact(this.dataRoot, "run-revisions", `${operation.intentId}-0`, run); const authoritative = await this.run(operation.intentId); await this.reconcileRunProjections(authoritative); return authoritative;
  }
  async checkpointBeginPermit(operation: BeginOperation, run: Run): Promise<ReturnType<LifecycleStore["permit"]>> { await this.assertBeginOperation(operation); let authoritative = await this.run(operation.intentId); const activated = await this.load<any>("begin-activated", operation.operationToken); if (run.runId !== operation.runId || authoritative.runId !== operation.runId || activated.operationToken !== operation.operationToken) throw new Error("run checkpoint is not activated for permit publication"); let claimedTurn: any; try { claimedTurn = await this.load<any>("begin-turn-resumes", operation.operationToken); } catch (error: any) { if (error.code !== "ENOENT") throw error; } if (claimedTurn) { if (claimedTurn.operationToken !== operation.operationToken || claimedTurn.intentId !== operation.intentId || claimedTurn.sessionId !== operation.sessionId || typeof claimedTurn.turnId !== "string") throw new Error("pending begin current-turn claim is invalid"); if (authoritative.turnId !== claimedTurn.turnId) authoritative = await this.update({ ...authoritative, turnId: claimedTurn.turnId }); } await this.assertSessionLease(authoritative); const permit = this.permit(authoritative); await putAuthorizedOnceExact(this.dataRoot, "begin-permits", `${operation.operationToken}-${authoritative.turnId}`, permit); await this.project("permits", `${operation.sessionId}-${authoritative.turnId}`, permit); return permit; }
  async checkpointBeginActive(operation: BeginOperation): Promise<{ intentId: string; operationToken: string }> {
    await this.assertBeginOperation(operation); let run = await this.run(operation.intentId); const sessionLeaseId = digest(`session-active\0${operation.sessionId}`), payload = { intentId: operation.intentId, leaseToken: operation.operationToken, operationToken: operation.operationToken, runId: operation.runId, sessionId: operation.sessionId, operation: "session-active" };
    try { await ensureAuthorizedLease(this.dataRoot, sessionLeaseId, payload); }
    catch (error) {
      if (!String((error as Error).message).includes("already leased")) throw error;
      const priorLease = await readAuthorizedLease<any>(this.dataRoot, sessionLeaseId), prior = await this.run(priorLease.intentId);
      if (prior.phase !== "complete" || prior.status !== "green" || prior.sessionLeaseId !== sessionLeaseId || prior.sessionLeaseToken !== priorLease.leaseToken) throw error;
      await releaseAuthorizedLease(this.dataRoot, sessionLeaseId, prior.intentId, priorLease.leaseToken); await ensureAuthorizedLease(this.dataRoot, sessionLeaseId, payload);
    }
    run = await this.run(operation.intentId);
    if (run.sessionLeaseId !== sessionLeaseId || run.sessionLeaseToken !== operation.operationToken) { try { run = await this.update({ ...run, sessionLeaseId, sessionLeaseToken: operation.operationToken }); } catch (error) { run = await this.run(operation.intentId); if (run.sessionLeaseId !== sessionLeaseId || run.sessionLeaseToken !== operation.operationToken) throw error; } }
    const active = { schemaVersion: 1, intentId: operation.intentId, operationToken: operation.operationToken, runId: operation.runId, sessionId: operation.sessionId, leaseId: sessionLeaseId, leaseToken: operation.operationToken };
    await putAuthorizedOnceExact(this.dataRoot, "begin-active", operation.operationToken, active); await this.project("active", operation.sessionId, active); return active;
  }
  async checkpointBeginActivated(operation: BeginOperation): Promise<Run> { await this.assertBeginOperation(operation); const run = await this.run(operation.intentId), active = await this.load<any>("begin-active", operation.operationToken); if (run.runId !== operation.runId || active.intentId !== operation.intentId || active.operationToken !== operation.operationToken) throw new Error("begin activation checkpoints are incomplete"); await this.assertSessionLease(run); await this.captureSessionOwner(run); await putAuthorizedOnceExact(this.dataRoot, "begin-activated", operation.operationToken, { schemaVersion: 1, operationToken: operation.operationToken, intentId: operation.intentId, runId: operation.runId, sessionId: operation.sessionId, turnId: operation.turnId }); await this.project("active", operation.sessionId, active); return run; }
  async begin(input: BeginInput): Promise<Run> {
    if ("documentationScope" in input || "schemaVersion" in input) throw new Error("Begin cannot inject documentation scope or schema; use the audited public transition");
    return this.withSerializedBeginAttempt(input.intentId, async () => {
      const operation = await this.reserveBegin({ intentId: input.intentId, objective: input.objective, projectRoot: input.projectRoot, taskId: input.taskId, leaseToken: input.leaseToken });
      const activated = await this.activatedBeginRun(operation); if (activated) return this.status(activated.intentId);
      const repository = await this.checkpointBeginRepository(operation, input, input.policy), lease = await this.checkpointBeginLease(operation, repository, input.leaseId && input.leaseToken ? { leaseId: input.leaseId, leaseToken: input.leaseToken } : undefined);
      await this.checkpointBeginWorkspace(operation, { projectRoot: input.projectRoot, worktreePath: input.worktreePath, baseHead: input.baseHead, branch: input.branch, targetBranch: input.targetBranch, commonGitDir: input.commonGitDir, gitDir: input.gitDir });
      const run = await this.checkpointBeginRun(operation, input.policy); await this.checkpointBeginActive(operation); const activatedRun = await this.checkpointBeginActivated(operation); await this.checkpointBeginPermit(operation, activatedRun); return this.status(operation.intentId);
    });
  }
  async bindSessionOwner(intentId: string, sessionId: string, owner: SessionOwner): Promise<void> {
    validateSessionOwner(owner);
    const run = await this.run(intentId);
    if (run.sessionId !== sessionId || run.status === "paused" || run.status === "green") throw new Error("client owner session binding is not active");
    await this.assertSessionLease(run);
    const binding: SessionOwnerBinding = { schemaVersion: 1, intentId, runId: run.runId, sessionId,
      activationToken: run.activationToken ?? run.operationToken, sessionLeaseId: run.sessionLeaseId!,
      sessionLeaseToken: run.sessionLeaseToken!, owner };
    await putAuthorizedOnceExact(this.dataRoot, "session-owner-bindings", binding.activationToken, binding);
  }
  async sessionInterruptionStatus(intentId: string, sessionId: string) {
    const run = await this.interruptionRunReadOnly(intentId);
    if (run.sessionId !== sessionId) throw new Error("client session binding does not match the selected run");
    const binding = await this.readSessionOwner(run);
    const ownerState = binding ? await (this.hooks?.probeSessionOwner ?? probeSessionOwner)(binding.owner) : { state: "legacy" as const, reason: "no captured client owner identity" };
    const owner = { ...ownerState, ...(binding ? { pid: binding.owner.pid, host: binding.owner.host, startedAt: binding.owner.startedAt } : {}) };
    if (run.status === "paused" || run.status === "green") return { intentId, runId: run.runId, sessionId, status: run.status, phase: run.phase, owner, canRecover: false, selectors: undefined };
    const lease = await this.interruptionLeaseReadOnly(run);
    const selectors = { intentId, sessionId, expectedRunRevision: run.revision, expectedSessionLeaseRevision: lease.revision!,
      resourceGeneration: digest(JSON.stringify({ leaseId: run.sessionLeaseId, revision: lease.revision, state: "held", payload: lease.payload })) };
    return { intentId, runId: run.runId, sessionId, status: run.status, phase: run.phase, owner, canRecover: ownerState.state === "stopped", selectors };
  }
  async recoverInterruptedSession(args: SessionInterruptionArgs): Promise<PauseHandoff> {
    const saved = await this.interruptionResult(args); if (saved) return saved;
    const run = await this.assertInterruptionSelectors(args);
    const binding = await this.readSessionOwner(run);
    if (!binding) throw new Error("legacy client session has no captured owner identity; recovery refused");
    const owner = await (this.hooks?.probeSessionOwner ?? probeSessionOwner)(binding.owner);
    if (owner.state !== "stopped") throw new Error(`client owner is ${owner.state}; positive stopped proof is required`);
    return this.pauseWithSessionFence(args.intentId, { summary: args.summary, nextSteps: args.nextSteps }, { args, reason: "crashed", requireStopped: true });
  }
  async recordSessionClosed(args: SessionInterruptionArgs & { ownerToken: string; reason: "closed" | "crashed" }): Promise<PauseHandoff> {
    const run = await this.interruptionRunReadOnly(args.intentId);
    const binding = await this.readSessionOwner(run);
    if (!binding?.owner.closeTokenHash || typeof args.ownerToken !== "string" || !args.ownerToken || digest(args.ownerToken) !== binding.owner.closeTokenHash) {
      throw new Error("client close capability token is invalid or owner identity is unregistered");
    }
    if (!["closed", "crashed"].includes(args.reason)) throw new Error("client close reason is invalid");
    const saved = await this.interruptionResult(args); if (saved) return saved;
    await this.assertInterruptionSelectors(args);
    return this.pauseWithSessionFence(args.intentId, { summary: args.summary, nextSteps: args.nextSteps }, { args, reason: args.reason, requireStopped: false });
  }
  async resume(resumeIntentId: string): Promise<Run> {
    const intent = await this.load<Intent>("intents", safeId(resumeIntentId)); if (!intent.resumeOf) throw new Error("resume intent is invalid or consumed"); await this.assertIntentSource(intent); await this.assertFrozenScope(intent.resumeOf); let priorRun = await this.run(intent.resumeOf);
    if (priorRun.status === "paused") {
      await this.completePendingSessionInterruption(priorRun);
      priorRun = await this.run(intent.resumeOf);
    }
    if (priorRun.phase === "complete" && isPendingPlanReview(priorRun)) {
      if (!samePath(priorRun.projectRoot, intent.projectRoot)) throw new Error("unrelated run cannot be resumed");
      if (priorRun.sessionLeaseId || priorRun.leaseId) throw new Error("legacy review ownership must be finalized before resume");
      if (this.probe) this.assertWorktreeBinding(priorRun, await this.probe(priorRun.worktreePath, priorRun.policy), this.expectedHead(priorRun));
      const targetLease = priorRun.targetBranch ? await this.acquireTargetLease(priorRun.intentId, priorRun.commonGitDir, priorRun.targetBranch, this.expectedHead(priorRun)) : undefined;
      priorRun = await this.update({ ...priorRun, ...targetLease, phase: "hitl", status: "paused", evidence: [...priorRun.evidence, { kind: "review_resume_migration", resumeIntentId }] });
    }
    if (priorRun.status !== "paused") {
      const transferringSession = priorRun.sessionId !== intent.sessionId;
      const hasSessionLease = Boolean(priorRun.sessionLeaseId && priorRun.sessionLeaseToken);
      // A logical session ID can survive an application restart. A positively
      // stopped captured owner still needs a fresh activation in that same ID.
      if (transferringSession || (hasSessionLease && await this.readSessionOwner(priorRun))) {
        const interruption = await this.sessionInterruptionStatus(priorRun.intentId, priorRun.sessionId);
        if (interruption.canRecover && interruption.selectors) {
          await this.recoverInterruptedSession({ ...interruption.selectors, summary: "Client process ended; retain and resume the same task", nextSteps: ["Continue the existing signed task and retained worktree"] });
          priorRun = await this.run(intent.resumeOf);
        } else if (transferringSession) throw new Error(`active run belongs to another session; client owner is ${interruption.owner.state}; its owner must pause before transfer`);
      }
    }
    let operation: ResumeOperation | undefined;
    try { operation = await this.load("resume-operations", resumeIntentId); } catch (error: any) { if (error.code !== "ENOENT") throw error; }
    if (!operation) {
      if (intent.consumed) throw new Error("resume intent is invalid or consumed"); const run = await this.run(intent.resumeOf); if (run.status === "green" || !samePath(run.projectRoot, intent.projectRoot)) throw new Error("completed or unrelated run cannot be resumed"); if (run.status !== "paused") {
        if (run.sessionId === intent.sessionId && !run.sessionLeaseId && !run.sessionLeaseToken) await this.assertRecoverableSameSessionWithoutLease(run, intent);
        else await this.assertSessionLease(run);
      }
      operation = await putAuthorizedOnceExact(this.dataRoot, "resume-operations", resumeIntentId, { schemaVersion: 1, resumeIntentId, operationToken: randomUUID(), intentId: run.intentId, runId: run.runId, sessionId: intent.sessionId, turnId: intent.turnId });
    }
    if (operation.resumeIntentId !== resumeIntentId || operation.intentId !== intent.resumeOf || operation.sessionId !== intent.sessionId || operation.turnId !== intent.turnId) throw new Error("resume retry does not match its signed operation");
    await putAuthorizedOnceExact(this.dataRoot, "resume-intent-consumed", operation.operationToken, { schemaVersion: 1, operationToken: operation.operationToken, resumeIntentId }); if (!intent.consumed) await this.project("intents", resumeIntentId, { ...intent, consumed: true }); await this.hooks?.afterResumeReserved?.(operation);
    try {
      const activated = await this.load<any>("resume-activated", operation.operationToken);
      if (activated.intentId !== operation.intentId || activated.turnId !== operation.turnId) throw new Error("resume activation checkpoint is invalid");
      const run = await this.run(operation.intentId);
      await this.assertSessionLease(run);
      const resumed = await this.retainedStorageResult(run, run, "resume");
      await this.project("permits", `${run.sessionId}-${run.turnId}`, this.permit(run));
      return { ...resumed, checkpoint: checkpointStatus(run, recordedResumeCheckpointSource(run, operation.operationToken)) };
    } catch (error: any) { if (error.code !== "ENOENT") throw error; }
    let run = await this.run(operation.intentId); if (run.runId !== operation.runId || run.status === "green") throw new Error("resume operation no longer matches an active run"); if (run.status !== "paused") {
      if (run.sessionId === operation.sessionId && !run.sessionLeaseId && !run.sessionLeaseToken) await this.assertRecoverableSameSessionWithoutLease(run, intent);
      else await this.assertSessionLease(run);
    }
    const current = this.probe ? await this.probe(run.worktreePath, run.policy) : undefined;
    if (current) {
      this.assertWorktreeBinding(run, current);
      if (run.preparedCommit) {
        if (![run.preparedCommit.preCommitHead, run.preparedCommit.candidate].includes(current.head)) throw new Error("worktree branch binding diverged from the signed Captain run");
      } else if (current.head !== this.expectedHead(run)) {
        const handoff = await this.resumeHandoff(run);
        if (!handoff?.worktreeState || current.head !== handoff.worktreeState.head || current.tree !== handoff.worktreeState.tree) throw new Error("worktree branch binding diverged from the signed Captain run");
        run = { ...run, continuityState: handoff.worktreeState, evidence: [...run.evidence, { kind: "resume_source_reconciled", pauseRevision: handoff.revision, previousExpectedHead: this.expectedHead(run), head: current.head, tree: current.tree, proofRecorded: false }] };
      }
    }
    const previousObservation = recordedResumeCheckpointSource(run, operation.operationToken);
    const resumeEvidence = current && !previousObservation ? { kind: "checkpoint_resume_source", operationToken: operation.operationToken,
      head: current.head, tree: current.tree, dirty: Boolean(current.status) } : undefined;
    const evidence = resumeEvidence ? [...run.evidence, resumeEvidence] : run.evidence;
    if (run.status !== "paused" && run.sessionId === operation.sessionId && run.sessionLeaseId && run.sessionLeaseToken) {
      if (run.turnId !== operation.turnId || resumeEvidence) run = await this.update({ ...run, turnId: operation.turnId, evidence });
    } else {
      const previousLease = run.status === "paused" || !run.sessionLeaseId || !run.sessionLeaseToken ? undefined : { id: run.sessionLeaseId, token: run.sessionLeaseToken }, sessionLeaseId = digest(`session-active\0${operation.sessionId}`), sessionLeaseToken = operation.operationToken;
      await ensureAuthorizedLease(this.dataRoot, sessionLeaseId, { intentId: run.intentId, leaseToken: sessionLeaseToken, operationToken: operation.operationToken, runId: run.runId, sessionId: operation.sessionId, operation: "session-active" });
      run = await this.update({ ...run, sessionId: operation.sessionId, turnId: operation.turnId, activationToken: operation.operationToken, sessionLeaseId, sessionLeaseToken, status: "running", evidence });
      if (previousLease) await releaseAuthorizedLease(this.dataRoot, previousLease.id, run.intentId, previousLease.token);
    }
    await this.captureSessionOwner(run);
    await this.project("active", operation.sessionId, { schemaVersion: 1, intentId: run.intentId, operationToken: run.activationToken ?? run.operationToken, runId: run.runId, sessionId: operation.sessionId, leaseId: run.sessionLeaseId, leaseToken: run.sessionLeaseToken });
    const handoff = (await this.handoffs()).find(candidate => candidate.intentId === run.intentId && candidate.planPath);
    if (handoff?.planPath) await this.projectPlanState(run, handoff.planPath, { status: "in-progress", phase: handoff.phaseLabel ?? run.phase, handoff: "none", blocker: "none", next: handoff.nextSteps });
    await putAuthorizedOnceExact(this.dataRoot, "resume-runs", operation.operationToken, { schemaVersion: 1, operationToken: operation.operationToken, intentId: run.intentId, runId: run.runId, revision: run.revision, turnId: run.turnId }); await putAuthorizedOnceExact(this.dataRoot, "resume-activated", operation.operationToken, { schemaVersion: 1, operationToken: operation.operationToken, intentId: run.intentId, runId: run.runId, turnId: run.turnId });
    const resumed = await this.retainedStorageResult(run, run, "resume");
    await this.project("permits", `${run.sessionId}-${run.turnId}`, this.permit(run));
    return { ...resumed, checkpoint: checkpointStatus(run, previousObservation ?? current) };
  }
  async pause(intentId: string, input: { summary: string; nextSteps: string[]; blockers?: string[]; planPath?: string; phaseLabel?: string; completedSteps?: string[]; context?: string; redirectTask?: string }): Promise<PauseHandoff> {
    return this.pauseWithSessionFence(intentId, input);
  }
  private async pauseWithSessionFence(intentId: string, input: { summary: string; nextSteps: string[]; blockers?: string[]; planPath?: string; phaseLabel?: string; completedSteps?: string[]; context?: string; redirectTask?: string }, fence?: { args: SessionInterruptionArgs; reason: "closed" | "crashed"; requireStopped: boolean }): Promise<PauseHandoff> {
    const run = await this.run(intentId); if (run.status === "green") throw new Error("a completed Captain run cannot be paused"); await this.assertSessionLease(run);
    const summary = input.summary.trim(), nextSteps = input.nextSteps.map(step => step.trim()).filter(Boolean), blockers = (input.blockers ?? []).map(blocker => blocker.trim()).filter(Boolean), completedSteps = (input.completedSteps ?? []).map(step => step.trim()).filter(Boolean), planPath = input.planPath?.trim() || undefined, phaseLabel = input.phaseLabel?.trim() || undefined, context = input.context?.trim() || undefined, redirectTask = input.redirectTask?.trim() || undefined;
    if (!summary || !nextSteps.length) throw new Error("pause handoff requires a summary and at least one next step");
    const user_request = await this.userRequests({ projectRoot: run.projectRoot, intentId: run.intentId });
    const worktreeState = this.probe ? await this.probe(run.worktreePath, run.policy) : undefined;
    if (worktreeState) this.assertWorktreeBinding(run, worktreeState);
    const checkpoint = checkpointStatus(run, worktreeState);
    if (fence) {
      await this.assertInterruptionSelectors(fence.args);
      if (fence.requireStopped) {
        const binding = await this.readSessionOwner(run);
        const checked = binding && await (this.hooks?.probeSessionOwner ?? probeSessionOwner)(binding.owner);
        if (checked?.state !== "stopped") throw new Error("client owner stopped proof changed before pause");
        await this.assertInterruptionSelectors(fence.args);
      }
    }
    if (fence) {
      const draft: Omit<PauseHandoff, "evidence"> = { user_request, checkpoint, schemaVersion: 1, intentId: run.intentId, runId: run.runId,
        revision: run.revision + 1, sessionId: run.sessionId, turnId: run.turnId, projectRoot: run.projectRoot,
        worktreePath: run.worktreePath, branch: run.branch, ...(run.taskId ? { taskId: run.taskId } : {}),
        objective: run.objective, phase: run.phase, status: "paused", ...(planPath ? { planPath } : {}),
        ...(phaseLabel ? { phaseLabel } : {}), completedSteps, summary, nextSteps, blockers,
        ...(context ? { context } : {}), ...(worktreeState ? { worktreeState } : {}),
        resumeDirective: `[Captain resume: ${run.intentId}]`, ...(redirectTask ? { redirectPrompt: `[Captain plan: ${redirectTask}]` } : {}) };
      const selectors = { intentId: fence.args.intentId, sessionId: fence.args.sessionId, expectedRunRevision: fence.args.expectedRunRevision,
        expectedSessionLeaseRevision: fence.args.expectedSessionLeaseRevision, resourceGeneration: fence.args.resourceGeneration };
      await putAuthorizedOnceExact(this.dataRoot, "session-interruption-drafts", this.interruptionSelectorId(fence.args), { handoff: draft, selectors });
    }
    const paused = await this.update({ ...run, status: "paused", evidence: [...run.evidence,
      ...(fence ? [{ kind: "session_interruption", reason: fence.reason, sessionId: run.sessionId, selectorHash: this.interruptionSelectorId(fence.args), retainedWorktree: run.worktreePath }] : []), { kind: "pause", summarySha256: digest(summary), nextSteps, blockers, ...(planPath ? { planPath } : {}), ...(phaseLabel ? { phaseLabel } : {}) }] });
    const handoff: PauseHandoff = { user_request, checkpoint, schemaVersion: 1, intentId: paused.intentId, runId: paused.runId, revision: paused.revision, sessionId: paused.sessionId, turnId: paused.turnId, projectRoot: paused.projectRoot, worktreePath: paused.worktreePath, branch: paused.branch, ...(paused.taskId ? { taskId: paused.taskId } : {}), objective: paused.objective, phase: paused.phase, status: paused.status, ...(planPath ? { planPath } : {}), ...(phaseLabel ? { phaseLabel } : {}), completedSteps, summary, nextSteps, blockers, ...(context ? { context } : {}), ...(worktreeState ? { worktreeState } : {}), evidence: paused.evidence, resumeDirective: `[Captain resume: ${paused.intentId}]`, ...(redirectTask ? { redirectPrompt: `[Captain plan: ${redirectTask}]` } : {}) };
    const saved = await putAuthorizedOnceExact(this.dataRoot, "pause-handoffs", `${paused.intentId}-${paused.revision}`, handoff);
    if (planPath) await this.projectPlanState(paused, planPath, { status: blockers.length ? "blocked" : redirectTask ? "redirected" : "paused", phase: phaseLabel ?? paused.phase, handoff: `${paused.intentId}-${paused.revision}`, blocker: blockers.join("; ") || "none", next: nextSteps });
    if (fence) {
      await releaseAuthorizedLeaseAtGeneration(this.dataRoot, run.sessionLeaseId!, run.intentId, run.sessionLeaseToken!, fence.args.expectedSessionLeaseRevision, fence.args.resourceGeneration);
      await putAuthorizedOnceExact(this.dataRoot, "session-interruption-results", this.interruptionSelectorId(fence.args), saved);
    } else await releaseAuthorizedLease(this.dataRoot, run.sessionLeaseId!, run.intentId, run.sessionLeaseToken!);
    return this.retainedStorageResult(saved, paused, "pause");
  }
  async handoffs(): Promise<PauseHandoff[]> { let names: string[] = []; try { names = await readdir(path.join(this.dataRoot, "pause-handoffs")); } catch (error: any) { if (error.code !== "ENOENT") throw error; } return (await Promise.all(names.filter(name => name.endsWith(".json")).map(name => readAuthorizedReadOnly<PauseHandoff>(this.dataRoot, "pause-handoffs", safeId(name.slice(0, -5)))))).sort((left, right) => right.revision - left.revision); }
  async linkBlocker(blockedIntentId: string, blockerIntentId: string, sessionId?: string): Promise<BlockerLink> {
    const blocked = await this.run(blockedIntentId), blocker = await this.run(blockerIntentId);
    if (blocked.intentId === blocker.intentId || blocked.status !== "paused"
      || !["running", "red"].includes(blocker.status) || blocker.phase === "complete"
      || !samePath(blocked.commonGitDir, blocker.commonGitDir)) {
      throw new Error("Blocker link requires a paused parent and an active same-repository blocker");
    }
    if (sessionId !== undefined && sessionId !== blocker.sessionId) throw new Error("Blocker link requires the active blocker's owning session");
    await this.assertSessionLease(blocker);
    const candidate: BlockerLink = {
      schemaVersion: 1, blockedIntentId: blocked.intentId, blockerIntentId: blocker.intentId,
      blockedRunId: blocked.runId, blockerRunId: blocker.runId, projectRoot: blocked.projectRoot, createdAt: new Date().toISOString(),
    };
    const key = `${blocked.intentId}-${blocker.intentId}`;
    let link: BlockerLink;
    try {
      link = await putAuthorizedOnceExact(this.dataRoot, "blocker-links", key, candidate);
    } catch (error) {
      try { link = await readAuthorizedReadOnly<BlockerLink>(this.dataRoot, "blocker-links", key); }
      catch { throw error; }
      if (link.schemaVersion !== 1 || link.blockedIntentId !== candidate.blockedIntentId
        || link.blockerIntentId !== candidate.blockerIntentId || link.blockedRunId !== candidate.blockedRunId
        || link.blockerRunId !== candidate.blockerRunId || !samePath(link.projectRoot, candidate.projectRoot)) throw error;
    }
    const handoff = (await this.handoffs()).find(item => item.intentId === blocked.intentId && item.planPath);
    if (handoff?.planPath) {
      await this.projectPlanState(blocked, handoff.planPath, {
        status: "blocked", phase: handoff.phaseLabel ?? blocked.phase,
        handoff: `${handoff.intentId}-${handoff.revision}`, blocker: blockerIntentId, next: handoff.nextSteps,
      });
    }
    return link;
  }
  // Null denotes a legacy projection only. Any history, including an orphaned
  // watermark, requires a complete authenticated chain instead.
  async ownershipHeads(): Promise<Map<string, number | null>> {
    // An orphaned watermark or missing revision zero must not make an owner disappear.
    const names = async (bucket: string) => readdir(path.join(this.dataRoot, bucket)).catch(error => {
      if (error.code === "ENOENT") return [];
      throw error;
    });
    const [revisions, marks, projections] = await Promise.all(["run-revisions", "run-watermarks", "runs"].map(names));
    const heads = new Map<string, number | null>();
    for (const name of [...revisions, ...marks]) {
      if (!name.endsWith(".json")) continue;
      const match = /^(.+)-(\d+)\.json$/.exec(name);
      if (!match) throw new Error("invalid signed run revision name");
      const id = safeId(match[1]);
      heads.set(id, Math.max(heads.get(id) ?? 0, Number(match[2])));
    }
    for (const name of projections) {
      if (!name.endsWith(".json")) continue;
      const id = safeId(name.slice(0, -5));
      if (!heads.has(id)) heads.set(id, null);
    }
    return heads;
  }

  async readOwnershipRun(intentId: string, legacy: boolean): Promise<Run> {
    return this.interruptionRunReadOnly(intentId, legacy, "ownership");
  }

  async doctor(commonGitDir?: string, mode: "strict" | "diagnostic" = "strict") {
    const gaps: Array<{ intent_id: string; code: string; next_action: string }> = [];
    const handoffs = await this.handoffs();
    const heads = await this.ownershipHeads();
    const runs = (await Promise.all([...heads].map(async ([id, revision]) => {
      try {
        const legacy = revision === null;
        if (commonGitDir) {
          const initial = await readAuthorizedReadOnly<Run>(this.dataRoot,
            legacy ? "runs" : "run-revisions", legacy ? id : `${id}-0`);
          if (initial.intentId !== id) throw new Error("signed run ownership binding is invalid");
          if (typeof initial.commonGitDir === "string" && initial.commonGitDir && !samePath(initial.commonGitDir, commonGitDir)) return;
        }
        // Ownership discovery never creates missing watermarks or reopens old work.
        return await this.readOwnershipRun(id, legacy);
      } catch (error) {
        if (mode === "strict") throw error;
        gaps.push({ intent_id: id, code: /schema/i.test((error as Error).message) ? "unsupported_schema" : "unverified_run",
          next_action: "Check captain_runtime_task_compatibility with the original authority before resuming this task." });
      }
    }))).filter((run): run is Run => Boolean(run));
    const scoped = new Set(runs.map(run => run.intentId));
    return {
      ...(gaps.length ? { coverage_gaps: gaps.sort((a, b) => a.intent_id.localeCompare(b.intent_id)) } : {}),
      pausedHandoffs: commonGitDir || gaps.length ? handoffs.filter(handoff => scoped.has(handoff.intentId)) : handoffs,
      activeRuns: runs.filter(run => run.status !== "green" || isPendingPlanReview(run)).map(run => ({
        intentId: run.intentId, sessionId: run.sessionId, turnId: run.turnId, status: run.status, phase: run.phase,
        worktreePath: run.worktreePath, branch: run.branch, projectRoot: run.projectRoot,
        ...(run.taskId ? { taskId: run.taskId } : {})
      }))
    };
  }
  async migratePlanState(intentId: string, planPaths: string[]): Promise<string[]> { const run = await this.run(intentId); this.phase(run, "implement"); await this.assertSessionLease(run); if (!planPaths.length) throw new Error("select at least one Markdown plan to migrate"); const migrated: string[] = []; for (const relative of planPaths) { const normalized = this.safePlanPath(run, relative); if (this.isFrozenPlan(run, normalized)) throw new Error(`frozen approved plan cannot receive progress edits: ${relative}; use the signed handoff or a separate closure record`); const file = path.resolve(run.worktreePath, normalized); const original = await readFile(file, "utf8"); if (/<!-- captain:work-state\r?\n[\s\S]*?-->/.test(original)) continue; const heading = /^# .+\r?\n/.exec(original); if (!heading) throw new Error(`plan requires a level-one title before migration: ${relative}`); const line = heading[0].includes("\r\n") ? "\r\n" : "\n", block = `${line}<!-- captain:work-state${line}status: in-progress${line}phase: unspecified${line}updated: ${new Date().toISOString()}${line}handoff: none${line}blocker: none${line}next: []${line}-->${line}`;
      await writeFile(file, `${heading[0]}${block}${original.slice(heading[0].length)}`, "utf8"); migrated.push(normalized); }
    return migrated;
  }
  async prepareDocumentation(intentId: string, paths: string[], reason: string, expectedHead: string): Promise<Run> {
    await this.assertFrozenScope(intentId);
    const run = await this.run(intentId);
    await this.assertSessionLease(run);
    if (run.status === "paused" || run.status === "green") throw new Error("documentation preparation requires an active owned run; resume the original task first");
    if (run.documentationScope) {
      this.phase(run, "implement");
      if (JSON.stringify([...paths].sort()) !== JSON.stringify(run.documentationScope.paths) || reason.trim() !== run.documentationScope.reason || expectedHead !== run.documentationScope.expectedHead) throw new Error("documentation scope replay must match its original paths, reason and revision");
      await assertDocumentationScope(run);
      return run;
    }
    this.phase(run, "tdd_red");
    if (run.preparedCommit || run.commitOperation || run.mutationOperation || run.preparedMerges?.length || run.committedState || run.taskTicket || run.evidence.some(item => item.kind === "tdd_red")) throw new Error("documentation classification requires an uncommitted pre-implementation task without pending operations");
    if (!this.probe || expectedHead !== this.expectedHead(run)) throw new Error("documentation scope must pin the current governed revision");
    this.assertWorktreeBinding(run, await this.probe(run.worktreePath, run.policy), expectedHead);
    const documentationScope = await captureDocumentationScope(run, paths, reason, expectedHead);
    this.assertWorktreeBinding(run, await this.probe(run.worktreePath, run.policy), expectedHead);
    return this.update({ ...run, schemaVersion: 2, documentationScope, phase: "implement", evidence: [...run.evidence, { kind: "documentation_scope", ...documentationScope }] });
  }
  private preparedDependency(run: Run, root: string): DependencyReceipt | undefined {
    return run.evidence.filter(item => item.kind === "dependency_preparation_verified"
      && (item.receipt as DependencyReceipt | undefined)?.package_root === root).at(-1)?.receipt as DependencyReceipt | undefined;
  }

  async prepareDependencies(intentId: string, sessionId: string, packageRoot: string): Promise<DependencyReceipt> {
    const run = await this.run(intentId);
    this.phase(run, "tdd_red");
    if (run.status !== "running" || run.sessionId !== sessionId) throw new Error("Dependency preparation requires the active worktree owner's session");
    await this.assertSessionLease(run);
    const input = await dependencyPreparationInput(run, packageRoot);
    return this.withOutputProducer(run, async (_authority, assertOwner) => {
      const current = run;
      try {
        await assertOwner();
        const previous = this.preparedDependency(current, packageRoot);
        if (previous && matchesDependencyInput(previous, input)) {
          try {
            await verifyPreparedDependencies(input);
            return previous;
          } catch { /* An absent or invalid install can be repaired at the same commit. */ }
        }
        const confirmed = await dependencyPreparationInput(current, packageRoot);
        if (!matchesDependencyInput({ ...input, status: "verified", cache: "offline" }, confirmed)) {
          throw new Error("Committed dependency inputs changed before preparation");
        }
        const receipt = await prepareLockedDependencies(current, confirmed);
        await assertOwner();
        await this.update({ ...current, evidence: [...current.evidence, { kind: "dependency_preparation_verified", receipt }] });
        return receipt;
      } catch (error) {
        await assertOwner();
        await this.update({ ...current, evidence: [...current.evidence, {
          kind: "dependency_preparation_infrastructure_failure", packageRoot, head: input.head,
          lockfileSha256: input.lockfile_sha256, diagnostic: error instanceof Error ? error.message : "Dependency preparation failed",
        }] });
        throw error;
      }
    });
  }

  async recordRed(intentId: string, command?: string, ticketFilter?: string): Promise<Run> {
    await this.assertFrozenScope(intentId);
    const run = await this.run(intentId); this.phase(run, "tdd_red"); const configured = run.policy.commands.ticket;
    if (this.probe) this.assertWorktreeBinding(run, await this.probe(run.worktreePath, run.policy), this.expectedHead(run));
    if (!configured || (command && command !== configured)) throw new Error("red test must use the trusted ticket command");
    if (run.mutationOperation) throw new Error("An authorized worktree operation is in progress. Finish it before running Red.");
    // A broad package failure has no causal relationship to this change.
    // Only Red requires a new selector. Green inherits it and proof stays full.
    if (run.profile === "feature" && run.policy.profile === "feature" && isCaptainPackageTicket(configured) &&
        !(ticketFilter ?? run.taskTicket?.filter)?.startsWith("node:")) {
      throw new Error("Captain feature Red needs ticket_filter=node:<file>.test.ts:<exact top-level test title>. Select one failing assertion in plugins/captain-sdlc/tests. The full suite was not started.");
    }
    const selected = await iterationTicket(run, "ticket", ticketFilter);
    const roots = run.policy.dependencyPreparation?.npmPackageRoots ?? [];
    return this.withOutputProducer(run, async (authority, assertOwner) => {
      const current = run;
      for (const packageRoot of roots) {
        try {
          const input = await dependencyPreparationInput(current, packageRoot), receipt = this.preparedDependency(current, packageRoot);
          if (!receipt || !matchesDependencyInput(receipt, input)) {
            throw new Error("Dependency infrastructure is unprepared. Use captain_prepare_dependencies at this worktree and retry Red.");
          }
          await verifyPreparedDependencies(input);
        } catch (error) {
          await this.update({ ...current, evidence: [...current.evidence, {
            kind: "tdd_infrastructure_failure", packageRoot, head: current.baseHead,
            diagnostic: error instanceof Error ? error.message : "Dependency verification failed",
          }] });
          throw error;
        }
      }
      const { result, storageIssue } = await this.runOutputScope(current, "ticket", selected.command,
        selected.execute ?? (() => this.runner(selected.command, current.worktreePath)), authority);
      await assertOwner();
      const red = current.policy.redGate;
      if (this.probe) this.assertWorktreeBinding(current, await this.probe(current.worktreePath, current.policy), this.expectedHead(current));
      const output = `${result.stdout}\n${result.stderr}`;
      const missingInfrastructure = roots.length && /(?:^|\n)\s*(?:#\s*)?(?:(?:code|error):\s*['"]?|Error \[)(?:ERR_MODULE_NOT_FOUND|MODULE_NOT_FOUND|ENOTCACHED)\b/.test(output);
      if (result.exitCode === 0) throw new Error("TDD red gate requires an expected failing test result. The selected tests passed.");
      if (missingInfrastructure || !red || !red.expectedExitCodes.includes(result.exitCode)
        || !compileSafeRegex(red.outputPattern, "i", "trusted red gate pattern").test(output.slice(0, 1024 * 1024))) {
        if (roots.length) await this.update({ ...current, evidence: [...current.evidence, {
          kind: "tdd_infrastructure_failure", head: current.baseHead,
          exitCode: result.exitCode, outputSha256: digest(output),
        }] });
        throw new Error("TDD red gate must be an expected failing test result, not an infrastructure failure");
      }
      await this.update({ ...current, ...(selected.binding ? { taskTicket: selected.binding } : {}), phase: "implement", evidence: [...current.evidence, { kind: "tdd_red", commandSha256: digest(selected.command), ...(selected.binding ? { ticketFilter: selected.binding.filter, policyCommandSha256: selected.binding.policyCommandSha256 } : {}), exitCode: result.exitCode, outputSha256: digest(output) }] });
      const checked = await this.run(intentId);
      return storageIssue ? { ...checked, storage_compaction: storageIssue } : checked;
    });
  }
  async recordPreparedMerge(intentId: string, prepared: PreparedMerge): Promise<Run> {
    if ((await this.run(intentId)).documentationScope) throw new Error("documentation scope requires standalone Merge Prep after task completion");
    const run = await this.run(intentId); this.phase(run, "implement");
    if (this.probe) this.assertWorktreeBinding(run, await this.probe(run.worktreePath, run.policy), prepared.preMergeHead);
    if (!/^[0-9a-f]{40,64}$/i.test(prepared.preMergeHead) || !/^[0-9a-f]{40,64}$/i.test(prepared.targetOid) || !["ort", "ours"].includes(prepared.strategy)) throw new Error("prepared merge binding is invalid");
    const existing = run.preparedMerges?.find(value => value.preMergeHead === prepared.preMergeHead); if (existing) { if (JSON.stringify(existing) === JSON.stringify(prepared)) return run; throw new Error("pre-merge HEAD already has a signed merge authorization"); }
    return this.update({ ...run, preparedMerges: [...(run.preparedMerges ?? []), prepared], evidence: [...run.evidence, { kind: "merge_prepared", ...prepared }] });
  }
  async discardPreparedMerge(intentId: string, prepared: PreparedMerge): Promise<Run> {
    const run = await this.run(intentId); this.phase(run, "implement"); const values = run.preparedMerges ?? [], latest = values.at(-1);
    if (!latest || JSON.stringify(latest) !== JSON.stringify(prepared)) throw new Error("only the latest signed prepared merge can be discarded");
    return this.update({ ...run, preparedMerges: values.slice(0, -1), evidence: [...run.evidence, { kind: "merge_aborted", ...prepared }] });
  }
  async acquireWorktreeMutation(intentId: string, kind: WorktreeMutationOperation["kind"], request: unknown): Promise<WorktreeMutationOperation> {
    const current = await this.run(intentId);
    await this.assertPlans(current);
    await this.assertMutationInstruction(current, kind);
    let run = current; this.phase(run, "implement"); if (run.documentationScope && kind === "merge") throw new Error("documentation scope must complete commit and proof before standalone Merge Prep imports upstream code"); const requestSha256 = digest(JSON.stringify(request)), leaseId = digest(`worktree-mutation\0${run.runId}`);
    if (run.mutationOperation) {
      if (run.mutationOperation.kind !== kind || run.mutationOperation.requestSha256 !== requestSha256) throw new Error("another Captain commit operation or worktree mutation is already active for this run");
      await ensureAuthorizedLease(this.dataRoot, leaseId, { intentId, leaseToken: run.mutationOperation.leaseToken, runId: run.runId, operation: "worktree-mutation" });
      if (run.mutationOperation.stage === "authorized") { await this.assertWorktreeMutation(intentId, run.mutationOperation); return run.mutationOperation; }
      const authorized = { ...run.mutationOperation, stage: "authorized" as const }; run = await this.update({ ...run, mutationOperation: authorized }); return authorized;
    }
    let stale: any; try { stale = await readAuthorizedLease<any>(this.dataRoot, leaseId); } catch (error: any) { if (error.code !== "ENOENT") throw error; }
    if (stale) { if (stale.intentId !== intentId || stale.runId !== run.runId || stale.operation !== "worktree-mutation") throw new Error("another Captain worktree mutation operation is already active for this run"); await releaseAuthorizedLease(this.dataRoot, leaseId, stale.intentId, stale.leaseToken); }
    const operation: WorktreeMutationOperation = { leaseId, leaseToken: randomUUID(), kind, requestSha256, stage: "reserved" };
    run = await this.update({ ...run, mutationOperation: operation, evidence: [...run.evidence, { kind: "worktree_mutation_reserved", mutationKind: kind, leaseId, requestSha256 }] });
    await ensureAuthorizedLease(this.dataRoot, leaseId, { intentId, leaseToken: operation.leaseToken, runId: run.runId, operation: "worktree-mutation" });
    const latest = await this.run(intentId); if (!latest.mutationOperation || latest.mutationOperation.leaseToken !== operation.leaseToken || latest.mutationOperation.stage !== "reserved") throw new Error("Captain worktree mutation operation changed during authorization");
    const authorized = { ...operation, stage: "authorized" as const }; await this.update({ ...latest, mutationOperation: authorized, evidence: [...latest.evidence, { kind: "worktree_mutation_authorized", mutationKind: kind, leaseId }] }); return authorized;
  }
  async takeOverPreparedMergeForAbort(intentId: string, prepared: PreparedMerge, pinnedMergeStarted = false): Promise<WorktreeMutationOperation> {
    const run = await this.run(intentId); this.phase(run, "implement"); const existing = run.mutationOperation, requestSha256 = digest(JSON.stringify({ prepared, action: "abort" }));
    if (!existing) return this.acquireWorktreeMutation(intentId, "abort", { prepared, action: "abort" });
    if (existing.kind === "abort" && existing.requestSha256 === requestSha256) { await this.assertWorktreeMutation(intentId, existing); return existing; }
    if (existing.kind !== "merge" || prepared.operationToken !== existing.leaseToken || !run.preparedMerges?.some(value => JSON.stringify(value) === JSON.stringify(prepared))) throw new Error("another Captain commit operation or worktree mutation is already active for this run"); if (!pinnedMergeStarted) throw new Error("the signed merge execution still owns the worktree fence; retry the exact prepare request from clean pre-merge state");
    await this.assertMutationLease(run, existing); const taken = { ...existing, kind: "abort" as const, requestSha256 };
    const updated = await this.update({ ...run, mutationOperation: taken, evidence: [...run.evidence, { kind: "worktree_mutation_taken_over", from: "merge", to: "abort", leaseId: existing.leaseId }] }); return updated.mutationOperation!;
  }
  private async assertMutationInstruction(run: Run, kind: WorktreeMutationOperation["kind"]) {
    if (kind === "abort") return; // Recovery never authorizes a new edit or commit.
    await assertInstructionEligible(this.dataRoot, run);
    if (kind === "commit" || kind === "merge") {
      const { receipts } = await this.userAuthorizations({ projectRoot: run.projectRoot, intentId: run.intentId,
        operation: kind, sourceBranch: run.branch, targetBranch: kind === "merge" ? run.branch : undefined });
      if (receipts.at(-1)?.decision === "revoke") throw new Error(kind + " authorization revoked. Preserve the current worktree and evidence.");
    }
  }
  private async assertMutationLease(run: Run, operation: WorktreeMutationOperation) {
    if (!run.mutationOperation || JSON.stringify(run.mutationOperation) !== JSON.stringify(operation) || operation.stage !== "authorized")
      throw new Error("Captain worktree mutation authority changed before Git mutation");
    const lease = await readAuthorizedLease<any>(this.dataRoot, operation.leaseId);
    if (lease.intentId !== run.intentId || lease.leaseToken !== operation.leaseToken || lease.runId !== run.runId || lease.operation !== "worktree-mutation")
      throw new Error("Captain worktree mutation lease ownership is invalid");
  }
  async assertWorktreeMutation(intentId: string, operation: WorktreeMutationOperation): Promise<void> {
    const run = await this.run(intentId);
    await this.assertMutationInstruction(run, operation.kind);
    await this.assertMutationLease(run, operation);
  }
  async releaseWorktreeMutation(intentId: string, operation: WorktreeMutationOperation): Promise<Run> { const run = await this.run(intentId); if (!run.mutationOperation) { try { await releaseAuthorizedLease(this.dataRoot, operation.leaseId, intentId, operation.leaseToken); } catch {} return run; } await this.assertMutationLease(run, operation); const released = await this.update({ ...run, mutationOperation: undefined, evidence: [...run.evidence, { kind: "worktree_mutation_released", mutationKind: operation.kind, leaseId: operation.leaseId }] }); await releaseAuthorizedLease(this.dataRoot, operation.leaseId, intentId, operation.leaseToken); return released; }
  async assertPreparedMergeAuthority(intentId: string, prepared: PreparedMerge, operation: WorktreeMutationOperation, expectedKind: "merge" | "abort" = "merge"): Promise<void> { const run = await this.run(intentId); if (!run.preparedMerges?.some(value => JSON.stringify(value) === JSON.stringify(prepared)) || (expectedKind === "merge" && prepared.operationToken !== operation.leaseToken) || operation.kind !== expectedKind) throw new Error("signed prepared merge authority changed before Git mutation"); await this.assertWorktreeMutation(intentId, operation); }
  async acquireCommitOperation(intentId: string, request: CommitOperationRequest): Promise<CommitOperation> {
    const operation = await this.reserveCommitOperation(intentId, request), run = await this.run(intentId); return this.authorizeCommitOperation(run, operation);
  }
  async reserveCommitOperation(intentId: string, request: CommitOperationRequest): Promise<CommitOperation> {
    await this.assertFrozenScope(intentId);
    let run = await this.run(intentId); this.phase(run, "implement"); await assertDocumentationScope(run); const requestSha256 = commitRequestSha256(request);
    if (request.final) await requireFocusedGreen(run);
    if (run.preparedCommit && !run.commitOperation) throw new Error("signed prepared commit has no operation lease ownership");
    if (run.commitOperation) { if (run.commitOperation.requestSha256 !== requestSha256) throw new Error("another Captain commit operation is already active for this run"); return run.commitOperation; }
    const leaseId = digest(`prepared-commit\0${run.runId}`); let stale: any;
    try { stale = await readAuthorizedLease<any>(this.dataRoot, leaseId); } catch (error: any) { if (error.code !== "ENOENT") throw error; }
    if (stale) { if (stale.intentId !== intentId || stale.runId !== run.runId || stale.operation !== "prepared-commit") throw new Error("another Captain commit operation is already active for this run"); await releaseAuthorizedLease(this.dataRoot, leaseId, stale.intentId, stale.leaseToken); }
    const operation: CommitOperation = { leaseId, leaseToken: randomUUID(), requestSha256, request, stage: "reserved" };
    run = await this.update({ ...run, commitOperation: operation, evidence: [...run.evidence, { kind: "commit_operation_reserved", leaseId, requestSha256, request }] });
    return run.commitOperation!;
  }
  async commitOperationFor(intentId: string, request: CommitOperationRequest): Promise<CommitOperation> {
    const run = await this.run(intentId); this.phase(run, "implement"); const operation = run.commitOperation;
    if (!operation || operation.stage !== "prepared" || operation.requestSha256 !== commitRequestSha256(request)) throw new Error("prepared commit recovery requires the exact approved commit request");
    await this.assertSessionLease(run);
    await this.assertCommitOperation(run, operation); return operation;
  }
  async assertPreparedCommitAuthority(intentId: string, prepared: PreparedCommitCore, operation: CommitOperation): Promise<void> {
    const run = await this.run(intentId); this.phase(run, "implement");
    const signed = run.preparedCommit;
    if (!signed || signed.preCommitHead !== prepared.preCommitHead || signed.candidate !== prepared.candidate ||
        signed.tree !== prepared.tree || signed.mergeHead !== prepared.mergeHead ||
        JSON.stringify(signed.scopedPaths) !== JSON.stringify(prepared.scopedPaths) || operation.stage !== "prepared") {
      throw new Error("signed prepared commit authority changed before Git mutation");
    }
    await this.assertCommitOperation(run, operation);
    await assertDocumentationScope(run, prepared.candidate);
  }
  async discardCommitOperation(intentId: string, operation: CommitOperation): Promise<Run> {
    const run = await this.run(intentId); this.phase(run, "implement");
    if (run.preparedCommit) throw new Error("a signed prepared commit must use prepared recovery");
    await this.assertCommitOperation(run, operation);
    const discarded = await this.update({ ...run, commitOperation: undefined, evidence: [...run.evidence, { kind: "commit_operation_discarded", leaseId: operation.leaseId, requestSha256: operation.requestSha256, ...(operation.request ? { request: operation.request } : {}) }] });
    await releaseAuthorizedLease(this.dataRoot, operation.leaseId, intentId, operation.leaseToken); return discarded;
  }
  async recordPreparedCommit(intentId: string, prepared: PreparedCommit, operation: CommitOperation): Promise<Run> {
    const run = await this.run(intentId); this.phase(run, "implement"); if (run.preparedCommit) throw new Error("a signed prepared commit is already pending recovery");
    if (operation.stage !== "authorized") throw new Error("prepared commit requires an authorized operation lease"); await this.assertCommitOperation(run, operation);
    if (operation.requestSha256 !== commitRequestSha256(prepared)) throw new Error("prepared commit does not match its leased approved request");
    if (!/^[0-9a-f]{40,64}$/i.test(prepared.preCommitHead) || !/^[0-9a-f]{40,64}$/i.test(prepared.candidate) || !/^[0-9a-f]{40,64}$/i.test(prepared.tree) || !prepared.paths.length || prepared.subject.includes("\n")) throw new Error("prepared commit binding is invalid");
    if (prepared.scopedPaths && (prepared.final || prepared.mergeHead ||
        JSON.stringify(prepared.scopedPaths) !== JSON.stringify(prepared.paths.map(file => file.replaceAll("\\", "/"))))) {
      throw new Error("scoped intermediate commit does not match the signed selection");
    }
    if (prepared.preCommitHead !== this.expectedHead(run)) throw new Error("prepared commit does not extend the governed HEAD");
    await assertDocumentationScope(run, prepared.candidate);
    if (this.probe) this.assertWorktreeBinding(run, await this.probe(run.worktreePath, run.policy), prepared.preCommitHead);
    return this.update({ ...run, commitOperation: { ...operation, stage: "prepared" }, preparedCommit: prepared, evidence: [...run.evidence, { kind: "commit_prepared", preCommitHead: prepared.preCommitHead, candidate: prepared.candidate, tree: prepared.tree, final: prepared.final, operationLeaseId: operation.leaseId }] });
  }
  async discardPreparedCommit(intentId: string, candidate: string): Promise<Run> {
    const run = await this.run(intentId); this.phase(run, "implement"); if (!run.preparedCommit || run.preparedCommit.candidate !== candidate) throw new Error("signed prepared commit recovery binding does not match");
    const operation = run.commitOperation; if (!operation) throw new Error("signed prepared commit has no operation lease ownership"); await this.assertCommitOperation(run, operation);
    const discarded = await this.update({ ...run, commitOperation: undefined, preparedCommit: undefined, evidence: [...run.evidence, { kind: "commit_preparation_discarded", candidate, operationLeaseId: operation.leaseId }] });
    await releaseAuthorizedLease(this.dataRoot, operation.leaseId, intentId, operation.leaseToken); return discarded;
  }
  async recordPreparedCommitCleanFailure(intentId: string, candidate: string, pending: DirtyCommitRecovery["pending"]): Promise<Run> {
    const run = await this.run(intentId);
    const operation = run.commitOperation;
    if (run.preparedCommit?.candidate !== candidate || operation?.stage !== "prepared" || run.terminalCommit) throw new Error("prepared commit changed before recording its post-commit check");
    await this.assertCommitOperation(run, operation);
    if (run.evidence.some(item => item.kind === "prepared_commit_clean_check" && item.candidate === candidate && item.requestSha256 === operation.requestSha256)) return run;
    return this.update({ ...run, evidence: [...run.evidence, { kind: "prepared_commit_clean_check", candidate,
      requestSha256: operation.requestSha256, result: "failed", pending, observedAt: new Date().toISOString() }] });
  }
  async recoverDirtyPreparedCommit(intentId: string, operation: CommitOperation, mutation: WorktreeMutationOperation,
      commit: CommitEvidence, verify: () => Promise<DirtyCommitRecovery["pending"]>): Promise<Run> {
    await this.assertFrozenScope(intentId);
    const run = await this.run(intentId), prepared = run.preparedCommit;
    this.phase(run, "implement");
    if (run.status === "paused") throw new Error("resume the signed task before reconciling its prepared commit");
    await this.assertSessionLease(run);
    if (!prepared || run.terminalCommit || operation.stage !== "prepared" || operation.requestSha256 !== commitRequestSha256(prepared)
        || mutation.kind !== "commit" || mutation.requestSha256 !== digest(JSON.stringify(operation.request ?? preparedRequest(prepared)))
        || prepared.preCommitHead !== this.expectedHead(run)) throw new Error("signed prepared commit request, mutation fence or preceding HEAD diverged");
    if (commit.clean || commit.head !== prepared.candidate || commit.tree !== prepared.tree || commit.firstParent !== prepared.preCommitHead
        || commit.subject !== prepared.subject || commit.commitCount < 1 || !commit.phaseCommitsValid || !commit.preparedMergesValid
        || !commit.previousPhaseRetained || !commit.versionSurfacesValid || !commit.taskTrailerValid)
      throw new Error("prepared commit tree, parent, subject or captured policy evidence diverged");
    await assertDocumentationScope(run, prepared.candidate);
    await this.assertCommitOperation(run, operation);
    await this.assertWorktreeMutation(intentId, mutation);
    const pending = await verify();
    if (!pending.staged.length && !pending.unstaged.length && !pending.untracked.length) throw new Error("worktree changed during prepared commit recovery; recheck the same signed request");
    await this.assertCommitOperation(run, operation);
    await this.assertWorktreeMutation(intentId, mutation);
    await this.assertSessionLease(run);
    const originalCleanCheck = run.evidence.some(item => item.kind === "prepared_commit_clean_check" && item.candidate === prepared.candidate
      && item.requestSha256 === operation.requestSha256 && item.result === "failed") ? "failed" : "unobserved";
    const dirtyRecovery: DirtyCommitRecovery = { originalCleanCheck, pending, observedAt: new Date().toISOString() };
    const terminalCommit: TerminalCommit = { requestSha256: operation.requestSha256, commitLeaseId: operation.leaseId, commitLeaseToken: operation.leaseToken,
      mutationOperation: mutation, candidate: prepared.candidate, outcome: "committed", final: prepared.final, commit, dirtyRecovery };
    const terminal = await this.update({ ...run, continuityState: undefined, terminalCommit,
      accountedCommit: { head: commit.head, tree: prepared.tree, commitCount: commit.commitCount },
      evidence: [...run.evidence, { kind: "dirty_prepared_commit_recovered", candidate: prepared.candidate, requestSha256: operation.requestSha256,
        commitCount: commit.commitCount, ...dirtyRecovery }] });
    await this.hooks?.afterTerminalCommit?.(terminal);
    return this.finishTerminalCommit(intentId, operation.requestSha256);
  }
  async resumeTarget(resumeIntentId: string): Promise<Run> {
    const intent = await this.load<Intent>("intents", safeId(resumeIntentId));
    await this.assertIntentSource(intent);
    if (!intent.resumeOf) throw new Error("resume intent is invalid or consumed");
    const run = await this.run(intent.resumeOf);
    if (!samePath(run.projectRoot, intent.projectRoot)) throw new Error("unrelated run cannot be resumed");
    await this.assertFrozenScope(run.intentId);
    return run;
  }
  async recoverAdvancedPreparedCommit(intentId: string, commit: CommitEvidence, firstParent: string[], candidateVerification: { tree: string; subject: string }): Promise<Run> {
    const run = await this.run(intentId), prepared = run.preparedCommit, operation = run.commitOperation;
    if (run.status !== "paused" || run.phase !== "implement" || !prepared || !operation || operation.stage !== "prepared") throw new Error("advanced prepared commit recovery requires a paused prepared run");
    await this.assertCommitOperation(run, operation);
    if (candidateVerification.tree !== prepared.tree || candidateVerification.subject !== prepared.subject) throw new Error("prepared candidate tree or subject diverged from signed authority");
    if (firstParent.at(-1) !== commit.head || !firstParent.includes(prepared.candidate) || firstParent.indexOf(prepared.candidate) === firstParent.length - 1 || new Set(firstParent).size !== firstParent.length) throw new Error("prepared candidate is not retained in the advanced first-parent history");
    if (!commit.phaseCommitsValid || !commit.preparedMergesValid || !commit.previousPhaseRetained || ((run.policy.commit?.mode !== "branch_driven" && (!commit.versionChanged || !commit.changelogChanged)) && !(commit.bookkeepingOnly && run.policy.commit && bookkeepingCaptured(run.policy.commit) && bookkeepingSubjectAllowed(commit.subject)))) throw new Error("advanced commit history does not satisfy the signed commit policy");
    if (!this.probe) throw new Error("source-state probe is required");
    const current = await this.probe(run.worktreePath, run.policy); this.assertWorktreeBinding(run, current);
    if (current.head !== commit.head || current.tree !== commit.tree) throw new Error("advanced commit evidence changed during recovery");
    const handoff = await this.resumeHandoff(run);
    if (handoff?.worktreeState?.head !== current.head || handoff.worktreeState.tree !== current.tree)
      throw new Error("advanced HEAD is outside the signed pause snapshot; retain the preparation for diagnosis");
    const terminalCommit: TerminalCommit = { requestSha256: operation.requestSha256, commitLeaseId: operation.leaseId, commitLeaseToken: operation.leaseToken, ...(run.mutationOperation ? { mutationOperation: run.mutationOperation } : {}), candidate: prepared.candidate, outcome: "committed", final: prepared.final, commit };
    await this.update({ ...run, committedState: current, continuityState: undefined, terminalCommit, evidence: [...run.evidence, { kind: "advanced_prepared_commit_recovered", candidate: prepared.candidate, head: commit.head, commitCount: commit.commitCount, firstParent, originalRequestSha256: operation.requestSha256, dirty: current.status !== "" }] });
    return this.finishTerminalCommit(intentId, operation.requestSha256);
  }
  /** Associate only an authenticated standalone Prep candidate, under its existing resource fence. */
  async recordMergeIntegration(intentId: string, mergeId: string, mergeRevision: number,
      assertAuthority: () => Promise<void>): Promise<Run> {
    const run = await this.run(intentId);
    this.phase(run, "implement");
    if (run.status !== "running") throw new Error("merge integration requires the active running implementation owner");
    await this.assertSessionLease(run); await this.assertFrozenScope(intentId); await assertAuthority();
    if (run.preparedCommit || run.commitOperation || run.terminalCommit || run.mutationOperation || run.accountedCommit)
      throw new Error("implementation has an active commit or mutation operation; recover it before merge reconciliation");
    const record = await readAuthorized<MergeRecord>(this.dataRoot, "merge-revisions", `${safeId(mergeId)}-${mergeRevision}`);
    const watermark = await readAuthorized<{ sha256: string }>(this.dataRoot, "merge-watermarks", `${mergeId}-${mergeRevision}`);
    const prepared = record.prepared_commit, pending = record.prepared_merge, request = record.prepared_commit_request;
    if (record.merge_id !== mergeId || record.revision !== mergeRevision || watermark.sha256 !== digest(JSON.stringify(record))
        || !prepared || !pending || !request) throw new Error("signed merge candidate authority is incomplete");
    if (run.sessionId !== record.session_id || run.branch !== record.source_binding.branch
        || !samePath(run.worktreePath, record.source_worktree) || !samePath(run.commonGitDir, record.source_binding.commonGitDir)
        || !samePath(run.gitDir, record.source_binding.gitDir)) throw new Error("merge source session or implementation binding diverged");
    if (digest(JSON.stringify(run.policy.commit)) !== digest(JSON.stringify(record.captured_policy.commit)))
      throw new Error("merge and implementation captured commit policy differ");
    const fence = await readAuthorizedLease<any>(this.dataRoot, digest(`worktree-mutation\0${run.runId}`));
    const operation = await readAuthorizedLease<any>(this.dataRoot, digest(`merge-operation\0${mergeId}`));
    if (fence.intentId !== mergeId || fence.sessionId !== run.sessionId || fence.operation !== "integration-worktree"
        || operation.intentId !== mergeId || operation.sessionId !== run.sessionId || operation.operation !== "integration")
      throw new Error("merge operation or implementation mutation fence ownership changed");
    const { commitEvidence, git } = await import("./workspace.js");
    const current = await this.probe!(run.worktreePath, run.policy);
    this.assertWorktreeBinding(run, current, prepared.candidate);
    if (current.status || current.tree !== prepared.tree || prepared.preCommitHead !== pending.preMergeHead
        || prepared.mergeHead !== pending.targetOid || pending.targetOid !== record.target_binding.head
        || record.source_binding.head !== pending.preMergeHead)
      throw new Error("source HEAD, tree or signed integration transition diverged");
    const parents = (await git(["rev-list", "--parents", "-n", "1", prepared.candidate], run.worktreePath)).split(" ");
    if (parents.length !== 3 || parents[1] !== pending.preMergeHead || parents[2] !== pending.targetOid
        || await git(["show", "-s", "--format=%s", prepared.candidate], run.worktreePath) !== request.subject)
      throw new Error("signed integration candidate parent vector or subject diverged");
    const prior = run.evidence.find(value => value.kind === "merge_integration_commit" && value.mergeId === mergeId
      && value.candidate === prepared.candidate);
    if (prior) {
      if (run.committedState?.head !== prepared.candidate || current.tree !== run.committedState.tree)
        throw new Error("recorded integration no longer matches the implementation phase");
      return run;
    }
    if (!run.committedState || run.committedState.head !== pending.preMergeHead
        || run.continuityState && run.continuityState.head !== pending.preMergeHead && run.continuityState.head !== prepared.candidate)
      throw new Error("signed merge does not extend the preceding implementation phase head");
    const preparedMerges = [...(run.preparedMerges ?? []), pending];
    const commit = await commitEvidence(run.worktreePath, run.baseHead, run.policy, run.taskId, preparedMerges, run.committedState.head);
    if (!commit.clean || commit.head !== prepared.candidate || commit.tree !== prepared.tree || !commit.phaseCommitsValid
        || !commit.preparedMergesValid || !commit.previousPhaseRetained || !commit.taskTrailerValid || !commit.versionSurfacesValid
        || (run.policy.commit?.mode !== "branch_driven" && (!commit.versionChanged || !commit.changelogChanged)))
      throw new Error("signed merge commit does not satisfy captured implementation phase policy");
    await assertAuthority(); await this.assertSessionLease(run);
    const latest = await this.run(intentId);
    if (latest.revision !== run.revision) throw new Error("implementation changed during merge reconciliation");
    const finalState = await this.probe!(run.worktreePath, run.policy);
    this.assertWorktreeBinding(run, finalState, prepared.candidate);
    if (digest(JSON.stringify(current)) !== digest(JSON.stringify(finalState))) throw new Error("merge source changed during reconciliation");
    return this.update({ ...run, committedState: finalState, continuityState: undefined, preparedMerges,
      evidence: [...run.evidence, { kind: "phase_commit", final: false, ...commit, integrationMergeId: mergeId },
        { kind: "merge_integration_commit", mergeId, mergeRevision, mergeRevisionSha256: watermark.sha256,
          candidate: prepared.candidate, preMergeHead: pending.preMergeHead, tree: prepared.tree, proofRecorded: false }] });
  }

  async recordCommit(intentId: string, commit: CommitEvidence, final = true): Promise<Run> {
    return this.recordCommitCore(intentId, commit, final);
  }
  async reconcileAuthorizedCommit(intentId: string, request: CommitOperationRequest, commit: CommitEvidence): Promise<Run> {
    await this.assertFrozenScope(intentId);
    const run = await this.run(intentId); this.phase(run, "implement");
    if (run.status !== "running" || !run.taskId) throw new Error("authorized commit reconciliation requires the active task run");
    if (run.targetBranch && run.targetBranch !== run.branch) throw new Error("unprepared commits on a separate merge target cannot be reconciled");
    if (run.preparedCommit || run.commitOperation) throw new Error("a pending signed commit operation must use prepared recovery");
    if (!request.final) throw new Error("authorized commit reconciliation only accepts a final task commit");
    const expectedHead = run.accountedCommit?.head ?? run.committedState?.head ?? run.baseHead, requestSha256 = commitRequestSha256(request);
    if (!commit.clean || commit.commitCount !== 1 || commit.firstParent !== expectedHead || commit.subject !== request.subject || !commit.taskTrailerPresent) throw new Error("reconciliation requires the exact clean, single-parent task commit");
    const safePaths = (values: string[]) => values.length > 0 && new Set(values).size === values.length && values.every(value => typeof value === "string" && value.length > 0 && !value.startsWith("/") && !/^[A-Za-z]:/.test(value) && !value.includes("\\") && !value.split("/").some(part => !part || part === "." || part === ".."));
    if (!safePaths(request.paths) || !commit.changedPaths || !safePaths(commit.changedPaths) || JSON.stringify([...request.paths].sort()) !== JSON.stringify([...commit.changedPaths].sort())) throw new Error("reconciliation paths must exactly match the authorized selection and committed tree");
    const requests = await this.userRequests({ projectRoot: run.projectRoot, intentId: run.intentId });
    const authorized = requests.status === "expressed" && requests.receipts.some(receipt => receipt.decision === "expressed" && receipt.basis === "direct_instruction" && receipt.sessionId === run.sessionId && samePath(receipt.projectRoot, run.projectRoot) && receipt.intentId === run.intentId && receipt.taskId === run.taskId && (!run.targetBranch || receipt.targetBranch === run.targetBranch));
    if (!authorized) throw new Error("reconciliation requires the expressed user request for this repository, task, run, and session");
    let operation: { leaseId: string; requestSha256: string; request?: CommitOperationRequest; authorized: boolean; prepared: boolean } | undefined;
    let discardedOperation: { leaseId: string; requestSha256: string } | undefined;
    for (const event of run.evidence) {
      if (event.kind === "commit_operation_reserved") operation = { leaseId: String(event.leaseId), requestSha256: String(event.requestSha256), request: event.request as CommitOperationRequest | undefined, authorized: false, prepared: false };
      else if (event.kind === "commit_operation_authorized" && operation && event.leaseId === operation.leaseId) operation.authorized = true;
      else if (event.kind === "commit_prepared" && operation && event.operationLeaseId === operation.leaseId) operation.prepared = true;
      else if (event.kind === "commit_operation_discarded" && operation && event.leaseId === operation.leaseId) {
        if (operation.authorized && !operation.prepared && operation.requestSha256 === requestSha256 && (!event.requestSha256 || event.requestSha256 === requestSha256) && (!operation.request || commitRequestSha256(operation.request) === requestSha256)) discardedOperation = { leaseId: operation.leaseId, requestSha256 };
        operation = undefined;
      }
    }
    if (!discardedOperation) throw new Error("no matching signed failed commit operation exists for this exact request");
    return this.recordCommitCore(intentId, commit, request.final, true, { ...discardedOperation, paths: request.paths, subject: request.subject, sessionId: run.sessionId, taskId: run.taskId, branch: run.branch, worktreePath: run.worktreePath });
  }
  private async recordCommitCore(intentId: string, commit: CommitEvidence, final = true, authorizedRecovery = false, recoveryAudit?: Record<string, unknown>): Promise<Run> {
    await this.assertFrozenScope(intentId);
    const run = await this.run(intentId); this.phase(run, "implement");
    await assertDocumentationScope(run, commit.head);
    if (final) await requireFocusedGreen(run);
    const operation = run.commitOperation;
    if (run.targetBranch && (!run.preparedCommit || !operation) && !authorizedRecovery) throw new Error("governed target commits require signed prepared operation ownership");
    if (run.preparedCommit && !operation) throw new Error("signed prepared commit has no operation lease ownership");
    if (operation) { if (!run.preparedCommit || operation.stage !== "prepared") throw new Error("commit operation cannot finalize before signed candidate authorization"); await this.assertCommitOperation(run, operation); }
    const prepared = run.preparedCommit;
    const scoped = !final && operation && prepared?.scopedPaths && prepared;
    if ((!commit.clean && !scoped) || commit.commitCount < 1 || !/^[0-9a-f]{40,64}$/i.test(commit.head) || commit.head === run.baseHead) throw new Error("commit gate requires at least one clean atomic phase commit after base");
    const bookkeeping = commit.bookkeepingOnly === true && Boolean(run.policy.commit && bookkeepingCaptured(run.policy.commit)) && bookkeepingSubjectAllowed(commit.subject);
    if (commit.bookkeepingOnly && !bookkeeping) throw new Error("bookkeeping commit requires captured trusted rules and a versionless Captain subject");
    const conventional = run.policy.commit?.mode === "branch_driven" ? commit.phaseCommitsValid : /^(feat|fix|refactor|perf|test|docs|build|ci|chore)(\([^)]+\))?!?: .+/.test(commit.subject);
    if ((run.policy.commit?.conventional ?? true) && !conventional) throw new Error("commit must use a Conventional Commit subject");
    if (!bookkeeping && (run.policy.commit?.require_version_suffix ?? true) && !subjectVersion(commit.subject)) throw new Error("commit must include a strict SemVer suffix");
    if (!bookkeeping && (run.policy.commit?.mode !== "branch_driven" && (!commit.versionChanged || !commit.changelogChanged))) throw new Error("commit must update the configured version file and changelog");
    if (run.policy.commit?.require_task_trailer && !commit.taskTrailerValid) throw new Error("commit must include a configured task trailer");
    if (!bookkeeping && run.policy.commit?.version_surfaces?.length && !commit.versionSurfacesValid) throw new Error("commit version surfaces must match the subject SemVer suffix");
    if (!commit.preparedMergesValid) throw new Error("commit parent vector does not match signed prepared merge state");
    if (!commit.phaseCommitsValid) throw new Error("every first-parent repair phase commit must independently satisfy repository commit policy");
    const previousHead = run.accountedCommit?.head ?? run.committedState?.head;
    const previousCount = run.accountedCommit?.commitCount ?? Number(run.evidence.filter(value => value.kind === "phase_commit" || value.kind === "commit").at(-1)?.commitCount ?? 0);
    if (previousHead && (commit.previousPhaseHead !== previousHead || !commit.previousPhaseRetained || commit.commitCount <= previousCount)) throw new Error("each atomic commit must extend the preceding phase commit without replacing history");
    if (!commit.tree || !/^[0-9a-f]{40,64}$/i.test(commit.tree)) throw new Error("commit tree must be captured");
    if (!this.probe) throw new Error("source-state probe is required");
    const committedState = await this.probe(run.worktreePath, run.policy);
    this.assertWorktreeBinding(run, committedState, commit.head);
    if (committedState.head !== commit.head || committedState.tree !== commit.tree) throw new Error("commit evidence no longer matches the clean probed commit");
    if (scoped) {
      const { assertPreparedScope } = await import("./workspace.js");
      await assertPreparedScope(run.worktreePath, scoped);
    } else if (committedState.status) {
      if (run.preparedCommit?.candidate === commit.head) {
        const { PreparedCommitCleanError, pendingCommitChanges } = await import("./workspace.js");
        throw new PreparedCommitCleanError(commit.head, await pendingCommitChanges(run.worktreePath));
      }
      throw new Error("commit evidence no longer matches the clean probed commit");
    }
    if (run.preparedCommit && (run.preparedCommit.candidate !== commit.head || run.preparedCommit.subject !== commit.subject || run.preparedCommit.final !== final)) throw new Error("commit evidence does not match the signed prepared candidate");
    const next = { ...run, continuityState: undefined, accountedCommit: undefined, phase: final ? "prove" as const : "implement" as const, committedState, evidence: [...run.evidence, ...(recoveryAudit ? [{ kind: "authorized_commit_reconciled", ...recoveryAudit, head: commit.head, tree: commit.tree }] : []), { kind: final ? "commit" : "phase_commit", final, ...commit, ...(operation ? { operationLeaseId: operation.leaseId } : {}) }] };
    if (!operation || !run.preparedCommit) return this.update({ ...next, commitOperation: undefined, preparedCommit: undefined });
    const terminalCommit: TerminalCommit = { requestSha256: operation.requestSha256, commitLeaseId: operation.leaseId, commitLeaseToken: operation.leaseToken, ...(run.mutationOperation ? { mutationOperation: run.mutationOperation } : {}), candidate: run.preparedCommit.candidate, outcome: "committed", final, commit };
    const terminal = await this.update({ ...next, terminalCommit }); await this.hooks?.afterTerminalCommit?.(terminal); return this.finishTerminalCommit(intentId, operation.requestSha256);
  }
  async completedCommitFor(intentId: string, request: CommitOperationRequest): Promise<Run | undefined> {
    const requestSha256 = commitRequestSha256(request), run = await this.run(intentId);
    if (run.terminalCommit) { if (run.terminalCommit.requestSha256 !== requestSha256) throw new Error("terminal commit recovery requires the exact approved commit request"); return this.finishTerminalCommit(intentId, requestSha256); }
    try { const outcome = await this.load<any>("commit-outcomes", `${intentId}-${requestSha256}`); if (outcome.intentId !== intentId || outcome.runId !== run.runId || outcome.requestSha256 !== requestSha256 || outcome.outcome !== "committed") throw new Error("signed terminal commit outcome is invalid"); return run; } catch (error: any) { if (error.code === "ENOENT") return undefined; throw error; }
  }
  async finishTerminalCommit(intentId: string, requestSha256: string): Promise<Run> {
    let run = await this.run(intentId), terminal = run.terminalCommit;
    if (!terminal) { const outcome = await this.load<any>("commit-outcomes", `${intentId}-${requestSha256}`); if (outcome.intentId !== intentId || outcome.requestSha256 !== requestSha256) throw new Error("signed terminal commit outcome is invalid"); return run; }
    if (terminal.requestSha256 !== requestSha256) throw new Error("terminal commit recovery requires the exact approved commit request");
    await putAuthorizedOnceExact(this.dataRoot, "commit-outcomes", `${intentId}-${requestSha256}`, { schemaVersion: 1, intentId, runId: run.runId, requestSha256, candidate: terminal.candidate, outcome: terminal.outcome, final: terminal.final, commit: terminal.commit,
      ...(terminal.dirtyRecovery ? { dirtyRecovery: terminal.dirtyRecovery } : {}) });
    await releaseAuthorizedLease(this.dataRoot, terminal.commitLeaseId, intentId, terminal.commitLeaseToken);
    if (terminal.mutationOperation) await releaseAuthorizedLease(this.dataRoot, terminal.mutationOperation.leaseId, intentId, terminal.mutationOperation.leaseToken);
    run = await this.run(intentId); if (!run.terminalCommit) return run; if (run.terminalCommit.requestSha256 !== requestSha256) throw new Error("terminal commit authority changed during finalization");
    return this.update({ ...run, commitOperation: undefined, preparedCommit: undefined, mutationOperation: undefined, terminalCommit: undefined, evidence: [...run.evidence, { kind: "commit_operation_finalized", requestSha256, candidate: terminal.candidate }] });
  }
  async runCheck(intentId: string, scope: string, ticketFilter?: string): Promise<Run> {
    await this.assertFrozenScope(intentId);
    const run = await this.run(intentId); this.phase(run, "implement");
    if (run.preparedCommit) throw new Error("prepared commit recovery must complete before iteration checks");
    await assertDocumentationScope(run);
    const command = run.policy.commands[scope]; if (!command || !checkpointScope(scope)) throw new Error("iteration check must be a trusted implementation scope");
    const selected = await iterationTicket(run, scope, ticketFilter);
    if (this.probe) this.assertWorktreeBinding(run, await this.probe(run.worktreePath, run.policy), this.expectedHead(run));
    const { result, storageIssue } = await this.withOutputProducer(run, authority => this.runOutputScope(run, scope, selected.command,
      selected.execute ?? (() => this.runner(selected.command, run.worktreePath)), authority));
    if (this.probe) this.assertWorktreeBinding(run, await this.probe(run.worktreePath, run.policy), this.expectedHead(run));
    await assertDocumentationScope(run);
    const checked = await this.update({ ...run, ...(selected.binding && (run.taskTicket || result.exitCode === 0) ? { taskTicket: selected.binding } : {}), evidence: [...run.evidence, { kind: "iteration", scope, commandSha256: digest(selected.command), ...(selected.execute ? { outputSha256: digest(result.stdout + "\n" + result.stderr) } : {}), ...(selected.binding ? { ticketFilter: selected.binding.filter, policyCommandSha256: selected.binding.policyCommandSha256 } : {}), exitCode: result.exitCode }] });
    const reported = await this.retainedStorageResult(checked, checked, "checkpoint");
    return storageIssue ? { ...reported, storage_compaction: { ...reported.storage_compaction, ...storageIssue } } : reported;
  }
  async verifyCheckpoint(intentId: string, expectedHead: string, scope: string, ticketFilter?: string): Promise<Run> {
    await this.assertFrozenScope(intentId);
    const run = await this.run(intentId);
    if (run.status === "paused") throw new Error("resume the owned run before verifying a checkpoint");
    if ((run.phase !== "implement" && run.phase !== "prove") || (run.status !== "running" && run.status !== "red"))
      throw new Error("checkpoint verification requires an active signed implementation checkpoint or final candidate");
    if (!checkpointScope(scope) || !run.policy.commands[scope]) throw new Error("checkpoint verification requires a trusted focused command");
    const checkpoint = checkpointStatus(run);
    const committed = run.committedState;
    if (checkpoint.operation_pending) throw new Error("reconcile the pending signed operation before verifying a checkpoint");
    if (checkpoint.kind === "none") throw new Error("verify a substantive signed checkpoint commit first");
    if (checkpoint.head !== expectedHead || !checkpoint.tree || !committed ||
        committed.head !== expectedHead || committed.tree !== checkpoint.tree || this.expectedHead(run) !== expectedHead)
      throw new Error("checkpoint head must match the current substantive signed commit and exact tree");
    const probe = this.probe;
    if (!probe) throw new Error("checkpoint verification requires a source-state probe");
    const selected = taskTicketCommand(run, scope, ticketFilter);
    const commandSha256 = digest(selected.command);
    const verifySource = async () => {
      await assertDocumentationScope(run, expectedHead);
      const source = await probe(run.worktreePath, run.policy);
      this.assertWorktreeBinding(run, source, expectedHead);
      if (source.status || source.tree !== checkpoint.tree ||
          (!committed.status && committed.manifest && committed.manifest !== source.manifest))
        throw new Error("checkpoint verification requires the exact clean signed source and input manifest");
      return source;
    };
    const checkpointKind = checkpoint.kind, checkpointTree = checkpoint.tree;
    const attempt = await this.withOutputProducer(run, async (authority, assertOwner, producerGeneration) => {
      const fence = await this.proofSourceRepairFence(run);
      const before = await verifySource();
      const inputArtifacts = await this.proofInputs(run, scope);
      const latestScope = run.evidence.filter(item => item.kind === "checkpoint_verification" &&
        item.checkpointKind === checkpoint.kind && item.head === expectedHead && item.tree === checkpoint.tree &&
        item.scope === scope && item.commandSha256 === commandSha256).at(-1);
      const prior = latestScope && trustedCheckpointReceipt(run, latestScope) ? latestScope : undefined;
      const role = proofArtifactRole(scope);
      const relative = role && run.policy.artifactPaths?.[role];
      const priorSha256 = relative ? await optionalHash(run.worktreePath, relative) : null;
      if (prior?.exitCode === 0 && prior.sourceManifest === before.manifest &&
          (prior.productManifest === undefined || prior.productManifest === before.productManifest) &&
          await this.proofInputsMatch(run, scope, inputArtifacts, prior.inputArtifacts, true) &&
          (!relative || priorSha256 && prior.artifact?.path === relative && prior.artifact.sha256 === priorSha256)) {
        await assertOwner();
        return { verified: run, source: before };
      }
      const measuring = this.hooks?.metrics;
      const startedAt = measuring ? new Date().toISOString() : undefined;
      const started = measuring ? performance.now() : 0;
      const { result, storageIssue } = await this.runOutputScope(run, scope, selected.command,
        () => this.runner(selected.command, run.worktreePath), authority);
      const elapsedMs = measuring ? performance.now() - started : 0;
      const endedAt = measuring ? new Date().toISOString() : undefined;
      const artifactSha256 = result.exitCode === 0 && relative ? await optionalHash(run.worktreePath, relative) : null;
      const after = await verifySource();
      if (after.manifest !== before.manifest || after.productManifest !== before.productManifest ||
          result.exitCode === 0 && JSON.stringify(inputArtifacts) !== JSON.stringify(await this.proofInputs(run, scope)))
        throw new Error("checkpoint verification inputs changed while the command ran");
      await this.assertFrozenScope(intentId);
      await assertOwner();
      if (JSON.stringify(await this.proofSourceRepairFence(run)) !== JSON.stringify(fence))
        throw new Error("checkpoint verification session ownership changed");
      const receipt: CheckpointVerification = { kind: "checkpoint_verification", checkpointKind, head: expectedHead,
        tree: checkpointTree, scope, commandSha256, inputArtifacts, ...(producerGeneration ? { producerGeneration } : {}),
        ...(after.manifest ? { sourceManifest: after.manifest } : {}),
        ...(after.productManifest ? { productManifest: after.productManifest } : {}),
        ...(relative && artifactSha256 ? { artifact: { path: relative, sha256: artifactSha256, priorSha256, producedBy: scope } } : {}),
        ...(run.policy.repositoryNative ? { recordedAt: new Date().toISOString() } : {}),
        ...(selected.binding ? { ticketFilter: selected.binding.filter, policyCommandSha256: selected.binding.policyCommandSha256 } : {}),
        exitCode: result.exitCode };
      const verified = await this.update({ ...run, ...(selected.binding && (run.taskTicket || result.exitCode === 0) ? { taskTicket: selected.binding } : {}),
        evidence: [...run.evidence, receipt] });
      if (startedAt && endedAt) await this.observeCheckpointMetrics({
        run: verified, stage: "checkpoint", scope, startedAt, endedAt, elapsedMs,
        exitCode: result.exitCode, stdout: result.stdout,
      });
      return { verified, source: after, storageIssue };
    });
    const { verified, source, storageIssue } = attempt;
    if (verified === run) return { ...run, checkpoint: checkpointStatus(run, source) };
    const reported = await this.retainedStorageResult(verified, verified, "checkpoint");
    return { ...reported, checkpoint: checkpointStatus(verified, source),
      ...(storageIssue ? { storage_compaction: { ...reported.storage_compaction, ...storageIssue } } : {}) };
  }
  async prove(intentId: string): Promise<Run> {
    await this.assertFrozenScope(intentId);
    let run = await this.run(intentId);
    if (run.phase === "implement" || run.phase === "prove") await requireFocusedGreen(run);
    if (isPendingPlanReview(run)) {
      await this.releaseSettledProofProducer(run, digest("worktree-mutation\0" + run.runId));
      if (!this.probe || !run.committedState) throw new Error("HITL requires recorded source proof");
      await this.assertCommitted(run);
      return run;
    }
    if (run.phase === "complete" && run.status === "green") {
      await this.releaseSettledProofProducer(run, digest("worktree-mutation\0" + run.runId));
      return this.finalizeCompletion(intentId);
    }
    if (run.status === "paused") throw new Error("proof requires an active running or red run; resume the owned run before proving its candidate");
    if (run.phase === "implement" && (run.status === "running" || run.status === "red"))
      run = await this.resumeFailedProof(run);
    this.phase(run, "prove");
    if (run.status !== "running" && run.status !== "red") throw new Error("proof requires an active running or red run");
    if (!this.probe || !run.committedState) throw new Error("source-state probe is required");

    const scopes = proofScopes(run);
    for (const scope of scopes) {
      if (!run.policy.commands[scope]) throw new Error(scope + " proof command is required");
      const role = proofArtifactRole(scope);
      if (role && !run.policy.artifactPaths?.[role]) throw new Error(role + " artifact is required by trusted policy");
    }
    const invocationId = this.hooks?.metrics ? randomUUID() : undefined;
    const artifacts: Record<string, ProofArtifact> = {};
    const reused: Array<Record<string, unknown>> = [];
    let storageIssue: RetainedStorageReport | undefined;
    for (const scope of scopes) {
      const current = run;
      const result: ProofStepResult = await this.withProofStep(current, async (source, assertOwner, producerAuthority, assertSource, producerGeneration) => {
        const inputArtifacts = await this.proofInputs(current, scope);
        const reuse = await this.reusableProofScope(current, source, scope, inputArtifacts);
        if (reuse) {
          await assertOwner();
          return { run: current, artifact: reuse.artifact, reuse: reuse.evidence };
        }
        return this.runProofScope(current, source, scope, inputArtifacts, assertOwner, assertSource, producerAuthority, invocationId, producerGeneration);
      });
      run = result.run;
      storageIssue ??= result.storageIssue;
      const role = proofArtifactRole(scope);
      if (role && result.artifact) artifacts[role] = result.artifact;
      if (result.reuse) reused.push(result.reuse);
      if (run.phase === "implement" && run.status === "red") throw new Error(scope + " proof failed; run returned to implement for repair");
    }
    const current = run;
    const awaitingReview = Boolean(current.policy.hitlChecks?.length);
    const completed = await this.withProofStep(current, async (source, assertOwner, _authority, assertSource, producerGeneration) => {
      for (const [role, artifact] of Object.entries(artifacts)) {
        const finalHash = await hashPath(await safeArtifact(current.worktreePath, artifact.path));
        if (finalHash !== artifact.sha256) throw new Error(role + " artifact changed after its producing proof command");
      }
      await assertOwner();
      await assertSource();
      return this.update({ ...current, phase: awaitingReview ? "hitl" : "complete",
        status: awaitingReview ? "running" : "green", evidence: [...current.evidence, ...reused,
          { kind: "artifacts", artifacts }, { kind: "proof_passed", head: source.head, tree: source.tree, ...(producerGeneration ? { producerGeneration } : {}) }] });
    });
    if (!awaitingReview) await this.hooks?.afterRunCompleted?.(completed);
    const final = completed.phase === "complete" ? await this.finalizeCompletion(intentId)
      : await this.retainedStorageResult(completed, completed, "checkpoint");
    return storageIssue ? { ...final, storage_compaction: { ...final.storage_compaction, ...storageIssue } } : final;
  }

  private async resumeFailedProof(run: Run): Promise<Run> {
    const failed = await this.failedProofGate(run);
    if (!failed) return run;
    return this.withProofStep(run, async (source, assertOwner, _authority, _assertSource, producerGeneration) => {
      await assertOwner();
      await this.assertCommitted(run);
      return this.update({ ...run, phase: "prove", status: "running", evidence: [...run.evidence,
        { kind: "proof_recovery_started", head: source.head, tree: source.tree,
          failedRevision: failed.revision, failedScope: failed.scope, ...(producerGeneration ? { producerGeneration } : {}) }] });
    });
  }

  private async failedProofGate(run: Run): Promise<{ revision: number; scope: string } | undefined> {
    const checkpoint = checkpointCommit(run), source = run.committedState;
    if (!this.probe || !source || source.status || !checkpoint || checkpoint.kind !== "final_candidate" ||
        checkpoint.head !== source.head || checkpoint.tree !== source.tree || run.accountedCommit || run.continuityState ||
        run.preparedMerges?.some(merge => merge.preMergeHead === source.head)) return;

    // A recovery transition follows a failed gate on this final candidate.
    // Source repair, a rejected review, and an intermediate commit keep their own routes.
    let next = run;
    while (next.revision > 0) {
      const prev = await readAuthorizedReadOnly<Run>(this.dataRoot, "run-revisions", run.intentId + "-" + (next.revision - 1));
      if (next.previousRevisionSha256 !== digest(JSON.stringify(prev)) || prev.runId !== run.runId ||
          JSON.stringify(prev.committedState) !== JSON.stringify(source)) return;
      if (prev.phase === "prove" && next.phase === "implement" && next.status === "red") {
        if (JSON.stringify(next.evidence.slice(0, prev.evidence.length)) !== JSON.stringify(prev.evidence)) return;
        const failure = next.evidence.slice(prev.evidence.length).at(-1);
        if (!failure || failure.kind !== undefined || typeof failure.scope !== "string" ||
            typeof failure.exitCode !== "number" || failure.exitCode === 0 || !proofScopes(run).includes(failure.scope) ||
            failure.commandSha256 !== digest(run.policy.commands[failure.scope] ?? "")) return;
        return { revision: next.revision, scope: failure.scope };
      }
      if (prev.phase !== "implement") return;
      next = prev;
    }
  }

  private async proofInputs(run: Run, scope: string): Promise<Record<string, string | null>> {
    const inputs: Record<string, string | null> = {};
    const scopes = proofScopes(run), index = scopes.indexOf(scope);
    if (index < 0) return inputs;
    for (const predecessor of scopes.slice(0, index)) {
      const role = proofArtifactRole(predecessor);
      const relative = role && run.policy.artifactPaths?.[role];
      if (role && relative) inputs[role] = await optionalHash(run.worktreePath, relative);
    }
    return inputs;
  }

  private async proofInputsMatch(run: Run, scope: string, inputs: Record<string, string | null>,
    recorded: unknown, legacyCheckpoint: boolean): Promise<boolean> {
    if (recorded !== undefined) return JSON.stringify(recorded) === JSON.stringify(inputs);
    return Object.keys(inputs).length === 0 || legacyCheckpoint && await this.legacyTicketBuildsItsInputs(run, scope, inputs);
  }

  private async legacyTicketBuildsItsInputs(run: Run, scope: string, inputs: Record<string, string | null>): Promise<boolean> {
    if (scope !== "ticket" || Object.keys(inputs).length !== 1 || !inputs.build) return false;
    // Recognize the captured npm build-then-test contract. The old signed checkpoint
    // exercised its own freshly built test inputs, independent of the separate build gate.
    const match = /^npm --prefix ([A-Za-z0-9][A-Za-z0-9._/-]*) test$/.exec(run.policy.commands.ticket);
    if (!match || match[1].split("/").some(part => part === "." || part === "..") ||
        run.policy.commands.build !== "npm --prefix " + match[1] + " run build" ||
        !run.policy.artifactPaths?.build?.startsWith(match[1] + "/")) return false;
    try {
      const file = await safeArtifact(run.worktreePath, match[1] + "/package.json");
      const manifest = JSON.parse(await readFile(file, "utf8"));
      return typeof manifest.scripts?.build === "string" && typeof manifest.scripts.test === "string" &&
        /^npm run build && node scripts\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*\.mjs$/.test(manifest.scripts.test);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT" || error instanceof SyntaxError) return false;
      throw error;
    }
  }

  private async reusableProofScope(run: Run, source: SourceState, scope: string, inputArtifacts: Record<string, string | null>) {
    // Older checkpoint receipts include the source manifest but do not attest to
    // produced artifacts. They can satisfy an exact artifact-free scope only.
    if (!source.manifest || scope === "release-intent") return;
    const commandSha256 = digest(run.policy.commands[scope]);
    const role = proofArtifactRole(scope);
    const commit = run.evidence.filter(item => item.kind === "commit" &&
      item.head === source.head && item.tree === source.tree).at(-1);
    const candidateCommit = commit ? run.evidence.lastIndexOf(commit) : -1;
    if (candidateCommit < 0) return;
    const recovering = run.evidence.slice(candidateCommit + 1).some(item => item.kind === "proof_recovery_started" &&
      item.head === source.head && item.tree === source.tree);
    for (let index = run.evidence.length - 1; index > candidateCommit; index--) {
      const item = run.evidence[index];
      if (item.scope !== scope || item.commandSha256 !== commandSha256) continue;
      if (item.kind === undefined && typeof item.exitCode === "number" && item.exitCode !== 0 &&
          (!item.head || item.head === source.head && item.tree === source.tree)) return;
      const checkpoint = recovering && item.kind === "checkpoint_verification" &&
        item.checkpointKind === "final_candidate" && item.ticketFilter === undefined;
      const proof = item.kind === undefined && item.proofReceiptVersion === 1;
      if ((!checkpoint && !proof) || item.head !== source.head || item.tree !== source.tree ||
          item.sourceManifest !== source.manifest ||
          ((proof || item.productManifest !== undefined) && item.productManifest !== source.productManifest)) continue;
      if (item.exitCode !== 0) return;
      if (!await this.proofInputsMatch(run, scope, inputArtifacts, item.inputArtifacts, checkpoint)) return;
      const artifact = item.artifact as ProofArtifact | undefined;
      if (role && (!artifact || artifact.path !== run.policy.artifactPaths?.[role] ||
          artifact.producedBy !== scope || !/^[a-f0-9]{64}$/.test(artifact.sha256) ||
          artifact.sha256 !== await optionalHash(run.worktreePath, artifact.path))) return;
      return { artifact: role ? artifact : undefined, evidence: { kind: "proof_reused", scope, commandSha256,
        head: source.head, tree: source.tree, evidenceIndex: index, receiptSha256: digest(JSON.stringify(item)) } };
    }
  }

  private async runProofScope(run: Run, source: SourceState, scope: string, inputArtifacts: Record<string, string | null>, assertOwner: () => Promise<void>,
    assertSource: () => Promise<SourceState>, producerAuthority: StorageProducerAuthority | undefined, invocationId?: string, producerGeneration?: string): Promise<ProofStepResult> {
    const command = run.policy.commands[scope], checker = run.policy.releaseIntentChecker;
    const role = proofArtifactRole(scope);
    const relative = role && run.policy.artifactPaths![role];
    const priorSha256 = relative ? await optionalHash(run.worktreePath, relative) : null;
    await assertOwner();
    const producer = signedWindowsProducer(run);
    let signedTicket: SignedWindowsTicket | undefined;
    if (producer && scope === "ticket") {
      const build = run.evidence.filter(item => item.proofReceiptVersion === 1 && item.scope === "build").at(-1);
      const artifact = build?.artifact as ProofArtifact | undefined;
      if (!build || build.exitCode !== 0 || build.head !== source.head || build.tree !== source.tree ||
          build.commandSha256 !== digest(run.policy.commands.build) || !artifact || artifact.producedBy !== "build" ||
          artifact.path !== run.policy.artifactPaths?.build || !inputArtifacts.build || artifact.sha256 !== inputArtifacts.build)
        throw new Error("The signed Windows package ticket needs a verified build for this exact candidate");
      signedTicket = { ...producer, buildSha256: inputArtifacts.build };
    }
    const startedAt = invocationId || producer ? new Date().toISOString() : undefined;
    const started = startedAt ? performance.now() : 0;
    const gate = await this.runOutputScope(run, scope, command, () => scope === "release-intent"
      ? checker?.kind === "native" ? this.nativeReleaseIntent(run) : runReleaseIntentChecker(checker!, run.worktreePath, [run.worktreePath, run.projectRoot])
      : this.runner(command, run.worktreePath, signedTicket), producerAuthority);
    const { result } = gate;
    const measurement = startedAt ? {
      stage: "proof" as const, scope, invocationId, startedAt, endedAt: new Date().toISOString(),
      elapsedMs: performance.now() - started, exitCode: result.exitCode, stdout: result.stdout,
    } : undefined;
    let artifact: ProofArtifact | undefined;
    if (result.exitCode === 0 && relative) {
      const absolute = await safeArtifact(run.worktreePath, relative);
      if (role === "visual") await assertImage(absolute);
      artifact = { path: relative, sha256: await hashPath(absolute), priorSha256, producedBy: scope };
    }
    if (result.exitCode === 0) {
      await assertSource();
      if (JSON.stringify(inputArtifacts) !== JSON.stringify(await this.proofInputs(run, scope)))
        throw new Error(scope + " changed an artifact produced by an earlier proof scope");
    }
    await assertOwner();
    const receipt = { scope, commandSha256: digest(command), exitCode: result.exitCode,
      proofReceiptVersion: 1, head: source.head, tree: source.tree, inputArtifacts,
      ...(producer && measurement ? { timing: { producerId: producer.producerId, startedAt: measurement.startedAt,
        endedAt: measurement.endedAt, durationMs: Math.ceil(measurement.elapsedMs) } } : {}),
      ...(source.manifest ? { sourceManifest: source.manifest } : {}),
      ...(source.productManifest ? { productManifest: source.productManifest } : {}),
      ...(run.policy.repositoryNative ? { recordedAt: new Date().toISOString() } : {}),
      ...(artifact ? { artifact } : {}),
      ...(producerGeneration ? { producerGeneration } : {}),
      ...(scope === "release-intent" ? { checkerSha256: checker!.sha256,
        outputSha256: digest(result.stdout + "\n" + result.stderr),
        ...("summary" in result && result.summary ? { releaseIntent: result.summary } : {}) } : {}) };
    const next = await this.update({ ...run,
      ...(result.exitCode === 0 ? {} : { phase: "implement" as const, status: "red" as const }),
      evidence: [...run.evidence, receipt] });
    if (measurement && invocationId) await this.observeCheckpointMetrics({ run: next, ...measurement });
    return { run: next, artifact, storageIssue: gate.storageIssue };
  }

  private async withProofStep<T>(run: Run, action: (source: SourceState, assertOwner: () => Promise<void>,
    producerAuthority: StorageProducerAuthority | undefined, assertSource: () => Promise<SourceState>, producerGeneration?: string) => Promise<T>): Promise<T> {
    return this.withOutputProducer(run, async (producerAuthority, assertLease, producerGeneration) => {
      const fence = await this.proofSourceRepairFence(run);
      const assertOwner = async () => {
        await assertLease();
        const latest = await this.run(run.intentId);
        if (latest.revision !== run.revision || JSON.stringify(await this.proofSourceRepairFence(latest)) !== JSON.stringify(fence))
          throw new Error("Captain proof ownership or lease generation changed concurrently");
      };
      try {
        await assertOwner();
        const assertSource = () => this.assertCommitted(run, fence);
        const source = await assertSource();
        const assertInputs = async () => {
          const observed = await assertSource();
          if (source.manifest !== observed.manifest || source.productManifest !== observed.productManifest)
            throw new ProofSourceDivergenceError(fence);
          return observed;
        };
        return await action(source, assertOwner, producerAuthority, assertInputs, producerGeneration);
      } catch (error) {
        const latest = await this.run(run.intentId);
        if (latest.revision !== run.revision || latest.phase !== run.phase) {
          if (error instanceof ProofSourceDivergenceError)
            throw new Error("Captain run changed concurrently; source repair was not authorized", { cause: error });
          throw error;
        }
        if (latest.phase !== "prove") throw error;
        await assertOwner();
        const repairRequired = error instanceof ProofSourceDivergenceError;
        await this.update({ ...latest, ...(repairRequired ? { phase: "implement" as const, status: "red" as const } : {}),
          evidence: [...latest.evidence, { kind: "proof_error", messageSha256: digest(String((error as Error).message)),
            ...(repairRequired ? { repairRequired: true, head: latest.committedState!.head } : {}) }] });
        if (repairRequired) throw new Error(error.message + "; run returned to implement for repair", { cause: error });
        throw error;
      }
    });
  }

  private async observeCheckpointMetrics(event: CheckpointGate & { run: Run }) {
    try {
      await this.hooks?.metrics?.gate(event);
    } catch {
      process.stderr.write("Captain metrics: the local checkpoint measurement could not be recorded.\n");
    }
  }
  private async nativeReleaseIntent(run: Run, decision?: NativeCompatibilityDecision) {
    const checker = run.policy.releaseIntentChecker;
    if (checker?.kind !== "native" || !run.committedState?.tree) throw new Error("native release intent requires its exact committed tree and trusted native checker");
    return runAuthorizedNativeReleaseIntentChecker(this.dataRoot, checker, run.worktreePath, [run.worktreePath, run.projectRoot],
      { base: run.baseHead, head: run.committedState.head, tree: run.committedState.tree, ...(decision ? { decision } : {}) });
  }
  async adjudicateCompatibility(intentId: string, input: CompatibilityFeedbackInput): Promise<Run> {
    const run = await this.run(intentId);
    if (run.status === "paused") throw new Error("resume the owned run before recording compatibility feedback");
    if (!run.committedState || !this.probe || run.policy.releaseIntentChecker?.kind !== "native") throw new Error("compatibility feedback requires an owned native release-intent run");
    if (!["confirm-major", "reject-major", "revise"].includes(input.choice) || typeof input.actor !== "string" || !input.actor.trim() || input.actor.length > 200
        || typeof input.humanFeedback !== "string" || !input.humanFeedback.trim() || input.humanFeedback.length > 12000
        || typeof input.allFindings !== "boolean" || (input.choice === "reject-major" && !input.allFindings)
        || !/^[0-9a-f]{64}$/i.test(input.reportDigest) || !/^[0-9a-f]{64}$/i.test(input.findingDigest)
        || input.reviewedRevision !== run.committedState.head || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(input.compatibilityBase)) throw new Error("compatibility adjudication requires actual human feedback for the exact reviewed revision and findings");
    await this.assertCommitted(run);
    const normalized = { choice: input.choice, actor: input.actor.trim(), humanFeedback: input.humanFeedback.trim(), allFindings: input.allFindings,
      reportDigest: input.reportDigest.toLowerCase(), findingDigest: input.findingDigest.toLowerCase(), reviewedRevision: input.reviewedRevision, compatibilityBase: input.compatibilityBase };
    const previous = run.evidence.filter(item => item.kind === "compatibility_feedback").at(-1);
    if (previous && JSON.stringify(previous.input) === JSON.stringify(normalized)) return run;
    if (run.phase === "complete") throw new Error("completed compatibility feedback is immutable");
    await this.assertSessionLease(run);
    const latest = run.evidence.filter(item => item.scope === "release-intent").at(-1)?.releaseIntent as any;
    if (!latest || latest.status !== "needs_human" || latest.bump !== "major" || (latest.policyBase ?? latest.base) !== run.baseHead || latest.base !== normalized.compatibilityBase || latest.head !== run.committedState.head || latest.tree !== run.committedState.tree
        || latest.reportDigest !== normalized.reportDigest || latest.findingDigest !== normalized.findingDigest)
      throw new Error("compatibility feedback does not match the latest exact needs_human report");
    const result = await this.nativeReleaseIntent(run, { report_digest: normalized.reportDigest, finding_digest: normalized.findingDigest,
      choice: normalized.choice, actor: normalized.actor, reason: normalized.humanFeedback, all_findings: normalized.allFindings });
    await this.assertCommitted(run);
    if (!result.summary || !["ready", "needs_revision"].includes(result.summary.status) || result.summary.base !== normalized.compatibilityBase || result.summary.findingDigest !== normalized.findingDigest) throw new Error("native compatibility adjudication did not accept the exact human feedback");
    const accepted = result.summary.status === "ready";
    return this.update({ ...run, phase: accepted ? "prove" : "implement", status: accepted ? "running" : "red", evidence: [...run.evidence,
      { kind: "compatibility_feedback", ...normalized, input: normalized, base: normalized.compatibilityBase, policyBase: run.baseHead, head: run.committedState.head, tree: run.committedState.tree,
        recordedAt: new Date().toISOString(), source: "captain_adjudicate_compatibility", releaseIntent: result.summary }] });
  }
  private isFrozenPlan(run: Run, relative: string) { return (run.policy.approvedPlans ?? []).some(plan => plan.path.toLowerCase() === relative.replaceAll("\\", "/").toLowerCase()); }
  async assertFrozenScope(intentId: string): Promise<void> {
    const run = await this.run(intentId);
    await assertInstructionEligible(this.dataRoot, run);
    await this.assertPlans(run);
  }
  private async assertPlans(run: Run) {
    for (const plan of run.policy.approvedPlans ?? []) {
      try {
        const file = await safeArtifact(run.worktreePath, plan.path);
        if (approvedPlanDigest(await readFile(file, "utf8")) !== plan.sha256) throw new Error("content changed");
      } catch (error) { throw new Error(`frozen approved plan changed or is unavailable: ${plan.path}; restore the approved plan and keep progress and human closeout followups separate (${(error as Error).message})`); }
    }
  }
  async recordPlanReview(intentId: string, input: { decision: "accept" | "needs_changes"; humanFeedback: string }): Promise<Run> {
    const run = await this.run(intentId);
    if (!run.policy.hitlChecks?.length) throw new Error("plan review requires declared HITL checks frozen at begin");
    if (!["accept", "needs_changes"].includes(input.decision) || typeof input.humanFeedback !== "string" || !input.humanFeedback.trim() || input.humanFeedback.length > 12000) throw new Error("plan review requires a valid decision and actual human feedback");
    const lastReview = run.evidence.filter(item => item.kind === "plan_review").at(-1);
    if (run.phase === "complete" && run.status === "green" && lastReview?.decision === "accept" && input.decision === "accept" && lastReview.humanFeedback === input.humanFeedback.trim()) return this.finalizeCompletion(intentId);
    if (run.phase !== "hitl") throw new Error("plan review requires green proof and the active HITL phase; resume legacy pending review first");
    await this.assertSessionLease(run);
    if (run.status === "paused") throw new Error("resume the paused HITL before recording its decision");
    await this.assertFrozenScope(intentId);
    if (!this.probe || !run.committedState) throw new Error("HITL requires recorded source proof");
    if (input.decision === "accept") await this.assertCommitted(run);
    else this.assertWorktreeBinding(run, await this.probe(run.worktreePath, run.policy), this.expectedHead(run));
    const review = { kind: "plan_review", decision: input.decision, humanFeedback: input.humanFeedback.trim(), recordedAt: new Date().toISOString(), proofHead: run.committedState.head, checkIds: run.policy.hitlChecks.map(check => check.id) };
    if (input.decision === "needs_changes") return this.update({ ...run, phase: "implement", status: "red", evidence: [...run.evidence, { ...review, nextAction: "Repair the unmet original criteria in this same run and worktree, then repeat their proof and declared HITL. New requirements remain separate human followups." }] });
    const completed = await this.update({ ...run, phase: "complete", status: "green", evidence: [...run.evidence, review] });
    await this.hooks?.afterRunCompleted?.(completed); return this.finalizeCompletion(intentId);
  }
  async recordHitlFeedback(intentId: string, input: HitlFeedbackInput): Promise<Run> {
    const run = await this.run(intentId);
    if (run.status === "paused") throw new Error("resume the paused run before recording HITL feedback");
    await this.assertSessionLease(run); await this.assertFrozenScope(intentId);
    if (!run.policy.hitlChecks?.length || !Array.isArray(input.checkIds) || !input.checkIds.length || new Set(input.checkIds).size !== input.checkIds.length || input.checkIds.some(id => !run.policy.hitlChecks!.some(check => check.id === id))) throw new Error("feedback must reference declared HITL checks frozen at begin");
    if (!["accept", "needs_changes"].includes(input.decision) || typeof input.humanFeedback !== "string" || !input.humanFeedback.trim() || input.humanFeedback.length > 12000 || !Array.isArray(input.evidenceReferences) || input.evidenceReferences.length > 50 || input.evidenceReferences.some(value => typeof value !== "string" || !value.trim() || value.length > 2000) || (input.reviewedRevision !== undefined && !/^[0-9a-f]{40,64}$/i.test(input.reviewedRevision))) throw new Error("HITL feedback requires actual human feedback and valid evidence references");
    if (!this.probe) throw new Error("HITL feedback requires a source-state probe");
    const recordedSource = await this.probe(run.worktreePath, run.policy); this.assertWorktreeBinding(run, recordedSource, this.expectedHead(run));
    const normalized = { decision: input.decision, humanFeedback: input.humanFeedback.trim(), checkIds: [...input.checkIds].sort(), evidenceReferences: input.evidenceReferences.map(value => value.trim()), ...(input.reviewedRevision ? { reviewedRevision: input.reviewedRevision } : {}) };
    const prior = run.evidence.filter(item => item.kind === "hitl_feedback").at(-1) as HitlFeedback | undefined;
    if (prior && JSON.stringify({ decision: prior.decision, humanFeedback: prior.humanFeedback, checkIds: prior.checkIds, evidenceReferences: prior.evidenceReferences, ...(prior.reviewedRevision ? { reviewedRevision: prior.reviewedRevision } : {}) }) === JSON.stringify(normalized)) return run;
    const review: HitlFeedback = { ...normalized, kind: "hitl_feedback", recordedAt: new Date().toISOString(), recordedSource };
    return this.update({ ...run, evidence: [...run.evidence, review] });
  }
  async checkpointProjection(run: Run): Promise<CheckpointStatus> {
    return checkpointStatus(run, (await this.resumeHandoff(run))?.worktreeState);
  }
  async status(intentId: string): Promise<Run> {
    const run = await this.run(intentId); await this.reconcileRunProjections(run);
    let lookupRoot = run.projectRoot;
    if (run.phase === "complete" && run.status === "green") {
      let missing = false;
      try { await lstat(run.projectRoot); } catch (error: any) { if (error.code !== "ENOENT") throw error; missing = true; }
      if (missing) {
        const { readWorktreeRegistration } = await import("./worktree-storage.js"), registration = await readWorktreeRegistration(this.dataRoot, run.commonGitDir, run.worktreePath);
        if (registration) {
          if (!samePath(registration.worktree_path, run.worktreePath) || !samePath(registration.common_git_dir, run.commonGitDir) || !samePath(registration.git_dir, run.gitDir) || registration.branch !== run.branch) throw new Error("terminal worktree registration differs from its signed run");
          lookupRoot = await (await import("./workspace.js")).primaryRepositoryRoot(registration.project_root, run.commonGitDir);
          if (!samePath(lookupRoot, registration.project_root)) throw new Error("terminal worktree registration primary root diverged");
        }
      }
    }
    return { ...run, user_request: await this.userRequests({ projectRoot: lookupRoot, intentId: run.intentId }) };
  }
  async acquireTargetLease(intentId: string, commonGitDir: string, targetBranch: string, targetOid: string) { const leaseId = digest(`${path.resolve(commonGitDir)}\0refs/heads/${targetBranch}`.toLowerCase()), leaseToken = randomUUID(), payload = { intentId, leaseToken, commonGitDir: path.resolve(commonGitDir), targetBranch, targetOid }; try { await acquireAuthorizedLease(this.dataRoot, leaseId, payload); return { leaseId, leaseToken }; } catch (error) { if (!String((error as Error).message).includes("already leased")) throw error; const lease = await readAuthorizedLease<{ intentId: string; leaseToken: string }>(this.dataRoot, leaseId); let prior: Run; try { prior = await this.run(lease.intentId); } catch { throw error; } if (prior.phase !== "complete" || prior.status !== "green") throw error; await this.releaseTargetLease(leaseId, lease.intentId, lease.leaseToken); await acquireAuthorizedLease(this.dataRoot, leaseId, payload); return { leaseId, leaseToken }; } }
  private safePlanPath(run: Run, relative: string) { const normalized = relative.replaceAll("\\", "/"); if (!normalized.endsWith(".md") || normalized.startsWith("/") || normalized.split("/").some(part => !part || part === "." || part === "..")) throw new Error(`unsafe plan path: ${relative}`); const file = path.resolve(run.worktreePath, normalized), inside = path.relative(run.worktreePath, file); if (inside.startsWith("..") || path.isAbsolute(inside)) throw new Error(`plan path escapes owned worktree: ${relative}`); return normalized; }
  private async projectPlanState(run: Run, relative: string, state: { status: "in-progress" | "paused" | "blocked" | "redirected" | "complete"; phase: string; handoff: string; blocker: string; next: string[] }) { if (this.isFrozenPlan(run, relative)) return false; const normalized = this.safePlanPath(run, relative), file = path.resolve(run.worktreePath, normalized), original = await readFile(file, "utf8"), match = /<!-- captain:work-state(\r?\n)[\s\S]*?-->/.exec(original); if (!match) return false; const line = match[1], single = (value: string) => value.replace(/[\r\n]+/g, " ").trim(), block = `<!-- captain:work-state${line}status: ${state.status}${line}phase: ${single(state.phase)}${line}updated: ${new Date().toISOString()}${line}handoff: ${single(state.handoff)}${line}blocker: ${single(state.blocker)}${line}next: ${JSON.stringify(state.next.map(single))}${line}-->`; await writeFile(file, `${original.slice(0, match.index)}${block}${original.slice(match.index! + match[0].length)}`, "utf8"); return true; }
  async releaseTargetLease(leaseId: string, intentId: string, leaseToken: string) { await releaseAuthorizedLease(this.dataRoot, leaseId, intentId, leaseToken); }
  async permitFor(sessionId: string, turnId: string): Promise<ReturnType<LifecycleStore["permit"]> | null> { try { const permit = await this.load<ReturnType<LifecycleStore["permit"]>>("permits", `${sessionId}-${turnId}`), run = await this.run(permit.intentId), active = await this.load<any>("active", sessionId), activationToken = run.activationToken ?? run.operationToken, activated = await this.load<any>(activationToken === run.operationToken ? "begin-activated" : "resume-activated", activationToken); if (run.status === "green" || run.sessionId !== sessionId || run.turnId !== turnId || run.revision !== permit.runRevision || run.operationToken !== permit.operationToken || permit.activationToken !== activationToken || active.operationToken !== activationToken || activated.operationToken !== activationToken) return null; await this.assertSessionLease(run); return permit; } catch { return null; } }
  private permit(run: Run) { return { schemaVersion: 1, sessionId: run.sessionId, turnId: run.turnId, worktreePath: run.worktreePath, phase: run.phase, intentId: run.intentId, runId: run.runId, runRevision: run.revision, operationToken: run.operationToken, activationToken: run.activationToken ?? run.operationToken, sessionLeaseId: run.sessionLeaseId, sessionLeaseToken: run.sessionLeaseToken, frozenPlanPaths: run.policy.approvedPlans?.map(plan => plan.path) ?? [], activated: true }; }
  private phase(run: Run, expected: Run["phase"]) { if (run.phase !== expected) throw new Error(`expected ${expected} phase, found ${run.phase}`); }
  private async run(id: string): Promise<Run> { const safe = safeId(id), prefix = `${safe}-`; let names: string[] = []; try { names = await readdir(path.join(this.dataRoot, "run-revisions")); } catch (error: any) { if (error.code !== "ENOENT") throw error; } const revisions = names.map(name => new RegExp(`^${prefix}([0-9]+)\\.json$`).exec(name)).filter((match): match is RegExpExecArray => Boolean(match)).map(match => Number(match[1])).sort((a, b) => a - b); if (!revisions.length) { const legacy = await this.load<Run>("runs", safe), normalized = { ...legacy, revision: legacy.revision ?? 0 }; if (normalized.schemaVersion !== 1 || normalized.documentationScope) throw new Error("legacy run cannot inject documentation schema without its audited revision chain"); await putAuthorizedOnceExact(this.dataRoot, "run-revisions", `${safe}-0`, normalized); await this.writeRunWatermark(normalized); return normalized; } for (let index = 0; index < revisions.length; index++) if (revisions[index] !== index) throw new Error("signed run revision sequence is not contiguous");
    let latest!: Run, previous: Run | undefined;
    const missing: Run[] = [];
    for await (const { revision, run, watermark } of readRunCheckpoints<Run>(this.dataRoot, safe, revisions.length)) {
      latest = run;
      if (latest.intentId !== id || latest.revision !== revision ||
          (revision === 0 ? latest.previousRevisionSha256 !== undefined : latest.previousRevisionSha256 !== digest(JSON.stringify(previous))))
        throw new Error("signed run revision binding is invalid");
      assertRunRevisionTransition(previous, latest);
      if (watermark === undefined) missing.push(latest);
      else if (JSON.stringify(watermark) !== JSON.stringify(this.runWatermark(latest)))
        throw new Error("signed authorized checkpoint does not match the existing operation");
      previous = latest;
    }
    for (const run of missing) await this.writeRunWatermark(run);
    let watermarkNames: string[] = []; try { watermarkNames = await readdir(path.join(this.dataRoot, "run-watermarks")); } catch (error: any) { if (error.code !== "ENOENT") throw error; } const watermarks = watermarkNames.map(name => new RegExp(`^${prefix}([0-9]+)\\.json$`).exec(name)).filter((match): match is RegExpExecArray => Boolean(match)).map(match => Number(match[1])); if (watermarks.some(revision => revision > latest.revision)) throw new Error("signed run revision tail regressed behind its monotonic watermark"); return latest; }
  private async update(run: Run) { const current = await this.run(run.intentId); if (current.revision !== run.revision || current.runId !== run.runId) throw new Error("Captain run changed concurrently; retry from authoritative status"); const { user_request: _context, storage_compaction: _storage, checkpoint: _checkpoint, ...persistedRun } = run; const next = { ...persistedRun, revision: current.revision + 1, previousRevisionSha256: digest(JSON.stringify(current)) }; const stored = await putAuthorizedOnceExact(this.dataRoot, "run-revisions", `${run.intentId}-${next.revision}`, next); await this.writeRunWatermark(stored); await this.hooks?.afterRunRevision?.(stored); await this.reconcileRunProjections(await this.run(run.intentId)); return stored; }
  private runWatermark(run: Run) { return { schemaVersion: 1, intentId: run.intentId, runId: run.runId, revision: run.revision, runSha256: digest(JSON.stringify(run)), previousRevisionSha256: run.previousRevisionSha256 }; }
  private async writeRunWatermark(run: Run) {
    await putAuthorizedOnceExact(this.dataRoot, "run-watermarks", run.intentId + "-" + run.revision, this.runWatermark(run));
  }
  private async reconcileRunProjections(run: Run) { const latest = await this.run(run.intentId); await this.project("runs", latest.intentId, latest); if (latest.status !== "green" && latest.status !== "paused" && latest.sessionLeaseId && latest.sessionLeaseToken) try { const activated = await this.load<any>("begin-activated", latest.operationToken); if (activated.operationToken === latest.operationToken) { await this.assertSessionLease(latest); await this.project("permits", `${latest.sessionId}-${latest.turnId}`, this.permit(latest)); } } catch (error: any) { if (error.code !== "ENOENT" && !String(error.message).includes("not held")) throw error; } }
  private assertStableRun(previous: Run, current: Run) { assertRunRevisionTransition(previous, current); }
  private async project(bucket: string, id: string, value: unknown) { let failure: unknown; for (let attempt = 0; attempt < 3; attempt++) try { await this.save(bucket, id, value); return; } catch (error) { failure = error; try { if (JSON.stringify(await this.load(bucket, id)) === JSON.stringify(value)) return; } catch {} } throw failure; }
  private async assertBeginOperation(operation: BeginOperation) { await this.assertBeginNotCancelled(operation.intentId); const signed = await this.beginOperationFor(operation.intentId); if (JSON.stringify(signed) !== JSON.stringify(operation)) throw new Error("signed begin operation ownership diverged"); }
  private assertBeginReservation(operation: BeginOperation, intent: Intent, input: { intentId: string; objective: string; projectRoot: string; taskId?: string; leaseToken?: string }) { if (operation.schemaVersion !== 1 || operation.intentId !== input.intentId || operation.intentId !== intent.intentId || operation.sessionId !== intent.sessionId || operation.turnId !== intent.turnId || !samePath(operation.projectRoot, input.projectRoot) || !samePath(operation.projectRoot, intent.projectRoot) || operation.objective !== input.objective || operation.taskId !== input.taskId || (operation.generatedBranch !== undefined && operation.generatedBranch !== intent.generatedBranch) || operation.targetBranch !== intent.targetBranch || operation.targetOid !== intent.targetOid || (input.leaseToken && operation.leaseToken !== input.leaseToken)) throw new Error("retry does not match the signed begin reservation"); }
  private async authorizeCommitOperation(run: Run, operation: CommitOperation): Promise<CommitOperation> { const payload = { intentId: run.intentId, leaseToken: operation.leaseToken, runId: run.runId, requestSha256: operation.requestSha256, operation: "prepared-commit" }; await ensureAuthorizedLease(this.dataRoot, operation.leaseId, payload); if (operation.stage === "authorized") { await this.assertCommitOperation(run, operation); return operation; } if (operation.stage !== "reserved") throw new Error("prepared commit recovery must complete before a new commit operation"); const latest = await this.run(run.intentId); if (!latest.commitOperation || latest.commitOperation.leaseToken !== operation.leaseToken || latest.commitOperation.stage !== "reserved") throw new Error("Captain commit operation changed during lease authorization"); const authorized = { ...operation, stage: "authorized" as const }, updated = await this.update({ ...latest, commitOperation: authorized, evidence: [...latest.evidence, { kind: "commit_operation_authorized", leaseId: operation.leaseId, requestSha256: operation.requestSha256 }] }); return updated.commitOperation!; }
  private async proofSourceRepairFence(run: Run): Promise<ProofSourceRepairFence> {
    const activationToken = run.activationToken ?? run.operationToken;
    const permit = await this.permitFor(run.sessionId, run.turnId);
    if (!permit || permit.intentId !== run.intentId || permit.runRevision !== run.revision || permit.activationToken !== activationToken)
      throw new Error("Captain source repair session activation or ownership is invalid");
    const lease = await this.interruptionLeaseReadOnly(run);
    return { runId: run.runId, runRevision: run.revision, committedStateSha256: digest(JSON.stringify(run.committedState)),
      activationToken, sessionLeaseRevision: lease.revision!, sessionLeaseSha256: digest(JSON.stringify(lease.payload)) };
  }
  private async assertCommitted(run: Run, repairFence?: ProofSourceRepairFence) {
    await this.assertFrozenScope(run.intentId);
    await assertDocumentationScope(run, run.committedState!.head);
    const current = await this.probe!(run.worktreePath, run.policy), expected = run.committedState!;
    this.assertWorktreeBinding(run, current, expected.head);
    if (current.tree !== expected.tree) throw new Error("proof committed tree binding diverged from the signed Captain run");
    if (current.status !== "" || (expected.manifest && current.manifest !== expected.manifest)) {
      if (repairFence) throw new ProofSourceDivergenceError(repairFence);
      throw new Error("proof source state diverged from the clean committed tree or ignored-input manifest");
    }
    return current;
  }
  private async assertCommitOperation(run: Run, operation: CommitOperation) { if (!run.commitOperation || run.commitOperation.leaseId !== operation.leaseId || run.commitOperation.leaseToken !== operation.leaseToken || run.commitOperation.requestSha256 !== operation.requestSha256) throw new Error("Captain commit operation lease ownership diverged from the signed run"); const lease = await readAuthorizedLease<{ intentId: string; leaseToken: string; runId: string; requestSha256: string; operation: string }>(this.dataRoot, operation.leaseId); if (lease.intentId !== run.intentId || lease.leaseToken !== operation.leaseToken || lease.runId !== run.runId || lease.requestSha256 !== operation.requestSha256 || lease.operation !== "prepared-commit") throw new Error("Captain commit operation lease ownership is invalid"); }
  private async captureSessionOwner(run: Run): Promise<void> {
    if (!this.hooks?.sessionOwner || await this.readSessionOwner(run)) return;
    const owner = await this.hooks.sessionOwner(run.sessionId);
    if (owner) await this.bindSessionOwner(run.intentId, run.sessionId, owner);
  }
  private async assertRecoverableSameSessionWithoutLease(run: Run, intent: Intent): Promise<void> {
    if (run.status === "paused" || run.sessionId !== intent.sessionId || !samePath(run.projectRoot, intent.projectRoot)) {
      throw new Error("missing session lease recovery is limited to the same authorized client session and project");
    }
    if (run.sessionLeaseId || run.sessionLeaseToken) throw new Error("partial session lease ownership metadata cannot be recovered");
    const requests = await this.userRequests({ projectRoot: run.projectRoot, intentId: run.intentId, sessionId: intent.sessionId });
    const authorized = requests.status === "expressed" && requests.receipts.some(receipt =>
      receipt.decision === "expressed" && ["direct_instruction", "continuation", "explicit_approval"].includes(String(receipt.basis)) &&
      receipt.sessionId === intent.sessionId && receipt.turnId === intent.turnId && receipt.sourceIntentId === intent.intentId &&
      receipt.intentId === run.intentId && samePath(receipt.projectRoot, run.projectRoot) && samePath(receipt.commonGitDir, run.commonGitDir) &&
      (!run.taskId || receipt.taskId === run.taskId) && (!run.targetBranch || receipt.targetBranch === run.targetBranch));
    if (!authorized) throw new Error("same-session lease recovery requires this turn's expressed task authorization");
    const leaseId = digest(`session-active\0${intent.sessionId}`);
    const lease = await readAuthorizedLeaseSnapshotReadOnly(this.dataRoot, leaseId);
    if (lease?.state === "held") throw new Error("same-session resume cannot replace an active session lease held by another Captain operation");
  }
  private async readSessionOwner(run: Run): Promise<SessionOwnerBinding | undefined> {
    const token = run.activationToken ?? run.operationToken;
    let binding: SessionOwnerBinding;
    try { binding = await readAuthorizedReadOnly(this.dataRoot, "session-owner-bindings", safeId(token)); }
    catch (error: any) { if (error.code === "ENOENT") return undefined; throw error; }
    if (binding.schemaVersion !== 1 || binding.intentId !== run.intentId || binding.runId !== run.runId || binding.sessionId !== run.sessionId ||
        binding.activationToken !== token || binding.sessionLeaseId !== run.sessionLeaseId || binding.sessionLeaseToken !== run.sessionLeaseToken) throw new Error("signed client owner binding diverged from the active session");
    validateSessionOwner(binding.owner); return binding;
  }
  private async interruptionLeaseReadOnly(run: Run) {
    if (!run.sessionLeaseId || !run.sessionLeaseToken) throw new Error("run has no current session ownership");
    const lease = await readAuthorizedLeaseSnapshotReadOnly<any>(this.dataRoot, run.sessionLeaseId);
    const token = run.activationToken ?? run.operationToken;
    if (!lease || lease.legacy || lease.state !== "held" || lease.revision === null || lease.payload.intentId !== run.intentId ||
        lease.payload.runId !== run.runId || lease.payload.sessionId !== run.sessionId || lease.payload.leaseToken !== run.sessionLeaseToken ||
        lease.payload.operationToken !== token || lease.payload.operation !== "session-active") throw new Error("session lease generation or owner binding is invalid");
    return lease;
  }
  private async assertInterruptionSelectors(args: SessionInterruptionArgs): Promise<Run> {
    if (!Number.isSafeInteger(args.expectedRunRevision) || args.expectedRunRevision < 0 || !Number.isSafeInteger(args.expectedSessionLeaseRevision) || args.expectedSessionLeaseRevision < 0 || !/^[0-9a-f]{64}$/i.test(args.resourceGeneration)) throw new Error("session interruption generation selectors are invalid");
    const run = await this.interruptionRunReadOnly(args.intentId);
    if (run.sessionId !== args.sessionId || run.revision !== args.expectedRunRevision || run.status === "paused" || run.status === "green") throw new Error("session interruption run revision or session binding changed");
    const lease = await this.interruptionLeaseReadOnly(run);
    const generation = digest(JSON.stringify({ leaseId: run.sessionLeaseId, revision: lease.revision, state: "held", payload: lease.payload }));
    if (lease.revision !== args.expectedSessionLeaseRevision || generation !== args.resourceGeneration.toLowerCase()) throw new Error("session interruption lease generation changed");
    return run;
  }
  private interruptionSelectorId(args: SessionInterruptionArgs) {
    return digest(JSON.stringify({ intentId: args.intentId, sessionId: args.sessionId, expectedRunRevision: args.expectedRunRevision,
      expectedSessionLeaseRevision: args.expectedSessionLeaseRevision, resourceGeneration: args.resourceGeneration.toLowerCase() }));
  }
  private async completePendingSessionInterruption(run: Run): Promise<void> {
    const interruption = run.evidence.filter(item => item.kind === "session_interruption").at(-1);
    if (!interruption || typeof interruption.selectorHash !== "string" || !/^[0-9a-f]{64}$/.test(interruption.selectorHash)) return;
    try { await readAuthorizedReadOnly(this.dataRoot, "session-interruption-results", interruption.selectorHash); return; }
    catch (error: any) { if (error.code !== "ENOENT") throw error; }
    const checkpoint = await readAuthorizedReadOnly<SessionInterruptionDraft>(this.dataRoot, "session-interruption-drafts", interruption.selectorHash);
    if (checkpoint.handoff.revision !== run.revision) return;
    const args = { ...checkpoint.selectors, summary: checkpoint.handoff.summary, nextSteps: checkpoint.handoff.nextSteps };
    if (this.interruptionSelectorId(args) !== interruption.selectorHash || args.intentId !== run.intentId || args.sessionId !== run.sessionId ||
        args.expectedRunRevision + 1 !== run.revision) throw new Error("pending signed interruption generation binding is invalid");
    if (!await this.interruptionResult(args)) throw new Error("pending signed interruption could not finalize its original handoff and lease");
  }
  private async interruptionResult(args: SessionInterruptionArgs): Promise<PauseHandoff | undefined> {
    try { return await readAuthorizedReadOnly(this.dataRoot, "session-interruption-results", this.interruptionSelectorId(args)); }
    catch (error: any) { if (error.code !== "ENOENT") throw error; }
    // A terminated adapter may have written the pause before its release/result.
    const run = await this.interruptionRunReadOnly(args.intentId);
    if (run.status !== "paused" || run.sessionId !== args.sessionId || run.revision !== args.expectedRunRevision + 1 ||
        !run.evidence.some(item => item.kind === "session_interruption" && item.selectorHash === this.interruptionSelectorId(args))) return undefined;
    let handoff: PauseHandoff;
    try { handoff = await readAuthorizedReadOnly<PauseHandoff>(this.dataRoot, "pause-handoffs", `${run.intentId}-${run.revision}`); }
    catch (error: any) {
      if (error.code !== "ENOENT") throw error;
      const checkpoint = await readAuthorizedReadOnly<SessionInterruptionDraft>(this.dataRoot, "session-interruption-drafts", this.interruptionSelectorId(args));
      if (this.interruptionSelectorId({ ...checkpoint.selectors, summary: args.summary, nextSteps: args.nextSteps }) !== this.interruptionSelectorId(args)) throw new Error("signed interruption checkpoint generation selectors are invalid");
      const draft = checkpoint.handoff;
      if (draft.schemaVersion !== 1 || draft.intentId !== run.intentId || draft.runId !== run.runId || draft.revision !== run.revision ||
          draft.sessionId !== run.sessionId || draft.turnId !== run.turnId || draft.projectRoot !== run.projectRoot || draft.branch !== run.branch ||
          draft.worktreePath !== run.worktreePath || draft.phase !== run.phase || draft.objective !== run.objective || draft.status !== "paused" ||
          draft.resumeDirective !== `[Captain resume: ${run.intentId}]` || !draft.summary || !draft.nextSteps.length) throw new Error("signed session interruption draft binding is invalid");
      if (draft.worktreeState) this.assertWorktreeBinding(run, draft.worktreeState);
      handoff = await putAuthorizedOnceExact(this.dataRoot, "pause-handoffs", `${run.intentId}-${run.revision}`, { ...draft, evidence: run.evidence });
    }
    if (handoff.runId !== run.runId || handoff.sessionId !== run.sessionId || handoff.worktreePath !== run.worktreePath) throw new Error("session interruption handoff binding is invalid");
    await releaseAuthorizedLeaseAtGeneration(this.dataRoot, run.sessionLeaseId!, run.intentId, run.sessionLeaseToken!, args.expectedSessionLeaseRevision, args.resourceGeneration);
    return putAuthorizedOnceExact(this.dataRoot, "session-interruption-results", this.interruptionSelectorId(args), handoff);
  }
  async readRuntimeCompatibleRun(intentId: string): Promise<Run> {
    return this.interruptionRunReadOnly(intentId);
  }

  async readHistoricalRun(intentId: string): Promise<Run> {
    return this.interruptionRunReadOnly(intentId, true);
  }

  private async interruptionRunReadOnly(intentId: string, allowLegacy = false, mode: "execution" | "ownership" = "execution"): Promise<Run> {
    const validate = mode === "ownership" ? assertHistoricalOwnershipRunRevisionTransition : assertRunRevisionTransition;
    const id = safeId(intentId), prefix = `${id}-`;
    const list = (bucket: string) => readdir(path.join(this.dataRoot, bucket)).catch(error => {
      if (allowLegacy && error.code === "ENOENT") return [];
      throw error;
    });
    const names = await list("run-revisions");
    const revisions = names.map(name => name.startsWith(prefix) && /^(\d+)\.json$/.exec(name.slice(prefix.length))).filter(Boolean).map(match => Number((match as RegExpExecArray)[1])).sort((a, b) => a - b);
    if (!revisions.length) {
      if (!allowLegacy) throw new Error("legacy run has no authenticated revision chain for interruption recovery");
      const watermarks = await list("run-watermarks");
      if (watermarks.some(name => name.startsWith(prefix) && /^\d+\.json$/.test(name.slice(prefix.length))))
        throw new Error("signed run revision history is missing behind its watermark");
      const run = await readAuthorizedReadOnly<Run>(this.dataRoot, "runs", id);
      if (run.intentId !== id || run.schemaVersion !== 1 || run.documentationScope || (run.revision ?? 0) !== 0)
        throw new Error("legacy run does not bind an authenticated historical revision");
      return run;
    }
    let previous: Run | undefined;
    for (let index = 0; index < revisions.length; index++) {
      if (revisions[index] !== index) throw new Error("signed run revision sequence is not contiguous");
      const current = await readAuthorizedReadOnly<Run>(this.dataRoot, "run-revisions", `${id}-${index}`);
      if (current.intentId !== intentId || current.revision !== index || current.previousRevisionSha256 !== (previous ? digest(JSON.stringify(previous)) : undefined))
        throw new Error("signed run interruption revision binding is invalid");
      validate(previous, current);
      const watermark = await readAuthorizedReadOnly<any>(this.dataRoot, "run-watermarks", `${id}-${index}`);
      if ((mode === "ownership" &&
            (watermark.schemaVersion !== 1 || watermark.previousRevisionSha256 !== current.previousRevisionSha256)) ||
          watermark.intentId !== intentId || watermark.runId !== current.runId || watermark.revision !== index || watermark.runSha256 !== digest(JSON.stringify(current)))
        throw new Error("signed run interruption revision binding is invalid");
      previous = current;
    }
    const watermarks = await readdir(path.join(this.dataRoot, "run-watermarks"));
    if (watermarks.some(name => name.startsWith(prefix) && /^(\d+)\.json$/.test(name.slice(prefix.length)) && Number(name.slice(prefix.length, -5)) > previous!.revision)) throw new Error("signed run revision tail regressed behind its watermark");
    if (mode === "ownership") assertOwnershipRunTail(previous!);
    return previous!;
  }
  private async assertSessionLease(run: Run) { if (!run.sessionLeaseId || !run.sessionLeaseToken) throw new Error("Captain run has no active session ownership"); const lease = await readAuthorizedLease<any>(this.dataRoot, run.sessionLeaseId), activationToken = run.activationToken ?? run.operationToken; if (lease.intentId !== run.intentId || lease.leaseToken !== run.sessionLeaseToken || lease.operationToken !== activationToken || lease.runId !== run.runId || lease.sessionId !== run.sessionId || lease.operation !== "session-active") throw new Error("Captain session active ownership is invalid"); }
  private async finalizeCompletion(intentId: string): Promise<Run> {
    let run = await this.run(intentId); if (run.phase !== "complete" || run.status !== "green") throw new Error("only a green completed run can finalize ownership release");
    const released: Array<Record<string, unknown>> = [];
    if (run.leaseId && run.leaseToken) { await this.releaseCompletedLease(run.leaseId, run.intentId, run.leaseToken); released.push({ kind: "target_lease_released", leaseId: run.leaseId }); }
    if (run.sessionLeaseId && run.sessionLeaseToken) { await this.releaseCompletedLease(run.sessionLeaseId, run.intentId, run.sessionLeaseToken); released.push({ kind: "session_lease_released", leaseId: run.sessionLeaseId }); }
    if (run.leaseId || run.sessionLeaseId) run = await this.update({ ...run, leaseId: undefined, leaseToken: undefined, sessionLeaseId: undefined, sessionLeaseToken: undefined, evidence: [...run.evidence, ...released] });
    try { const active = await this.load<any>("active", run.sessionId); if (active.operationToken === run.operationToken) await this.project("active", run.sessionId, { intentId: "none", complete: true, operationToken: run.operationToken }); } catch {}
    return this.retainedStorageResult(run, run, "terminal");
  }
  private async releaseCompletedLease(leaseId: string, intentId: string, leaseToken: string) { try { await releaseAuthorizedLease(this.dataRoot, leaseId, intentId, leaseToken); } catch (error) { try { const successor = await readAuthorizedLease<any>(this.dataRoot, leaseId); if (successor.intentId !== intentId || successor.leaseToken !== leaseToken) return; } catch (read: any) { if (read.code === "ENOENT") return; } throw error; } }
  private async resumeHandoff(run: Run): Promise<PauseHandoff | undefined> {
    if (run.status !== "paused") return undefined;
    let handoff: PauseHandoff;
    try { handoff = await this.load<PauseHandoff>("pause-handoffs", `${run.intentId}-${run.revision}`); } catch (error: any) { if (error.code === "ENOENT") return undefined; throw error; }
    if (handoff.intentId !== run.intentId || handoff.runId !== run.runId || handoff.revision !== run.revision || handoff.status !== "paused" || handoff.branch !== run.branch || !samePath(handoff.projectRoot, run.projectRoot) || !samePath(handoff.worktreePath, run.worktreePath)) throw new Error("signed pause handoff binding diverged from the Captain run");
    if (handoff.worktreeState) this.assertWorktreeBinding(run, handoff.worktreeState);
    return handoff;
  }
  private expectedHead(run: Run) { return executionHead(run); }
  private assertWorktreeBinding(run: Run, current: SourceState, expectedHead?: string) { const same = (left?: string, right?: string) => Boolean(left && right && path.resolve(left).toLowerCase() === path.resolve(right).toLowerCase()); if (current.branch !== run.branch || current.branchHead !== current.head || !same(current.commonGitDir, run.commonGitDir) || !same(current.topLevel, run.worktreePath) || !same(current.gitDir, run.gitDir) || (expectedHead && current.head !== expectedHead)) throw new Error("worktree branch binding diverged from the signed Captain run"); }
  private async load<T>(bucket: string, id: string): Promise<T> { return readAuthorized<T>(this.dataRoot, bucket, safeId(id)); }
  private async save(bucket: string, id: string, value: unknown) { await writeAuthorized(this.dataRoot, bucket, safeId(id), value); }
}
const safeId = (id: string) => { if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw new Error("unsafe id"); return id; };
const samePath = (left: string, right: string) => path.resolve(left).toLowerCase() === path.resolve(right).toLowerCase();
const digest = (text: string) => createHash("sha256").update(text).digest("hex");
export const commitRequestSha256 = (request: CommitOperationRequest) => digest(JSON.stringify({ paths: request.paths, subject: request.subject, taskOutcome: request.taskOutcome ?? null, final: request.final, ...(request.breakingDescription !== undefined ? { breakingDescription: request.breakingDescription } : {}) }));
export function preparedRequest(prepared: PreparedCommit): CommitOperationRequest {
  const { paths, subject, taskOutcome, final, breakingDescription } = prepared;
  return { paths, subject, taskOutcome, final, ...(breakingDescription !== undefined ? { breakingDescription } : {}) };
}
async function safeArtifact(root: string, relative: string) { if (path.isAbsolute(relative)) throw new Error("artifact must be relative"); const full = path.resolve(root, relative), prefix = path.resolve(root) + path.sep; if (!full.startsWith(prefix)) throw new Error("artifact escapes worktree"); for (let cursor = full; cursor.startsWith(path.resolve(root)); cursor = path.dirname(cursor)) { const info = await lstat(cursor); if (info.isSymbolicLink()) throw new Error("artifact crosses a reparse point"); if (cursor === path.resolve(root)) break; } return full; }
async function hashPath(target: string): Promise<string> { const info = await lstat(target); if (info.isSymbolicLink()) throw new Error("artifact tree contains a reparse point"); if (info.isFile()) return createHash("sha256").update(await readFile(target)).digest("hex"); const entries = await readdir(target, { withFileTypes: true }); const lines = []; for (const entry of entries.sort((a,b) => a.name.localeCompare(b.name))) { const child = path.join(target, entry.name); lines.push(`${entry.name}:${await hashPath(child)}`); } return digest(lines.join("\n")); }
async function optionalHash(root: string, relative: string) { try { return await hashPath(await safeArtifact(root, relative)); } catch (error: any) { if (error.code === "ENOENT") return null; throw error; } }
async function assertImage(target: string) { const bytes = await readFile(target); let valid = false; if (bytes.length >= 45 && bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) { const ihdr = bytes.toString("ascii",12,16) === "IHDR", width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20), iend = bytes.includes(Buffer.from("IEND")); valid = ihdr && width > 0 && height > 0 && iend; } if (!valid && bytes.length >= 12 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes.at(-2) === 0xff && bytes.at(-1) === 0xd9) { for (let i=2;i+8<bytes.length;) { if (bytes[i++] !== 0xff) continue; const marker=bytes[i++], length=bytes.readUInt16BE(i); if (length<2 || i+length>bytes.length) break; if ([0xc0,0xc1,0xc2].includes(marker) && bytes.readUInt16BE(i+3)>0 && bytes.readUInt16BE(i+5)>0) { valid=true; break; } i+=length; } } if (!valid) throw new Error("visual artifact is not a structurally valid nonempty PNG or JPEG image"); }
