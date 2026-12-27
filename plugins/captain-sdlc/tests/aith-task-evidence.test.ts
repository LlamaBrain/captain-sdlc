import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import type { AithEvidenceArtifactSelection, AithTaskEvidenceInput } from "../src/aith-task-evidence.js";

const implementation = await import("../src/aith-task-evidence.js").catch(error => {
  if (error.code !== "ERR_MODULE_NOT_FOUND" || !String(error.message).includes("aith-task-evidence")) throw error;
  return undefined;
});

const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const tested = "1234567890abcdef1234567890abcdef12345678";
const version = "0.10.5";
const eventId = "f1c2a3b4-5d6e-4a7b-8c9d-0e1f2a3b4c5d";
const recordedAt = "2026-12-24T18:30:00.123Z";
const captureRecordedAt = "2026-12-24T18:29:00.1234567Z";
const screenshot = Buffer.from([0x00, 0xff, 0x01]);
const report = Buffer.from("synthetic retained diagnostic\n");
const privateSummary = "private operator diagnostics at C:/private/retained";
const runtime = { correlationId: "runtime-098", workflowId: "menu-accessibility", stepId: "open-menu" };
const expected = {
  binding: { repository: { id: 122, fullName: "fixture/consumer" }, taskId: "task-8", intentId: "intent-8", runId: "run-1", attemptId: "attempt-1" },
  project: "consumer",
  tested,
  producerVersion: version,
};

function baseline() {
  return {
    schema_version: 1, event_id: eventId, timestamp: recordedAt, tool: "ath", tool_version: version, kind: "ath.smoke.completed",
    refs: { project: expected.project, commit: tested.slice(0, 7), release: null, design_doc: "private design path", task_id: expected.binding.taskId },
    payload: { skill: "legacy-loop", skill_version: version, result: "fail", failed_step: "Step 4", summary: privateSummary, artifacts: ["runs/diagnostic.json"] },
  };
}

function trace(line: object): Uint8Array {
  return Buffer.from(`${JSON.stringify(line)}\r\n`);
}

function fixture() {
  assert.ok(implementation?.projectAithTaskEvidence, "CAP-003 must expose the AITH evidence intake adapter");
  const event = baseline();
  const traceLine = trace(event);
  const input: AithTaskEvidenceInput = {
    traceLine, expected, maxSelectedBytes: 4096,
    mapping: { ...expected, eventId, eventSha256: digest(traceLine) }, artifacts: [],
  };
  return { event, input, project: implementation.projectAithTaskEvidence };
}

function withEvent<Event extends { event_id: string }>(input: AithTaskEvidenceInput, event: Event): AithTaskEvidenceInput {
  const traceLine = trace(event);
  return { ...input, traceLine, mapping: { ...input.expected, eventId: event.event_id, eventSha256: digest(traceLine) } };
}

test("consumes pinned v1 legacy trace as an observation through exact signed scope mapping", () => {
  const { event, input, project } = fixture();
  const result = project(input);
  assert.deepEqual(result.binding, expected.binding);
  assert.equal(result.tested, tested);
  assert.equal(result.source.eventId, eventId);
  assert.equal(result.source.eventSha256, digest(input.traceLine));
  assert.equal(result.source.producer, "ath");
  assert.equal(result.source.producerVersion, version);
  assert.equal(result.source.recordedAt, recordedAt);
  assert.equal(result.source.authority, "ancillary-trace");
  assert.equal(result.source.bindingSource, "signed-mapping");
  assert.equal(result.reportedResult, "fail");
  assert.equal(result.elapsedMs, undefined);
  assert.deepEqual(result.artifacts, []);
  assert.equal(Object.hasOwn(result, "verification"), false);
  assert.ok(!JSON.stringify(result).includes(privateSummary));
  assert.ok(!JSON.stringify(result).includes("private design path"));

  const missing = { ...event, refs: { ...event.refs, task_id: null, commit: null } };
  assert.deepEqual(project(withEvent(input, missing)).binding, expected.binding);
  assert.throws(() => project({ ...input, mapping: undefined }), { code: "mapping-required" });
  assert.throws(() => project({ ...input, mapping: { ...input.mapping!, eventSha256: "f".repeat(64) } }), { code: "mapping-mismatch" });
  assert.throws(() => project({ ...input, mapping: { ...input.mapping!, binding: { ...expected.binding, attemptId: "other-attempt" } } }), { code: "mapping-mismatch" });
});

test("exact native identity preserves failed and passed reports separately at the same tested revision", () => {
  const { event, input, project } = fixture();
  const refs = { ...event.refs, commit: tested, run_id: expected.binding.runId, attempt_id: expected.binding.attemptId };
  const fail = project({ ...input, traceLine: trace({ ...event, refs }), mapping: undefined });
  const retryExpected = { ...expected, binding: { ...expected.binding, attemptId: "attempt-2" } };
  const pass = project({ ...input, expected: retryExpected, mapping: undefined, traceLine: trace({ ...event,
    event_id: "f1c2a3b4-5d6e-4a7b-8c9d-0e1f2a3b4c5e", refs: { ...refs, attempt_id: retryExpected.binding.attemptId },
    payload: { ...event.payload, result: "pass", failed_step: null, elapsed_ms: 31.25 },
  }) });
  assert.equal(fail.tested, pass.tested);
  assert.notEqual(fail.binding.attemptId, pass.binding.attemptId);
  assert.equal(fail.reportedResult, "fail");
  assert.equal(pass.reportedResult, "pass");
  assert.equal(pass.elapsedMs, 31.25);
  assert.equal(pass.source.bindingSource, "trace-refs");
  assert.equal(Object.hasOwn(pass, "acceptance"), false);
});

