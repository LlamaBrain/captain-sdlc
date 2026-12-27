import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { acquireAuthorizedLease, putAuthorizedOnceExact, readAuthorizedLease } from "../src/authority.js";
import { LifecycleStore } from "../src/lifecycle.js";
import { assertWorktreeBinding, commitAtomic, loadPolicy } from "../src/workspace.js";
import { MergeWorkflowStore } from "../src/merge-workflow.js";
import { git, ok, fixture, commit, mergeCommit, activeOwner } from "./fixtures/merge-workflow.js";

test("ownership rejects another session and foreign target branch lease", async () => {
  const f = await fixture(), store = new MergeWorkflowStore(f.data, async () => ok); await commit(f.source, "task.txt", "task\n"); const ready = await store.prep(f.args); await assert.rejects(() => store.back({ merge_id: ready.merge_id, session_id: "other" }), /session|owner/); const common = await git(f.target, "rev-parse", "--path-format=absolute", "--git-common-dir"), lease = createHash("sha256").update(`${path.resolve(common)}\0refs/heads/main`.toLowerCase()).digest("hex"); await acquireAuthorizedLease(f.data, lease, { intentId: "foreign", leaseToken: "token", sessionId: "other" }); await assert.rejects(() => store.back({ merge_id: ready.merge_id, session_id: f.args.session_id }), /leased|owner/);
});

test("interrupted Back recovers the exact already integrated target without gates", async () => {
  const f = await fixture(); let count = 0; const store = new MergeWorkflowStore(f.data, async () => { count++; return ok; }); await commit(f.source, "task.txt", "task\n"); const ready = await store.prep(f.args);
  const previous = JSON.parse(await readFile(path.join(f.data, "merge-revisions", `${ready.merge_id}-${ready.revision}.json`), "utf8")).payload, recovering = { ...previous, revision: previous.revision + 1, previous_sha256: createHash("sha256").update(JSON.stringify(previous)).digest("hex"), state: "integrating" };
  await putAuthorizedOnceExact(f.data, "merge-revisions", `${ready.merge_id}-${recovering.revision}`, recovering); await git(f.target, "merge", "--ff-only", ready.ready_inputs!.source.head);
  assert.equal((await store.back({ merge_id: ready.merge_id, session_id: f.args.session_id })).state, "merged"); assert.equal(count, 1);
});

test("ordinary active source owner is protected even without target branch lease", async () => {
  const f = await fixture(); const owner = await activeOwner(f, "foreign-session"); assert.equal(owner.leaseId, undefined); await commit(f.source, "task.txt", "task\n"); await commit(f.target, "target.txt", "target\n"); const store = new MergeWorkflowStore(f.data, async () => ok); await assert.rejects(() => store.prep(f.args), /session|owner/); await assert.rejects(() => git(f.source, "rev-parse", "--verify", "MERGE_HEAD"));
});

test("same-session ordinary owner retains signed run while its mutation fence is held", async () => {
  const f = await fixture(), owner = await activeOwner(f, f.args.session_id); await commit(f.source, "task.txt", "task\n"); const before = await readFile(path.join(f.data, "run-revisions", "active-0.json"), "utf8"), fenceId = createHash("sha256").update(`worktree-mutation\0${owner.runId}`).digest("hex"), store = new MergeWorkflowStore(f.data, async () => { assert.equal((await readAuthorizedLease<any>(f.data, fenceId)).operation, "integration-worktree"); return ok; }); assert.equal((await store.prep(f.args)).state, "ready"); assert.equal(await readFile(path.join(f.data, "run-revisions", "active-0.json"), "utf8"), before);
});

for (const ownerStatus of ["running", "paused"] as const) test(`divergent Prep preserves a same-session tdd_red ${ownerStatus} owner`, async () => {
  const f = await fixture();
  const owner = await activeOwner(f, f.args.session_id);
  const lifecycle = new LifecycleStore(f.data, async () => { throw new Error("legacy Ticket proof must remain unrun"); });
  if (ownerStatus === "paused") await lifecycle.pause(owner.intentId, { summary: "legacy Ticket proof unavailable", nextSteps: ["retain original proof while preparing integration"] });
  const before = await lifecycle.status(owner.intentId);
  const signedSnapshot = async () => Promise.all(["run-revisions", "run-watermarks"].map(async directory => {
    const files = (await readdir(path.join(f.data, directory))).sort();
    return Promise.all(files.map(async file => [file, await readFile(path.join(f.data, directory, file), "utf8")]));
  }));
  const signedBefore = await signedSnapshot();
  await commit(f.source, "task.txt", "retained task implementation\n");
  await commit(f.target, "target.txt", "incoming target\n");
  const targetHead = await git(f.target, "rev-parse", "HEAD"), gates: string[] = [];
  const store = new MergeWorkflowStore(f.data, async command => {
    gates.push(command);
    assert.equal(command, "trusted build", "standalone Prep must use its captured merge gate");
    return ok;
  });
  const pending = await store.prep(f.args);
  assert.equal(pending.state, "needs_commit");
  const ready = await store.prep({ ...f.args, merge_id: pending.merge_id,
    commit: await mergeCommit(f.source, ["target.txt"], "chore(merge): prepare legacy task") });
  assert.equal(ready.state, "ready");
  assert.equal(ready.captain_green, false);
  assert.deepEqual(gates, ["trusted build"]);
  assert.equal(await git(f.target, "rev-parse", "HEAD"), targetHead);
  const after = await lifecycle.status(owner.intentId);
  assert.equal(after.phase, "tdd_red");
  assert.equal(after.status, ownerStatus);
  assert.equal(after.revision, before.revision);
  assert.deepEqual(after.evidence, before.evidence);
  assert.deepEqual(await signedSnapshot(), signedBefore);
  await assert.rejects(() => store.reconcileImplementation({ merge_id: ready.merge_id, session_id: f.args.session_id, intent_id: owner.intentId }), /implement|phase|running/);
  assert.deepEqual(await signedSnapshot(), signedBefore);
});

