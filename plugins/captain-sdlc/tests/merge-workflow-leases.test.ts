import assert from "node:assert/strict";
import test from "node:test";
import { stoppedOwnerPid } from "./fixtures/stopped-owner.js";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, readdir, unlink } from "node:fs/promises";
import { hostname } from "node:os";
import { once } from "node:events";
import path from "node:path";
import { acquireAuthorizedLease, putAuthorizedOnceExact, readAuthorizedLease, readAuthorizedLeaseSnapshotReadOnly, releaseAuthorizedLease } from "../src/authority.js";
import { LifecycleStore } from "../src/lifecycle.js";
import { MergeWorkflowStore } from "../src/merge-workflow.js";
import { git, ok, fixture, commit, activeOwner } from "./fixtures/merge-workflow.js";

test("stale merge lease recovery requires the exact signed generation and resumes the same operation", async () => {
  const f = await fixture(), gates: string[] = [], store = new MergeWorkflowStore(f.data, async command => { gates.push(command); return ok; });
  const owner = await activeOwner(f, f.args.session_id); await new LifecycleStore(f.data, async () => ok).pause("active", { summary: "fixture paused for merge integration", nextSteps: ["resume after integration"] });
  await commit(f.source, "task.txt", "task\n");
  const first = await store.prep(f.args);
  gates.splice(0);
  const signedFirst = JSON.parse(await readFile(path.join(f.data, "merge-revisions", `${first.merge_id}-${first.revision}.json`), "utf8")).payload;
  const stale = { ...signedFirst, revision: signedFirst.revision + 1, previous_sha256: createHash("sha256").update(JSON.stringify(signedFirst)).digest("hex"), state: "verifying" as const, gates: [], ready_inputs: undefined, failure: undefined };
  await putAuthorizedOnceExact(f.data, "merge-revisions", `${first.merge_id}-${stale.revision}`, stale);
  await putAuthorizedOnceExact(f.data, "merge-watermarks", `${first.merge_id}-${stale.revision}`, { merge_id: first.merge_id, revision: stale.revision, sha256: createHash("sha256").update(JSON.stringify(stale)).digest("hex") });
  const staleLedger = path.join(f.data, "merge-revisions", `${first.merge_id}-${stale.revision}.json`), staleLedgerBytes = await readFile(staleLedger, "utf8");
  const staleStatus = await store.status({ merge_id: first.merge_id, session_id: f.args.session_id });
  assert.equal(staleStatus.state, "verifying");
  const leaseId = createHash("sha256").update(`merge-operation\0${first.merge_id}`).digest("hex"), leaseToken = "abandoned-generation";
  await acquireAuthorizedLease(f.data, leaseId, { intentId: first.merge_id, leaseToken, sessionId: f.args.session_id, operation: "integration" });
  const fenceId = createHash("sha256").update(`worktree-mutation\0${owner.runId}`).digest("hex");
  await acquireAuthorizedLease(f.data, fenceId, { intentId: first.merge_id, leaseToken: "abandoned-fence", sessionId: f.args.session_id, operation: "integration-worktree" });
  const bindingLeaseId = (branch: string, common: string) => createHash("sha256").update(`${path.resolve(common)}\0refs/heads/${branch}`.toLowerCase()).digest("hex");
  const sourceBranchLease = bindingLeaseId(first.source_binding.branch, first.source_binding.commonGitDir), targetBranchLease = bindingLeaseId(first.target_binding.branch, first.target_binding.commonGitDir);
  await acquireAuthorizedLease(f.data, sourceBranchLease, { intentId: first.merge_id, leaseToken: "abandoned-source-branch", sessionId: f.args.session_id, operation: "integration-branch", commonGitDir: first.source_binding.commonGitDir, targetBranch: first.source_binding.branch, targetOid: first.source_binding.head });
  await acquireAuthorizedLease(f.data, targetBranchLease, { intentId: first.merge_id, leaseToken: "abandoned-target-branch", sessionId: f.args.session_id, operation: "integration-branch", commonGitDir: first.target_binding.commonGitDir, targetBranch: first.target_binding.branch, targetOid: first.target_binding.head });
  const recovery = { merge_id: first.merge_id, session_id: f.args.session_id, source_worktree: f.source, target_worktree: f.target, target_branch: "main", expected_revision: staleStatus.revision, expected_lease_token: leaseToken, confirm_owner_stopped: true };
  await assert.rejects(() => store.recoverStaleLease({ ...recovery, confirm_owner_stopped: false }), /confirm that its owner is stopped/);
  await assert.rejects(() => store.recoverStaleLease({ ...recovery, expected_lease_token: "wrong" }), /generation|token|owner/);
  await assert.rejects(() => store.recoverStaleLease({ ...recovery, expected_revision: staleStatus.revision - 1 }), /revision/);
  assert.equal((await readAuthorizedLease<any>(f.data, leaseId)).leaseToken, leaseToken);
  const sourceHead = await git(f.source, "rev-parse", "HEAD"), targetHead = await git(f.target, "rev-parse", "HEAD");
  await store.recoverStaleLease(recovery);
  assert.equal(await readFile(staleLedger, "utf8"), staleLedgerBytes);
  assert.equal(await git(f.source, "rev-parse", "HEAD"), sourceHead); assert.equal(await git(f.target, "rev-parse", "HEAD"), targetHead);
  await assert.rejects(() => readAuthorizedLease(f.data, leaseId), /not held/);
  for (const id of [fenceId, sourceBranchLease, targetBranchLease]) await assert.rejects(() => readAuthorizedLease(f.data, id), /not held/);
  assert.equal((await store.recoverStaleLease(recovery)).released_resource_leases, 0);
  const resumed = await store.prep({ ...f.args, merge_id: first.merge_id });
  assert.equal(resumed.merge_id, first.merge_id); assert.equal(resumed.state, "ready"); assert.deepEqual(gates, ["trusted build"]);
});

