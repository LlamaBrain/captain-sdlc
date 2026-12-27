import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { acquireAuthorizedLease, putAuthorizedOnceExact, readAuthorizedLeaseSnapshotReadOnly, releaseAuthorizedLease } from "../src/authority.js";
import { git, digest, tree, failedBeginFixture, failedRecovery } from "./fixtures/branch-lease-recovery.js";

test("operator diagnosis verifies a different-session terminal pre-workspace Begin without claiming stop", async t => {
  const f = await failedBeginFixture(t), before = await tree(f.container), diagnosis = await (f.store as any).diagnoseFailedBegin(f.args);
  assert.equal(diagnosis.eligible, true); assert.equal(diagnosis.verified_pre_workspace, true); assert.equal(diagnosis.original_session_match, "other");
  assert.equal(diagnosis.recovery.next_tool, "captain_repossess_failed_begin"); assert.deepEqual(await tree(f.container), before);
  assert.doesNotMatch(JSON.stringify(diagnosis), /original-private-session|original-private-turn|leaseToken|confirm_owner_stopped/);
  assert.equal((await f.store.diagnose(f.args)).eligible, false, "strict orphan eligibility remains unchanged");
});

test("explicit operator revocation publishes older-runtime Begin retirement and preserves both existing checkouts", async t => {
  const f = await failedBeginFixture(t), source = path.join(f.container, "retained-source"); await git(f.target, "worktree", "add", "-b", "retained-task", source);
  await writeFile(path.join(f.target, "product.txt"), "target staged\n"); await git(f.target, "add", "product.txt"); await writeFile(path.join(f.target, "product.txt"), "target loose\n");
  await writeFile(path.join(source, "product.txt"), "source loose\n"); await writeFile(path.join(source, "source-note.md"), "keep this\n");
  const beforeTarget = await tree(f.target), beforeSource = await tree(source), args = await failedRecovery(f);
  const receipt = await (f.store as any).repossessFailedBegin(args); assert.equal(receipt.state, "revoked"); assert.equal(receipt.old_intent_id, f.intent);
  assert.deepEqual(await tree(f.target), beforeTarget); assert.deepEqual(await tree(source), beforeSource);
  assert.ok(await f.lifecycle.beginCancellationFor(f.intent)); await assert.rejects(f.lifecycle.reserveBegin({ intentId: f.intent, projectRoot: f.target, objective: "Original bounded task" }), /cancelled|revoked/);
  assert.equal((await readAuthorizedLeaseSnapshotReadOnly(f.data, f.leaseId))?.state, "released");
  const after = await tree(f.data); assert.deepEqual(await (f.store as any).repossessFailedBegin(args), receipt); assert.deepEqual(await tree(f.data), after);
  assert.doesNotMatch(JSON.stringify(receipt), /original-private-session|original-private-turn|leaseToken|confirm_owner_stopped/);
});

for (const progressed of ["workspace", "active-attempt"] as const) test(`operator cannot revoke a ${progressed} original Begin`, async t => {
  const f = await failedBeginFixture(t), args = await failedRecovery(f);
  if (progressed === "workspace") await mkdir(path.join(f.target, ".captain-sdlc", "worktrees", f.intent), { recursive: true });
  else await acquireAuthorizedLease(f.data, `begin-attempt-${createHash("sha256").update(f.intent).digest("hex")}`, { intentId: f.intent, leaseToken: "active-private-attempt", operation: "begin-attempt" });
  const before = await tree(f.container); assert.equal((await (f.store as any).diagnoseFailedBegin(f.args)).eligible, false);
  await assert.rejects((f.store as any).repossessFailedBegin(args), /refused|progress|active|ambiguous/); assert.deepEqual(await tree(f.container), before);
});

