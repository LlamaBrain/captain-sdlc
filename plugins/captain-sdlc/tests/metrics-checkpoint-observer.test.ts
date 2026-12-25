import assert from "node:assert/strict";
import test from "node:test";

const revision = "a".repeat(40);
const start = "2026-12-24T20:00:00.000Z";
const end = "2026-12-24T20:00:02.000Z";
const run = {
  schemaVersion: 1, revision: 4, intentId: "intent-operational-fixture", taskId: "CAP-004", runId: "fixture-run",
  baseHead: "b".repeat(40), startedAt: start, worktreePath: "workspace", commonGitDir: "workspace/.git",
  committedState: { head: revision, tree: "c".repeat(40), status: "" },
};
const tap = [
  "npm test", "TAP version 13", "# Subtest: operator fixture", "ok 1 - operator fixture",
  "  ---", "  duration_ms: 4.2", "  type: 'test'", "  ...", "1..1", "# tests 1", "# suites 0",
  "# pass 1", "# fail 0", "# cancelled 0", "# skipped 0", "# todo 0", "# duration_ms 80.1",
].join("\n");
const event = {
  stage: "checkpoint" as const, scope: "ticket", run, startedAt: start, endedAt: end, elapsedMs: 2000, exitCode: 0, stdout: tap,
};
const config = { repository: "LlamaBrain/captain-sdlc", ticket: { producerVersion: "24.12.0", suite: "captain-plugin" } };

test("checkpoint metrics use producer timing for short cases and measure the outer command independently", async () => {
  const { projectCheckpointMetrics } = await import("../src/metrics/checkpoint-observer.js");
  const projection = projectCheckpointMetrics(event, config);
  const gate = projection.observations.find(value => value.id === "captain-gate");
  const cases = projection.observations.filter(value => value.kind === "span" && value.testCase);
  assert.equal(projection.metadata.reference.revision, revision);
  assert.equal(projection.metadata.captainIntentId, run.intentId);
  assert.equal(gate?.kind, "span");
  assert.equal(gate?.timingRole, "envelope");
  assert.equal(gate?.elapsedMs, 2000);
  assert.deepEqual(cases.map(value => [value.testCase, value.elapsedMs, value.timestamp]), [["operator fixture", 4.2, undefined]]);
  assert.equal(projection.observations.some(value => value.kind === "task"), false);
  assert.equal(projection.diagnostics.length, 0);
});

test("checkpoint metrics retain command failures without inferring test acceptance from elapsed", async () => {
  const { projectCheckpointMetrics } = await import("../src/metrics/checkpoint-observer.js");
  const projection = projectCheckpointMetrics({ ...event, exitCode: 1, stdout: "command terminated before the test runner" }, config);
  assert.equal(projection.observations.length, 1);
  const [gate] = projection.observations;
  assert.equal(gate.kind, "span");
  assert.equal(gate.outcome, "failed");
  assert.equal(gate.elapsedMs, 2000);
  assert.doesNotMatch(JSON.stringify(projection), /command terminated/);
  assert.equal(projection.diagnostics.length, 1);
});

test("checkpoint metrics leave user output and Git paths out of archived gate metadata", async () => {
  const { projectCheckpointMetrics } = await import("../src/metrics/checkpoint-observer.js");
  const response = projectCheckpointMetrics({ ...event, stdout: "private output" }, { repository: config.repository });
  assert.doesNotMatch(JSON.stringify(response), /private output|workspace|\.git/);
  assert.equal(response.metadata.generation, 4);
  assert.equal(response.metadata.observedAt, end);
});
