import assert from "node:assert/strict";
import test from "node:test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createHash } from "node:crypto";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { hostname } from "node:os";
import path from "node:path";
import { acquireAuthorizedLease, putAuthorizedOnceExact, readAuthorizedLeaseSnapshotReadOnly, readAuthorizedReadOnly, releaseAuthorizedLease, writeAuthorized } from "../src/authority.js";
import { LifecycleStore } from "../src/lifecycle.js";
import { git, oldIntent, fixture, tree, recovery } from "./fixtures/branch-lease-recovery.js";

test("orphan diagnosis is read-only and returns exact opaque selectors without private owner data", async t => {
  const f = await fixture(t), before = await tree(f.container), diagnosis = await f.store.diagnose(f.args);
  assert.deepEqual(await tree(f.container), before);
  assert.equal(diagnosis.read_only, true); assert.equal(diagnosis.eligible, true); assert.equal(diagnosis.reason, "unclaimed_legacy_branch_reservation");
  assert.equal(diagnosis.lease.intent_id, oldIntent); assert.equal(diagnosis.lease.revision, 0);
  assert.equal(diagnosis.recovery?.next_tool, "captain_repossess_branch_lease");
  assert.equal(diagnosis.recovery?.args.expected_head, await git(f.target, "rev-parse", "HEAD"));
  assert.doesNotMatch(JSON.stringify(diagnosis), /private-fixture-token|leaseToken|authority.key/);
});

for (const legacyStorage of [false, true]) test(`orphan release preserves dirty Git/index/raw files with ${legacyStorage ? "legacy storage" : "revisioned storage"}`, async t => {
  const f = await fixture(t, legacyStorage);
  await writeFile(path.join(f.target, "product.txt"), "staged user work\n"); await git(f.target, "add", "product.txt");
  await writeFile(path.join(f.target, "product.txt"), "unstaged user work\n"); await writeFile(path.join(f.target, "loose.txt"), "untracked kept\n");
  const before = await tree(f.target), args = await recovery(f), receipt = await f.store.repossess(args);
  assert.equal(receipt.state, "released"); assert.equal(receipt.old_intent_id, oldIntent);
  assert.deepEqual(await tree(f.target), before);
  assert.equal((await readAuthorizedLeaseSnapshotReadOnly(f.data, f.leaseId))?.state, "released");
  const after = await tree(f.data); assert.deepEqual(await f.store.repossess(args), receipt); assert.deepEqual(await tree(f.data), after);
  assert.doesNotMatch(JSON.stringify(receipt), /private-fixture-token|leaseToken/);
});

test("stale opaque selector or changed target HEAD refuses without authority mutation", async t => {
  const f = await fixture(t), args = await recovery(f), before = await tree(f.data);
  await assert.rejects(f.store.repossess({ ...args, resource_generation: "f".repeat(64) }), /generation|selector/);
  assert.deepEqual(await tree(f.data), before);
  await writeFile(path.join(f.target, "product.txt"), "new committed head\n"); await git(f.target, "commit", "-am", "external advance");
  await assert.rejects(f.store.repossess(args), /HEAD|head|binding/);
  assert.deepEqual(await tree(f.data), before);
});

test("ABA replacement with reused private token cannot be released by old recovery", async t => {
  const f = await fixture(t), args = await recovery(f);
  await releaseAuthorizedLease(f.data, f.leaseId, oldIntent, f.payload.leaseToken); await acquireAuthorizedLease(f.data, f.leaseId, f.payload);
  const before = await tree(f.data); await assert.rejects(f.store.repossess(args), /generation|selector/);
  assert.deepEqual(await tree(f.data), before); assert.equal((await readAuthorizedLeaseSnapshotReadOnly(f.data, f.leaseId))?.state, "held");
});

test("known live or foreign lease ownership refuses even with explicit human direction", async t => {
  const f = await fixture(t);
  await releaseAuthorizedLease(f.data, f.leaseId, oldIntent, f.payload.leaseToken);
  await acquireAuthorizedLease(f.data, f.leaseId, { ...f.payload, sessionId: "other-session", ownerPid: process.pid, ownerHost: "owner-host", operation: "integration-branch" });
  const before = await tree(f.container), diagnosis = await f.store.diagnose(f.args);
  assert.equal(diagnosis.eligible, false); assert.equal(diagnosis.reason, "owner_metadata_present");
  assert.equal(diagnosis.recovery, undefined); assert.deepEqual(await tree(f.container), before);
});

