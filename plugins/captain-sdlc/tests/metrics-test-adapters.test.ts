import assert from "node:assert/strict";
import test from "node:test";

const reference = {
  schemaVersion: 1, repository: "LlamaBrain/example", taskId: "task-4",
  runId: "run-4", attemptId: "attempt-1", revision: "a".repeat(40),
} as const;
const context = { reference, evidenceId: "receipt-44", producerVersion: "24.12.0" };

const tap = [
  "TAP version 13",
  "# Subtest: nested suite",
  "    # Subtest: succeeds",
  "    ok 1 - succeeds",
  "      ---",
  "      duration_ms: 4.2",
  "      type: 'test'",
  "      ...",
  "    # Subtest: skipped case",
  "    ok 2 - skipped case # SKIP raw reason should not be retained",
  "      ---",
  "      duration_ms: 0.2",
  "      type: 'test'",
  "      ...",
  "    # Subtest: cancelled case",
  "    not ok 3 - cancelled case",
  "      ---",
  "      duration_ms: 3.25",
  "      type: 'test'",
  "      failureType: 'cancelledByParent'",
  "      stack: |-",
  "        raw evidence should not be retained",
  "      ...",
  "    1..3",
  "not ok 1 - nested suite",
  "  ---",
  "  duration_ms: 10.2",
  "  type: 'suite'",
  "  ...",
  "1..1",
  "# tests 3",
  "# suites 1",
  "# pass 1",
  "# fail 0",
  "# cancelled 1",
  "# skipped 1",
  "# todo 0",
  "# duration_ms 12.31",
  "",
].join("\n");

test("Node TAP retains report and case outcomes, timing hierarchy, and no diagnostic text", async () => {
  const { projectNodeTap } = await import("../src/metrics/test-adapters.js");
  const { observationSchema } = await import("../src/metrics/contract.js");
  const input = { ...context, suite: "package-tests", exitCode: 1 };
  const report = projectNodeTap(tap, input);
  assert.deepEqual(report.diagnostics, []);
  assert.deepEqual(projectNodeTap(tap, input), report);
  assert.equal(report.observations.length, 5);
  for (const observation of report.observations) observationSchema.parse(observation);
  const [run, passed, skipped, cancelled, suite] = report.observations;
  assert.equal(run.kind, "span");
  assert.equal(run.outcome, "failed");
  assert.equal(run.elapsedMs, 12.31);
  assert.equal(run.timestamp, undefined);
  assert.deepEqual(run.counts, { passed: 1, failed: 0, skipped: 1, cancelled: 1 });
  assert.equal(suite.parentId, run.id);
  assert.equal(passed.parentId, suite.id);
  assert.equal(passed.elapsedMs, 4.2);
  assert.equal(skipped.outcome, "skipped");
  assert.equal(cancelled.outcome, "cancelled");
  assert.equal(passed.evidence.authority, "runner");
  assert.doesNotMatch(JSON.stringify(report), /raw (evidence|reason)/);
});

test("Node TAP handles interrupted, bailout, inconsistent, TODO and bounded reports", async () => {
  const { projectNodeTap } = await import("../src/metrics/test-adapters.js");
  const open = projectNodeTap(tap.split("1..1\n# tests")[0], context);
  assert.equal(open.observations[0].outcome, "interrupted");
  assert.equal(open.observations[0].counts, undefined);
  assert.equal(open.observations[0].elapsedMs, undefined);
  assert.equal(open.observations.length, 5);
  assert.ok(open.diagnostics.length);
  const bail = projectNodeTap(tap.replace("1..1\n# tests", "Bail out! raw abort text\n1..1\n# tests"), context);
  assert.equal(bail.observations[0].outcome, "interrupted");
  assert.doesNotMatch(JSON.stringify(bail), /raw abort text/);
  const inconsistent = projectNodeTap(tap.replace("# fail 0", "# fail 1"), context);
  assert.equal(inconsistent.observations[0].outcome, "unknown");
  assert.ok(inconsistent.diagnostics.length);
  const mismatch = projectNodeTap(tap, { ...context, exitCode: 0 });
  assert.equal(mismatch.observations[0].outcome, "unknown");
  const timedOut = projectNodeTap(tap.replace("cancelledByParent", "testTimeoutFailure"), context);
  assert.equal(timedOut.observations[0].outcome, "failed");
  assert.equal(timedOut.observations[3].outcome, "cancelled");
  const todo = projectNodeTap(tap
    .replace("cancelled case\n      ---", "cancelled case # TODO not public\n      ---")
    .replace("# cancelled 1", "# cancelled 0")
    .replace("# todo 0", "# todo 1"), context);
  assert.equal(todo.observations[0].outcome, "passed");
  assert.equal(todo.observations[3].outcome, "unknown");
  assert.ok(todo.diagnostics.some((entry) => entry.includes("TODO")));
  assert.equal(projectNodeTap("x".repeat(16 * 1024 * 1024 + 1), context).observations.length, 0);
});