for (const stage of ["afterTombstone", "afterRelease"] as const) test(`operator revocation resumes ${stage} with its original authority and selectors`, async t => {
  const f = await failedBeginFixture(t), args = await failedRecovery(f), before = await tree(f.target);
  await assert.rejects((new f.BranchLeaseRecoveryStore(f.data, { [stage]: async () => { throw new Error("operator interruption"); } }) as any).repossessFailedBegin(args), /operator interruption/);
  const diagnosis = await (f.store as any).diagnoseFailedBegin(f.args); assert.equal(diagnosis.eligible, true); assert.deepEqual(diagnosis.recovery.args, args);
  assert.equal((await (f.store as any).repossessFailedBegin(args)).state, "revoked"); assert.deepEqual(await tree(f.target), before);
});

test("operator revocation protects another held mutation lease on the actual target", async t => {
  const f = await failedBeginFixture(t), args = await failedRecovery(f);
  await acquireAuthorizedLease(f.data, "foreign-target-fence", { intentId: "intent-other-owner", leaseToken: "foreign-private-token", operation: "worktree-mutation", worktreePath: f.target });
  const before = await tree(f.container); assert.equal((await (f.store as any).diagnoseFailedBegin(f.args)).eligible, false);
  await assert.rejects((f.store as any).repossessFailedBegin(args), /refused|progress/); assert.deepEqual(await tree(f.container), before);
});

test("operator revokes a terminal unstarted reservation after legitimate target advance with original graph intact", async t => {
  const f = await failedBeginFixture(t), original = await f.lifecycle.readBeginCancellationEvidence(f.intent);
  await writeFile(path.join(f.target, "product.txt"), "legitimate committed advance\n"); await git(f.target, "commit", "-am", "advance target");
  const currentHead = await git(f.target, "rev-parse", "HEAD"); assert.notEqual(currentHead, original.operation.targetOid);
  const before = await tree(f.target), diagnosis = await (f.store as any).diagnoseFailedBegin(f.args);
  assert.equal(diagnosis.eligible, true); assert.equal(diagnosis.original_state.target_ref_matches, false);
  assert.equal(diagnosis.recovery.args.expected_head, currentHead);
  const receipt = await (f.store as any).repossessFailedBegin(await failedRecovery(f)); assert.equal(receipt.state, "revoked");
  assert.deepEqual(await tree(f.target), before); assert.equal(await git(f.target, "rev-parse", "HEAD"), currentHead);
  const after = await f.lifecycle.readBeginCancellationEvidence(f.intent);
  assert.deepEqual([after.intent, after.operation, after.repository, after.lease, after.consumed], [original.intent, original.operation, original.repository, original.lease, original.consumed]);
});

test("advanced-target operator selection refuses a further target move before revocation", async t => {
  const f = await failedBeginFixture(t);
  await writeFile(path.join(f.target, "product.txt"), "first committed advance\n"); await git(f.target, "commit", "-am", "first target advance");
  const args = await failedRecovery(f);
  await writeFile(path.join(f.target, "product.txt"), "second committed advance\n"); await git(f.target, "commit", "-am", "second target advance");
  const before = await tree(f.data); await assert.rejects((f.store as any).repossessFailedBegin(args), /binding|generation/); assert.deepEqual(await tree(f.data), before);
});

for (const footprint of ["ref", "primary-path", "registered-path"] as const) test(`operator preserves a ${footprint} old workspace footprint at the corrected primary root`, async t => {
  const f = await failedBeginFixture(t, true), args = await failedRecovery(f);
  if (footprint === "ref") await git(f.target, "branch", `captain/${f.intent}`);
  else if (footprint === "primary-path") await mkdir(path.join(f.target, ".captain-sdlc", "worktrees", f.intent), { recursive: true });
  else await git(f.target, "worktree", "add", "-b", "retained-partial-old-task", path.join(f.container, f.intent));
  const before = await tree(f.container), diagnosis = await (f.store as any).diagnoseFailedBegin(f.args); assert.equal(diagnosis.eligible, false);
  await assert.rejects((f.store as any).repossessFailedBegin(args), /refused|progress|workspace/); assert.deepEqual(await tree(f.container), before);
  assert.doesNotMatch(JSON.stringify(diagnosis), /original-private-issued-root|original-private-session|leaseToken/);
});