for (const [bucket, value] of [
  ["intents", { intentId: oldIntent, sessionId: "old-session", projectRoot: "fixture" }],
  ["begin-operations", { schemaVersion: 1, intentId: oldIntent, operationToken: "old-operation" }],
  ["runs", { intentId: oldIntent, phase: "implement", status: "running" }],
  ["active", { intentId: oldIntent, operationToken: "private-operation" }],
] as const) test(`surviving signed ${bucket} progress is protected`, async t => {
  const f = await fixture(t); await putAuthorizedOnceExact(f.data, bucket, bucket === "active" ? "old-session" : oldIntent, value);
  const before = await tree(f.container), diagnosis = await f.store.diagnose(f.args);
  assert.equal(diagnosis.eligible, false); assert.equal(diagnosis.reason, "surviving_authority"); assert.equal(diagnosis.recovery, undefined);
  assert.deepEqual(await tree(f.container), before); assert.doesNotMatch(JSON.stringify(diagnosis), /private-operation|old-session/);
});

test("surviving old task worktree or branch refuses adoption", async t => {
  const f = await fixture(t), task = path.join(f.container, "old-worktree");
  await git(f.target, "worktree", "add", "-b", `captain/${oldIntent}`, task);
  const diagnosis = await f.store.diagnose(f.args); assert.equal(diagnosis.eligible, false); assert.equal(diagnosis.reason, "surviving_task_workspace");
});

test("unfinished target Git operation and regressed signed lease tail fail closed", async t => {
  const f = await fixture(t), mergeHead = path.join(f.commonGitDir, "MERGE_HEAD"); await writeFile(mergeHead, await git(f.target, "rev-parse", "HEAD"));
  await assert.rejects(f.store.diagnose(f.args), /unfinished Git/); await unlink(mergeHead);
  await releaseAuthorizedLease(f.data, f.leaseId, oldIntent, f.payload.leaseToken);
  await unlink(path.join(f.data, "lease-revisions", `${f.leaseId}-1.json`));
  await assert.rejects(f.store.diagnose(f.args), /tail regressed|watermark/);
});

test("missing-tail run evidence cannot be mistaken for orphan absence", async t => {
  const f = await fixture(t); await putAuthorizedOnceExact(f.data, "run-watermarks", `${oldIntent}-2`, { intentId: oldIntent, runId: "old-run", revision: 2, runSha256: "a".repeat(64) });
  await assert.rejects(f.store.diagnose(f.args), /tail regressed|missing|watermark/);
});

test("repossessed intent is fenced from later Begin reservation even if issuance returns", async t => {
  const f = await fixture(t); await f.store.repossess(await recovery(f));
  const lifecycle = new LifecycleStore(f.data, async () => ({ exitCode: 0, stdout: "", stderr: "" }));
  await lifecycle.markIntent({ intentId: oldIntent, sessionId: "old-session", turnId: "old-turn", projectRoot: f.target, prompt: "old request" });
  await assert.rejects(lifecycle.reserveBegin({ intentId: oldIntent, objective: "old request", projectRoot: f.target }), /repossessed|revoked/);
});

test("explicit authorization is necessary and stale replay protects a replacement lease", async t => {
  const f = await fixture(t), args = await recovery(f), before = await tree(f.data);
  await assert.rejects(f.store.repossess({ ...args, user_authorization: "" }), /authorization/); assert.deepEqual(await tree(f.data), before);
  await f.store.repossess(args); await acquireAuthorizedLease(f.data, f.leaseId, { intentId: "intent-new-owner", leaseToken: "new-private-token" });
  const after = await tree(f.data); await assert.rejects(f.store.repossess(args), /generation|owner/); assert.deepEqual(await tree(f.data), after);
});

test("post-tombstone progress and replacement races leave the branch reservation held", async t => {
  const f = await fixture(t), args = await recovery(f);
  const store = new f.BranchLeaseRecoveryStore(f.data, { afterTombstone: async () => {
    await putAuthorizedOnceExact(f.data, "begin-operations", oldIntent, { intentId: oldIntent, operationToken: "race-operation" });
  } });
  await assert.rejects(store.repossess(args), /surviving_authority/);
  assert.equal((await readAuthorizedLeaseSnapshotReadOnly(f.data, f.leaseId))?.state, "held");
  const lifecycle = new LifecycleStore(f.data, async () => ({ exitCode: 0, stdout: "", stderr: "" }));
  await assert.rejects(lifecycle.reserveBegin({ intentId: oldIntent, objective: "old request", projectRoot: f.target }), /repossessed|revoked/);
});

