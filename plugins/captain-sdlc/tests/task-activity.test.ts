import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import * as lifecycle from "../src/lifecycle.js";
import type { Run } from "../src/lifecycle.js";

const at = "2026-12-30T15:00:00.000Z";
const now = Date.parse(at);
const run = {
  intentId: "status", runId: "run", revision: 3, phase: "implement", status: "running",
  sessionId: "worker", startedAt: "2026-12-29T15:00:00.000Z", policy: {},
  evidence: [{ kind: "tdd_red" }, { kind: "iteration", scope: "ticket", exitCode: 0, recordedAt: at }],
} as Run;

test("task activity links the last observed operation and ages only the current runnable interval", () => {
  const before = structuredClone(run);
  const status = lifecycle.taskActivity(run, now + 3200);
  assert.equal(status.last_operation.kind, "iteration");
  assert.equal(status.last_operation.scope, "ticket");
  assert.equal(status.last_operation.evidence, "#/evidence/1");
  assert.equal(status.next.state, "ready");
  assert.equal(status.next.owner, "worker");
  assert.ok(status.next.action);
  assert.equal(status.runnable_wait.ms, 3200);
  assert.equal(status.runnable_wait.evidence, "#/evidence/1/recordedAt");
  assert.equal(lifecycle.taskActivity(run, now).runnable_wait.ms, 0);
  assert.deepEqual(run, before);
});

test("unchanged paused reads stay identical and only measured waits carry an observation time", () => {
  const paused = { ...run, status: "paused" } as Run;
  const first = lifecycle.taskActivity(paused, now);
  assert.deepEqual(lifecycle.taskActivity(paused, now + 5000), first);
  assert.equal(first.observed_at, null);
  assert.equal(lifecycle.taskActivity({ ...run, evidence: [] }, now).observed_at, null);
  const zero = lifecycle.taskActivity(run, now);
  assert.equal(zero.observed_at, at);
  assert.equal(zero.runnable_wait.ms, 0);
  assert.equal(lifecycle.taskActivity(run, now + 3200).observed_at, new Date(now + 3200).toISOString());
});

test("missing or invalid boundaries never inherit run age, a stale interval or zero", () => {
  for (const recordedAt of [undefined, "2026-02-31T00:00:00.000Z", "invalid", "2026-12-31T15:00:00.000Z"]) {
    const status = lifecycle.taskActivity({ ...run, evidence: [...run.evidence, { kind: "tdd_red", recordedAt }] }, now);
    assert.equal(status.runnable_wait.ms, null);
    assert.equal(status.runnable_wait.state, "unknown");
    assert.ok(status.runnable_wait.reason);
  }
  const empty = lifecycle.taskActivity({ ...run, evidence: [] }, now);
  assert.equal(empty.last_operation.kind, "unknown");
  assert.equal(empty.runnable_wait.ms, null);
});

test("reserved worktree mutation, pause, human review and terminal work never accrue runnable time", () => {
  const pending = { ...run, mutationOperation: { kind: "merge", stage: "authorized" } } as Run;
  const waiting = lifecycle.taskActivity(pending, now);
  assert.equal(waiting.next.state, "resource_wait");
  assert.match(waiting.next.reason, /merge/);
  assert.equal(waiting.next.evidence, "#/mutationOperation");
  const paused = lifecycle.taskActivity({ ...pending, status: "paused", evidence: [...run.evidence,
    { kind: "pause", blockers: ["Review the dependency receipt"], nextSteps: ["Check the installed tree"] }] }, now);
  assert.equal(paused.next.state, "paused");
  assert.match(paused.next.reason, /dependency receipt/);
  assert.equal(paused.next.evidence, "#/evidence/2");
  const review = lifecycle.taskActivity({ ...run, phase: "hitl" }, now);
  assert.equal(review.next.owner, "human");
  assert.equal(review.next.state, "human_decision");
  const complete = lifecycle.taskActivity({ ...run, phase: "complete", status: "green" }, now);
  assert.equal(complete.next.state, "complete");
  assert.equal(complete.next.owner, null);
  assert.equal(complete.next.action, null);
  for (const status of [waiting, paused, review, complete]) {
    assert.equal(status.runnable_wait.state, "not_applicable");
    assert.equal(status.runnable_wait.ms, null);
    assert.ok(status.next.reason);
  }
});

test("a held producer is evidence of contention, never evidence of a running process", () => {
  const resource = { state: "held" as const, operation: "output-producer", revision: 4 };
  const status = lifecycle.taskActivity(run, now, resource);
  assert.equal(status.next.state, "resource_wait");
  assert.match(status.next.reason, /output-producer/);
  assert.equal(status.next.evidence, "#/task_activity/resource");
  assert.deepEqual(status.resource, resource);
  assert.equal(status.runnable_wait.ms, null);
  const missing = lifecycle.taskActivity(run, now, { state: "unknown", operation: null, revision: null });
  assert.equal(missing.next.state, "unknown");
  assert.equal(missing.runnable_wait.state, "unknown");
});

test("a pending compatibility decision follows the current candidate, never a stale report", () => {
  const candidate = { ...run, status: "red", committedState: { head: "a", tree: "b" },
    evidence: [{ scope: "release-intent", exitCode: 1, proofReceiptVersion: 1,
      releaseIntent: { status: "needs_human", head: "a", tree: "b" } }] } as Run;
  const status = lifecycle.taskActivity(candidate, now);
  assert.equal(status.last_operation.kind, "proof");
  assert.equal(status.next.state, "human_decision");
  assert.equal(status.next.evidence, "#/evidence/0");
  assert.equal(lifecycle.taskActivity({ ...candidate, committedState: undefined }, now).next.state, "ready");
});

