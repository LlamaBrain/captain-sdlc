import assert from "node:assert/strict";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import type { MetricsReference, Observation } from "../src/metrics/contract.js";

const repository = "LlamaBrain/example";
const sha = "a".repeat(40);

function reference(task: number, attempt = 1): MetricsReference {
  return {
    schemaVersion: 1, repository, taskId: "task-" + task,
    runId: "run-" + task, attemptId: "attempt-" + attempt, revision: sha, milestone: "M-" + (task % 2),
  };
}

function span(ref: MetricsReference, id: string): Observation {
  return {
    schemaVersion: 1, kind: "span", reference: ref, id, producer: { name: "fixture-runner", version: "1" },
    evidence: { authority: "runner", id: "report-1" }, confidence: "exact",
    activity: "verification", reason: "tests", outcome: "passed", elapsedMs: 1.25,
  };
}

function usage(ref: MetricsReference, suffix: string, tokens: Extract<Observation, { kind: "usage" }>["usage"]): Observation {
  return {
    schemaVersion: 1, kind: "usage", reference: ref, id: ref.runId + "-" + suffix,
    producer: { name: "fixture-provider", version: "1" },
    evidence: { authority: "provider", id: "usage-1" }, confidence: "exact",
    provider: "fixture-provider", model: "fixture-model", usage: tokens,
  };
}

function marker(ref: MetricsReference, outcome: "approved-start" | "accepted" | "cancelled", timestamp?: string): Observation {
  return {
    schemaVersion: 1, kind: "task", reference: ref, id: "captain-" + outcome,
    producer: { name: "captain", version: "authority-v1" }, evidence: { authority: "captain", id: "proof-1" },
    confidence: "exact", outcome, timestamp,
  };
}