test("held old Begin attempt gate is protected and diagnosis never releases it", async t => {
  const f = await fixture(t), gate = `begin-attempt-${createHash("sha256").update(oldIntent).digest("hex")}`;
  await acquireAuthorizedLease(f.data, gate, { intentId: oldIntent, leaseToken: "live-attempt-private-token", operation: "begin-attempt" });
  const before = await tree(f.container), diagnosis = await f.store.diagnose(f.args);
  assert.equal(diagnosis.eligible, false); assert.equal(diagnosis.reason, "surviving_authority"); assert.deepEqual(await tree(f.container), before);
});

test("signed orphan release can be followed by ordinary Merge Prep without a new worktree", async t => {
  const f = await fixture(t), source = path.join(f.container, "retained-source");
  await mkdir(path.join(f.target, ".captain-sdlc"));
  await writeFile(path.join(f.target, ".captain-sdlc", "codex-policy.json"), JSON.stringify({ profile: "low", visualRequired: false, commands: { build: "build fixture", ticket: "ticket fixture", "feature-smoke": "smoke fixture", "affected-regression": "affected fixture", "super-smoke": "strict fixture" } }));
  await writeFile(path.join(f.target, ".captain-sdlc", "merge-policy.json"), JSON.stringify({ schema_version: 1, strictness: "low" }));
  await git(f.target, "add", "."); await git(f.target, "commit", "-m", "fixture policy");
  await git(f.target, "worktree", "add", "-b", "retained-task", source);
  const listing = await git(f.target, "worktree", "list", "--porcelain");
  await f.store.repossess(await recovery(f));
  const { MergeWorkflowStore } = await import("../src/merge-workflow.js");
  const store = new MergeWorkflowStore(f.data, async () => ({ exitCode: 0, stdout: "pass", stderr: "" }));
  const ready = await store.prep({ source_worktree: source, target_worktree: f.target, target_branch: "main", session_id: "session-current" });
  assert.equal(ready.state, "ready"); assert.equal(ready.source_worktree, source); assert.equal(ready.target_worktree, f.target);
  assert.equal(await git(f.target, "worktree", "list", "--porcelain"), listing);
});

test("raw legacy lease requires authenticated resource binding and rejects signed filename replay", async t => {
  const f = await fixture(t, true);
  for (const payload of [{ intentId: oldIntent, leaseToken: "private-fixture-token" }, { ...f.payload, targetBranch: "wrong-branch" }, { ...f.payload, commonGitDir: path.join(f.container, "another-repository") }, { ...f.payload, targetOid: "f".repeat(40) }]) {
    await writeAuthorized(f.data, "leases", f.leaseId, payload);
    const before = await tree(f.container), diagnosis = await f.store.diagnose(f.args);
    assert.equal(diagnosis.eligible, false); assert.match(diagnosis.reason, /binding|unbound_legacy/); assert.deepEqual(await tree(f.container), before);
  }
});

test("issuance receipt alone protects an issued intent and another active task protects target", async t => {
  const f = await fixture(t);
  await putAuthorizedOnceExact(f.data, "intent-issuance", "issuance-fixture", { request: { sessionId: "original-private-session" }, intent: { intentId: oldIntent } });
  assert.equal((await f.store.diagnose(f.args)).reason, "surviving_authority");
  await unlink(path.join(f.data, "intent-issuance", "issuance-fixture.json"));
  await putAuthorizedOnceExact(f.data, "runs", "intent-other-task", { intentId: "intent-other-task", phase: "implement", status: "running", worktreePath: f.target, branch: "main", commonGitDir: f.commonGitDir });
  const result = await f.store.diagnose(f.args); assert.equal(result.eligible, false); assert.equal(result.reason, "active_worktree_owner");
  assert.doesNotMatch(JSON.stringify(result), /original-private-session|intent-other-task/);
});