test("stale merge lease recovery refuses an operation active in this process", async () => {
  const f = await fixture(); let enter!: () => void, finish!: () => void;
  const entered = new Promise<void>(resolve => { enter = resolve; }), pending = new Promise<void>(resolve => { finish = resolve; });
  const store = new MergeWorkflowStore(f.data, async () => { enter(); await pending; return ok; }); await commit(f.source, "task.txt", "task\n");
  const prep = store.prep(f.args); await entered;
  const mergeId = (await readdir(path.join(f.data, "merge-revisions"))).find(name => name.endsWith("-0.json"))!.replace(/-0\.json$/, "");
  const status = await store.status({ merge_id: mergeId, session_id: f.args.session_id });
  const leaseId = createHash("sha256").update(`merge-operation\0${status.merge_id}`).digest("hex"), lease = await readAuthorizedLease<any>(f.data, leaseId);
  await assert.rejects(() => store.recoverStaleLease({ merge_id: status.merge_id, session_id: f.args.session_id, source_worktree: f.source, target_worktree: f.target, target_branch: "main", expected_revision: status.revision, expected_lease_token: lease.leaseToken, confirm_owner_stopped: true }), /active in this process/);
  finish(); assert.equal((await prep).state, "ready");
});

async function abandonedMerge(owner: Record<string, unknown> = {}) {
  const f = await fixture(), gates: string[] = [], store = new MergeWorkflowStore(f.data, async command => { gates.push(command); return ok; });
  await commit(f.source, "task.txt", "task\n");
  const ready = await store.prep(f.args), leaseId = createHash("sha256").update(`merge-operation\0${ready.merge_id}`).digest("hex");
  const leaseToken = "fixture-abandoned-generation";
  await acquireAuthorizedLease(f.data, leaseId, { intentId: ready.merge_id, sessionId: f.args.session_id, operation: "integration", leaseToken, ...owner });
  return { ...f, store, ready, leaseId, leaseToken, gates, statusArgs: { merge_id: ready.merge_id, session_id: f.args.session_id } };
}

