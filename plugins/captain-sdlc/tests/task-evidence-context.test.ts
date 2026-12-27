import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import path from "node:path";
import { test } from "node:test";
import type { SignedDraftPublication } from "../src/draft-publication.js";
import type { Intent, Run } from "../src/lifecycle.js";
import type { TaskEvidenceContextInput } from "../src/task-evidence-context.js";
import type { UserRequestReceipt, UserRequestStatus } from "../src/user-request.js";

const implementation = await import("../src/task-evidence-context.js").catch(error => {
  if (error.code !== "ERR_MODULE_NOT_FOUND" || !String(error.message).includes("task-evidence-context")) throw error;
  return undefined;
});
const repository = { id: 525, fullName: "Example/evidence" };
const projectRoot = path.resolve("private-project-root");
const commonGitDir = path.join(projectRoot, ".git");
const targetRef = "refs/heads/dev";
const branch = "captain/task-context";
const sourceRef = `refs/heads/${branch}`;
const head = "1".repeat(40);
const baseHead = "2".repeat(40);
const targetHead = "3".repeat(40);
const planSha256 = "4".repeat(64);
const laterHead = "5".repeat(40);
const recordedAt = "2026-12-24T18:00:00.000Z";
const taskId = `github-${repository.id}-issue-8-${createHash("sha256").update(targetRef).digest("hex").slice(0, 16)}`;
const objective = "Retain the unpublished fixture at C:/private/internal.fixture";
const rawPrompt = `${objective}\nThis original request stays local.`;
const rawReview = "Private reviewer details";
const rawDraftAuthority = "Private draft authorization";
const sha256 = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

function fixture() {
  assert.ok(implementation?.projectTaskEvidenceContext, "CAP-003 must expose an offline signed task context projection");
  const run: Run = {
    schemaVersion: 2, revision: 4, operationToken: "private-run-operation", runId: "run-candidate", intentId: "intent-candidate",
    sessionId: "session-resumed", turnId: "turn-resumed", taskId, objective, projectRoot, commonGitDir,
    worktreePath: path.join(projectRoot, "worktree"), gitDir: path.join(commonGitDir, "worktrees", "candidate"), branch,
    baseHead, startedAt: recordedAt, profile: "feature", visualRequired: false, phase: "complete", status: "green",
    policy: {
      profile: "feature", visualRequired: false, commands: {},
      repositoryNative: { schemaVersion: 1, repository, visibility: "private", targetRef },
      approvedPlans: [{ path: "plans/task.md", sha256: planSha256 }],
      hitlChecks: ["accessibility", "workflow"].map(id => ({ id, criterionId: id, setup: rawReview, action: rawReview, expected: rawReview, evidence: rawReview })),
    },
    evidence: [
      { kind: "checkpoint_verification", head, tree: "9".repeat(40), exitCode: 0 },
      { kind: "hitl_feedback", decision: "accept", checkIds: ["workflow"], reviewedRevision: laterHead, humanFeedback: rawReview },
    ],
  };
  const intent: Intent = {
    intentId: run.intentId, sessionId: "session-original", turnId: "turn-original", projectRoot, commonGitDir,
    prompt: rawPrompt, taskId, generatedBranch: branch,
    planReference: { label: "Private plan label", sha256: planSha256 },
    externalTaskReference: { provider: "github", key: `${repository.fullName}#8` },
  };
  const receipt: UserRequestReceipt = {
    schemaVersion: 1, id: "d".repeat(64), source: "UserPromptSubmit", sourceIntentId: run.intentId,
    intentId: run.intentId, sessionId: intent.sessionId, turnId: intent.turnId, taskId, projectRoot, commonGitDir,
    originalText: rawPrompt, objectiveOriginalText: rawPrompt, objectiveLines: [objective],
    scopeSha256: sha256({ objectiveLines: [objective], targetBranch: null }), inputSha256: "e".repeat(64),
    decision: "expressed", basis: "direct_instruction", sequence: 0, recordedAt,
  };
  const request: UserRequestStatus = { status: "expressed", receipts: [receipt], originalText: rawPrompt,
    objectiveLines: [objective], scopeSha256: receipt.scopeSha256, guidance: "Private request guidance" };
  const draft: SignedDraftPublication = {
    schemaVersion: 1, scope: { intentId: run.intentId, commonGitDir, repository, sourceRef, targetRef },
    revision: 1, previousDigest: null, pullNumber: 78, publishedHead: head, targetHead,
    state: "ready", authority: rawDraftAuthority, observedAt: recordedAt,
  };
  const input: TaskEvidenceContextInput = { run, intent, request, draft, sourceHead: head, targetHead };
  return { input, run, intent, request, draft, receipt, project: implementation.projectTaskEvidenceContext };
}

