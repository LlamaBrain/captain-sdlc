import { createHash } from "node:crypto";
import type { MetricsReference, Observation } from "./contract.js";

type UsageObservation = Extract<Observation, { kind: "usage" }>;
type Usage = UsageObservation["usage"];
type JsonObject = Record<string, unknown>;
type AdapterResult = { observations: UsageObservation[]; diagnostics: string[] };
type ParallelBurnContext = { reference: MetricsReference; evidenceId: string; sessionId: string; startedAt?: string; endedAt?: string };
type CodexContext = ParallelBurnContext & { rootTurnId: string };
type Projection = UsageObservation | "invalid" | undefined;

const MAX_INPUT_BYTES = 16 * 1024 * 1024;
const MAX_OBSERVATIONS = 20_000;
const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:+-]{0,159}$/;
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
const CODEX = { name: "codex", version: "0.180.0" };
const PARALLEL_BURN = { name: "parallel-burn", version: "1.2.0" };

function object(value: unknown): JsonObject | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as JsonObject : undefined;
}

function isId(value: unknown): value is string {
  return typeof value === "string" && IDENTIFIER.test(value);
}

function timestamp(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 48 || !ISO_TIME.test(value)) return;
  const day = value.slice(0, 10);
  const midnight = new Date(`${day}T00:00:00Z`);
  const time = Date.parse(value);
  if (!Number.isFinite(time) || !Number.isFinite(midnight.valueOf()) || midnight.toISOString().slice(0, 10) !== day) return;
  return new Date(time).toISOString();
}

function counter(record: JsonObject, field: string): number | undefined {
  const value = record[field];
  if (value === undefined || value === null) return;
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : Number.NaN;
}

function projectUsage(usage: Usage, omitZero: boolean): Usage | undefined {
  const entries = Object.entries(usage).filter(([, value]) => value !== undefined);
  if (entries.some(([, value]) => !Number.isSafeInteger(value))) return;
  const known = entries.filter(([, value]) => !omitZero || value > 0);
  return Object.fromEntries(known);
}

function observationId(producer: string, sessionId: string, recordId: string): string {
  const digest = createHash("sha256").update(JSON.stringify([sessionId, recordId])).digest("hex");
  return `${producer}:${digest}`;
}

function projectBounded(text: string, project: (row: JsonObject) => Projection): AdapterResult {
  if (Buffer.byteLength(text, "utf8") > MAX_INPUT_BYTES) {
    return { observations: [], diagnostics: ["Usage input exceeds 16 MiB. Select a smaller local export."] };
  }
  const observations = new Map<string, UsageObservation | null>();
  let invalid = 0;
  let conflicts = 0;
  for (let offset = 0; offset < text.length;) {
    const newline = text.indexOf("\n", offset);
    const end = newline === -1 ? text.length : newline;
    const line = text.slice(offset, end).trim();
    offset = end + 1;
    if (line === "") continue;
    let row: JsonObject | undefined;
    try {
      row = object(JSON.parse(line));
    } catch {
      invalid++;
      continue;
    }
    const candidate = row === undefined ? "invalid" : project(row);
    if (candidate === undefined) continue;
    if (candidate === "invalid") {
      invalid++;
      continue;
    }
    const previous = observations.get(candidate.id);
    if (previous === undefined) {
      if (observations.size >= MAX_OBSERVATIONS) {
        return { observations: [], diagnostics: ["Usage input exceeds 20,000 observations. Select a smaller local export."] };
      }
      observations.set(candidate.id, candidate);
    } else if (previous !== null && JSON.stringify(previous) !== JSON.stringify(candidate)) {
      conflicts++;
      observations.set(candidate.id, null);
    }
  }
  const accepted = [...observations.values()].filter((observation) => observation !== null);
  const diagnostics: string[] = [];
  if (invalid > 0) diagnostics.push(`${invalid} invalid usage input records omitted.`);
  if (conflicts > 0) diagnostics.push(`${conflicts} conflicting producer observation IDs omitted.`);
  if (accepted.length === 0) diagnostics.push("No usable usage observations matched the selected scope.");
  return { observations: accepted, diagnostics };
}

