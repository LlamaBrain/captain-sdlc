import assert from "node:assert/strict";
import test from "node:test";

test("engineering metrics separate wall time, process time, and exclusive activity", async () => {
  const { aggregateMetrics } = await import("../src/metrics/aggregate.js");
  const reference = {
    schemaVersion: 1, repository: "LlamaBrain/captain-sdlc", taskId: "CAP-004",
    runId: "research-run", attemptId: "1", revision: "a".repeat(40),
  } as const;
  const origin = Date.parse("2026-12-24T10:00:00Z");
  const span = (id: string, start: number, end: number, activity: "implementation" | "verification", parentId?: string) => ({
    schemaVersion: 1 as const, id, reference, producer: { name: "fixture", version: "1" },
    kind: "span" as const, activity, reason: activity, outcome: "completed" as const,
    confidence: "exact" as const, evidence: { id: "fixture" },
    timestamp: new Date(origin + start).toISOString(), end: new Date(origin + end).toISOString(),
    elapsedMs: end - start, parentId,
  });
  const parent = span("a", 0, 100, "implementation");
  const child = span("b", 30, 70, "implementation", "a");
  const check = span("c", 70, 140, "verification");
  const gap = span("d", 180, 200, "verification");
  const report = aggregateMetrics([gap, child, check, parent, parent]);
  assert.equal(report.duplicates, 1);
  assert.equal(report.tasks[0].activeWallMs, 160);
  assert.equal(report.tasks[0].processMs, 190);
  assert.equal(report.tasks[0].overlapMs, 30);
  assert.equal(report.tasks[0].activities.implementation.inclusiveMs, 100);
  assert.equal(report.tasks[0].activities.implementation.exclusiveMs, 70);
  assert.equal(report.tasks[0].activities.verification.exclusiveMs, 60);
});

const baseReference = {
  schemaVersion: 1, repository: "LlamaBrain/captain-sdlc", taskId: "CAP-004",
  runId: "research-run", attemptId: "1", revision: "a".repeat(40), milestone: "CAP-004",
} as const;
const at = (ms: number) => new Date(Date.UTC(2026, 11, 24, 12, 0, 0, ms)).toISOString();
const observation = (id: string) => ({
  schemaVersion: 1 as const, id, reference: baseReference, producer: { name: "fixture", version: "1" },
  confidence: "exact" as const, evidence: { id: "evidence" },
});
const span = (id: string, start: number, end: number, activity: string, outcome: string) => ({
  ...observation(id), kind: "span", timestamp: at(start), end: at(end), elapsedMs: end - start,
  activity, outcome, reason: activity,
});
const marker = (taskId: string, outcome: string, timestamp?: string) => ({
  ...observation(outcome), reference: { ...baseReference, taskId }, kind: "task", outcome, timestamp,
  evidence: { id: "signed-fixture", authority: "captain" },
});

test("engineering metrics keep blocked dependencies, useful overlap, retries and failed verification separate", async () => {
  const { aggregateMetrics } = await import("../src/metrics/aggregate.js");
  const report = aggregateMetrics([
    { ...span("fix", 45, 55, "rework", "completed"), dependsOn: ["retest"] },
    { ...span("retest", 30, 45, "verification", "failed"), dependsOn: ["wait"], retry: true },
    span("wait", 10, 30, "waiting", "blocked"),
    span("other", 15, 25, "implementation", "completed"),
    span("tool", 0, 10, "tool-friction", "failed"),
  ]);
  const [task] = report.tasks;
  assert.equal(task.activeWallMs, 45);
  assert.equal(task.waitingOverlapWithWorkMs, 10);
  assert.equal(task.observedBlockedDependencyChainMs, 20);
  assert.equal(task.blockedCriticalPathMs, null);
  assert.equal(task.retries, 1);
  assert.equal(report.verification[0].outcomes.failed, 1);
  assert.equal(task.activities["tool-friction"].processMs, 10);
});

