import assert from "node:assert/strict";
import test from "node:test";
import { aggregateMetrics } from "../src/metrics/aggregate.js";

const reference = {
  schemaVersion: 1, repository: "example/repo", taskId: "task-3",
  runId: "run-7", attemptId: "attempt-1", revision: "a".repeat(40), milestone: "M-1",
} as const;

test("text metrics distinguish authoritative task acceptance from runner results and missing usage", async () => {
  const { formatMetricsReport } = await import("../src/metrics/text-report.js");
  const source = {
    schemaVersion: 1, reference, producer: { name: "test-runner", version: "24" },
    evidence: { id: "evidence-test", authority: "runner" }, confidence: "exact",
  };
  const report = formatMetricsReport(aggregateMetrics([
    {
      ...source, id: "suite", kind: "span", activity: "verification", reason: "test-run",
      outcome: "passed", suite: "native-windows", timingRole: "envelope", elapsedMs: 1234,
      counts: { passed: 10, failed: 0, skipped: 2, cancelled: 0 },
    },
    {
      ...source, id: "usage", kind: "usage", provider: "example-provider", usage: { input: 0 },
    },
  ]));
  assert.match(report, /\b0 accepted, 0 cancelled, 1 unfinished\b/);
  assert.match(report, /example\/repo task-3 \| unfinished/);
  assert.match(report, /active wall unavailable/);
  assert.match(report, /authority runner/);
  assert.match(report, /10 passed, 0 failed, 2 skipped, 0 cancelled/);
  assert.match(report, /input 0 tokens \(1\/1 observed\)/);
  assert.match(report, /output unavailable \(0\/1 observed\)/);
  assert.match(report, /evidence-test/);
  assert.match(report, /Equivalent cost unavailable/);
  assert.match(report, /Actual expense unavailable/);
});

test("text metrics bound display rows while retaining quality and rollup denominators", async () => {
  const { formatMetricsReport } = await import("../src/metrics/text-report.js");
  const observations = Array.from({ length: 12 }, (_, index) => ({
    schemaVersion: 1, reference: { ...reference, taskId: "task-" + index },
    id: "start", producer: { name: "fixture", version: "1" }, kind: "task",
    evidence: { id: "evidence-task", authority: "captain" }, confidence: "exact",
    outcome: "approved-start", timestamp: "2026-12-24T05:00:00Z",
  }));
  const report = formatMetricsReport(aggregateMetrics([null], [...observations, observations[0]]));
  assert.match(report, /12 observations, 1 duplicate, 0 conflicting identities/);
  assert.match(report, /invalid-observation \(1\)/);
  assert.match(report, /12 tasks, 0 accepted, 0 cancelled, 12 unfinished/);
  assert.match(report, /2026-12-24.*12 tasks/);
  assert.match(report, /7 more tasks\. See JSON/);
});