test("repossession preserves dirt and staged index in the retained source checkout too", async t => {
  const f = await fixture(t), source = path.join(f.container, "retained-source");
  await git(f.target, "worktree", "add", "-b", "retained-task", source);
  await writeFile(path.join(source, "product.txt"), "source staged\n"); await git(source, "add", "product.txt");
  await writeFile(path.join(source, "product.txt"), "source unstaged\n"); await writeFile(path.join(source, "source-loose.txt"), "source loose\n");
  const before = await tree(source), index = await readFile(await git(source, "rev-parse", "--path-format=absolute", "--git-path", "index"));
  await f.store.repossess(await recovery(f));
  assert.deepEqual(await tree(source), before); assert.deepEqual(await readFile(await git(source, "rev-parse", "--path-format=absolute", "--git-path", "index")), index);
});

for (const stage of ["afterGuard", "afterTombstone", "afterLegacyRevision", "afterLegacyMigration", "afterRelease"] as const) test(`interrupted ${stage} is replayed with the identical signed selection`, async t => {
  const f = await fixture(t, stage.startsWith("afterLegacy")), args = await recovery(f), before = await tree(f.target);
  const failing = new f.BranchLeaseRecoveryStore(f.data, { [stage]: async () => { throw new Error("injected interruption"); } });
  await assert.rejects(failing.repossess(args), /injected interruption/);
  if (stage !== "afterLegacyRevision") assert.equal((await readAuthorizedLeaseSnapshotReadOnly(f.data, f.leaseId))?.state, stage === "afterRelease" ? "released" : "held");
  const diagnosed = await f.store.diagnose(f.args); assert.equal(diagnosed.eligible, true); assert.equal(diagnosed.reason, "repossession_interrupted");
  assert.equal((await f.store.repossess(args)).state, "released"); assert.deepEqual(await tree(f.target), before);
});

test("a repossession marker cannot be deleted behind its signed watermark", async t => {
  const f = await fixture(t), args = await recovery(f); await f.store.repossess(args);
  await unlink(path.join(f.data, "branch-lease-repossessions", `${oldIntent}.json`));
  const lifecycle = new LifecycleStore(f.data, async () => ({ exitCode: 0, stdout: "", stderr: "" }));
  await assert.rejects(lifecycle.reserveBegin({ intentId: oldIntent, objective: "old request", projectRoot: f.target }), /regressed|invalid/);
  await assert.rejects(f.store.repossess(args), /regressed|watermark/);
});

test("a paused task's planned target is not itself target-checkout ownership", async t => {
  const f = await fixture(t), source = path.join(f.container, "another-retained-task");
  await git(f.target, "worktree", "add", "-b", "another-retained-task", source);
  await putAuthorizedOnceExact(f.data, "runs", "intent-other-paused", { intentId: "intent-other-paused", phase: "implement", status: "paused", worktreePath: source, branch: "another-retained-task", targetBranch: "main", commonGitDir: f.commonGitDir });
  const before = await tree(source), diagnosed = await f.store.diagnose(f.args); assert.equal(diagnosed.eligible, true);
  await f.store.repossess(await recovery(f)); assert.deepEqual(await tree(source), before);
});

test("a completed actual merge ledger permits later orphan recovery without changing retained checkouts", async t => {
  const f = await fixture(t), source = path.join(f.container, "completed-source");
  await releaseAuthorizedLease(f.data, f.leaseId, oldIntent, f.payload.leaseToken);
  await mkdir(path.join(f.target, ".captain-sdlc"));
  await writeFile(path.join(f.target, ".captain-sdlc", "codex-policy.json"), JSON.stringify({ profile: "low", visualRequired: false, commands: { build: "build fixture", ticket: "ticket fixture", "feature-smoke": "smoke fixture", "affected-regression": "affected fixture", "super-smoke": "strict fixture" } }));
  await writeFile(path.join(f.target, ".captain-sdlc", "merge-policy.json"), JSON.stringify({ schema_version: 1, strictness: "low" }));
  await git(f.target, "add", "."); await git(f.target, "commit", "-m", "fixture policy");
  await git(f.target, "worktree", "add", "-b", "completed-task", source);
  const { MergeWorkflowStore } = await import("../src/merge-workflow.js");
  const merge = new MergeWorkflowStore(f.data, async () => ({ exitCode: 0, stdout: "pass", stderr: "" }));
  const ready = await merge.prep({ source_worktree: source, target_worktree: f.target, target_branch: "main", session_id: "fixture-completed-session" });
  const complete = await merge.back({ merge_id: ready.merge_id, session_id: "fixture-completed-session" }); assert.equal(complete.state, "merged");
  await acquireAuthorizedLease(f.data, f.leaseId, f.payload);
  const before = await tree(f.target), diagnosed = await f.store.diagnose(f.args); assert.equal(diagnosed.eligible, true);
  await f.store.repossess(await recovery(f)); assert.deepEqual(await tree(f.target), before);
});