test("engineering metrics replay closures, distinguish missing elapsed and flag bad clocks and IDs", async () => {
  const { aggregateMetrics } = await import("../src/metrics/aggregate.js");
  const complete = span("complete", 0, 10, "implementation", "completed");
  const open = { ...complete, outcome: "open", end: undefined, elapsedMs: undefined };
  const incomplete = { ...span("incomplete", 22, 25, "implementation", "interrupted"), end: undefined };
  const skew = { ...span("skew", 20, 30, "verification", "failed"), elapsedMs: 35 };
  const conflict = span("conflict", 0, 10, "implementation", "completed");
  const invalid = { ...span("invalid", 0, 10, "implementation", "completed"), elapsedMs: -5 };
  const records = [complete, open, incomplete, skew, conflict, { ...conflict, elapsedMs: 14 }, invalid,
    { ...incomplete, evidence: { id: "alternate" } }];
  const report = aggregateMetrics(records);
  assert.deepEqual(aggregateMetrics([...records].reverse()), report);
  assert.equal(report.duplicates, 1);
  assert.equal(report.conflictedIdentities, 1);
  assert.equal(report.tasks[0].unknownWallSpans, 2);
  assert.equal(report.tasks[0].activeWallMs, 10);
  assert.equal(report.tasks[0].processMs, 48);
  assert.deepEqual(report.diagnostics.map(issue => issue.code), [
    "clock-disagreement", "invalid-observation", "producer-identity-conflict",
  ]);
});

test("engineering metrics retain accepted, unfinished and cancelled denominators and absent token fields", async () => {
  const { aggregateMetrics } = await import("../src/metrics/aggregate.js");
  const usage = { ...observation("u"), kind: "usage", provider: "codex", usage: { output: 0, input: 20 } };
  const report = aggregateMetrics([usage, { ...usage, id: "u2", usage: { input: 40 } }], [
    marker("accepted", "accepted", at(100)),
    marker("accepted", "approved-start", "2026-12-24T04:00:00-08:00"),
    marker("untimed", "accepted"),
    marker("cancelled", "cancelled", at(80)),
    marker("pending", "approved-start", at(15)),
  ]);
  const [repo] = report.rollups.repository;
  assert.equal(repo.population, 5);
  assert.equal(repo.accepted, 2);
  assert.equal(repo.cancelled, 1);
  assert.equal(repo.unfinished, 2);
  assert.equal(repo.leadTime.totalMs, 100);
  assert.equal(repo.leadTime.sampleCount, 1);
  const [summary] = report.usage;
  assert.deepEqual(summary.tokens.input, { observed: 2, missing: 0, tokens: 60, overflow: false });
  assert.deepEqual(summary.tokens.output, { observed: 1, missing: 1, tokens: 0, overflow: false });
  assert.deepEqual(summary.tokens.cachedInput, { observed: 0, missing: 2, tokens: null, overflow: false });
});


test("Unity metrics preserve exact build outcomes and strip appended editor output", async () => {
  const { aggregateMetrics } = await import("../src/metrics/aggregate.js");
  const { projectUnityBuild } = await import("../src/metrics/unity-adapter.js");
  const reference = { ...baseReference, taskId: undefined, engine: "Unity" };
  const context = { reference, evidenceId: "unity-build" };
  const input = {
    SchemaVersion: 1, Revision: reference.revision, ProfileId: "windows-development",
    UnityVersion: "6000.3.10f1", BuildResult: "Succeeded", Success: true, ArtifactSha256: "b".repeat(64),
    BuildSteps: [
      "Build player (depth=0, duration=00:02:37.1940264)",
      "Postprocess built player (depth=1, duration=00:00:52.4903598): irrelevant editor output",
      "Compile scripts (depth=2, duration=00:00:18.7960717): path that stays at source",
      "Everything unrecognized (depth=3, duration=00:00:00.0020000)",
    ],
    EditorLogTail: "discarded editor tail",
  };
  const projected = projectUnityBuild(JSON.stringify(input), context);
  assert.equal(projected.observations.length, 4);
  assert.deepEqual(projected.diagnostics, []);
  assert.doesNotMatch(JSON.stringify(projected.observations), /editor output|path that stays|editor tail|Everything unrecognized/);
  assert.equal(projected.observations[0].outcome, "passed");
  assert.ok(Math.abs(projected.observations[0].elapsedMs! - 157194.0264) < 0.0001);
  assert.equal(projected.observations[1].timingRole, "activity");
  assert.equal(projected.observations[2].parentId, projected.observations[1].id);
  const report = aggregateMetrics(projected.observations);
  assert.equal(report.tasks.length, 0);
  assert.equal(report.unassociated.length, 1);
  assert.equal(report.unassociated[0].activeWallMs, null);
  assert.ok(Math.abs(report.unassociated[0].processMs! - 52490.3598) < 0.0001);
  assert.equal(projectUnityBuild(JSON.stringify({ ...input, Revision: "f".repeat(40) }), context).observations.length, 0);
  assert.equal(projectUnityBuild(JSON.stringify({ ...input, BuildResult: "Failed" }), context).observations.length, 0);
});



