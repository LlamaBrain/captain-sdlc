import { createHash } from "node:crypto";
import path from "node:path";
import type { SignedDraftPublication } from "./draft-publication.js";
import { isNamedIntentBranch } from "./intent-display.js";
import type { Intent, Run } from "./lifecycle.js";
import { configuredTaskIssueNumber, type RepositoryNativePolicy } from "./repository-native-policy.js";
import { reconcileTaskAssociation, type SignedTaskAssociation } from "./task-association.js";
import { validArtifactPath } from "./task-evidence.js";
import type { UserRequestStatus } from "./user-request.js";

export type TaskEvidenceContextInput = {
  run: Run;
  intent: Intent;
  request?: UserRequestStatus;
  draft?: SignedDraftPublication;
  issueAssociation?: SignedTaskAssociation;
  sourceHead: string;
  targetHead: string;
  /** Explicit downstream selection. Never populate from original request or review text. */
  scopeSummary?: { text: string; visibility: "public-safe" | "private" };
};

const oidPattern = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const sha256Pattern = /^[0-9a-f]{64}$/;
const idPattern = /^[A-Za-z0-9._#-]{1,256}$/;
const refPattern = /^refs\/heads\/[A-Za-z0-9_-][A-Za-z0-9._-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9._-]*)*$/;
const repositoryPattern = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/;

function requireMatch(condition: unknown, code: string): asserts condition {
  if (!condition) throw Object.assign(new Error(`Task evidence context ${code}`), { code });
}

