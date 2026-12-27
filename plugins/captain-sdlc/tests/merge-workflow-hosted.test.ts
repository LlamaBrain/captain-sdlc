import assert from "node:assert/strict";
import test from "node:test";
import { stoppedOwnerPid } from "./fixtures/stopped-owner.js";
import { createHash } from "node:crypto";
import { access, readFile, readdir, rm } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import path from "node:path";
import { acquireAuthorizedLease, readAuthorizedLeaseSnapshotReadOnly, releaseAuthorizedLease } from "../src/authority.js";
import { LifecycleStore } from "../src/lifecycle.js";
import { MergeWorkflowStore } from "../src/merge-workflow.js";
import { git, ok, fixture, commit } from "./fixtures/merge-workflow.js";

for (const scenario of ["disabled", "missing correlation", "revoked", "exact correlation", "check rerun", "destination changes", "stopped handoff"] as const)
test(`shared hosted external prepare: ${scenario}`, async t => {
  const repository = { id: 4431, fullName: "fixture/captain" };
  const f = await fixture("low", true, repository, true, undefined, tmpdir(),
    { automation_mode: "shared", allow_captain_merge: false, allow_external_retirement: scenario !== "disabled", prune_remote_ref: true });
  t.after(async () => {
    assert.equal(path.dirname(f.container), path.resolve(tmpdir()));
    assert.match(path.basename(f.container), /^captain-merge-/);
    await rm(f.container, { recursive: true });
  });
  await commit(f.source, "task.txt", "external reviewed change\n");
  const head = await git(f.source, "rev-parse", "HEAD");
  const base = await git(f.target, "rev-parse", "HEAD");
  const request = { mode: "prepare-external" as const, pull_request: 7 };
  let landed: string | null = null;
  let hostedTarget: string | undefined;
  let putCalls = 0;
  let checksAllowed = false;
  let checkId = 4433;
  const host = {
    readPullRequest: async () => ({
      number: 7, state: landed ? "closed" as const : "open" as const, merged: Boolean(landed), landed, draft: false,
      source: { repository, ref: "refs/heads/task", head },
      target: { repository, ref: "refs/heads/main", head: await git(f.target, "rev-parse", "HEAD") },
    }),
    readBranchHead: async () => hostedTarget ?? git(f.target, "rev-parse", "HEAD"),
    readTopicHead: async () => head,
    listOpenPullRequests: async () => [],
    assertRequiredChecks: async (_repository: unknown, checkHead: string) => {
      assert.equal(checkHead, head);
      if (!checksAllowed) throw new Error("Fixture hosted check did not pass");
      return [{ name: "fixture-ci", appId: 4432, id: scenario === "check rerun" ? checkId++ : checkId, head }];
    },
    mergeSquash: async () => { putCalls++; throw new Error("Shared preparation cannot send PUT"); },
  };
  const runner = async () => ok;
  const lifecycle = new LifecycleStore(f.data, runner);
  const store = new MergeWorkflowStore(f.data, runner, host);
  const ready = await store.prep(f.args);
  const args = { merge_id: ready.merge_id, session_id: f.args.session_id };
  if (scenario === "disabled") {
    await assert.rejects(store.back({ ...args, hosted: request }), /committed destination policy does not authorize/i);
    assert.equal((await store.status(args)).state, "ready");
    assert.equal(putCalls, 0);
    return;
  }
  await assert.rejects(store.back({ ...args, hosted: request }), /approval.*unavailable/i);
  await lifecycle.recordUserAuthorization({ projectRoot: f.source, sessionId: f.args.session_id, turnId: "external-approval",
    prompt: "merge to main", source: "client-adapter" });
  await assert.rejects(store.back({ ...args, hosted: request }), /check did not pass/i);
  await assert.rejects(store.back({ ...args, hosted: { pull_request: 7, title: "fix: direct", message: "" } }), /does not authorize/i);
  checksAllowed = true;
  const armed = await store.back({ ...args, hosted: request });
  assert.equal(armed.state, "integrating");
  const trailer = armed.hosted_handoff?.append_to_squash_body;
  assert.match(trailer ?? "", /^Captain-Retirement: [a-f0-9]{64}$/);
  assert.equal(armed.hosted_handoff?.pull_request, 7);
  assert.equal(await git(f.target, "rev-parse", "HEAD"), base);
  assert.equal(await git(f.source, "rev-parse", "HEAD"), head);
  assert.equal(putCalls, 0);
  const pending = await store.status(args);
  assert.equal(pending.hosted_handoff, undefined);
  assert.ok(!JSON.stringify(pending).includes(trailer!));
  await assert.rejects(store.back({ ...args, session_id: "other-session", hosted: request }), /session ownership mismatch/i);
  await assert.rejects(store.back({ ...args, hosted: { ...request, pull_request: 8 } }), /does not match the signed hosted PR/i);
  assert.equal((await store.back({ ...args, hosted: request })).hosted_handoff?.append_to_squash_body, trailer);
  const before = await store.resumeRepositoryRetirements(ready.source_binding.commonGitDir, f.target);
  assert.equal(before[0].state, "pending");
  assert.match(before[0].next_action ?? "", /awaiting external squash/i);
  assert.ok(!JSON.stringify(before).includes(trailer!));
  await access(f.source);
  if (scenario === "check rerun") {
    checksAllowed = false;
    const fresh = new MergeWorkflowStore(f.data, runner, host);
    const blocked = await fresh.resumeRepositoryRetirements(ready.source_binding.commonGitDir, f.target);
    assert.equal(blocked[0].state, "blocked");
    assert.match(blocked[0].reason ?? "", /check did not pass/i);
    assert.match(blocked[0].next_action ?? "", /check/i);
    checksAllowed = true;
    assert.equal((await fresh.back({ ...args, hosted: request })).hosted_handoff?.append_to_squash_body, trailer);
    await access(f.source);
    assert.equal(putCalls, 0);
    return;
  }
  if (scenario === "destination changes") {
    const tree = await git(f.target, "rev-parse", `${base}^{tree}`);
    const fresh = new MergeWorkflowStore(f.data, runner, host);
    hostedTarget = await git(f.target, "commit-tree", tree, "-m", "diverged hosted target");
    await assert.rejects(fresh.back({ ...args, hosted: request }), /destination.*approved base/i);
    const blocked = await fresh.resumeRepositoryRetirements(ready.source_binding.commonGitDir, f.target);
    assert.equal(blocked[0].state, "blocked");
    assert.match(blocked[0].reason ?? "", /destination.*approved base/i);
    assert.match(blocked[0].next_action ?? "", /prep|destination/i);
    hostedTarget = await git(f.target, "commit-tree", tree, "-p", base, "-m", "valid hosted target descendant");
    assert.equal((await fresh.back({ ...args, hosted: request })).hosted_handoff?.append_to_squash_body, trailer);
    const pending = await fresh.resumeRepositoryRetirements(ready.source_binding.commonGitDir, f.target);
    assert.equal(pending[0].state, "pending");
    assert.match(pending[0].next_action ?? "", /awaiting external squash/i);
    await access(f.source);
    assert.equal(putCalls, 0);
    return;
  }
  if (scenario === "stopped handoff") {
    const fresh = new MergeWorkflowStore(f.data, runner, host);
    await git(f.target, "commit", "--allow-empty", "-m", "valid local advancement while the PR remains open");
    const localTip = await git(f.target, "rev-parse", "HEAD");
    const hash = (value: string) => createHash("sha256").update(value).digest("hex");
    const operationId = hash(`merge-operation\0${ready.merge_id}`);
    const ownership = { intentId: ready.merge_id, sessionId: args.session_id, ownerHost: hostname() };
    const recovery = { ...f.args, ...args, expected_revision: armed.revision, expected_lease_token: "handoff-stopped" };
    await acquireAuthorizedLease(f.data, operationId,
      { ...ownership, operation: "integration", leaseToken: "handoff-live", ownerPid: process.pid });
    const liveRecord = await readAuthorizedLeaseSnapshotReadOnly(f.data, operationId);
    await assert.rejects(fresh.recoverStaleLease({ ...recovery, expected_lease_token: "handoff-live" }), /still active/i);
    assert.deepEqual(await readAuthorizedLeaseSnapshotReadOnly(f.data, operationId), liveRecord);
    await releaseAuthorizedLease(f.data, operationId, ready.merge_id, "handoff-live");

    const stopped = { ...ownership, ownerPid: await stoppedOwnerPid(t) };
    await acquireAuthorizedLease(f.data, operationId,
      { ...stopped, operation: "integration", leaseToken: recovery.expected_lease_token });
    const leaseIds = [operationId];
    for (const binding of [ready.source_binding, ready.target_binding]) {
      const id = hash(`${path.resolve(binding.commonGitDir)}\0refs/heads/${binding.branch}`.toLowerCase());
      leaseIds.push(id);
      await acquireAuthorizedLease(f.data, id, { ...stopped, operation: "integration-branch", leaseToken: `interrupted-${binding.branch}`,
        commonGitDir: binding.commonGitDir, targetBranch: binding.branch, targetOid: binding.head,
        mergeOperationToken: recovery.expected_lease_token });
    }
    const snapshots = () => Promise.all(leaseIds.map(id => readAuthorizedLeaseSnapshotReadOnly(f.data, id)));
    const held = await snapshots();
    const unchanged = async () => assert.deepEqual(await snapshots(), held);
    const recoveryFailure = async () => {
      const message = await fresh.recoverStaleLease(recovery).then(() => "", (error: Error) => error.message);
      assert.ok(message, "expected stopped lease recovery to preserve the original generation");
      await unchanged();
      return message;
    };
    const tree = await git(f.target, "rev-parse", `${base}^{tree}`);
    const unrelatedTarget = await git(f.target, "commit-tree", tree, "-m", "unrelated target identity");
    hostedTarget = unrelatedTarget;
    const blocked = await fresh.resumeRepositoryRetirements(ready.source_binding.commonGitDir, f.target);
    assert.equal(blocked[0].state, "blocked");
    await unchanged();
    hostedTarget = localTip;
    await git(f.target, "update-ref", "refs/heads/main", unrelatedTarget, localTip);
    const localFailure = await recoveryFailure();
    await git(f.target, "update-ref", "refs/heads/main", localTip, unrelatedTarget);
    checksAllowed = false;
    const checkFailure = await recoveryFailure();
    checksAllowed = true;
    await git(f.target, "switch", "-c", "replacement-target-branch");
    const branchFailure = await recoveryFailure();
    await git(f.target, "switch", "main");
    const report = await fresh.resumeRepositoryRetirements(ready.source_binding.commonGitDir, f.target);
    const resumed = report.find(item => item.merge_id === ready.merge_id);
    assert.equal(resumed?.state, "pending", JSON.stringify(resumed));
    assert.match(blocked[0].reason ?? "", /destination.*approved base/i);
    assert.match(localFailure, /local.*target.*approved base/i);
    assert.match(checkFailure, /check did not pass/i);
    assert.match(branchFailure, /branch/i);
    const released = await snapshots();
    assert.deepEqual(released.map(item => item?.state), ["released", "released", "released"]);
    const after = await fresh.back({ ...args, hosted: request });
    assert.equal(after.revision, armed.revision);
    assert.equal(after.hosted_handoff?.append_to_squash_body, trailer);
    assert.equal(await git(f.target, "rev-parse", "HEAD"), localTip);
    await access(f.source);
    assert.equal(putCalls, 0);
    return;
  }
  if (scenario === "revoked") {
    await lifecycle.recordUserAuthorization({ projectRoot: f.source, sessionId: f.args.session_id, turnId: "external-revocation",
      prompt: "do not merge to main", source: "client-adapter" });
    await assert.rejects(store.back({ ...args, hosted: request }), /approval.*revoked/i);
  }

  await git(f.target, "merge", "--squash", head);
  if (scenario === "missing correlation") {
    await git(f.target, "commit", "-m", "fix: uncorrelated matching squash");
    landed = await git(f.target, "rev-parse", "HEAD");
    const unverified = await store.resumeRepositoryRetirements(ready.source_binding.commonGitDir, f.target);
    assert.equal(unverified[0].state, "blocked");
    assert.match(unverified[0].reason ?? "", /exact single merge correlation trailer/);
    assert.equal((await store.status(args)).state, "integrating");
    await access(f.source);
    assert.equal(putCalls, 0);
    return;
  }
  await git(f.target, "commit", "-m", "fix: external reviewed merge", "-m", trailer!);
  landed = await git(f.target, "rev-parse", "HEAD");
  await commit(f.target, "other.txt", "unrelated target advancement\n");
  const fresh = new MergeWorkflowStore(f.data, runner, host);
  await fresh.resumeRepositoryRetirements(ready.source_binding.commonGitDir, f.target);
  const complete = await fresh.status(args);
  assert.equal(complete.integrated_head, landed);
  assert.equal(complete.receipt_valid, true);
  if (scenario === "revoked") {
    assert.equal(complete.retirement?.state, "blocked");
    assert.match(complete.retirement?.reason ?? "", /approval.*revoked/i);
    await access(f.source);
    assert.equal(putCalls, 0);
    return;
  }
  assert.equal(complete.retirement?.state, "complete");
  assert.equal(complete.hosted_handoff, undefined);
  assert.equal(complete.ref_retirement, undefined);
  await assert.rejects(access(f.source), { code: "ENOENT" });
  assert.equal(await git(f.target, "rev-parse", "refs/heads/task"), head);
  assert.equal(putCalls, 0);
});

