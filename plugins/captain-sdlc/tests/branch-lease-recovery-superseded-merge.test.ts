import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { unlink, writeFile } from "node:fs/promises";
import { hostname } from "node:os";
import path from "node:path";
import { acquireAuthorizedLease, putAuthorizedOnceExact, writeAuthorized } from "../src/authority.js";
import { git, digest, tree, supersededMergeFixture } from "./fixtures/branch-lease-recovery.js";

for (const variant of ["equal-target", "divergent-target", "held-operation", "pending-git", "null-requests", "null-receipts", "missing-bookkeeping", "mismatched-bookkeeping", "pending-bookkeeping", "stale-embedded-bookkeeping", "held-bookkeeping-operation", "held-bookkeeping-source-resource"] as const) test(`superseded merge recovery refuses ${variant}`, async t => {
  const withBookkeeping = variant.includes("bookkeeping"), f = await supersededMergeFixture(t, "ready", withBookkeeping, variant === "held-bookkeeping-source-resource" ? "source" : "target");
  if (variant === "null-requests" || variant === "null-receipts") {
    const next = { ...f.record, revision: f.record.revision + 1, previous_sha256: digest(f.record), [variant === "null-requests" ? "finalization_requests" : "finalizations"]: null };
    await putAuthorizedOnceExact(f.data, "merge-revisions", `${f.mergeId}-${next.revision}`, next);
    await putAuthorizedOnceExact(f.data, "merge-watermarks", `${f.mergeId}-${next.revision}`, { merge_id: f.mergeId, revision: next.revision, sha256: digest(next) });
  }
  if (variant === "equal-target") await git(f.target, "reset", "--hard", f.record.target_binding.head);
  if (variant === "divergent-target") { await git(f.target, "checkout", "--orphan", "divergent-target"); await git(f.target, "commit", "-m", "divergent target"); await git(f.target, "branch", "-M", "main"); }
  if (variant === "held-operation") await acquireAuthorizedLease(f.data, createHash("sha256").update(`merge-operation\0${f.mergeId}`).digest("hex"), { intentId: f.mergeId, leaseToken: "private-current-operation", sessionId: f.mergeSession, operation: "integration", ownerPid: process.pid, ownerHost: hostname() });
  if (variant === "pending-git") await writeFile(path.join(f.commonGitDir, "MERGE_HEAD"), f.record.source_binding.head + "\n");
  if (variant === "missing-bookkeeping") { await unlink(path.join(f.data, "bookkeeping-revisions", `${f.receipt.finalization_id}-0.json`)); await unlink(path.join(f.data, "bookkeeping-watermarks", `${f.receipt.finalization_id}-0.json`)); }
  if (["mismatched-bookkeeping", "pending-bookkeeping", "stale-embedded-bookkeeping"].includes(variant)) {
    const receipt = { ...f.receipt, state: variant === "pending-bookkeeping" ? "pending" : "stashed", request_sha256: variant === "mismatched-bookkeeping" ? "wrong-request" : f.receipt.request_sha256 };
    await writeAuthorized(f.data, "bookkeeping-revisions", `${receipt.finalization_id}-0`, receipt);
    await writeAuthorized(f.data, "bookkeeping-watermarks", `${receipt.finalization_id}-0`, { finalization_id: receipt.finalization_id, revision: 0, sha256: digest(receipt) });
    if (variant === "stale-embedded-bookkeeping") {
      receipt.evidence = [{ kind: "terminal-evidence-changed" }];
      await writeAuthorized(f.data, "bookkeeping-revisions", `${receipt.finalization_id}-0`, receipt);
      await writeAuthorized(f.data, "bookkeeping-watermarks", `${receipt.finalization_id}-0`, { finalization_id: receipt.finalization_id, revision: 0, sha256: digest(receipt) });
    } else {
      const next = { ...f.record, revision: f.record.revision + 1, previous_sha256: digest(f.record), finalizations: [receipt] };
      await putAuthorizedOnceExact(f.data, "merge-revisions", `${f.mergeId}-${next.revision}`, next);
      await putAuthorizedOnceExact(f.data, "merge-watermarks", `${f.mergeId}-${next.revision}`, { merge_id: f.mergeId, revision: next.revision, sha256: digest(next) });
    }
  }
  if (variant === "held-bookkeeping-operation" || variant === "held-bookkeeping-source-resource") await acquireAuthorizedLease(f.data, createHash("sha256").update((variant === "held-bookkeeping-operation" ? `bookkeeping-operation\0${f.receipt.finalization_id}` : `bookkeeping-worktree\0${path.resolve(f.receipt.before.commonGitDir)}\0${path.resolve(f.receipt.before.gitDir)}`.toLowerCase())).digest("hex"), { intentId: f.receipt.finalization_id, leaseToken: "private-bookkeeping-resource", operation: "bookkeeping", sessionId: f.mergeSession, ownerPid: process.pid, ownerHost: hostname() });
  const before = await tree(f.container);
  if (variant === "pending-git") await assert.rejects(() => f.store.diagnoseFailedBegin(f.args), /unfinished Git operation/);
  else assert.equal((await f.store.diagnoseFailedBegin(f.args)).eligible, false);
  assert.deepEqual(await tree(f.container), before);
});