test("session-activity diagnostics identify an unrelated completed resumed source task without leaking selectors", async t => {
  const f = await failedBeginFixture(t), source = path.join(f.container, "unrelated-source"); await git(f.target, "worktree", "add", "-b", "source-other", source);
  const other = "intent-completed-unrelated", session = "original-private-session", activation = "complete-activation-fixture", baseOperation = "base-operation-fixture", runId = "completed-run";
  await putAuthorizedOnceExact(f.data, "begin-operations", other, { schemaVersion: 1, intentId: other, sessionId: session, operationToken: baseOperation, runId });
  await putAuthorizedOnceExact(f.data, "runs", other, { schemaVersion: 1, intentId: other, sessionId: session, operationToken: baseOperation, activationToken: activation, runId, phase: "complete", status: "green", worktreePath: source, branch: "source-other", targetBranch: "main", commonGitDir: f.commonGitDir });
  await putAuthorizedOnceExact(f.data, "active", session, { intentId: "none", complete: true, operationToken: activation });
  const sessionId = createHash("sha256").update(`session-active\0${session}`).digest("hex"), payload = { intentId: other, leaseToken: activation, operation: "session-active", operationToken: activation, sessionId: session, runId };
  await acquireAuthorizedLease(f.data, sessionId, payload); await releaseAuthorizedLease(f.data, sessionId, other, activation);
  const before = await tree(f.container), diagnosis = await (f.store as any).diagnoseFailedBegin(f.args), activity = diagnosis.original_state.session_activity;
  assert.equal(activity.active_projection_claims_original, false); assert.equal(activity.session_lease_state, "released"); assert.equal(activity.correlated_run_verified, true); assert.equal(activity.correlated_run_phase, "complete"); assert.equal(activity.correlated_run_status, "green"); assert.equal(activity.correlated_run_owns_actual_target, false);
  assert.equal(diagnosis.original_state.later_state.active, true); assert.deepEqual(await tree(f.container), before);
  assert.doesNotMatch(JSON.stringify(diagnosis), /complete-activation-fixture|base-operation-fixture|intent-completed-unrelated|completed-run|original-private-session/);
});

test("session-activity diagnostics keep matching original active ownership refused", async t => {
  const f = await failedBeginFixture(t), evidence = await f.lifecycle.readBeginCancellationEvidence(f.intent), session = "original-private-session", operation = evidence.operation.operationToken;
  const id = createHash("sha256").update(`session-active\0${session}`).digest("hex");
  await putAuthorizedOnceExact(f.data, "active", session, { schemaVersion: 1, intentId: f.intent, operationToken: operation, runId: evidence.operation.runId, sessionId: session, leaseId: id, leaseToken: operation });
  await acquireAuthorizedLease(f.data, id, { intentId: f.intent, leaseToken: operation, operationToken: operation, runId: evidence.operation.runId, sessionId: session, operation: "session-active" });
  const before = await tree(f.container), diagnosis = await (f.store as any).diagnoseFailedBegin(f.args), activity = diagnosis.original_state.session_activity;
  assert.equal(diagnosis.eligible, false); assert.equal(activity.active_projection_claims_original, true); assert.equal(activity.session_lease_claims_original, true); assert.equal(activity.session_lease_state, "held"); assert.deepEqual(await tree(f.container), before);
});