test("completed Back permits exact terminal lease recovery without treating the PID as stopped", async () => {
  const f = await fixture(), gates: string[] = [];
  const store = new MergeWorkflowStore(f.data, async command => { gates.push(command); return ok; });
  await commit(f.source, "task.txt", "task\n");
  const ready = await store.prep(f.args);
  const args = { merge_id: ready.merge_id, session_id: f.args.session_id };
  const merged = await store.back(args);
  const hash = (value: string) => createHash("sha256").update(value).digest("hex");
  const operationId = hash(`merge-operation\0${ready.merge_id}`);
  const branchId = (binding: typeof ready.target_binding) => hash(`${path.resolve(binding.commonGitDir)}\0refs/heads/${binding.branch}`.toLowerCase());
  const targetId = branchId(ready.target_binding), sourceId = branchId(ready.source_binding);
  const revertFixtureRelease = async (id: string) => {
    const snapshot = await readAuthorizedLeaseSnapshotReadOnly(f.data, id);
    assert.equal(snapshot?.state, "released");
    for (const bucket of ["lease-watermarks", "lease-revisions"]) {
      await unlink(path.join(f.data, bucket, `${id}-${snapshot.revision}.json`));
    }
  };
  // Recreate a lost response/crash window using only this disposable signed fixture.
  await revertFixtureRelease(operationId);
  await revertFixtureRelease(targetId);
  await acquireAuthorizedLease(f.data, sourceId, { intentId: "new-task", leaseToken: "replacement-source" });
  const before = await git(f.target, "rev-parse", "HEAD");
  const diagnostic = (await store.status(args)).operation_lease!;
  assert.equal(diagnostic.state, "held");
  assert.equal(diagnostic.owner?.state, "live");
  assert.equal(diagnostic.recovery?.eligible, true);
  assert.equal(diagnostic.recovery?.requires_owner_stop_verification, false);
  assert.equal((await readAuthorizedLeaseSnapshotReadOnly(f.data, targetId))?.state, "held");

  const recovered = await store.recoverStaleLease(diagnostic.recovery!.args);
  assert.equal(recovered.released_resource_leases, 1);
  assert.equal((await readAuthorizedLeaseSnapshotReadOnly(f.data, operationId))?.state, "released");
  assert.equal((await readAuthorizedLeaseSnapshotReadOnly(f.data, targetId))?.state, "released");
  assert.equal((await readAuthorizedLease(f.data, sourceId)).leaseToken, "replacement-source");
  assert.equal((await store.recoverStaleLease(diagnostic.recovery!.args)).released_resource_leases, 0);
  await revertFixtureRelease(targetId);
  const residual = (await store.status(args)).operation_lease!;
  assert.equal(residual.state, "released");
  assert.equal(residual.recovery?.eligible, true);
  assert.equal((await store.recoverStaleLease(residual.recovery!.args)).released_resource_leases, 1);
  assert.equal(await git(f.target, "rev-parse", "HEAD"), before);
  assert.equal((await store.back(args)).revision, merged.revision);
  await assert.rejects(() => store.recoverStaleLease(diagnostic.recovery!.args), /generation owner or token mismatch/);
  assert.deepEqual(gates, ["trusted build"]);
});

test("an older live merge operation stays held without exact terminal evidence", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const f = await abandonedMerge({ ownerPid: process.pid, ownerHost: hostname() });
  t.mock.timers.tick(7 * 24 * 60 * 60 * 1000);
  const diagnostic = (await f.store.status(f.statusArgs)).operation_lease!;
  assert.equal(diagnostic.state, "held");
  assert.equal(diagnostic.recovery?.eligible, false);
  await assert.rejects(() => f.store.recoverStaleLease(diagnostic.recovery!.args), /still active/);
  await assert.rejects(() => f.store.back(f.statusArgs), /already leased/);
  assert.equal((await readAuthorizedLeaseSnapshotReadOnly(f.data, f.leaseId))?.state, "held");
});

test("a replaced Prep operation cannot publish a finished gate or overwrite the signed checkpoint", async () => {
  const f = await fixture();
  await commit(f.source, "task.txt", "task\n");
  const entered = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>();
  const store = new MergeWorkflowStore(f.data, async () => { entered.resolve(); await finish.promise; return ok; });
  const prepping = store.prep(f.args);
  const rejected = assert.rejects(prepping, /merge lease authority changed/);
  try {
    await Promise.race([entered.promise, prepping]);
    const files = await readdir(path.join(f.data, "merge-revisions"));
    const mergeId = files.find(file => file.endsWith("-0.json"))!.slice(0, -"-0.json".length);
    const leaseId = createHash("sha256").update(`merge-operation\0${mergeId}`).digest("hex");
    const old = await readAuthorizedLease(f.data, leaseId);
    await releaseAuthorizedLease(f.data, leaseId, mergeId, old.leaseToken);
    await acquireAuthorizedLease(f.data, leaseId, { ...old, leaseToken: "replacement-operation" });
    finish.resolve();
    await rejected;
    assert.deepEqual(await readdir(path.join(f.data, "merge-revisions")), files);
    assert.equal((await readAuthorizedLease(f.data, leaseId)).leaseToken, "replacement-operation");
  } finally {
    finish.resolve();
    await rejected;
  }
});

