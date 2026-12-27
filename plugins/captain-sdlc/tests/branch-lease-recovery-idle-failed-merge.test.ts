import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { createHash } from "node:crypto";
import { unlink, writeFile } from "node:fs/promises";
import { hostname } from "node:os";
import path from "node:path";
import { acquireAuthorizedLease, putAuthorizedOnceExact, readAuthorizedLeaseSnapshotReadOnly, readAuthorizedReadOnly, releaseAuthorizedLease } from "../src/authority.js";
import { git, digest, tree, failedRecovery, retainedMergeFixture } from "./fixtures/branch-lease-recovery.js";

async function idleFailedMergeFixture(t: TestContext) {
  const f = await retainedMergeFixture(t, "failed", true);
  await writeFile(path.join(f.source, "product.txt"), "source advanced independently\n"); await git(f.source, "commit", "-am", "advance retained source");
  const sourceId = createHash("sha256").update(`${f.commonGitDir}\0refs/heads/retained-merge-task`.toLowerCase()).digest("hex");
  await acquireAuthorizedLease(f.data, sourceId, { intentId: "intent-private-other-source-owner", leaseToken: "private-source-owner-token", commonGitDir: f.commonGitDir, targetBranch: "retained-merge-task", targetOid: await git(f.source, "rev-parse", "HEAD") });
  return { ...f, sourceId };
}

test("idle failed merge receipts preserve stale saved target binding and another source owner while permitting exact Begin retirement", async t => {
  const f = await idleFailedMergeFixture(t);
  await writeFile(path.join(f.source, "product.txt"), "unrelated source staged\n"); await git(f.source, "add", "product.txt"); await writeFile(path.join(f.source, "product.txt"), "unrelated source loose\n");
  await writeFile(path.join(f.source, "loose-task-note.md"), "retained unrelated note\n");
  const beforeTarget = await tree(f.target), beforeSource = await tree(f.source), beforeAuthority = await tree(f.data), registry = await git(f.target, "worktree", "list", "--porcelain");
  const diagnosis = await (f.store as any).diagnoseFailedBegin(f.args); assert.equal(diagnosis.eligible, true);
  assert.equal(diagnosis.original_state.idle_failed_merge_records_verified, 1);
  const candidate = diagnosis.original_state.target_lifecycle_candidates.find((entry: any) => entry.bucket === "merge-revisions");
  assert.equal(candidate.exclusive_target_owner, false); assert.equal(candidate.merge.target_binding.read_verified, false); assert.equal(candidate.merge.source_binding.saved_head_matches_current, false);
  assert.equal(candidate.merge.source_resource.state, "held"); assert.equal(candidate.merge.source_resource.held_by_this_merge, false); assert.equal(candidate.merge.source_resource.held_integration_resource, false);
  assert.deepEqual(await tree(f.data), beforeAuthority);
  assert.equal((await (f.store as any).repossessFailedBegin(await failedRecovery(f))).state, "revoked");
  assert.deepEqual(await tree(f.target), beforeTarget); assert.deepEqual(await tree(f.source), beforeSource); assert.equal(await git(f.target, "worktree", "list", "--porcelain"), registry);
  const after = await tree(f.data); for (const [name, hash] of Object.entries(beforeAuthority)) if (!name.includes(f.leaseId)) assert.equal(after[name], hash, `preserved failed merge or other source authority ${name}`);
});