async function unrelatedPausedFixture(t: TestContext, variant = "paused") {
  const f = await failedBeginFixture(t), source = path.join(f.container, "paused-unrelated-source");
  await git(f.target, "worktree", "add", "-b", "paused-other", source);
  const other = "intent-paused-unrelated", session = "original-private-session", operation = "paused-private-operation", runId = "paused-private-run";
  const original = await f.lifecycle.readBeginCancellationEvidence(f.intent);
  const activation = variant === "original-operation" ? original.operation.operationToken : operation;
  const correlatedRunId = variant === "original-run" ? original.operation.runId : runId;
  const sessionId = createHash("sha256").update(`session-active\0${session}`).digest("hex");
  await putAuthorizedOnceExact(f.data, "begin-operations", other, { schemaVersion: 1, intentId: other, sessionId: session, operationToken: activation, runId: correlatedRunId });
  await putAuthorizedOnceExact(f.data, "runs", other, { schemaVersion: 1, intentId: other, sessionId: session, operationToken: activation, runId: correlatedRunId, phase: "tdd_red", status: variant === "running" ? "running" : "paused", worktreePath: variant === "target-owner" ? f.target : source, branch: variant === "target-owner" ? "main" : "paused-other", targetBranch: "main", commonGitDir: f.commonGitDir });
  await putAuthorizedOnceExact(f.data, "pause-handoffs", other, { intentId: other, sessionId: session, runId: correlatedRunId, worktreePath: source, nextAction: "Keep the unrelated task paused" });
  const projection = { schemaVersion: 1, intentId: other, operationToken: activation, runId: variant === "uncorrelated" ? "unmatched-private-run" : correlatedRunId, sessionId: session, leaseId: sessionId, leaseToken: activation };
  await putAuthorizedOnceExact(f.data, "active", session, variant === "malformed" ? { ...projection, ambiguous: true } : projection);
  await acquireAuthorizedLease(f.data, sessionId, { intentId: other, leaseToken: activation, operationToken: activation, runId: correlatedRunId, sessionId: session, operation: "session-active" });
  if (variant !== "held-session") await releaseAuthorizedLease(f.data, sessionId, other, activation);
  await writeFile(path.join(source, "product.txt"), "paused source staged\n"); await git(source, "add", "product.txt");
  await writeFile(path.join(source, "product.txt"), "paused source loose\n"); await writeFile(path.join(source, "paused-note.md"), "preserve unrelated task\n");
  return { ...f, source };
}

test("operator recovery coexists with an unrelated authenticated paused source task and preserves all its state", async t => {
  const f = await unrelatedPausedFixture(t), beforeTarget = await tree(f.target), beforeSource = await tree(f.source), beforeAuthority = await tree(f.data);
  const diagnosis = await (f.store as any).diagnoseFailedBegin(f.args);
  assert.equal(diagnosis.eligible, true); assert.equal(diagnosis.original_state.later_state.active, true);
  assert.equal(diagnosis.original_state.completed_session_tombstone_verified, false);
  assert.equal(diagnosis.original_state.completed_session_owner_verified, false, "legacy paused evidence grants no completed-owner exception");
  assert.equal(diagnosis.original_state.unrelated_paused_session_projection_verified, true);
  assert.equal(diagnosis.original_state.session_activity.correlated_run_status, "paused");
  assert.equal((await f.store.diagnose(f.args)).eligible, false, "strict orphan eligibility does not change");
  assert.deepEqual(await tree(f.data), beforeAuthority);
  const receipt = await (f.store as any).repossessFailedBegin(await failedRecovery(f)); assert.equal(receipt.state, "revoked");
  assert.deepEqual(await tree(f.target), beforeTarget); assert.deepEqual(await tree(f.source), beforeSource);
  const afterAuthority = await tree(f.data);
  for (const [name, hash] of Object.entries(beforeAuthority)) {
    if (!name.includes(f.leaseId)) assert.equal(afterAuthority[name], hash, `preserved signed original or unrelated authority ${name}`);
  }
  assert.doesNotMatch(JSON.stringify(diagnosis), /intent-paused-unrelated|paused-private-operation|paused-private-run|original-private-session|paused-unrelated-source/);
});