test("public recovery status discovers a stopped separate process and resumes without confirmation", async t => {
  const f = await abandonedMerge({ ownerPid: await stoppedOwnerPid(t), ownerHost: hostname() });
  const ledger = path.join(f.data, "merge-revisions", `${f.ready.merge_id}-${f.ready.revision}.json`), before = await readFile(ledger, "utf8");
  const sourceHead = await git(f.source, "rev-parse", "HEAD"), targetHead = await git(f.target, "rev-parse", "HEAD");
  const status = await f.store.status(f.statusArgs), lease = status.operation_lease!;
  assert.equal(lease.state, "held"); assert.equal(lease.owner!.state, "stopped");
  assert.equal(lease.owner!.host, hostname()); assert.equal(lease.recovery!.eligible, true);
  assert.equal(lease.recovery!.next_tool, "captain_recover_merge_lease");
  assert.equal(lease.recovery!.requires_owner_stop_verification, false);
  assert.deepEqual(lease.recovery!.args, { ...f.args, merge_id: f.ready.merge_id, expected_revision: f.ready.revision, expected_lease_token: f.leaseToken });
  assert.equal((await readAuthorizedLease<any>(f.data, f.leaseId)).leaseToken, f.leaseToken);
  await f.store.recoverStaleLease(lease.recovery!.args);
  assert.equal(await readFile(ledger, "utf8"), before);
  assert.equal(await git(f.source, "rev-parse", "HEAD"), sourceHead); assert.equal(await git(f.target, "rev-parse", "HEAD"), targetHead);
  assert.deepEqual(f.gates, ["trusted build"]);
  assert.equal((await f.store.status(f.statusArgs)).operation_lease!.state, "released");
  assert.equal((await f.store.prep({ ...f.args, merge_id: f.ready.merge_id })).revision, f.ready.revision);
  assert.equal((await f.store.back(f.statusArgs)).state, "merged"); assert.deepEqual(f.gates, ["trusted build"]);
});

test("public recovery status protects a live separate owner process", async () => {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { windowsHide: true, stdio: "ignore" });
  await once(child, "spawn");
  try {
    const f = await abandonedMerge({ ownerPid: child.pid, ownerHost: hostname() });
    const lease = (await f.store.status(f.statusArgs)).operation_lease!;
    assert.equal(lease.owner!.state, "live"); assert.equal(lease.recovery!.eligible, false);
    assert.match(lease.recovery!.reason, /still active/);
    await assert.rejects(() => f.store.recoverStaleLease({ ...lease.recovery!.args, confirm_owner_stopped: true }), /still active/);
    assert.equal((await readAuthorizedLease<any>(f.data, f.leaseId)).leaseToken, f.leaseToken);
  } finally { const closed = once(child, "close"); child.kill(); await closed; }
});

for (const [owner, state, reason] of [
  [{}, "legacy", /independently verify/],
  [{ ownerPid: 1, ownerHost: "another-host.invalid" }, "foreign_host", /another host/],
  [{ ownerPid: -1, ownerHost: hostname() }, "unknown", /invalid/],
] as const) test(`public recovery status reports ${state} owner without inventing verification`, async () => {
  const f = await abandonedMerge(owner), lease = (await f.store.status(f.statusArgs)).operation_lease!;
  assert.equal(lease.owner!.state, state); assert.equal(lease.recovery!.eligible, false);
  assert.equal(lease.recovery!.requires_owner_stop_verification, state === "legacy");
  assert.match(lease.recovery!.reason, reason); assert.equal(lease.recovery!.args.confirm_owner_stopped, undefined);
  await assert.rejects(() => f.store.recoverStaleLease(lease.recovery!.args), /confirm|another host|invalid/);
  assert.equal((await readAuthorizedLease<any>(f.data, f.leaseId)).leaseToken, f.leaseToken);
  if (state === "legacy") await f.store.recoverStaleLease({ ...lease.recovery!.args, confirm_owner_stopped: true });
});