test("projects only exact signed task scope, frozen plans and historical issue and PR selectors", () => {
  const { input, intent, request, draft, receipt, project } = fixture();
  const context = project(input);
  assert.equal(context.scopeSha256, request.scopeSha256);
  assert.deepEqual(context.approvedPlans, [{ path: "plans/task.md", sha256: planSha256 }]);
  assert.deepEqual(context.issue, { selector: intent.externalTaskReference, repositoryId: repository.id, number: 8 });
  assert.deepEqual(context.pullRequest, { number: 78, repository, sourceRef, targetRef, sourceHead: head, targetHead,
    stateAtObservation: "ready", observedAt: recordedAt });
  assert.equal(context.provenance.intentSha256, sha256(intent));
  assert.equal(context.provenance.requestReceiptSha256, sha256(receipt));
  assert.equal(context.provenance.draftSha256, sha256(draft));
  assert.equal(context.scopeSummary, undefined);
  assert.equal(Object.hasOwn(context, "integration"), false);
  const serialized = JSON.stringify(context);
  for (const hidden of [objective, rawPrompt, rawReview, intent.planReference!.label, rawDraftAuthority, "private-run-operation", projectRoot]) {
    assert.ok(!serialized.includes(hidden));
  }
  assert.deepEqual(context.acceptance, { sourceHead: head, acceptedCheckIds: [], needsChangesCheckIds: [], unreviewedCheckIds: ["accessibility", "workflow"] });
});

test("a signed human review pins only the reviewed revision and remains independent of draft state or proof success", () => {
  const { input, run, draft, project } = fixture();
  const reviewedRun = { ...run, status: "red" as const, evidence: [...run.evidence, {
    kind: "hitl_feedback", reviewedRevision: head, checkIds: ["workflow"], decision: "accept", humanFeedback: rawReview,
  }] };
  const context = project({ ...input, run: reviewedRun, draft: { ...draft, state: "draft" } });
  assert.deepEqual(context.acceptance, { sourceHead: head, acceptedCheckIds: ["workflow"], needsChangesCheckIds: [], unreviewedCheckIds: ["accessibility"] });
  assert.equal(context.pullRequest?.stateAtObservation, "draft");
  assert.equal(Object.hasOwn(context, "integration"), false);
});

test("the first signed draft revision can accompany the exact tested checkpoint", () => {
  const { input, draft, project } = fixture();
  const context = project({ ...input, draft: { ...draft, revision: 0, previousDigest: null, state: "draft" } });
  assert.equal(context.pullRequest?.number, draft.pullNumber);
  assert.equal(context.provenance.draftRevision, 0);
});

test("rejects foreign or stale supplied status and publication pins without consulting a provider", () => {
  const { input, draft, request, receipt, run, project } = fixture();
  for (const mismatch of [
    { ...draft, scope: { ...draft.scope, repository: { ...repository, id: repository.id + 1 } } },
    { ...draft, scope: { ...draft.scope, targetRef: "refs/heads/main" } },
    { ...draft, scope: { ...draft.scope, sourceRef: "refs/heads/captain/unrelated" } },
    { ...draft, publishedHead: laterHead },
    { ...draft, targetHead: laterHead },
  ]) assert.throws(() => project({ ...input, draft: mismatch }), { code: "draft-binding-mismatch" });
  assert.throws(() => project({ ...input, sourceHead: laterHead, draft: undefined }), { code: "source-binding-mismatch" });
  assert.throws(() => project({ ...input, request: { ...request, receipts: [{ ...receipt, taskId: "foreign-task" }] } }), { code: "request-binding-mismatch" });
  assert.throws(() => project({ ...input, request: { ...request, scopeSha256: "8".repeat(64) } }), { code: "request-binding-mismatch" });
  assert.throws(() => project({ ...input, run: { ...run, policy: { ...run.policy,
    approvedPlans: [{ path: "C:/private/plan.md", sha256: planSha256 }] } } }), { code: "plan-binding-mismatch" });
});