test("historical workspace and permit checkpoints follow a completed run's ownership", async t => {
  const f = await fixture(t), other = "intent-completed-other";
  await putAuthorizedOnceExact(f.data, "runs", other, { intentId: other, runId: "completed-run", operationToken: "completed-op", phase: "complete", status: "green", worktreePath: f.target, branch: "main", commonGitDir: f.commonGitDir });
  await putAuthorizedOnceExact(f.data, "begin-workspaces", "completed-op", { operationToken: "completed-op", worktreePath: f.target, branch: "main", commonGitDir: f.commonGitDir });
  await putAuthorizedOnceExact(f.data, "permits", "completed-permit", { intentId: other, runId: "completed-run", worktreePath: f.target });
  assert.equal((await f.store.diagnose(f.args)).eligible, true);
});

test("synthetic interrupted guard replays only its signed selection for a stopped local PID", async t => {
  const f = await fixture(t), args = await recovery(f);
  const failing = new f.BranchLeaseRecoveryStore(f.data, { afterGuard: async () => { throw new Error("pre-marker interruption"); } });
  await assert.rejects(failing.repossess(args), /pre-marker interruption/);
  const journal = await readAuthorizedReadOnly<any>(f.data, "branch-lease-repossession-selections", oldIntent);
  // On Windows an exited child PID can be reused by the Git subprocesses invoked
  // during diagnosis/recovery. Use an explicitly verified absent high PID there;
  // live/foreign guards remain independently exercised below.
  let pid: number;
  if (process.platform === "win32") pid = 0x7fffffff;
  else {
    const child = spawn(process.execPath, ["-e", "process.exit(0)"], { windowsHide: true, stdio: "ignore" });
    assert.ok(child.pid); pid = child.pid; await once(child, "exit");
  }
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
  const gate = `begin-attempt-${createHash("sha256").update(oldIntent).digest("hex")}`;
  const payload = { intentId: oldIntent, leaseToken: "synthetic-interrupted-guard", operation: "branch-repossession-attempt", sessionId: args.session_id, recoveryId: journal.recovery_id, resourceGeneration: args.resource_generation, ownerHost: hostname(), ownerPid: pid };
  await acquireAuthorizedLease(f.data, gate, payload);
  const before = await tree(f.container), diagnosis = await f.store.diagnose(f.args); assert.equal(diagnosis.eligible, true); assert.deepEqual(await tree(f.container), before);
  assert.equal((await f.store.repossess(args)).state, "released");
});

test("live or foreign correlated recovery guards refuse the same signed replay", async t => {
  const f = await fixture(t), args = await recovery(f);
  await assert.rejects(new f.BranchLeaseRecoveryStore(f.data, { afterGuard: async () => { throw new Error("interruption"); } }).repossess(args), /interruption/);
  const journal = await readAuthorizedReadOnly<any>(f.data, "branch-lease-repossession-selections", oldIntent);
  const gate = `begin-attempt-${createHash("sha256").update(oldIntent).digest("hex")}`;
  for (const ownerHost of [hostname(), "foreign-host"]) {
    const payload = { intentId: oldIntent, leaseToken: `synthetic-${ownerHost}`, operation: "branch-repossession-attempt", sessionId: args.session_id, recoveryId: journal.recovery_id, resourceGeneration: args.resource_generation, ownerHost, ownerPid: process.pid };
    await acquireAuthorizedLease(f.data, gate, payload);
    const before = await tree(f.container); assert.equal((await f.store.diagnose(f.args)).eligible, false);
    await assert.rejects(f.store.repossess(args), /surviving_authority|active|ambiguous/); assert.deepEqual(await tree(f.container), before);
    await releaseAuthorizedLease(f.data, gate, oldIntent, payload.leaseToken);
  }
});