for (const variant of ["running", "held-session", "target-owner", "uncorrelated", "malformed", "original-operation", "original-run"] as const) test(`paused-session coexistence refuses ${variant} ownership`, async t => {
  const other = await unrelatedPausedFixture(t, variant);
  const lease = await readAuthorizedLeaseSnapshotReadOnly<any>(other.data, other.leaseId);
  const selected = { ...other.args, old_intent_id: other.intent, expected_lease_revision: lease!.revision, expected_head: await git(other.target, "rev-parse", "HEAD"), resource_generation: digest({ leaseId: other.leaseId, revision: lease!.revision, state: "held", payload: lease!.payload }), reason: "Explicitly revoke only the unstarted reservation", user_authorization: "Unblock it. Retain the same worktree." };
  const before = await tree(other.container), diagnosis = await (other.store as any).diagnoseFailedBegin(other.args);
  assert.equal(diagnosis.eligible, false); assert.equal(diagnosis.original_state.later_state.active, true);
  await assert.rejects((other.store as any).repossessFailedBegin(selected), /refused|progress|active/); assert.deepEqual(await tree(other.container), before);
});

test("target-owner diagnostics identify a planned target on a source checkpoint without exposing private selectors", async t => {
  const f = await unrelatedPausedFixture(t);
  await putAuthorizedOnceExact(f.data, "begin-workspaces", "paused-private-operation", { schemaVersion: 1, operationToken: "paused-private-operation", projectRoot: f.target, worktreePath: f.source, branch: "paused-other", targetBranch: "main", commonGitDir: f.commonGitDir, gitDir: path.join(f.target, ".git", "worktrees", "paused-unrelated-source"), baseHead: await git(f.source, "rev-parse", "HEAD") });
  const before = await tree(f.container), diagnosis = await (f.store as any).diagnoseFailedBegin(f.args);
  assert.equal(diagnosis.eligible, false); assert.equal(diagnosis.reason, "active_target_lifecycle_owner");
  const candidate = diagnosis.original_state.active_target_candidates.find((entry: any) => entry.bucket === "begin-workspaces"); assert.ok(candidate);
  assert.equal(candidate.actual_worktree_matches, false); assert.equal(candidate.actual_branch_matches, false); assert.equal(candidate.planned_target_branch_matches, true);
  assert.equal(candidate.original_intent_reference, false); assert.equal(candidate.original_operation_reference, false); assert.equal(candidate.original_run_reference, false);
  assert.equal(candidate.correlated_latest_run_verified, true); assert.equal(candidate.correlated_run_phase, "tdd_red"); assert.equal(candidate.correlated_run_status, "paused"); assert.equal(candidate.correlated_run_owns_actual_target, false);
  assert.deepEqual(await tree(f.container), before);
  assert.doesNotMatch(JSON.stringify(diagnosis), /intent-paused-unrelated|paused-private-operation|paused-private-run|original-private-session|paused-unrelated-source/);
});

test("target-owner diagnostics identify real checkout ownership with authenticated current run", async t => {
  const f = await unrelatedPausedFixture(t);
  const intent = "intent-private-target-owner";
  await putAuthorizedOnceExact(f.data, "runs", intent, { schemaVersion: 1, intentId: intent, runId: "private-target-run", operationToken: "private-target-operation", phase: "implement", status: "running", worktreePath: f.target, branch: "main", commonGitDir: f.commonGitDir });
  const before = await tree(f.container), diagnosis = await (f.store as any).diagnoseFailedBegin(f.args);
  assert.equal(diagnosis.eligible, false); assert.equal(diagnosis.reason, "active_target_lifecycle_owner");
  const candidate = diagnosis.original_state.active_target_candidates.find((entry: any) => entry.bucket === "runs"); assert.ok(candidate);
  assert.equal(candidate.actual_worktree_matches, true); assert.equal(candidate.actual_branch_matches, true); assert.equal(candidate.planned_target_branch_matches, false);
  assert.equal(candidate.correlated_latest_run_verified, true); assert.equal(candidate.correlated_run_owns_actual_target, true); assert.equal(candidate.correlated_run_status, "running");
  assert.deepEqual(await tree(f.container), before); assert.doesNotMatch(JSON.stringify(diagnosis), /intent-private-target-owner|private-target-run|private-target-operation/);
});