test("adopted branch and request target remain the implementation source while the repository policy pins integration", () => {
  const { input, intent, run, request, receipt, project } = fixture();
  const adoptedRun = { ...run, targetBranch: branch };
  const adoptedIntent = { ...intent, targetBranch: branch, targetOid: baseHead, generatedBranch: "captain/unselected-generated-branch" };
  const scopeSha256 = sha256({ objectiveLines: receipt.objectiveLines, targetBranch: branch });
  const adoptedRequest = { ...request, scopeSha256, receipts: [{ ...receipt, targetBranch: branch, scopeSha256 }] };
  const projected = project({ ...input, run: adoptedRun, intent: adoptedIntent, request: adoptedRequest });
  assert.equal(projected.scopeSha256, scopeSha256);
  assert.equal(projected.requestTargetRef, sourceRef);
  assert.equal(projected.pullRequest?.sourceRef, sourceRef);
  assert.equal(projected.pullRequest?.targetRef, targetRef);

  const foreignSha256 = sha256({ objectiveLines: receipt.objectiveLines, targetBranch: "dev" });
  assert.throws(() => project({ ...input, run: adoptedRun, intent: adoptedIntent,
    request: { ...request, scopeSha256: foreignSha256, receipts: [{ ...receipt, targetBranch: "dev", scopeSha256: foreignSha256 }] } }),
  { code: "request-binding-mismatch" });
});

test("retains exact historical PR pins for an allowed generated branch collision suffix", () => {
  const { input, run, draft, project } = fixture();
  assert.equal(project({ ...input, run: { ...run, branch: `${branch}-2` },
    draft: { ...draft, scope: { ...draft.scope, sourceRef: `${sourceRef}-2` } } }).pullRequest?.sourceRef, `${sourceRef}-2`);
  assert.throws(() => project({ ...input, run: { ...run, branch: `${branch}-1` }, draft: undefined }), { code: "source-binding-mismatch" });
});

test("summary is explicit, byte-bounded, and compatible with the destination visibility and original request", () => {
  const { input, run, project } = fixture();
  const selection = { text: "Verify task continuity after an interrupted session.", visibility: "private" as const };
  assert.equal(project({ ...input, scopeSummary: selection }).scopeSummary, selection.text);
  for (const text of [rawPrompt, objective, "Copied: This original request stays local.", "é".repeat(121), "C:\\secret\\details", "two\nlines"]) {
    assert.throws(() => project({ ...input, scopeSummary: { ...selection, text } }), { code: "scope-summary-denied" });
  }
  const publicRun = { ...run, policy: { ...run.policy, repositoryNative: { ...run.policy.repositoryNative!, visibility: "public" as const } } };
  assert.throws(() => project({ ...input, run: publicRun, scopeSummary: selection }), { code: "scope-summary-denied" });
  assert.equal(project({ ...input, run: publicRun, scopeSummary: { ...selection, visibility: "public-safe" } }).scopeSummary, selection.text);
});

test("legacy missing scope is identified as signed intent and an already-signed issue association supplies its exact selector", () => {
  const { input, intent, run, project } = fixture();
  const legacy = { ...input, intent: { ...intent, externalTaskReference: undefined }, request: undefined, draft: undefined };
  assert.equal(project(legacy).issue, undefined);
  assert.equal(project(legacy).provenance.scopeSource, "signed-intent");
  assert.equal(project(legacy).pullRequest, undefined);
  const association = { scope: { repositoryId: repository.id, taskId: run.taskId!, targetRef },
    issue: { repositoryId: repository.id, number: 8, nodeId: "I_fixture8" } };
  assert.deepEqual(project({ ...legacy, issueAssociation: association }).issue,
    { selector: intent.externalTaskReference, repositoryId: repository.id, number: 8, nodeId: "I_fixture8" });
  assert.throws(() => project({ ...input, issueAssociation: { ...association, issue: { ...association.issue, number: 9 } } }),
    { code: "issue-binding-mismatch" });
});
