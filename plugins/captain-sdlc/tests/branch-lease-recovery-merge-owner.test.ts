import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { hostname } from "node:os";
import path from "node:path";
import { acquireAuthorizedLease } from "../src/authority.js";
import { git, tree, failedRecovery, retainedMergeFixture, supersededMergeFixture } from "./fixtures/branch-lease-recovery.js";

for (const variant of ["ready", "failed", "stale-source", "held-operation"] as const) test(`merge-owner diagnostics report ${variant} proof and resource state without changing eligibility`, async t => {
  const f = await retainedMergeFixture(t, variant === "failed" ? "failed" : "ready");
  if (variant === "stale-source") { await writeFile(path.join(f.source, "product.txt"), "later source commit\n"); await git(f.source, "commit", "-am", "advance unrelated source"); }
  if (variant === "held-operation") await acquireAuthorizedLease(f.data, createHash("sha256").update(`merge-operation\0${f.mergeId}`).digest("hex"), { intentId: f.mergeId, leaseToken: "private-held-merge-token", sessionId: f.mergeSession, operation: "integration", ownerPid: process.pid, ownerHost: hostname() });
  const before = await tree(f.container), diagnosis = await (f.store as any).diagnoseFailedBegin(f.args);
  assert.equal(diagnosis.eligible, variant === "failed");
  const candidates = diagnosis.original_state.target_lifecycle_candidates ?? diagnosis.original_state.active_target_candidates;
  const candidate = candidates.find((entry: any) => entry.bucket === "merge-revisions"); assert.ok(candidate);
  assert.equal(candidate.merge.state, variant === "failed" ? "failed" : "ready");
  assert.equal(candidate.merge.operation_lease.state, variant === "held-operation" ? "held" : "released");
  assert.equal(candidate.merge.operation_lease.record_owner_matches, true); assert.equal(candidate.merge.operation_lease.revisioned, true);
  if (variant === "held-operation") assert.equal(candidate.merge.operation_lease.owner_state, "live");
  assert.equal(candidate.merge.source_binding.saved_binding_matches_current, true); assert.equal(candidate.merge.source_binding.saved_head_matches_current, variant !== "stale-source");
  assert.equal(candidate.merge.target_binding.saved_binding_matches_current, true); assert.equal(candidate.merge.target_binding.saved_head_matches_current, true);
  assert.equal(candidate.merge.source_resource.state, "released"); assert.equal(candidate.merge.source_resource.held_integration_resource, false);
  assert.equal(candidate.merge.target_resource.state, "held"); assert.equal(candidate.merge.target_resource.held_by_original_begin, true); assert.equal(candidate.merge.target_resource.held_by_this_merge, false);
  assert.deepEqual(await tree(f.container), before);
  assert.doesNotMatch(JSON.stringify(diagnosis), new RegExp(`${f.mergeId}|private-retained-merge-session|private-held-merge-token|retained-merge-source`));
});

for (const state of ["ready", "preparing"] as const) test(`superseded released ${state} receipt does not own the current target`, async t => {
  const f = await supersededMergeFixture(t, state), beforeSource = await tree(f.source), beforeTarget = await tree(f.target), beforeAuthority = await tree(f.data);
  const diagnosis = await f.store.diagnoseFailedBegin(f.args);
  assert.equal(diagnosis.eligible, true, JSON.stringify(diagnosis));
  assert.equal((diagnosis.original_state as any).idle_superseded_merge_records_verified, 1);
  assert.equal((await f.store.repossessFailedBegin(await failedRecovery(f))).state, "revoked");
  assert.deepEqual(await tree(f.source), beforeSource); assert.deepEqual(await tree(f.target), beforeTarget);
  const after = await tree(f.data);
  for (const [name, value] of Object.entries(beforeAuthority)) if (/^(merge-|bookkeeping-)/.test(name)) assert.equal(after[name], value, `preserved dormant receipt ${name}`);
});

test("superseded ready receipt preserves unmerged source commit, staged, loose and untracked work", async t => {
  const f = await supersededMergeFixture(t, "ready");
  await writeFile(path.join(f.source, "unmerged-product.txt"), "source-only product\n");
  await git(f.source, "add", "unmerged-product.txt"); await git(f.source, "commit", "-m", "retain unmerged source product");
  const sourceHead = await git(f.source, "rev-parse", "HEAD");
  await assert.rejects(git(f.target, "merge-base", "--is-ancestor", sourceHead, "HEAD"));
  await writeFile(path.join(f.source, "product.txt"), "staged source\n"); await git(f.source, "add", "product.txt");
  await writeFile(path.join(f.source, "product.txt"), "loose source\n");
  await writeFile(path.join(f.source, "untracked.txt"), "retained loose file\n");
  const source = await tree(f.source), target = await tree(f.target), registry = await git(f.target, "worktree", "list", "--porcelain"), index = await git(f.source, "ls-files", "--stage");
  assert.equal((await f.store.diagnoseFailedBegin(f.args)).eligible, true);
  assert.equal((await f.store.repossessFailedBegin(await failedRecovery(f))).state, "revoked");
  assert.equal(await git(f.source, "rev-parse", "HEAD"), sourceHead); assert.equal(await git(f.source, "ls-files", "--stage"), index);
  assert.deepEqual(await tree(f.source), source); assert.deepEqual(await tree(f.target), target);
  assert.equal(await git(f.target, "worktree", "list", "--porcelain"), registry);
});

test("superseded ready receipt with authenticated completed bookkeeping permits exact Begin retirement", async t => {
  const f = await supersededMergeFixture(t, "ready", true), before = await tree(f.container);
  const diagnosis = await f.store.diagnoseFailedBegin(f.args);
  assert.equal(diagnosis.eligible, true); assert.deepEqual(await tree(f.container), before);
  assert.equal((await f.store.repossessFailedBegin(await failedRecovery(f))).state, "revoked");
});