const start = (offset: number) => new Date(Date.UTC(2026, 9, 24, 18, 0, 0) + offset).toISOString();
const workflow = {
  entryId: "workflow-case", required: true, accepted: true, state: "passed",
  workflowId: "workflows/sample", correlationId: "corr-1",
  startedUtc: start(500), endedUtc: start(7500),
  stages: [{
    stageId: "sample-stage", workflowId: "workflows/sample", runId: "stage-run", correlationId: "corr-1",
    accepted: true, state: "passed", startedUtc: start(1000), endedUtc: start(6500),
    runtimeSmokeEvidence: {
      result: {
        correlationId: "corr-1", workflowId: "workflows/sample", terminalState: "passed",
        startedUtc: start(2000), endedUtc: start(5500), diagnostic: "example private result",
      },
      transcript: ["example game state"],
    },
  }],
};
const gate = {
  schemaVersion: 1, suiteId: "suites/runtime", target: "development",
  startedUtc: start(0), endedUtc: start(10000), accepted: true, state: "passed", failureCode: null,
  artifactCopy: { revision: reference.revision, copyId: "copy-4", version: "game-version", lane: "development" },
  entries: [workflow, {
    entryId: "optional-workflow", required: false, accepted: false, state: "skipped",
    workflowId: "workflows/optional", stages: [],
  }],
};

test("AITH distinguishes gate, case, stage and runtime timing with exact revision", async () => {
  const { projectAithGate } = await import("../src/metrics/test-adapters.js");
  const { observationSchema } = await import("../src/metrics/contract.js");
  const input = { ...context, producerVersion: "0.10.5" };
  const report = projectAithGate(JSON.stringify(gate), input);
  assert.deepEqual(report.diagnostics, []);
  assert.deepEqual(projectAithGate(JSON.stringify(gate), input), report);
  assert.equal(report.observations.length, 5);
  for (const observation of report.observations) observationSchema.parse(observation);
  const [suite, kase, stage, runtime, skipped] = report.observations;
  assert.equal(suite.outcome, "passed");
  assert.equal(suite.confidence, "derived");
  assert.deepEqual(suite.counts, { passed: 1, failed: 0, skipped: 1, cancelled: 0 });
  assert.equal(kase.parentId, suite.id);
  assert.equal(stage.parentId, kase.id);
  assert.equal(runtime.parentId, stage.id);
  assert.equal(runtime.sourceRunId, "stage-run");
  assert.equal(stage.sourceStageId, "sample-stage");
  assert.equal(skipped.parentId, suite.id);
  assert.equal(skipped.outcome, "skipped");
  assert.equal(skipped.elapsedMs, undefined);
  assert.equal(suite.elapsedMs, 10000);
  assert.equal(kase.elapsedMs, 7000);
  assert.equal(stage.elapsedMs, 5500);
  assert.equal(runtime.elapsedMs, 3500);
  assert.equal(suite.producer.version, "0.10.5");
  assert.equal(runtime.reference.revision, reference.revision);
  assert.doesNotMatch(JSON.stringify(report), /example private result|example game state|game-version/);
});

test("AITH checks provenance and never turns an operational error into a pass", async () => {
  const { projectAithGate } = await import("../src/metrics/test-adapters.js");
  const wrongRevision = { ...gate, artifactCopy: { ...gate.artifactCopy, revision: "b".repeat(40) } };
  assert.equal(projectAithGate(JSON.stringify(wrongRevision), context).observations.length, 0);
  const conflicting = { ...gate, entries: [{ ...workflow, accepted: false, state: "failed", stages: [] }] };
  assert.equal(projectAithGate(JSON.stringify(conflicting), context).observations.length, 0);
  const failed = {
    ...gate, accepted: false, state: "failed", failureCode: "ENOENT",
    entries: [{ ...workflow, accepted: false, state: "failed", stages: [] }],
  };
  const report = projectAithGate(JSON.stringify(failed), context);
  assert.equal(report.observations[0].outcome, "failed");
  assert.equal(report.observations[1].outcome, "failed");
  assert.doesNotMatch(JSON.stringify(report), /ENOENT/);
  const skew = { ...gate, endedUtc: start(-500) };
  const malformed = projectAithGate(JSON.stringify(skew), context);
  assert.equal(malformed.observations[0].elapsedMs, undefined);
  assert.ok(malformed.diagnostics.length);
  assert.equal(projectAithGate("null", context).observations.length, 0);
});
