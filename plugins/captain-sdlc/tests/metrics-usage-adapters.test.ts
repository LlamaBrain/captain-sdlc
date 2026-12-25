import assert from "node:assert/strict";
import test from "node:test";
import { adaptCodexUsage, adaptParallelBurnUsage } from "../src/metrics/usage-adapters.js";

const reference = {
  schemaVersion: 1 as const,
  repository: "LlamaBrain/captain-sdlc",
  taskId: "CAP-004",
  runId: "run-1",
  attemptId: "attempt-1",
  revision: "a".repeat(40),
};
const context = { reference, evidenceId: "codex-export", sessionId: "session-1", rootTurnId: "turn-1" };
const timestamp = "2026-12-24T10:00:00.001Z";
const usage = { input_tokens: 100, cached_input_tokens: 40, output_tokens: 21, reasoning_output_tokens: 5 };
const codexPayload = {
  session_id: context.sessionId,
  root_turn_id: context.rootTurnId,
  thread_id: "child-thread",
  turn_id: "child-turn",
  response_id: "resp_1",
  model: "gpt-5.6",
  usage,
  turn_token_usage: { input_tokens: 800 },
  thread_token_usage: { input_tokens: 5_000 },
};

test("Codex 0.180.0 projects only selected root-turn response usage and deduplicates replay", () => {
  const response = { timestamp, type: "token_usage_record", payload: codexPayload };
  const text = [
    { timestamp, type: "event_msg", payload: { type: "token_count", info: usage } },
    { timestamp, type: "compacted", payload: { latest_token_usage_record: codexPayload } },
    { timestamp, type: "response_item", payload: { text: "private content" } },
    { ...response, payload: { ...codexPayload, root_turn_id: "other-turn" } },
    { ...response, payload: { ...codexPayload, session_id: "other-session" } },
    response,
    { ...response, ordinal: 500, payload: { ...codexPayload, thread_token_usage: { input_tokens: 8_000 } } },
  ].map((row) => JSON.stringify(row)).join("\r\n");
  const result = adaptCodexUsage(text, context);
  assert.deepEqual(result.diagnostics, []);
  assert.equal(result.observations.length, 1);
  const observation = result.observations[0];
  assert.deepEqual(observation.usage, { input: 100, cachedInput: 40, output: 21, reasoningOutput: 5 });
  assert.equal(observation.timestamp, timestamp);
  assert.deepEqual(observation.reference, reference);
  assert.deepEqual(observation.producer, { name: "codex", version: "0.180.0" });
  assert.deepEqual(observation.evidence, { id: context.evidenceId, authority: "provider" });
  assert.equal(observation.id, adaptCodexUsage(JSON.stringify(response), context).observations[0].id);
  assert.doesNotMatch(JSON.stringify(result), /private content|child-thread|5000|8000/);
});

test("Codex reports contradictory responses and preserves explicit zero and absent fields", () => {
  const conflicted = [usage, { ...usage, output_tokens: 22 }].map((responseUsage) => ({
    timestamp, type: "token_usage_record", payload: { ...codexPayload, usage: responseUsage },
  }));
  const invalid = {
    timestamp, type: "token_usage_record", payload: { ...codexPayload, response_id: "resp_invalid", usage: { input_tokens: -1 } },
  };
  const complete = {
    timestamp, type: "token_usage_record", payload: { ...codexPayload, response_id: "resp_zero", usage: { input_tokens: 0 } },
  };
  const result = adaptCodexUsage([invalid, ...conflicted, complete].map((row) => JSON.stringify(row)).join("\n"), context);
  assert.equal(result.observations.length, 1);
  assert.deepEqual(result.observations[0].usage, { input: 0 });
  assert.match(result.diagnostics.join("\n"), /invalid/i);
  assert.match(result.diagnostics.join("\n"), /conflict/i);
});

test("Parallel Burn projects per-message usage for the selected session without assuming normalized zeros", () => {
  const row = {
    schema_version: "1.0",
    message_id: "msg_1",
    session_id: context.sessionId,
    project: "private-worktree-basename",
    timestamp,
    model: "claude-opus-4-8",
    usage: {
      input_tokens: 0,
      output_tokens: 29,
      cache_creation_input_tokens: 15,
      cache_read_input_tokens: 60,
      cache_creation: { ephemeral_5m_input_tokens: 12, ephemeral_1h_input_tokens: 4 },
    },
  };
  const text = [row, { ...row, session_id: "other" }, { ...row, project: "other-basename" }]
    .map((item) => JSON.stringify(item)).join("\n");
  const result = adaptParallelBurnUsage(text, context);
  assert.deepEqual(result.diagnostics, []);
  assert.equal(result.observations.length, 1);
  assert.deepEqual(result.observations[0].usage, { output: 29, cachedInput: 60, cacheWrite: 16 });
  assert.equal(result.observations[0].provider, "anthropic");
  assert.doesNotMatch(JSON.stringify(result), /private-worktree-basename|other-basename/);
});

test("usage projections reject input above the byte and observation limits", () => {
  const oversized = adaptCodexUsage("\u00e9".repeat(8 * 1024 * 1024 + 1), context);
  assert.equal(oversized.observations.length, 0);
  assert.match(oversized.diagnostics.join("\n"), /16 MiB/);
  const responses = Array.from({ length: 20_001 }, (_, index) => JSON.stringify({
    timestamp, type: "token_usage_record", payload: { ...codexPayload, response_id: `resp_${index}` },
  }));
  const overCount = adaptCodexUsage(responses.join("\n"), context);
  assert.equal(overCount.observations.length, 0);
  assert.match(overCount.diagnostics.join("\n"), /20,000/);
});

test("Codex keeps the denominator for recognized responses with missing usage", () => {
  const records = [
    { ...codexPayload, response_id: "resp_missing", usage: null },
    { ...codexPayload, response_id: "resp_known", usage: { input_tokens: 0 } },
  ].map(payload => JSON.stringify({ type: "token_usage_record", timestamp, payload }));
  const result = adaptCodexUsage(records.join("\n"), context);
  assert.equal(result.observations.length, 2);
  assert.deepEqual(result.observations[0].usage, {});
  assert.equal(result.observations[0].confidence, "unavailable");
  assert.deepEqual(result.observations[1].usage, { input: 0 });
});