/** Codex 0.180.0 top-level token_usage_record rows. Read `usage` exactly once per response. */
export function adaptCodexUsage(text: string, context: CodexContext): AdapterResult {
  if (!isId(context.sessionId) || !isId(context.rootTurnId)) {
    return { observations: [], diagnostics: ["Codex usage requires a session ID and root turn ID."] };
  }
  return projectBounded(text, (row) => {
    if (row.type !== "token_usage_record") return;
    const payload = object(row.payload);
    if (!payload) return "invalid";
    if (payload.session_id !== context.sessionId || payload.root_turn_id !== context.rootTurnId) return;
    const observedAt = timestamp(row.timestamp);
    if (observedAt && ((context.startedAt && Date.parse(observedAt) < Date.parse(context.startedAt))
      || (context.endedAt && Date.parse(observedAt) > Date.parse(context.endedAt)))) return;
    const reportedUsage = payload.usage == null ? {} : object(payload.usage);
    if (!observedAt || !reportedUsage || !isId(payload.response_id)) return "invalid";
    const usage = projectUsage({
      input: counter(reportedUsage, "input_tokens"),
      cachedInput: counter(reportedUsage, "cached_input_tokens"),
      cacheWrite: counter(reportedUsage, "cache_write_input_tokens"),
      output: counter(reportedUsage, "output_tokens"),
      reasoningOutput: counter(reportedUsage, "reasoning_output_tokens"),
    }, false);
    if (!usage) return "invalid";
    return {
      schemaVersion: 1, kind: "usage", id: observationId(CODEX.name, context.sessionId, payload.response_id),
      reference: context.reference, producer: CODEX, evidence: { id: context.evidenceId, authority: "provider" },
      timestamp: observedAt, confidence: Object.keys(usage).length ? "exact" : "unavailable", provider: "codex",
      model: isId(payload.model) ? payload.model : undefined, usage,
    };
  });
}

/** Parallel Burn v1.2.0 MessageEvent 1.0 projections. Normalized zeros cannot establish coverage. */
export function adaptParallelBurnUsage(text: string, context: ParallelBurnContext): AdapterResult {
  if (!isId(context.sessionId)) {
    return { observations: [], diagnostics: ["Parallel Burn usage requires a session ID."] };
  }
  return projectBounded(text, (row) => {
    if (row.session_id !== context.sessionId) return;
    const observedAt = timestamp(row.timestamp);
    if (observedAt && ((context.startedAt && Date.parse(observedAt) < Date.parse(context.startedAt))
      || (context.endedAt && Date.parse(observedAt) > Date.parse(context.endedAt)))) return;
    const reportedUsage = object(row.usage);
    if (row.schema_version !== "1.0" || !observedAt || !reportedUsage || !isId(row.message_id) || !isId(row.model)) return "invalid";
    const granular = object(reportedUsage.cache_creation) ?? {};
    const shortCache = counter(granular, "ephemeral_5m_input_tokens");
    const longCache = counter(granular, "ephemeral_1h_input_tokens");
    const totalCache = counter(reportedUsage, "cache_creation_input_tokens");
    const usage = projectUsage({
      input: counter(reportedUsage, "input_tokens"),
      output: counter(reportedUsage, "output_tokens"),
      cachedInput: counter(reportedUsage, "cache_read_input_tokens"),
      cacheWrite: Math.max(totalCache ?? 0, (shortCache ?? 0) + (longCache ?? 0)),
    }, true);
    if (!usage) return "invalid";
    return {
      schemaVersion: 1, kind: "usage", id: observationId(PARALLEL_BURN.name, context.sessionId, row.message_id),
      reference: context.reference, producer: PARALLEL_BURN, evidence: { id: context.evidenceId, authority: "provider" },
      timestamp: observedAt, confidence: Object.keys(usage).length ? "derived" : "unavailable", provider: "anthropic", model: row.model, usage,
    };
  });
}