test("rejects unsupported versions, unparseable input, and explicit trace mismatches despite a mapping", () => {
  const { event, input, project } = fixture();
  for (const incorrect of [{ ...event, schema_version: 2 }, { ...event, kind: "ath.regression.detected" }, { ...event, tool: "other" }]) {
    assert.throws(() => project(withEvent(input, incorrect)), { code: "unsupported-trace" });
  }
  assert.throws(() => project(withEvent(input, { ...event, tool_version: "0.10.4" })), { code: "trace-binding-mismatch" });
  for (const refs of [{ ...event.refs, project: "foreign" }, { ...event.refs, task_id: "other-task" },
    { ...event.refs, commit: "f".repeat(40) }, { ...event.refs, run_id: "other-run" }, { ...event.refs, attempt_id: "other-attempt" }]) {
    assert.throws(() => project(withEvent(input, { ...event, refs })), { code: "trace-binding-mismatch" });
  }
  assert.throws(() => project({ ...input, traceLine: Buffer.concat([input.traceLine, input.traceLine]) }), { code: "invalid-trace" });
  const duplicate = Buffer.from(JSON.stringify(event).replace('"task_id":"task-8"', '"task_id":"other","task_\\u0069d":"task-8"'));
  assert.throws(() => project({ ...input, traceLine: duplicate }), { code: "invalid-trace" });
  assert.throws(() => project(withEvent(input, { ...event, payload: { ...event.payload, elapsed_ms: -1 } })), { code: "invalid-trace" });
});

function runtimeSelection(): Extract<AithEvidenceArtifactSelection, { base: "runtime_smoke_run" }> {
  return {
    base: "runtime_smoke_run", ...runtime, path: "captures/menu.png", sha256: digest(screenshot),
    byteLength: screenshot.length, bytes: screenshot,
    captureTiming: { correlationId: runtime.correlationId, workflowId: runtime.workflowId, path: "captures/menu.png",
      sha256: digest(screenshot), timestampUtc: captureRecordedAt },
  };
}

test("verifies only selected artifact bytes against their scoped declarations and preserves authenticated capture timestamps", () => {
  const { event, input, project } = fixture();
  const selectedRuntime = runtimeSelection();
  const visual = {
    correlation_id: runtime.correlationId, workflow_id: runtime.workflowId, step_id: runtime.stepId,
    policy_id: "visual-audit", policy_version: "1", outcome: "inconclusive", findings_summary: privateSummary,
    build_identity: null, baseline_identity: null, artifact_base: "runtime_smoke_run",
    artifacts: [{ path: "captures/menu.png", sha256: digest(screenshot) }, { path: "captures/unselected.png", sha256: "e".repeat(64) }],
  };
  const value = { ...event, payload: { ...event.payload, visual_verification: [visual], elapsed_ms: 0 } };
  const traceArtifact: AithEvidenceArtifactSelection = { base: "trace", path: "runs/diagnostic.json", sha256: digest(report), byteLength: report.length, bytes: report };
  const qualified = withEvent({ ...input, artifacts: [selectedRuntime, traceArtifact] }, value);
  const result = project(qualified);
  assert.equal(result.elapsedMs, 0);
  assert.equal(result.reportedResult, "fail");
  assert.deepEqual(result.artifacts, [
    { base: "runtime_smoke_run", ...runtime, path: "captures/menu.png", sha256: digest(screenshot), byteLength: screenshot.length,
      visualOutcome: "inconclusive", captureRecordedAt },
    { base: "trace", path: "runs/diagnostic.json", sha256: digest(report), byteLength: report.length },
  ]);
  assert.ok(!JSON.stringify(result).includes("unselected.png"));
  assert.ok(!JSON.stringify(result).includes(privateSummary));
  assert.throws(() => project({ ...qualified, artifacts: [{ ...selectedRuntime, correlationId: "foreign-runtime" }] }), { code: "artifact-mismatch" });
  const wrongBytes = Buffer.alloc(screenshot.byteLength);
  assert.throws(() => project({ ...qualified, artifacts: [{ ...selectedRuntime, bytes: wrongBytes, sha256: digest(wrongBytes) }] }), { code: "artifact-mismatch" });
  assert.throws(() => project({ ...qualified, artifacts: [{ ...traceArtifact, bytes: Buffer.alloc(report.byteLength) }] }), { code: "artifact-mismatch" });
  assert.throws(() => project({ ...qualified, maxSelectedBytes: 1 }), { code: "artifact-budget" });
  assert.throws(() => project({ ...qualified, artifacts: [{ ...selectedRuntime,
    captureTiming: { ...selectedRuntime.captureTiming!, workflowId: "foreign-workflow" } }] }), { code: "capture-binding-mismatch" });
});

test("refuses ambiguous or unsafe artifact paths at the trace and selection boundaries", () => {
  const { event, input, project } = fixture();
  for (const artifacts of [["../outside"], ["C:/private/record"], ["proof\\file.png"], ["runs/report", "RUNS/report"], ["proof/CON.png"]]) {
    assert.throws(() => project(withEvent(input, { ...event, payload: { ...event.payload, artifacts } })), { code: "invalid-artifact-path" });
  }
  assert.throws(() => project({ ...input, artifacts: [{ base: "trace", path: "proof/not-listed.png", sha256: digest(screenshot),
    byteLength: screenshot.length, bytes: screenshot }] }), { code: "artifact-mismatch" });
});