for (const variant of ["held-operation", "held-source-resource", "held-worktree-resource", "detached-merge-resource", "unknown-source-operation", "unknown-source-metadata", "source-pending-git", "target-pending-git", "missing-watermark", "unknown-state", "prepared-merge"] as const) test(`idle failed merge interpretation refuses ${variant}`, async t => {
  const f = await idleFailedMergeFixture(t), lease = await readAuthorizedLeaseSnapshotReadOnly<any>(f.data, f.leaseId);
  const args = { ...f.args, old_intent_id: f.intent, expected_lease_revision: lease!.revision, expected_head: await git(f.target, "rev-parse", "HEAD"), resource_generation: digest({ leaseId: f.leaseId, revision: lease!.revision, state: "held", payload: lease!.payload }), reason: "Retire only the terminal reservation", user_authorization: "Unblock it. Retain the same worktree." };
  if (variant === "held-operation") await acquireAuthorizedLease(f.data, createHash("sha256").update(`merge-operation\0${f.mergeId}`).digest("hex"), { intentId: f.mergeId, leaseToken: "private-live-operation", sessionId: f.mergeSession, operation: "integration", ownerPid: process.pid, ownerHost: hostname() });
  else if (variant === "held-source-resource") { await releaseAuthorizedLease(f.data, f.sourceId, "intent-private-other-source-owner", "private-source-owner-token"); await acquireAuthorizedLease(f.data, f.sourceId, { intentId: f.mergeId, leaseToken: "private-held-source", sessionId: f.mergeSession, operation: "integration-branch", commonGitDir: f.commonGitDir, targetBranch: "retained-merge-task" }); }
  else if (variant === "held-worktree-resource") {
    await putAuthorizedOnceExact(f.data, "runs", "intent-private-correlated-source", { schemaVersion: 1, intentId: "intent-private-correlated-source", runId: "private-correlated-source-run", operationToken: "private-source-operation", phase: "implement", status: "paused", worktreePath: f.source, branch: "retained-merge-task", commonGitDir: f.commonGitDir });
    await acquireAuthorizedLease(f.data, createHash("sha256").update("worktree-mutation\0private-correlated-source-run").digest("hex"), { intentId: f.mergeId, leaseToken: "private-held-worktree", sessionId: f.mergeSession, operation: "integration-worktree" });
  } else if (variant === "detached-merge-resource") {
    await acquireAuthorizedLease(f.data, "private-detached-merge-resource", { intentId: f.mergeId, leaseToken: "private-detached-merge-token", sessionId: f.mergeSession, operation: "integration-worktree" });
  } else if (variant === "unknown-source-operation" || variant === "unknown-source-metadata") {
    const source = await readAuthorizedLeaseSnapshotReadOnly<any>(f.data, f.sourceId);
    await releaseAuthorizedLease(f.data, f.sourceId, source!.payload.intentId, source!.payload.leaseToken);
    await acquireAuthorizedLease(f.data, f.sourceId, { ...source!.payload, ...(variant === "unknown-source-operation" ? { operation: "unrecognized" } : { sessionId: "unknown-private-source-session" }) });
  } else if (variant === "source-pending-git" || variant === "target-pending-git") {
    const root = variant === "source-pending-git" ? f.source : f.target; await writeFile(path.resolve(root, await git(root, "rev-parse", "--git-path", "MERGE_HEAD")), `${await git(root, "rev-parse", "HEAD")}\n`);
  } else if (variant === "missing-watermark") await unlink(path.join(f.data, "merge-watermarks", `${f.mergeId}-${f.record.revision}.json`));
  else {
    const previous = await readAuthorizedReadOnly<any>(f.data, "merge-revisions", `${f.mergeId}-${f.record.revision}`);
    const next = { ...previous, revision: previous.revision + 1, previous_sha256: digest(previous), ...(variant === "unknown-state" ? { state: "unrecognized" } : { prepared_merge: { targetOid: f.record.target_binding.head, preMergeHead: f.record.source_binding.head } }) };
    await putAuthorizedOnceExact(f.data, "merge-revisions", `${f.mergeId}-${next.revision}`, next); await putAuthorizedOnceExact(f.data, "merge-watermarks", `${f.mergeId}-${next.revision}`, { merge_id: f.mergeId, revision: next.revision, sha256: digest(next) });
  }
  const before = await tree(f.container);
  if (variant === "target-pending-git") await assert.rejects((f.store as any).diagnoseFailedBegin(f.args), /unfinished Git/);
  else assert.equal((await (f.store as any).diagnoseFailedBegin(f.args)).eligible, false);
  await assert.rejects((f.store as any).repossessFailedBegin(args), /refused|unfinished|progress|active/); assert.deepEqual(await tree(f.container), before);
});