for (const stage of ["before-ref", "after-ref"] as const) test(`prepared merge commit recovery ${stage} consumes the signed candidate`, async () => {
  const f = await fixture(), store = new MergeWorkflowStore(f.data, async () => ok); await commit(f.source, "task.txt", "task\n"); await commit(f.target, "target.txt", "target\n"); const pending = await store.prep(f.args), request = await mergeCommit(f.source, ["target.txt"], "chore(merge): prepared recovery");
  const old = JSON.parse(await readFile(path.join(f.data, "merge-revisions", `${pending.merge_id}-${pending.revision}.json`), "utf8")).payload;
  await assert.rejects(() => commitAtomic(f.source, request.paths, request.subject, undefined, undefined, pending.captured_policy.commit, [pending.prepared_merge!], pending.source_binding.branch, pending.source_binding.commonGitDir, pending.prepared_merge!.preMergeHead, pending.source_binding.gitDir, async prepared => { await putAuthorizedOnceExact(f.data, "merge-revisions", `${pending.merge_id}-${old.revision + 1}`, { ...old, revision: old.revision + 1, previous_sha256: createHash("sha256").update(JSON.stringify(old)).digest("hex"), prepared_commit: prepared, prepared_commit_request: request }); }, undefined, stage === "after-ref" ? async () => { throw new Error("simulated interruption"); } : undefined, stage === "before-ref" ? async () => { throw new Error("simulated interruption"); } : undefined), /simulated interruption/);
  assert.equal((await store.prep({ ...f.args, merge_id: pending.merge_id, commit: request })).state, "ready");
});

test("a crash after target merge authorization resumes the same clean operation", async () => {
  const f = await fixture(), store = new MergeWorkflowStore(f.data, async () => ok); await commit(f.source, "task.txt", "task\n"); await commit(f.target, "target.txt", "target\n"); const pending = await store.prep(f.args); await git(f.source, "merge", "--abort"); const resumed = await store.prep({ ...f.args, merge_id: pending.merge_id }); assert.equal(resumed.merge_id, pending.merge_id); assert.equal(resumed.state, "needs_commit"); assert.equal(await git(f.source, "rev-parse", "MERGE_HEAD"), pending.target_binding.head);
});

test("Back treats an exact independently prepared target as idempotent", async () => {
  const f = await fixture(); let gates = 0; const store = new MergeWorkflowStore(f.data, async () => { gates++; return ok; }); await commit(f.source, "task.txt", "task\n"); const ready = await store.prep(f.args); await git(f.target, "merge", "--ff-only", ready.ready_inputs!.source.head); assert.equal((await store.back({ merge_id: ready.merge_id, session_id: f.args.session_id })).state, "merged"); assert.equal(gates, 1);
});

test("an unfinished target task owner without branch lease prevents integration", async () => {
  const f = await fixture(), targetBinding = await assertWorktreeBinding(f.target), owner = { schemaVersion: 1, intentId: "target-owner", revision: 0, runId: "target-run", phase: "implement", status: "running", sessionId: f.args.session_id, worktreePath: f.target, branch: targetBinding.branch, commonGitDir: targetBinding.commonGitDir, gitDir: targetBinding.gitDir, policy: await loadPolicy(f.target, targetBinding.head), evidence: [] }; await putAuthorizedOnceExact(f.data, "run-revisions", "target-owner-0", owner);
  await putAuthorizedOnceExact(f.data, "run-watermarks", "target-owner-0", {
    schemaVersion: 1, intentId: owner.intentId, runId: owner.runId, revision: owner.revision,
    runSha256: createHash("sha256").update(JSON.stringify(owner)).digest("hex"),
  });
  const store = new MergeWorkflowStore(f.data, async () => ok); await commit(f.source, "task.txt", "task\n"); await assert.rejects(() => store.prep(f.args), /target.*owner/);
});