async function historyDirectory(t: { after: (fn: () => Promise<void>) => void }) {
  const directory = await mkdtemp(path.join(tmpdir(), "captain-history-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

test("history selects the latest complete snapshot without duplicating a concurrent retry", async t => {
  const { buildHistoryCheckpoint, writeHistoryCheckpoint, readHistoryReport } = await import("../src/metrics/history.js");
  const directory = await historyDirectory(t);
  const ref = reference(1);
  const meta = { reference: ref, sourceId: "native-tap", generation: 1, evidenceId: "report-1" };
  const first = buildHistoryCheckpoint([span(ref, "case-1")], meta);
  const written = await Promise.all([writeHistoryCheckpoint(directory, first), writeHistoryCheckpoint(directory, first)]);
  assert.deepEqual(written.map(value => value.status).sort(), ["created", "replayed"]);
  const replacement = buildHistoryCheckpoint([span(ref, "case-1"), span(ref, "case-2")], { ...meta, generation: 2 });
  await writeHistoryCheckpoint(directory, replacement);
  assert.equal((await writeHistoryCheckpoint(directory, first)).status, "replayed");
  await assert.rejects(writeHistoryCheckpoint(directory, { ...replacement, evidenceId: "different" }), /conflict/i);
  const report = await readHistoryReport(directory);
  assert.equal(report.coverage.latestSourceSnapshots, 1);
  assert.equal(report.coverage.supersededSnapshots, 1);
  assert.equal(report.coverage.observations, 2);
  assert.equal(report.coverage.wallObservations, 0);
  assert.equal(report.coverage.elapsedObservations, 2);
  assert.equal(report.population.unverified, 1);
});

test("history scales across more than sixteen sources and twenty thousand observations", async t => {
  const { buildHistoryCheckpoint, writeHistoryCheckpoint, readHistoryReport } = await import("../src/metrics/history.js");
  const directory = await historyDirectory(t);
  const verified: Observation[] = [];
  for (let index = 0; index < 24; index++) {
    const ref = reference(index);
    const observations = [
      ...Array.from({ length: 998 }, (_item, item) => ({ ...span(ref, "case-" + item), phase: "executor" })),
      usage(ref, "usage-a", { input: 4, output: 2, cachedInput: 0 }),
      usage(ref, "usage-b", { output: 3 }),
    ];
    const checkpoint = buildHistoryCheckpoint(observations, {
      reference: ref, sourceId: "native-tap", generation: 1, evidenceId: "report-" + index,
    });
    assert.ok(Buffer.byteLength(JSON.stringify(checkpoint)) < 2000);
    await writeHistoryCheckpoint(directory, checkpoint);
    const startDay = index < 12 ? "2026-12-23" : "2026-12-24";
    verified.push(marker(ref, "approved-start", startDay + "T23:58:00Z"));
    if (index % 3 === 0) verified.push(marker(ref, "accepted", "2026-12-25T00:00:00Z"));
    if (index % 3 === 1) verified.push(marker(ref, "cancelled", "2026-12-25T00:00:00Z"));
  }
  const report = await readHistoryReport(directory, { authenticatedCaptain: verified });
  assert.equal(report.coverage.latestSourceSnapshots, 24);
  assert.equal(report.coverage.observations, 24_000);
  assert.deepEqual(report.population, { population: 24, accepted: 8, cancelled: 8, unfinished: 8, unverified: 0 });
  assert.deepEqual(report.rollups.approvedStartDayUtc.map(row => [row.key, row.population, row.accepted]), [
    ["2026-12-23", 12, 4], ["2026-12-24", 12, 4],
  ]);
  assert.deepEqual(report.rollups.milestone.map(row => [row.key, row.population, row.accepted, row.leadTime.sampleCount]), [
    ["M-0", 12, 4, 4], ["M-1", 12, 4, 4],
  ]);
  assert.deepEqual(report.rollups.terminalDayUtc.map(row => [row.key, row.population]), [["2026-12-25", 16], ["unknown", 8]]);
  assert.equal(report.coverage.verifiedLeadTime, 8);
  assert.equal(report.measurements.scopeCount, 24);
  assert.equal(report.measurements.activeWallMs, null);
  assert.equal(report.measurements.overlapMs, null);
  assert.deepEqual(report.measurements.processMs, { samples: 24, total: 29_940, overflow: false });
  assert.equal(report.measurements.activities[0].processMs.samples, 23_952);
  assert.equal(report.measurements.phases[0].phase, "executor");
  assert.equal(report.measurements.phases[0].elapsedMs.total, 29_940);
  assert.deepEqual(report.measurements.usage[0].tokens.input, { tokens: 96, observed: 24, missing: 24, overflow: false });
  assert.deepEqual(report.measurements.usage[0].tokens.cachedInput, { tokens: 0, observed: 24, missing: 24, overflow: false });
  assert.deepEqual(report.measurements.usage[0].tokens.output, { tokens: 120, observed: 48, missing: 0, overflow: false });
  assert.equal(report.measurements.usage[0].tokens.reasoningOutput.tokens, null);
  assert.equal(report.rollups.approvedStartDayUtc[0].measurements.processMs.total, 14_970);
  assert.equal(report.rollups.milestone[0].measurements.usage[0].tokens.input.tokens, 48);
});

test("history keeps scoped nested verification, unknown timing and provider coverage separate", async t => {
  const { buildHistoryCheckpoint, writeHistoryCheckpoint, readHistoryReport } = await import("../src/metrics/history.js");
  const directory = await historyDirectory(t);
  const ref = reference(4);
  const parent = {
    ...span(ref, "runner-total"), phase: "full-command", elapsedMs: 100,
    timestamp: "2026-12-24T00:00:00.000Z", end: "2026-12-24T00:00:00.100Z",
  };
  const child = {
    ...span(ref, "case-measured"), phase: "case", parentId: "runner-total", elapsedMs: 40,
    timestamp: "2026-12-24T00:00:00.030Z", end: "2026-12-24T00:00:00.070Z",
  };
  const missing = { ...span(ref, "case-unmeasured"), phase: "case", elapsedMs: undefined };
  const observations = [parent, child, child, missing, usage(ref, "no-counters", {})];
  await writeHistoryCheckpoint(directory, buildHistoryCheckpoint(observations, {
    reference: ref, sourceId: "native", generation: 1, evidenceId: "proof-1",
  }));
  const report = await readHistoryReport(directory);
  assert.equal(report.coverage.duplicateObservations, 1);
  assert.equal(report.measurements.processMs.total, 100);
  assert.equal(report.measurements.activities[0].observations, 3);
  assert.equal(report.measurements.activities[0].elapsedMs.samples, 2);
  assert.equal(report.measurements.phases.find(row => row.phase === "full-command")?.processMs.total, 60);
  assert.equal(report.measurements.phases.find(row => row.phase === "case")?.processMs.total, 40);
  assert.equal(report.measurements.activeWallMs, null);
  assert.deepEqual(report.measurements.usage[0].tokens.input, { tokens: null, observed: 0, missing: 1, overflow: false });
});

test("history keeps retries distinct and only counts live-authenticated task boundaries", async t => {
  const { buildHistoryCheckpoint, writeHistoryCheckpoint, readHistoryReport } = await import("../src/metrics/history.js");
  const directory = await historyDirectory(t);
  const first = reference(5, 1);
  const second = { ...reference(5, 2), milestone: "M-destination", revision: "b".repeat(40) };
  const forged = marker(second, "accepted", "2026-12-24T00:01:00Z");
  await writeHistoryCheckpoint(directory, buildHistoryCheckpoint([span(first, "first-run")], {
    reference: first, sourceId: "native-tap", generation: 1, evidenceId: "report-1",
  }));
  await writeHistoryCheckpoint(directory, buildHistoryCheckpoint([span(second, "retry"), forged], {
    reference: second, sourceId: "native-tap", generation: 1, evidenceId: "report-2", captainIntentId: "intent-5",
  }));
  const withoutAuthority = await readHistoryReport(directory);
  assert.equal(withoutAuthority.population.accepted, 0);
  assert.equal(withoutAuthority.population.unverified, 1);
  assert.equal(withoutAuthority.coverage.portableTaskClaims, 1);
  let loads = 0;
  const qualified = await readHistoryReport(directory, { loadCaptain: async context => {
    loads++;
    assert.deepEqual(context, { repository, intentId: "intent-5" });
    return [
      marker(first, "approved-start", "2026-12-24T00:00:00Z"),
      { ...forged, timestamp: "2026-12-24T00:02:00Z" },
    ];
  } });
  assert.equal(loads, 1);
  assert.equal(qualified.coverage.attempts, 2);
  assert.equal(qualified.population.population, 1);
  assert.equal(qualified.population.accepted, 1);
  assert.equal(qualified.rollups.milestone[0].key, "M-destination");
  assert.equal(qualified.rollups.milestone[0].leadTime.medianMs, 120_000);
});

test("history rejects mixed source scopes and reports a corrupt newest snapshot instead of using stale data", async t => {
  const { buildHistoryCheckpoint, writeHistoryCheckpoint, readHistoryReport } = await import("../src/metrics/history.js");
  const directory = await historyDirectory(t);
  const ref = reference(7);
  const meta = { reference: ref, sourceId: "native-tap", generation: 1, evidenceId: "report-1" };
  assert.throws(() => buildHistoryCheckpoint([span(reference(8), "case")], meta), /scope/i);
  const first = buildHistoryCheckpoint([span(ref, "case-1")], meta);
  await writeHistoryCheckpoint(directory, first);
  const second = await writeHistoryCheckpoint(directory, { ...first, generation: 2 });
  await writeFile(second.path, "{ partial");

  const report = await readHistoryReport(directory);
  assert.equal(report.coverage.unreadableLatestSnapshots, 1);
  assert.equal(report.coverage.observations, 0);
  assert.equal(report.coverage.supersededSnapshots, 1);
  assert.equal(report.diagnostics.find(row => row.code === "unreadable-latest-snapshot")?.count, 1);
  assert.equal((await readdir(path.dirname(second.path))).length, 2);
});

test("history verifies compact signed task markers and supersedes them by run generation", async t => {
  const { writeHistoryTaskMarker, readHistoryReport } = await import("../src/metrics/history.js");
  const directory = await historyDirectory(t);
  const authorityRoot = await historyDirectory(t);
  const { putAuthorizedOnceExact } = await import("../src/authority.js");
  await putAuthorizedOnceExact(authorityRoot, "fixture", "bootstrap", { fixture: true });
  const first = reference(9);
  const second = { ...reference(9, 2), revision: "b".repeat(40) };
  const approved = marker(first, "approved-start", "2026-12-23T07:00:00Z");
  const accepted = marker(second, "accepted", "2026-12-24T07:00:00Z");
  const metadata = {
    authorityRoot, sourceId: "captain-run", evidenceId: "proof-1", captainIntentId: "intent-9",
  };
  const initiated = await writeHistoryTaskMarker(directory, {
    ...metadata, reference: first, generation: 1, authenticatedProjection: [approved],
    observedAt: "2026-12-23T07:00:00Z",
  });
  const completion = {
    ...metadata, reference: second, generation: 2, authenticatedProjection: [approved, accepted],
    observedAt: "2026-12-24T07:00:00Z",
  };
  const completed = await writeHistoryTaskMarker(directory, completion);
  assert.equal(path.dirname(initiated.path), path.dirname(completed.path));
  assert.equal((await writeHistoryTaskMarker(directory, completion)).status, "replayed");
  const verified = await readHistoryReport(directory, { authorityRoot });
  assert.equal(verified.population.accepted, 1);
  assert.equal(verified.coverage.verifiedTaskMarkers, 1);
  assert.equal(verified.coverage.supersededSnapshots, 1);
  assert.equal(verified.rollups.milestone[0].leadTime.medianMs, 86_400_000);
  assert.equal((await readHistoryReport(directory)).population.accepted, 0);
  const wrong = await historyDirectory(t);
  assert.equal((await readHistoryReport(directory, { authorityRoot: wrong })).population.accepted, 0);
  const references = await readdir(path.join(authorityRoot, "metrics-history-projections-v1"));
  assert.equal(references.length, 2);
  await assert.rejects(writeHistoryTaskMarker(directory, {
    ...completion, generation: 3, authenticatedProjection: [approved, marker(first, "accepted")],
  }), /revision/i);
});

test("portable history seeds authenticated tasks without a local archive or authority root", async t => {
  const { readHistoryReport } = await import("../src/metrics/history.js");
  const directory = await historyDirectory(t);
  const ref = reference(11);
  const start = marker(ref, "approved-start", "2026-12-24T23:00:00Z");
  const accepted = marker(ref, "accepted", "2026-12-25T00:00:00Z");
  const proofOnly = await readHistoryReport(directory, {
    portable: [{ observations: [], authenticatedCaptain: [start, accepted] }],
  });
  assert.equal(proofOnly.population.accepted, 1);
  assert.equal(proofOnly.coverage.observations, 0);
  assert.equal(proofOnly.rollups.approvedStartDayUtc[0].key, "2026-12-24");
  assert.equal(proofOnly.rollups.terminalDayUtc[0].key, "2026-12-25");
  assert.equal(proofOnly.rollups.milestone[0].leadTime.medianMs, 3_600_000);

  const measurement = span(ref, "case-1");
  const portable = async function* () {
    yield { observations: [start, accepted] };
    yield { observations: [measurement, accepted], authenticatedCaptain: [start, accepted] };
    yield { observations: [measurement] };
  };
  const report = await readHistoryReport(directory, { portable: portable() });
  assert.equal(report.population.accepted, 1);
  assert.equal(report.coverage.observations, 1);
  assert.equal(report.coverage.verifiedTaskBoundaries, 2);
  assert.equal(report.measurements.processMs.total, 1.25);
  const untrusted = await readHistoryReport(directory, { portable: [{ observations: [measurement, accepted] }] });
  assert.equal(untrusted.population.accepted, 0);
  assert.equal(untrusted.population.unverified, 1);
  assert.equal(untrusted.coverage.portableTaskClaims, 1);
  assert.deepEqual(await readdir(directory), []);
});

test("portable source replay matches its local checkpoint and excludes conflicting portable-only scopes", async t => {
  const { buildHistoryCheckpoint, writeHistoryCheckpoint, readHistoryReport } = await import("../src/metrics/history.js");
  const directory = await historyDirectory(t);
  const localRef = reference(12);
  const local = [span(localRef, "case-1"), span(localRef, "case-2")];
  await writeHistoryCheckpoint(directory, buildHistoryCheckpoint(local, {
    reference: localRef, evidenceId: local[0].evidence.id, sourceId: local[0].evidence.id, generation: 9,
    observedAt: "2026-12-24T08:10:00Z",
  }));
  const portableRef = reference(13);
  const other = span(portableRef, "another-case");
  const exact = await readHistoryReport(directory, {
    portable: [{ observations: [...local, other] }, { observations: [other, ...local.slice().reverse()] }],
  });
  assert.equal(exact.coverage.latestSourceSnapshots, 2);
  assert.equal(exact.coverage.observations, 3);
  assert.equal(exact.measurements.processMs.total, 3.75);
  assert.deepEqual(exact.diagnostics, []);

  const altered = { ...other, elapsedMs: 7.25 };
  const conflictingLocal = { ...local[0], elapsedMs: 13 };
  const conflict = await readHistoryReport(directory, {
    portable: [{ observations: [other, ...local] }, { observations: [altered, conflictingLocal, local[1]] }],
  });
  assert.equal(conflict.coverage.latestSourceSnapshots, 1);
  assert.equal(conflict.coverage.observations, 2);
  assert.equal(conflict.measurements.processMs.total, 2.5);
  assert.deepEqual(conflict.diagnostics, [{ code: "conflicting-portable-scope", count: 2 }]);
});
