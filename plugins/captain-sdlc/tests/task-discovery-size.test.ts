import assert from "node:assert/strict";
import test from "node:test";
import * as server from "../src/server.js";
test("DF-009 doctor pages handoffs without copying signed request histories into the MCP response", async () => {
  const pausedHandoffs = Array.from({ length: 60 }, (_, revision) => ({
    revision, projectRoot: "/work", intentId: "intent-" + revision, evidence: [],
    user_request: { status: "expressed", originalText: "x".repeat(120000) },
    summary: "retained", resumeDirective: "[Captain resume: intent-" + revision + "]",
  }));
  const source = { pausedHandoffs, activeRuns: [{ intentId: "active" }] };
  const store = { doctor: async () => source };
  const seen = [];
  let offset = 0;
  do {
    const result = await (server.captainDoctor as any)(store, offset);
    const wire = JSON.stringify({ structuredContent: result, content: [{ type: "text", text: JSON.stringify(result, null, 2) }] });
    assert.ok(Buffer.byteLength(wire) < 10 * 1024 * 1024, "must fit the default MCP client buffer");
    assert.equal(result.activeRuns[0].intentId, "active");
    assert.ok(result.pausedHandoffs.length > 0 && result.pausedHandoffs.length < pausedHandoffs.length);
    for (const item of result.pausedHandoffs) {
      assert.equal(item.user_request, undefined);
      assert.equal(item.user_request_status, "expressed");
      assert.equal(item.summary, "retained");
      seen.push(item.intentId);
    }
    if (result.next_handoff_offset === undefined) break;
    assert.ok(result.next_handoff_offset > offset);
    offset = result.next_handoff_offset;
  } while (offset < pausedHandoffs.length);
  assert.deepEqual(seen, pausedHandoffs.map(row => row.intentId));
  assert.equal(pausedHandoffs[0].user_request.originalText.length, 120000);
});


test("public recovery discovery stays compact and retains the full signed handoff separately", async () => {
  const handoff = { schemaVersion: 1, intentId: "retained", runId: "same-run", revision: 2,
    sessionId: "closed", turnId: "old", projectRoot: "/project", worktreePath: "/project/task",
    branch: "captain/retained", taskId: "task", objective: "finish original work", phase: "implement", status: "paused",
    summary: "paused", nextSteps: ["finish original criterion"], blockers: [], completedSteps: ["red"],
    context: "retained diagnosis", resumeDirective: "[Captain resume: retained]",
    worktreeState: { head: "a".repeat(40), tree: "b".repeat(40), status: "?? task.txt", manifest: "x".repeat(6 * 1024 * 1024) },
    evidence: [{ kind: "tdd_red", exitCode: 1, detail: "y".repeat(6 * 1024 * 1024) }] };
  const activeRuns = [{ intentId: "retained", projectRoot: "/project", taskId: "task", status: "paused" }];
  const source = { pausedHandoffs: [handoff], activeRuns };
  const discover = (server as any).captainDoctor ?? ((store: any) => store.doctor());
  const result = await discover({ doctor: async () => source });
  assert.ok(Buffer.byteLength(JSON.stringify(result)) < 10000, "discovery must fit ordinary MCP message buffers");
  const summary = result.pausedHandoffs[0];
  for (const key of ["intentId", "runId", "revision", "worktreePath", "branch", "taskId", "objective", "summary", "nextSteps", "blockers", "completedSteps", "context", "resumeDirective"]) {
    assert.deepEqual(summary[key], (handoff as any)[key], key);
  }
  assert.equal(summary.handoffId, "retained-2");
  assert.equal(summary.evidenceCount, 1);
  assert.deepEqual(summary.worktreeState, { head: handoff.worktreeState.head, tree: handoff.worktreeState.tree });
  assert.equal(summary.evidence, undefined);
  assert.strictEqual(result.activeRuns, activeRuns);
  assert.strictEqual(source.pausedHandoffs[0], handoff);
  assert.equal(handoff.worktreeState.manifest.length, 6 * 1024 * 1024);
  assert.equal(handoff.evidence[0].detail.length, 6 * 1024 * 1024);
});
