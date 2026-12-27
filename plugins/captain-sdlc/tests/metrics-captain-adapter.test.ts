import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { writeAuthorized } from "../src/authority.js";
import type { Run } from "../src/lifecycle.js";
import { readCaptainObservations } from "../src/metrics/captain-adapter.js";

const base = "a".repeat(40);
const head = "b".repeat(40);
const tree = "c".repeat(40);
const start = "2026-12-24T06:55:11.288Z";
const topic = "intent-metrics-fixture";
const repository = "fixtures/captain";
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const command = "npm test";
const checkpoint = (exitCode: number) => ({
  kind: "checkpoint_verification", checkpointKind: "phase", head, tree,
  scope: "ticket", commandSha256: createHash("sha256").update(command).digest("hex"), exitCode,
});
const proof = { kind: "proof_passed", head, tree };

async function fixture(t: TestContext, policyPatch: Partial<Run["policy"]> = {}) {
  const authorityRoot = await mkdtemp(path.join(tmpdir(), "captain-metrics-test-"));
  t.after(() => rm(authorityRoot, { recursive: true, force: true }));
  const checkout = path.join(authorityRoot, "private-checkout");
  const initial: Run = {
    schemaVersion: 1, revision: 0, runId: "run-captain-metrics", intentId: topic,
    taskId: "CAP-004-fixture", operationToken: "secret-operation", sessionId: "private-session",
    turnId: "private-turn", objective: "private task objective",
    projectRoot: checkout, worktreePath: path.join(checkout, "task"), commonGitDir: path.join(checkout, ".git"),
    gitDir: path.join(checkout, ".git", "worktrees", "task"), branch: "captain/metrics",
    baseHead: base, profile: "feature", visualRequired: false, startedAt: start,
    phase: "tdd_red", status: "running", evidence: [],
    policy: { profile: "feature", visualRequired: false, commands: { ticket: command }, ...policyPatch },
  };
  const options = { authorityRoot, intentId: topic, repository };
  const persist = async (run: Run) => {
    const key = topic + "-" + run.revision;
    await writeAuthorized(authorityRoot, "run-revisions", key, run);
    await writeAuthorized(authorityRoot, "run-watermarks", key, {
      schemaVersion: 1, intentId: run.intentId, runId: run.runId, revision: run.revision,
      runSha256: hash(run), previousRevisionSha256: run.previousRevisionSha256,
    });
  };
  await persist(initial);
  let previous = initial;
  return {
    options, persist, initial,
    append: async (patch: Partial<Run>) => {
      const latest = { ...previous, revision: previous.revision + 1, previousRevisionSha256: hash(previous), ...patch };
      await persist(latest);
      previous = latest;
      return latest;
    },
  };
}

test("metrics authenticates one Captain run and preserves untimed checks across pause and resume", async t => {
  const f = await fixture(t);
  const committedState = { head, tree, status: "" };
  const pause = { kind: "pause", nextSteps: ["private pause note"] };
  await f.append({ phase: "implement", committedState, evidence: [checkpoint(1)] });
  await f.append({ status: "paused", evidence: [checkpoint(1), pause] });
  await f.append({ status: "running" });
  await f.append({ phase: "prove", evidence: [checkpoint(1), pause, checkpoint(0)] });
  const completion = await f.append({
    phase: "complete", status: "green", evidence: [checkpoint(1), pause, checkpoint(0), {
      scope: "ticket", commandSha256: checkpoint(0).commandSha256, exitCode: 0,
    }, proof],
  });
  const first = await readCaptainObservations(f.options);
  assert.equal(first[0].kind, "task");
  assert.equal(first[0].timestamp, start);
  assert.equal(first[0].reference.revision, base);
  const spans = first.filter(item => item.kind === "span");
  const checks = spans.filter(item => item.activity === "verification");
  assert.equal(checks.length, 3);
  assert.deepEqual(checks.map(item => [item.outcome, item.retry, item.reference.revision]), [
    ["failed", undefined, head], ["passed", true, head], ["passed", undefined, head],
  ]);
  assert.equal(checks.every(item => item.timestamp === undefined && item.elapsedMs === undefined), true);
  assert.notEqual(checks[0].reference.attemptId, checks[1].reference.attemptId);
  const lifecycle = spans.filter(item => item.activity === "lifecycle");
  assert.deepEqual(lifecycle.map(item => item.reason), ["pause", "resume"]);
  const accepted = first.find(item => item.kind === "task" && item.outcome === "accepted");
  assert.equal(accepted?.reference.revision, head);
  assert.equal(accepted?.timestamp, undefined);
  assert.equal(accepted?.evidence.sha256, hash(completion));
  await f.append({ evidence: [...completion.evidence, { kind: "session_lease_released", leaseId: "private-lease" }] });
  assert.deepEqual(await readCaptainObservations(f.options), first);
  assert.doesNotMatch(JSON.stringify(first), /private|secret-operation|npm test/i);
});