function sha256(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function exact(pattern: RegExp, value: unknown): value is string {
  return typeof value === "string" && value === value.trim() && pattern.test(value);
}

function objectId(value: unknown): value is string {
  return exact(oidPattern, value) && /[1-9a-f]/.test(value);
}

function samePath(left: string, right: string): boolean {
  if (!path.isAbsolute(left) || !path.isAbsolute(right)) return false;
  const names = [path.resolve(left), path.resolve(right)];
  return process.platform === "win32" ? names[0].toLowerCase() === names[1].toLowerCase() : names[0] === names[1];
}

function headRef(value: string): string {
  return value.startsWith("refs/heads/") ? value : `refs/heads/${value}`;
}

function validHeadRef(value: string): boolean {
  return exact(refPattern, value) && !value.includes("..") && value.split("/").every(part => !part.endsWith(".lock") && !part.endsWith("."));
}

function plansFor({ run, intent }: TaskEvidenceContextInput) {
  const paths = new Set<string>();
  const plans = (run.policy.approvedPlans ?? []).map(plan => {
    const alias = plan.path.toLowerCase();
    requireMatch(validArtifactPath(plan.path) && exact(sha256Pattern, plan.sha256) && !paths.has(alias), "plan-binding-mismatch");
    paths.add(alias);
    return { path: plan.path, sha256: plan.sha256 };
  });
  if (intent.planReference) requireMatch(plans.some(plan => plan.sha256 === intent.planReference?.sha256), "plan-binding-mismatch");
  return plans.sort((left, right) => left.path < right.path ? -1 : left.path > right.path ? 1 : 0);
}

function requestScope({ request, run, intent }: TaskEvidenceContextInput, implementationTarget: string | undefined) {
  if (request) {
    requireMatch(["expressed", "unclear", "revoked", "stale", "missing"].includes(request.status) &&
      request.receipts.every(receipt => receipt.schemaVersion === 1 && receipt.intentId === run.intentId &&
        (receipt.taskId === undefined || receipt.taskId === run.taskId) &&
        samePath(receipt.commonGitDir, run.commonGitDir)), "request-binding-mismatch");
    const defining = request.receipts.find(receipt => receipt.objectiveLines.length > 0);
    if (defining) {
      const scopeSha256 = sha256({ objectiveLines: defining.objectiveLines, targetBranch: defining.targetBranch ?? null });
      const requestTargetRef = defining.targetBranch === undefined ? undefined : headRef(defining.targetBranch);
      requireMatch((requestTargetRef === undefined || requestTargetRef === implementationTarget) &&
        request.status !== "missing" && defining.scopeSha256 === scopeSha256 && request.scopeSha256 === scopeSha256 &&
        JSON.stringify(defining.objectiveLines) === JSON.stringify(request.objectiveLines), "request-binding-mismatch");
      return { scopeSha256, requestTargetRef, scopeSource: "signed-user-request" as const, requestStatus: request.status,
        requestReceiptSha256: sha256(defining) };
    }
    requireMatch(request.scopeSha256 === undefined, "request-binding-mismatch");
  }
  return {
    scopeSha256: sha256({ intentId: intent.intentId, taskId: run.taskId, implementationTarget: implementationTarget ?? null, prompt: intent.prompt,
      planSha256: intent.planReference?.sha256 ?? null }),
    requestTargetRef: implementationTarget,
    scopeSource: "signed-intent" as const,
    ...(request ? { requestStatus: request.status } : {}),
  };
}

function selectedSummary(input: TaskEvidenceContextInput, policy: RepositoryNativePolicy): string | undefined {
  const selection = input.scopeSummary;
  if (!selection) return undefined;
  const { text, visibility } = selection;
  requireMatch((visibility === "public-safe" || (visibility === "private" && policy.visibility === "private")) &&
    typeof text === "string" && text.length > 0 && text.trim() === text && Buffer.byteLength(text, "utf8") <= 240 &&
    Buffer.from(text, "utf8").toString("utf8") === text && !/[<>\u0000-\u001f\u007f]/.test(text) &&
    !/(?:[a-z]:[\\/]|\\\\|(?:^|\s)\/(?:Users|home|private|etc|tmp|var)\/)/i.test(text), "scope-summary-denied");
  const compact = (value: string) => value.trim().replace(/\s+/g, " ").toLowerCase();
  const summary = compact(text);
  const sources = [input.intent.prompt, input.run.objective, input.request?.originalText,
    ...(input.request?.receipts.flatMap(receipt => [receipt.originalText, receipt.objectiveOriginalText]) ?? [])];
  requireMatch(!sources.some(source => typeof source === "string" && (compact(source).includes(summary) ||
    source.split(/\r?\n/).map(compact).some(line => line.length >= 12 && summary.includes(line)))), "scope-summary-denied");
  return text;
}

function associatedIssue({ intent, run, issueAssociation }: TaskEvidenceContextInput, policy: RepositoryNativePolicy) {
  const selector = intent.externalTaskReference?.provider === "github" ? intent.externalTaskReference : undefined;
  const selectedNumber = selector && configuredTaskIssueNumber(policy, selector);
  requireMatch(!selector || selectedNumber !== undefined, "issue-binding-mismatch");
  if (!issueAssociation && selectedNumber === undefined) return undefined;
  const association = issueAssociation && reconcileTaskAssociation({ mode: "repository-native",
    scope: { repositoryId: policy.repository.id, taskId: run.taskId!, targetRef: policy.targetRef }, signedAssociations: [issueAssociation] });
  if (association) {
    requireMatch(association.status === "associated" && Number.isSafeInteger(association.issue.number) && association.issue.number > 0 &&
      exact(/^[A-Za-z0-9+/_=-]{1,256}$/, association.issue.nodeId) &&
      (selectedNumber === undefined || selectedNumber === association.issue.number), "issue-binding-mismatch");
  }
  const number = association?.issue.number ?? selectedNumber!;
  return { selector: { provider: "github" as const, key: `${policy.repository.fullName}#${number}` }, repositoryId: policy.repository.id,
    number, ...(association ? { nodeId: association.issue.nodeId } : {}) };
}

function observedPull({ run, draft, sourceHead, targetHead }: TaskEvidenceContextInput, policy: RepositoryNativePolicy, sourceRef: string) {
  if (!draft) return undefined;
  const { scope, pullNumber, observedAt } = draft;
  requireMatch(draft.schemaVersion === 1 && Number.isSafeInteger(draft.revision) && draft.revision >= 0 &&
    scope.intentId === run.intentId && samePath(scope.commonGitDir, run.commonGitDir) &&
    scope.repository.id === policy.repository.id && scope.repository.fullName === policy.repository.fullName &&
    scope.sourceRef === sourceRef && scope.targetRef === policy.targetRef && draft.publishedHead === sourceHead &&
    draft.targetHead === targetHead && Number.isSafeInteger(pullNumber) && pullNumber > 0 &&
    (draft.state === "draft" || draft.state === "ready") && typeof observedAt === "string" &&
    Number.isFinite(Date.parse(observedAt)) && new Date(observedAt).toISOString() === observedAt, "draft-binding-mismatch");
  return { number: pullNumber, repository: { id: scope.repository.id, fullName: scope.repository.fullName },
    sourceRef, targetRef: scope.targetRef, sourceHead, targetHead, stateAtObservation: draft.state, observedAt };
}

function humanAcceptance(run: Run, sourceHead: string) {
  const declared = [...new Set((run.policy.hitlChecks ?? []).map(check => check.id).filter(id => exact(idPattern, id)))];
  const decisions = new Map<string, "accept" | "needs_changes">();
  for (const evidence of run.evidence) {
    const { kind, reviewedRevision, decision, checkIds } = evidence;
    if (kind !== "hitl_feedback" || typeof reviewedRevision !== "string" || reviewedRevision.toLowerCase() !== sourceHead ||
        (decision !== "accept" && decision !== "needs_changes") || !Array.isArray(checkIds)) continue;
    for (const id of checkIds) if (typeof id === "string") decisions.set(id, decision);
  }
  return { sourceHead,
    acceptedCheckIds: declared.filter(id => decisions.get(id) === "accept"),
    needsChangesCheckIds: declared.filter(id => decisions.get(id) === "needs_changes"),
    unreviewedCheckIds: declared.filter(id => !decisions.has(id)) };
}

/** Project already signature-verified local inputs without consulting a live provider. */
export function projectTaskEvidenceContext(input: TaskEvidenceContextInput) {
  const { run, intent, draft, issueAssociation, sourceHead, targetHead } = input;
  const policy = run.policy.repositoryNative;
  requireMatch(policy?.schemaVersion === 1 && Number.isSafeInteger(policy.repository.id) && policy.repository.id > 0 &&
    exact(repositoryPattern, policy.repository.fullName) && !/\/\.{1,2}$/.test(policy.repository.fullName) &&
    (policy.visibility === "public" || policy.visibility === "private") && validHeadRef(policy.targetRef) &&
    exact(idPattern, run.taskId) && exact(idPattern, run.intentId) && exact(idPattern, run.runId) && Number.isSafeInteger(run.revision) &&
    intent.intentId === run.intentId && (intent.taskId === undefined || intent.taskId === run.taskId) &&
    samePath(intent.projectRoot, run.projectRoot) && (intent.commonGitDir === undefined || samePath(intent.commonGitDir, run.commonGitDir)) &&
    (intent.targetOid === undefined || intent.targetOid === run.baseHead), "intent-binding-mismatch");
  const sourceRef = headRef(run.branch);
  const adoptedBranch = intent.targetBranch ?? run.targetBranch;
  const implementationTarget = adoptedBranch === undefined ? undefined : headRef(adoptedBranch);
  requireMatch(validHeadRef(sourceRef) && sourceRef !== policy.targetRef &&
    (run.targetBranch === undefined || headRef(run.targetBranch) === sourceRef) &&
    (intent.targetBranch === undefined || headRef(intent.targetBranch) === sourceRef) &&
    (implementationTarget !== undefined || intent.generatedBranch === undefined || isNamedIntentBranch(sourceRef, headRef(intent.generatedBranch))) &&
    objectId(run.baseHead) &&
    objectId(targetHead) && objectId(sourceHead) && run.evidence.some(evidence => evidence.head === sourceHead &&
      objectId(evidence.tree) && Number.isSafeInteger(evidence.exitCode) &&
      (evidence.kind === undefined || evidence.kind === "checkpoint_verification")), "source-binding-mismatch");

  const approvedPlans = plansFor(input);
  const { scopeSha256, requestTargetRef, ...provenance } = requestScope(input, implementationTarget);
  const issue = associatedIssue(input, policy);
  const pullRequest = observedPull(input, policy, sourceRef);
  const scopeSummary = selectedSummary(input, policy);
  return {
    schemaVersion: 1 as const,
    scopeSha256,
    ...(requestTargetRef ? { requestTargetRef } : {}),
    approvedPlans,
    ...(scopeSummary === undefined ? {} : { scopeSummary }),
    ...(issue ? { issue } : {}),
    ...(pullRequest ? { pullRequest } : {}),
    acceptance: humanAcceptance(run, sourceHead),
    provenance: { ...provenance, runRevision: run.revision, intentSha256: sha256(intent),
      ...(draft ? { draftSha256: sha256(draft), draftRevision: draft.revision } : {}),
      ...(issueAssociation ? { issueAssociationSha256: sha256(issueAssociation) } : {}),
      ...(scopeSummary ? { summarySha256: sha256(scopeSummary) } : {}) },
  };
}