test("public recovery status refuses foreign sessions and source target identity mismatches", async () => {
  const f = await abandonedMerge();
  await assert.rejects(() => f.store.status({ ...f.statusArgs, session_id: "foreign" }), /session/);
  await assert.rejects(() => f.store.status({ ...f.statusArgs, source_worktree: f.target }), /identity/);
  const lease = (await f.store.status(f.statusArgs)).operation_lease!;
  await assert.rejects(() => f.store.recoverStaleLease({ ...lease.recovery!.args, target_worktree: f.source, confirm_owner_stopped: true }), /identity/);
  await releaseAuthorizedLease(f.data, f.leaseId, f.ready.merge_id, f.leaseToken);
  await acquireAuthorizedLease(f.data, f.leaseId, { intentId: f.ready.merge_id, sessionId: "foreign", operation: "integration", leaseToken: "foreign-fixture-token" });
  await assert.rejects(() => f.store.status(f.statusArgs), /owner|operation|session/);
});

test("public recovery status cannot release a rotated lease generation", async () => {
  const f = await abandonedMerge(), args = (await f.store.status(f.statusArgs)).operation_lease!.recovery!.args;
  await releaseAuthorizedLease(f.data, f.leaseId, f.ready.merge_id, f.leaseToken);
  await acquireAuthorizedLease(f.data, f.leaseId, { intentId: f.ready.merge_id, sessionId: f.args.session_id, operation: "integration", leaseToken: "rotated-fixture-token" });
  await assert.rejects(() => f.store.recoverStaleLease({ ...args, confirm_owner_stopped: true }), /generation|token/);
  assert.equal((await readAuthorizedLease<any>(f.data, f.leaseId)).leaseToken, "rotated-fixture-token");
});

for (const changed of ["source-branch", "target-head"] as const) test(`public recovery checks actual ${changed} binding before releasing leases`, async () => {
  const f = await abandonedMerge(), args = (await f.store.status(f.statusArgs)).operation_lease!.recovery!.args;
  const target = f.ready.target_binding, branchLeaseId = createHash("sha256").update(`${path.resolve(target.commonGitDir)}\0refs/heads/${target.branch}`.toLowerCase()).digest("hex");
  await acquireAuthorizedLease(f.data, branchLeaseId, { intentId: f.ready.merge_id, sessionId: f.args.session_id, operation: "integration-branch", leaseToken: "fixture-target-generation", commonGitDir: target.commonGitDir, targetBranch: target.branch, targetOid: target.head });
  if (changed === "source-branch") await git(f.source, "switch", "-c", "replacement-source");
  else await commit(f.target, "moved.txt", "foreign movement\n");
  const ledger = path.join(f.data, "merge-revisions", `${f.ready.merge_id}-${f.ready.revision}.json`), before = await readFile(ledger, "utf8");
  await assert.rejects(() => f.store.recoverStaleLease({ ...args, confirm_owner_stopped: true }), /binding|diverged/);
  assert.equal((await readAuthorizedLease<any>(f.data, f.leaseId)).leaseToken, f.leaseToken);
  assert.equal((await readAuthorizedLease<any>(f.data, branchLeaseId)).leaseToken, "fixture-target-generation");
  assert.equal(await readFile(ledger, "utf8"), before); assert.deepEqual(f.gates, ["trusted build"]);
});

test("public recovery permits the exact already integrated target without repeating gates", async t => {
  const f = await abandonedMerge({ ownerPid: await stoppedOwnerPid(t), ownerHost: hostname() });
  await git(f.target, "merge", "--ff-only", f.ready.ready_inputs!.source.head);
  const status = await f.store.status(f.statusArgs);
  assert.equal(status.receipt_valid, true);
  await f.store.recoverStaleLease(status.operation_lease!.recovery!.args);
  assert.equal((await f.store.back(f.statusArgs)).state, "merged"); assert.deepEqual(f.gates, ["trusted build"]);
});