test("qualified throughput requires verified boundaries and applies only to the accepted stratum", async () => {
  const { aggregateMetrics } = await import("../src/metrics/aggregate.js");
  const first = { ...baseReference, attemptId: "1", lane: "windows", revision: "a".repeat(40) };
  const second = { ...baseReference, attemptId: "2", lane: "linux", revision: "b".repeat(40) };
  const began = { ...marker("CAP-004", "approved-start", at(0)), reference: first };
  const finished = { ...marker("CAP-004", "accepted", at(70)), reference: second };
  const failed = { ...span("failed", 0, 30, "verification", "failed"), reference: first };
  const fromPortable = aggregateMetrics([began, finished, failed]);
  assert.equal(fromPortable.unverifiedTaskBoundaries, 2);
  assert.equal(fromPortable.tasks[0].outcome, "unfinished");
  const verified = aggregateMetrics([failed], [began, finished]);
  const windows = verified.rollups.stratum.find(row => row.key.includes("windows"))!;
  const linux = verified.rollups.stratum.find(row => row.key.includes("linux"))!;
  assert.equal(windows.accepted, 0);
  assert.equal(windows.terminalInAnotherStratum, 1);
  assert.equal(windows.leadTime.totalMs, null);
  assert.equal(linux.accepted, 1);
  assert.equal(linux.leadTime.totalMs, 70);
});

test("engineering metrics resolve explicit cross-producer dependencies and retain envelopes separately", async () => {
  const { aggregateMetrics } = await import("../src/metrics/aggregate.js");
  const run = aggregateMetrics([
    span("wait", 0, 10, "waiting", "blocked"),
    { ...span("execute", 10, 30, "verification", "passed"), producer: { name: "runner", version: "1" },
      dependencyRefs: [{ producer: "fixture", id: "wait" }] },
    { ...span("wrapper", 10, 35, "verification", "completed"), timingRole: "envelope" },
  ]);
  assert.equal(run.tasks[0].observedBlockedDependencyChainMs, 10);
  assert.equal(run.tasks[0].processMs, 20);
  assert.equal(run.tasks[0].activeWallMs, 20);
  assert.equal(run.verification.find(value => value.timingRole === "envelope")?.timing.totalMs, 25);
});




test("measured child wall time survives an untimed parent without adding process time twice", async () => {
  const { aggregateMetrics } = await import("../src/metrics/aggregate.js");
  const parent = { ...span("parent", 0, 20, "build", "completed"), timestamp: undefined, end: undefined };
  const child = { ...span("child", 5, 15, "build", "completed"), parentId: "parent" };
  const [task] = aggregateMetrics([child, parent]).tasks;
  assert.equal(task.activeWallMs, 10);
  assert.equal(task.processMs, 20);
  assert.equal(task.activities.build.exclusiveMs, 10);
});

test("portable diagnostic codes exclude free-form messages", async () => {
  const { readBundle } = await import("../src/metrics/input.js");
  assert.throws(() => readBundle(JSON.stringify({ schemaVersion: 1, observations: [], diagnostics: ["private note"] })));
  const diagnostics = [{ code: "producer-diagnostic", count: 2 }];
  assert.deepEqual(readBundle(JSON.stringify({ schemaVersion: 1, observations: [], diagnostics })).diagnostics, diagnostics);
});