test("new dependency work names the missing preparation and untimed Begin is not a wait clock", () => {
  const fresh = { ...run, phase: "tdd_red", evidence: [],
    policy: { dependencyPreparation: { npmPackageRoots: ["client"] } } } as Run;
  const status = lifecycle.taskActivity(fresh, now);
  assert.equal(status.last_operation.kind, "begin");
  assert.equal(status.next.action, "captain_prepare_dependencies");
  assert.match(status.next.reason, /client/);
  assert.equal(status.runnable_wait.state, "unknown");
});

test("signed reads observe an active lease and a fresh Red transition without mutating authority", async t => {
  const root = await mkdtemp(path.join(tmpdir(), "captain-status-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const data = path.join(root, "authority"), worktreePath = path.join(root, ".captain-sdlc", "worktrees", "status");
  await mkdir(worktreePath, { recursive: true });
  const intentId = "status", branch = "captain/status";
  const store = new lifecycle.LifecycleStore(data, async () => {
    const active = await store.taskStatus(intentId);
    assert.equal(active.task_activity.next.state, "resource_wait");
    assert.equal(active.task_activity.resource?.operation, "output-producer");
    assert.equal(active.task_activity.runnable_wait.ms, null);
    return { exitCode: 1, stdout: "expected failure", stderr: "" };
  });
  await store.markIntent({ intentId, sessionId: "owner", turnId: "start", projectRoot: root, prompt: "Show task status" });
  await store.begin({ intentId, objective: "Show task status", projectRoot: root, worktreePath,
    branch, commonGitDir: path.join(root, ".git"), gitDir: path.join(root, ".git", "worktrees", "status"),
    baseHead: "a".repeat(40), policy: { profile: "feature", visualRequired: false,
      commands: { ticket: "ticket" }, redGate: { expectedExitCodes: [1], outputPattern: "expected failure" } } });
  const red = await store.recordRed(intentId);
  const snapshot = async () => Promise.all((await readdir(data, { recursive: true })).sort().map(async file => {
    const info = await stat(path.join(data, file), { bigint: true });
    return [file, info.mtimeNs, info.size];
  }));
  const before = await snapshot();
  for (let i = 0; i < 2; i++) {
    const observed = await store.taskStatus(intentId);
    assert.equal(observed.revision, red.revision);
    assert.deepEqual(observed.evidence, red.evidence);
    assert.equal(observed.task_activity.next.owner, "owner");
    assert.equal(observed.task_activity.last_operation.kind, "tdd_red");
    assert.equal(observed.task_activity.runnable_wait.state, "known");
    assert.ok(observed.task_activity.runnable_wait.ms! >= 0);
  }
  assert.deepEqual(await snapshot(), before);
  await t.test("a later producer without a receipt invalidates the old runnable interval", async () => {
    const interrupted = new lifecycle.LifecycleStore(data, async () => { throw new Error("interrupted verification"); });
    await assert.rejects(interrupted.runCheck(intentId, "ticket"), /interrupted verification/);
    const after = await store.taskStatus(intentId);
    assert.equal(after.task_activity.next.state, "ready");
    assert.equal(after.task_activity.runnable_wait.state, "unknown");
    assert.equal(after.task_activity.runnable_wait.ms, null);
  });

  await t.test("a signed stop prevents both implementation and proof suggestions", async () => {
    await promisify(execFile)("git", ["init", root], { windowsHide: true });
    await store.recordUserRequest({ intentId, projectRoot: root, sessionId: "owner", turnId: "stop", prompt: "Stop.",
      sourceIntentId: intentId, source: "client-adapter" });
    const stopped = await store.taskStatus(intentId);
    assert.equal(stopped.user_request?.status, "revoked");
    for (const status of [stopped.task_activity, lifecycle.taskActivity({ ...stopped, phase: "prove" })]) {
      assert.equal(status.next.state, "stopped");
      assert.equal(status.next.action, null);
      assert.equal(status.next.evidence, "#/user_request/status");
      assert.equal(status.runnable_wait.state, "not_applicable");
      assert.equal(status.runnable_wait.ms, null);
    }
  });
});

test("a resume observation alone cannot restart the runnable clock", () => {
  const stale = lifecycle.taskActivity({ ...run, evidence: [...run.evidence,
    { kind: "pause" }, { kind: "checkpoint_resume_source", recordedAt: at }] }, now);
  assert.equal(stale.runnable_wait.state, "unknown");
});

test("restoring approval does not make time spent stopped runnable", () => {
  const resumed = { ...run, user_request: { status: "expressed", receipts: [
    { decision: "revoked", recordedAt: "2026-12-30T15:00:01.000Z" },
    { decision: "expressed", recordedAt: "2026-12-30T15:00:02.000Z" },
  ] } } as Run;
  const status = lifecycle.taskActivity(resumed, now + 3000);
  assert.equal(status.next.state, "ready");
  assert.equal(status.runnable_wait.state, "unknown");
  assert.equal(status.runnable_wait.ms, null);
});

test("commit recovery holds off new work while keeping the operation discoverable", () => {
  const pending = { ...run, preparedCommit: { candidate: "a" }, phase: "prove" } as Run;
  const status = lifecycle.taskActivity(pending, now);
  assert.equal(status.next.evidence, "#/preparedCommit");
  assert.equal(status.next.state, "resource_wait");
  assert.equal(status.runnable_wait.ms, null);
});