test("unclaimed producer operationToken is a reference, while linked token-only checkpoints remain protected", async t => {
  const f = await fixture(t), operationToken = "legacy-operation-fixture";
  await releaseAuthorizedLease(f.data, f.leaseId, oldIntent, f.payload.leaseToken);
  await acquireAuthorizedLease(f.data, f.leaseId, { ...f.payload, operationToken });
  const initial = await f.store.diagnose(f.args); assert.equal(initial.eligible, true); assert.ok(initial.lease.payload_fields?.includes("operationToken"));
  assert.doesNotMatch(JSON.stringify(initial), /legacy-operation-fixture/);
  await putAuthorizedOnceExact(f.data, "begin-repositories", operationToken, { schemaVersion: 1, operationToken, projectRoot: f.target, commonGitDir: f.commonGitDir });
  const before = await tree(f.container), blocked = await f.store.diagnose(f.args); assert.equal(blocked.eligible, false); assert.equal(blocked.reason, "surviving_authority"); assert.deepEqual(await tree(f.container), before);
});

test("pending public diagnosis retains the exact prior reason and human instruction for replay", async t => {
  const f = await fixture(t), args = { ...await recovery(f), reason: "Specific original incident reason", user_authorization: "Original user's complete instruction" };
  await assert.rejects(new f.BranchLeaseRecoveryStore(f.data, { afterGuard: async () => { throw new Error("interruption"); } }).repossess(args), /interruption/);
  const result = await f.store.diagnose(f.args); assert.equal(result.eligible, true); assert.deepEqual(result.recovery?.args, args);
  assert.equal((await f.store.repossess(result.recovery!.args as typeof args)).state, "released");
});

test("surviving authority provenance routes only the original caller to supported Begin diagnosis", async t => {
  const f = await fixture(t), originalRoot = path.join(f.container, "retained-issued-root"), operationToken = "provenance-private-operation";
  await git(f.target, "worktree", "add", "-b", "retained-issued-task", originalRoot);
  await releaseAuthorizedLease(f.data, f.leaseId, oldIntent, f.payload.leaseToken); await acquireAuthorizedLease(f.data, f.leaseId, { ...f.payload, operationToken });
  await putAuthorizedOnceExact(f.data, "intents", oldIntent, { intentId: oldIntent, sessionId: f.args.session_id, projectRoot: originalRoot, targetBranch: "main", targetOid: f.payload.targetOid });
  await putAuthorizedOnceExact(f.data, "begin-operations", oldIntent, { schemaVersion: 1, intentId: oldIntent, sessionId: f.args.session_id, projectRoot: originalRoot, targetBranch: "main", operationToken });
  await putAuthorizedOnceExact(f.data, "begin-repositories", operationToken, { operationToken, projectRoot: originalRoot, commonGitDir: f.commonGitDir });
  const before = await tree(f.container), result = await f.store.diagnose(f.args);
  assert.equal(result.eligible, false); assert.equal(result.reason, "surviving_authority");
  assert.deepEqual(result.authority?.matched_buckets, ["begin-operations", "begin-repositories", "intents"]);
  assert.equal(result.authority?.session_match, "same"); assert.equal(result.authority?.recorded_root_matches_repository, true);
  assert.deepEqual(result.authority?.args, { intent_id: oldIntent, session_id: f.args.session_id, project_root: originalRoot, target_worktree: originalRoot, target_branch: "main" });
  assert.doesNotMatch(JSON.stringify(result), /provenance-private-operation|leaseToken/); assert.deepEqual(await tree(f.container), before);
  const foreign = await f.store.diagnose({ ...f.args, session_id: "another-caller" }); assert.equal(foreign.authority?.session_match, "other"); assert.equal(foreign.authority?.args, undefined);
  assert.doesNotMatch(JSON.stringify(foreign), /session-current|provenance-private-operation|retained-issued-root/);
});

test("completed release evidence prevents initial-tail rollback being treated as a resumable migration", async t => {
  const f = await fixture(t, true), args = await recovery(f); await f.store.repossess(args);
  await unlink(path.join(f.data, "lease-revisions", `${f.leaseId}-1.json`)); await unlink(path.join(f.data, "lease-watermarks", `${f.leaseId}-1.json`)); await unlink(path.join(f.data, "lease-watermarks", `${f.leaseId}-0.json`));
  const before = await tree(f.container); await assert.rejects(f.store.diagnose(f.args), /ENOENT|watermark|tail|result/); await assert.rejects(f.store.repossess(args), /ENOENT|watermark|tail|result/); assert.deepEqual(await tree(f.container), before);
});