for (const pruneLocal of [false, true]) {
test(`hosted Back persists authority before a lost response and retires on fresh repository startup (prune local: ${pruneLocal})`, async t => {
  const repository = { id: 4431, fullName: "fixture/captain" };
  const f = await fixture("low", true, repository, pruneLocal);
  t.after(async () => {
    assert.equal(path.dirname(f.container), path.resolve(tmpdir()));
    assert.ok(path.basename(f.container).startsWith("captain-merge-"));
    await rm(f.container, { recursive: true });
  });
  await commit(f.source, "task.txt", "hosted change\n");
  const approvedHead = await git(f.source, "rev-parse", "HEAD");
  let landed: string | undefined;
  let calls = 0;
  let mergeId: string;
  const host = {
    readPullRequest: async () => ({
      number: 7, state: landed ? "closed" as const : "open" as const, merged: Boolean(landed), landed, draft: false,
      source: { repository, ref: "refs/heads/task", head: approvedHead },
      target: { repository, ref: "refs/heads/main" }
    }),
    readBranchHead: async () => git(f.target, "rev-parse", "HEAD"),
    readTopicHead: async () => approvedHead,
    listOpenPullRequests: async () => [],
    assertRequiredChecks: async (_repository: unknown, head: string) => {
      assert.equal(head, approvedHead);
      return [{ name: "fixture-ci", appId: 4432, id: 4433, head }];
    },
    mergeSquash: async (request: { commitTitle: string; commitMessage: string }) => {
      calls++;
      const journal = path.join(f.data, "merge-revisions");
      const records = (await readdir(journal)).filter(name => name.startsWith(mergeId + "-"));
      const latest = records.sort((a, b) => a.localeCompare(b, "en", { numeric: true })).at(-1)!;
      const { payload } = JSON.parse(await readFile(path.join(journal, latest), "utf8"));
      assert.equal(payload.state, "integrating");
      assert.equal(payload.retirement_authorization.source_head, approvedHead);
      assert.equal(payload.retirement_authorization.hosted.number, 7);
      await git(f.target, "merge", "--squash", approvedHead);
      await git(f.target, "commit", "-m", request.commitTitle, "-m", request.commitMessage);
      landed = await git(f.target, "rev-parse", "HEAD");
      throw new Error("Host accepted the squash before the response was lost");
    }
  };
  const runner = async () => ok;
  await new LifecycleStore(f.data, runner).recordUserAuthorization({ projectRoot: f.source,
    sessionId: f.args.session_id, turnId: "hosted-approval", prompt: "merge to main", source: "client-adapter" });
  const original = new MergeWorkflowStore(f.data, runner, host);
  const ready = await original.prep(f.args);
  mergeId = ready.merge_id;
  const args = { session_id: f.args.session_id, merge_id: mergeId };
  const back = await original.back({ ...args, hosted: { pull_request: 7, title: "fix: integrate task", message: "Scoped hosted proof" } });
  assert.ok(landed);
  assert.equal(back.state, "integrating");
  assert.ok(!JSON.stringify(back).includes("Captain-Retirement:"));
  await access(f.source);
  await commit(f.target, "later.txt", "unrelated destination advancement\n");
  const latest = await git(f.target, "rev-parse", "HEAD");
  const fresh = new MergeWorkflowStore(f.data, runner, host);
  if (!pruneLocal) {
    const readPullRequest = host.readPullRequest;
    host.readPullRequest = async () => { throw new Error("Hosted PR read denied for the configured account"); };
    const blocked = await fresh.resumeRepositoryRetirements(ready.source_binding.commonGitDir, f.target);
    assert.equal(blocked[0]?.state, "blocked");
    assert.match(blocked[0]?.reason ?? "", /Hosted PR read denied for the configured account/);
    assert.match(blocked[0]?.next_action ?? "", /resolve|retry/i);
    await access(f.source);
    assert.equal(calls, 1);
    host.readPullRequest = readPullRequest;
  }
  await fresh.resumeRepositoryRetirements(ready.source_binding.commonGitDir, f.target);
  assert.equal(calls, 1);
  await assert.rejects(access(f.source), { code: "ENOENT" });
  const result = await fresh.status(args);
  assert.equal(result.state, "merged");
  assert.equal(result.integrated_head, landed);
  assert.equal(result.retirement?.state, "complete");
  if (pruneLocal) {
    assert.equal(result.ref_retirement?.local?.state, "retired");
    await assert.rejects(git(f.target, "show-ref", "--verify", "refs/heads/task"));
  } else {
    assert.equal(await git(f.target, "rev-parse", "refs/heads/task"), approvedHead);
  }
  assert.equal(await git(f.target, "rev-parse", "HEAD"), latest);
  assert.deepEqual(await fresh.resumeRepositoryRetirements(ready.source_binding.commonGitDir), []);
});
}