test("metrics requires exact green proof and preserves pending HITL", async t => {
  const f = await fixture(t, { hitlChecks: [{ id: "review", criterionId: "x", action: "test",
    setup: "fixture", expected: "accepted", evidence: "retained" }] });
  const committedState = { head, tree, status: "" };
  const revision = await f.append({ phase: "hitl", committedState, evidence: [proof] });
  const observed = await readCaptainObservations(f.options);
  assert.equal(observed.some(item => item.kind === "task" && item.outcome === "unfinished"), true);
  assert.equal(observed.some(item => item.kind === "task" && item.outcome === "accepted"), false);
  const reviewedAt = "2026-12-24T20:00:00.000Z";
  await f.append({ phase: "complete", status: "green", evidence: [...revision.evidence, {
    kind: "plan_review", decision: "accept", recordedAt: reviewedAt, proofHead: head,
    checkIds: ["review"], humanFeedback: "private feedback",
  }] });
  const accepted = (await readCaptainObservations(f.options)).find(item => item.kind === "task" && item.outcome === "accepted");
  assert.equal(accepted?.timestamp, reviewedAt);
  assert.doesNotMatch(JSON.stringify(accepted), /private feedback/);
});

test("metrics refuses to turn a mismatched proof revision into acceptance", async t => {
  const f = await fixture(t);
  await f.append({ phase: "complete", status: "green", committedState: { head, tree, status: "" },
    evidence: [{ ...proof, head: base }, { ...checkpoint(0), head: base }] });
  const observed = await readCaptainObservations(f.options);
  assert.deepEqual(observed.flatMap(item => item.kind === "task" ? [item.outcome] : []), ["approved-start", "unfinished"]);
  assert.equal(observed.some(item => item.kind === "span"), false);
});

test("metrics reads selected signed files and does not repair missing or invalid authority", async t => {
  const f = await fixture(t);
  await f.append({ phase: "implement" });
  const revisions = path.join(f.options.authorityRoot, "run-revisions");
  const watermark = path.join(f.options.authorityRoot, "run-watermarks", topic + "-1.json");
  await writeFile(path.join(revisions, "foreign-intent-0.json"), "foreign corrupt data");
  const authentic = await readFile(watermark);
  await unlink(watermark);
  await assert.rejects(readCaptainObservations(f.options), /watermark/i);
  assert.deepEqual(await readdir(path.dirname(watermark)), [topic + "-0.json"]);
  const corrupt = JSON.parse(authentic.toString("utf8")) as { tag: string };
  corrupt.tag = "0".repeat(64);
  await writeFile(watermark, JSON.stringify(corrupt));
  await assert.rejects(readCaptainObservations(f.options), /authority tag/i);
  await writeFile(watermark, authentic);
  const revision = path.join(revisions, topic + "-1.json");
  await unlink(revision);
  await assert.rejects(readCaptainObservations(f.options), /watermark|revision/i);
  assert.deepEqual((await readdir(revisions)).sort(), ["foreign-intent-0.json", topic + "-0.json"]);
  const observations = await readCaptainObservations({ ...f.options, intentId: topic + "-0" }).catch(() => undefined);
  assert.equal(observations, undefined);
});

test("metrics rejects a signed run revision with altered immutable identity", async t => {
  const f = await fixture(t);
  await f.append({ taskId: "other-task", phase: "implement" });
  await assert.rejects(readCaptainObservations(f.options), /immutable binding/i);
});

test("metrics applies a bound to the selected revision chain", async t => {
  const f = await fixture(t);
  const revisions = path.join(f.options.authorityRoot, "run-revisions");
  await writeFile(path.join(revisions, topic + "-512.json"), "oversized revision selector");
  await assert.rejects(readCaptainObservations(f.options), /revision limit/i);
});

test("metrics counts exact executed proof receipts on their signed revisions", async t => {
  const f = await fixture(t);
  await f.append({ phase: "prove", committedState: { head, tree, status: "" } });
  const receipt = { proofReceiptVersion: 1, head, tree, scope: "ticket",
    commandSha256: checkpoint(0).commandSha256, exitCode: 0 };
  const failed = await f.append({ phase: "implement", status: "red",
    evidence: [{ ...receipt, exitCode: 1 }] });
  await f.append({ phase: "prove", status: "running",
    evidence: [...failed.evidence, { kind: "proof_recovery_started", head, tree }] });
  const passed = await f.append({ evidence: [...failed.evidence,
    { kind: "proof_recovery_started", head, tree }, receipt] });
  await f.append({ phase: "complete", status: "green", evidence: [...passed.evidence,
    { ...receipt, head: base },
    { ...receipt, tree: base },
    { ...receipt, commandSha256: "0".repeat(64) },
    { ...receipt, proofReceiptVersion: 2 },
    { ...receipt, kind: "proof_reused" },
    proof,
  ] });

  const observations = await readCaptainObservations(f.options);
  const executions = observations.filter(item => item.kind === "span").filter(item => item.reason === "proof-check");
  assert.deepEqual(executions.map(item => [item.outcome, item.retry, item.reference.artifactId, item.evidence.sha256]), [
    ["failed", undefined, "run-revisions/" + topic + "-" + failed.revision, hash(failed)],
    ["passed", true, "run-revisions/" + topic + "-" + passed.revision, hash(passed)],
  ]);
});
