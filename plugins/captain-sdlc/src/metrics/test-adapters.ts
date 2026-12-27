import { createHash } from "node:crypto";
import type { MetricsReference, Observation } from "./contract.js";

const maxSourceBytes = 16 * 1024 * 1024;
const maxObservations = 20_000;
const maxDiagnostics = 100;
type Span = Extract<Observation, { kind: "span" }>;
type Counts = NonNullable<Span["counts"]>;
type Outcome = Span["outcome"];
type SourceObject = Record<string, unknown>;

export interface TestSourceContext {
  reference: MetricsReference;
  evidenceId: string;
  producerVersion: string;
}

export interface NodeTapContext extends TestSourceContext {
  suite?: string;
  exitCode?: number;
  startedAt?: string;
  endedAt?: string;
}

export interface TestProjection {
  observations: Span[];
  diagnostics: string[];
}

function empty(reason: string): TestProjection {
  return { observations: [], diagnostics: [reason] };
}

function addDiagnostic(diagnostics: string[], message: string): void {
  if (diagnostics.length < maxDiagnostics) diagnostics.push(message);
  else if (diagnostics.length === maxDiagnostics) diagnostics.push("Further diagnostics omitted.");
}

function digest(parts: readonly string[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

function baseSpan(context: TestSourceContext, producer: string, seed: string): Pick<
  Span, "schemaVersion" | "kind" | "reference" | "producer" | "evidence" | "activity" | "tool"
> & { idFor: (...parts: string[]) => string } {
  const { repository, taskId, runId, attemptId, revision } = context.reference;
  const scope = [producer, repository, taskId ?? "", runId, attemptId, revision, seed];
  return {
    schemaVersion: 1,
    kind: "span",
    reference: context.reference,
    producer: { name: producer, version: context.producerVersion },
    evidence: { id: context.evidenceId, authority: "runner" },
    activity: "verification",
    tool: producer,
    idFor: (...parts) => producer + "-" + digest([...scope, ...parts]),
  };
}

function record(value: unknown): SourceObject | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as SourceObject : undefined;
}

function stableId(value: unknown): string | undefined {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._/:@-]{0,159}$/.test(value)
    ? value : undefined;
}

function label(value: string): string {
  // Keep ordinary test names, without copying locations, URLs, or arbitrary long output.
  return value.length > 0 && value.length <= 160 && !/[\p{Cc}\p{Cf}\\]|:\/\/|(?:^|\s)\/(?:[^/\s]+\/)|(?:password|token|secret|authorization)\s*[:=]/iu.test(value)
    ? value : "label-" + digest([value]).slice(0, 16);
}

function timestamp(value: unknown): string | undefined {
  const isoWithOffset = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
  if (typeof value !== "string" || !isoWithOffset.test(value)) return undefined;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
}

function wallTime(start: unknown, end: unknown, diagnostics: string[], source: string) {
  const startTime = timestamp(start);
  const endTime = timestamp(end);
  if ((start != null && !startTime) || (end != null && !endTime)) {
    addDiagnostic(diagnostics, source + " has an invalid wall timestamp.");
  }
  if (!startTime && endTime) addDiagnostic(diagnostics, source + " has an end timestamp without a known start.");
  const elapsedMs = startTime && endTime ? Date.parse(endTime) - Date.parse(startTime) : undefined;
  if (elapsedMs !== undefined && elapsedMs < 0) {
    addDiagnostic(diagnostics, source + " has reversed wall timestamps.");
    return {};
  }
  return {
    ...(startTime === undefined ? {} : { timestamp: startTime }),
    ...(startTime === undefined || endTime === undefined ? {} : { end: endTime }),
    ...(elapsedMs === undefined ? {} : { elapsedMs }),
  };
}

function emptyCounts(): Counts {
  return { passed: 0, failed: 0, skipped: 0, cancelled: 0 };
}

function countOutcome(counts: Counts, outcome: Outcome): void {
  if (outcome === "passed" || outcome === "failed" || outcome === "cancelled" || outcome === "skipped") {
    counts[outcome]++;
  }
}

function aithOutcome(source: SourceObject): Outcome | undefined {
  if (source.accepted === true && source.state === "passed") return "passed";
  if (source.accepted !== false) return undefined;
  switch (source.state) {
    case "failed":
    case "skipped":
    case "cancelled":
    case "interrupted":
      return source.state;
    default:
      return undefined;
  }
}

/** Read an explicit AITH RuntimeSmoke build-gate report, whose verdict belongs to AITH. */
export function projectAithGate(text: string, context: TestSourceContext): TestProjection {
  if (Buffer.byteLength(text, "utf8") > maxSourceBytes) return empty("AITH gate exceeds the source size limit.");

  let gate: SourceObject | undefined;
  try {
    gate = record(JSON.parse(text));
  } catch {
    return empty("AITH gate is not valid JSON.");
  }
  const artifact = record(gate?.artifactCopy);
  const runId = stableId(artifact?.copyId);
  const suite = stableId(gate?.suiteId);
  if (!gate || gate.schemaVersion !== 1 || !suite || !Array.isArray(gate.entries)) {
    return empty("Unsupported AITH build-gate document.");
  }
  if (!runId || typeof artifact?.revision !== "string" || !/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/i.test(artifact.revision)
    || artifact.revision.toLowerCase() !== context.reference.revision.toLowerCase()) {
    return empty("AITH gate has no matching exact build revision and artifact-copy identity.");
  }
  const gateOutcome = aithOutcome(gate);
  if ((gateOutcome !== "passed" && gateOutcome !== "failed") || (gateOutcome === "passed" && gate.failureCode != null)) {
    return empty("Inconsistent AITH build-gate verdict.");
  }
  if (gate.entries.length >= maxObservations) return empty("AITH gate exceeds the observation limit.");

  const diagnostics: string[] = [];
  const observations: Span[] = [];
  const counts = emptyCounts();
  const seenEntries = new Set<string>();
  const seenRuns = new Set<string>();
  const { idFor, ...base } = baseSpan(context, "aith-runtime-smoke", runId);
  const gateId = idFor(suite);
  for (const value of gate.entries) {
    const entry = record(value);
    const name = stableId(entry?.entryId);
    const outcome = entry && aithOutcome(entry);
    if (!entry || !name || !outcome || typeof entry.required !== "boolean" || !Array.isArray(entry.stages) || seenEntries.has(name)) {
      return empty("Invalid or duplicate AITH workflow entry.");
    }
    if (gateOutcome === "passed" && entry.required && outcome !== "passed") {
      return empty("AITH gate passes despite a required workflow nonpass.");
    }
    seenEntries.add(name);
    countOutcome(counts, outcome);
    const id = idFor(suite, name);
    const caseTiming = wallTime(entry.startedUtc, entry.endedUtc, diagnostics, "AITH workflow entry");
    observations.push({
      ...base, suite, id, parentId: gateId, testCase: name, confidence: "derived",
      reason: "runtime-smoke-case", outcome, timingRole: "envelope", ...caseTiming,
    });

    for (const stageValue of entry.stages) {
      if (observations.length >= maxObservations - 1) return empty("AITH gate exceeds the observation limit.");
      const stage = record(stageValue);
      const stageRun = stableId(stage?.runId);
      const workflow = stableId(stage?.workflowId);
      const correlation = stableId(stage?.correlationId);
      const stageOutcome = stage && aithOutcome(stage);
      if (!stage || !stageRun || !workflow || !correlation || !stageOutcome || seenRuns.has(stageRun)) {
        return empty("Invalid or duplicate AITH workflow stage.");
      }
      if (outcome === "passed" && stageOutcome !== "passed") return empty("AITH case passes despite a workflow stage nonpass.");
      seenRuns.add(stageRun);
      const stageId = idFor(suite, name, stageRun);
      const sourceStageId = stableId(stage.stageId);
      const sourceIdentity = { sourceRunId: stageRun, ...(sourceStageId ? { sourceStageId } : {}) };
      const stageTiming = wallTime(stage.startedUtc, stage.endedUtc, diagnostics, "AITH workflow stage");
      const runtime = record(record(stage.runtimeSmokeEvidence)?.result);
      const runtimeState = runtime?.terminalState;
      const runtimeMatches = runtime && runtime.workflowId === workflow && runtime.correlationId === correlation
        && (runtimeState === "passed" || runtimeState === "failed" || runtimeState === "cancelled");
      const runtimeTiming = runtimeMatches
        ? wallTime(runtime.startedUtc, runtime.endedUtc, diagnostics, "AITH runtime execution") : {};
      const hasRuntimeTiming = runtimeMatches && runtimeTiming.timestamp !== undefined && runtimeTiming.end !== undefined
        && stageTiming.timestamp !== undefined && stageTiming.end !== undefined
        && runtimeTiming.timestamp >= stageTiming.timestamp && runtimeTiming.end <= stageTiming.end
        && (stageOutcome !== "passed" || runtimeState === "passed");
      observations.push({
        ...base, suite, id: stageId, parentId: id, confidence: "derived", testCase: name,
        phase: "player-stage", reason: "runtime-smoke-player-stage", outcome: stageOutcome,
        timingRole: hasRuntimeTiming ? "envelope" : "activity", ...sourceIdentity, ...stageTiming,
      });
      if (runtime && !hasRuntimeTiming) addDiagnostic(diagnostics, "AITH runtime result lacks matching stage identity, verdict, or timing.");
      if (hasRuntimeTiming) {
        if (observations.length >= maxObservations - 1) return empty("AITH gate exceeds the observation limit.");
        observations.push({
          ...base, suite, id: idFor(suite, name, stageRun, "execution"), parentId: stageId,
          confidence: "derived", testCase: name, phase: "workflow-execution",
          reason: "runtime-smoke-execution", outcome: runtimeState, ...sourceIdentity, ...runtimeTiming,
        });
      }
    }
    if (outcome === "passed" && entry.stages.length === 0) return empty("AITH case passes without any observed workflow stage.");
  }
  if (!gate.entries.length && gateOutcome === "passed") return empty("AITH gate passes without any observed workflow.");

  const gateTiming = wallTime(gate.startedUtc, gate.endedUtc, diagnostics, "AITH build gate");
  observations.unshift({
    ...base, suite, id: gateId, confidence: "derived", reason: "runtime-smoke-gate",
    outcome: gateOutcome, counts, timingRole: "envelope", ...gateTiming,
  });
  return { observations, diagnostics };
}

interface TapItem {
  indent: number;
  name: string;
  outcome: Outcome;
  type?: "test" | "suite";
  elapsedMs?: number;
  failureType?: string;
  id?: string;
  parentId?: string;
}

const tapCounters = ["tests", "suites", "pass", "fail", "cancelled", "skipped", "todo"] as const;
type TapCounter = typeof tapCounters[number];

function parseTapDuration(value: string): number | undefined {
  if (!/^\d+(?:\.\d+)?$/.test(value)) return undefined;
  const n = Number(value);
  return Number.isFinite(n) && n <= Number.MAX_SAFE_INTEGER ? n : undefined;
}

function tapItemOutcome(item: TapItem): Outcome {
  if (item.outcome === "failed" && ["cancelledByParent", "testAborted", "testTimeoutFailure"]
    .includes(item.failureType ?? "")) {
    return "cancelled";
  }
  return item.outcome;
}

/** Read Node's TAP 13 reporter and keep only allowlisted numeric fields and test labels. */
export function projectNodeTap(text: string, context: NodeTapContext): TestProjection {
  if (Buffer.byteLength(text, "utf8") > maxSourceBytes) return empty("Node TAP exceeds the source size limit.");
  const lines = text.split(/\r?\n/);
  if (lines[0]?.replace(/^\uFEFF/, "") !== "TAP version 13") return empty("Expected a Node TAP version 13 report.");

  const diagnostics: string[] = [];
  const items: TapItem[] = [];
  const totals: Partial<Record<TapCounter, number>> = {};
  let pending: TapItem | undefined;
  let diagnosticIndent: number | undefined;
  let plan: number | undefined;
  let suiteDuration: number | undefined;
  let invalidTotals = false;
  let bailedOut = false;
  let invalidTimingCount = 0;

  for (const line of lines.slice(1)) {
    if (diagnosticIndent !== undefined && pending) {
      const prefix = " ".repeat(diagnosticIndent);
      if (line === prefix + "...") {
        items.push(pending);
        pending = undefined;
        diagnosticIndent = undefined;
      } else if (line.startsWith(prefix + "duration_ms: ")) {
        pending.elapsedMs = parseTapDuration(line.slice(diagnosticIndent + "duration_ms: ".length));
        if (pending.elapsedMs === undefined) invalidTimingCount++;
      } else if (line === prefix + "type: 'test'") {
        pending.type = "test";
      } else if (line === prefix + "type: 'suite'") {
        pending.type = "suite";
      } else if (/^ *failureType: '[A-Za-z]+'$/.test(line) && line.startsWith(prefix + "failureType: '")) {
        pending.failureType = line.slice(diagnosticIndent + "failureType: '".length, -1);
      }
      continue;
    }

    if (pending) {
      if (line === " ".repeat(pending.indent + 2) + "---") {
        diagnosticIndent = pending.indent + 2;
        continue;
      }
      items.push(pending);
      pending = undefined;
    }
    const result = /^( *)(ok|not ok) \d+ - ([^\r\n]+)$/.exec(line);
    if (result && result[1].length <= 256) {
      if (items.length >= maxObservations - 1) return empty("Node TAP exceeds the observation limit.");
      if (plan !== undefined) invalidTotals = true;
      const directive = / +# +(SKIP|TODO)(?:\s+.*)?$/i.exec(result[3]);
      const rawName = directive ? result[3].slice(0, directive.index) : result[3];
      const outcome = directive?.[1].toUpperCase() === "SKIP" ? "skipped"
        : directive ? "unknown" : result[2] === "ok" ? "passed" : "failed";
      pending = { indent: result[1].length, name: label(rawName), outcome };
      continue;
    }
    if (/^ *Bail out!(?: |$)/i.test(line)) bailedOut = true;
    const planMatch = /^1\.\.(\d+)$/.exec(line);
    if (planMatch) {
      invalidTotals ||= plan !== undefined;
      plan = Number(planMatch[1]);
    }
    const counter = /^# (tests|suites|pass|fail|cancelled|skipped|todo) (\d+)$/.exec(line);
    if (counter) {
      const key = counter[1] as TapCounter;
      invalidTotals ||= plan === undefined || totals[key] !== undefined || !Number.isSafeInteger(Number(counter[2]));
      totals[key] = Number(counter[2]);
    }
    const duration = /^# duration_ms (.*)$/.exec(line);
    if (duration) {
      invalidTotals ||= plan === undefined || suiteDuration !== undefined;
      suiteDuration = parseTapDuration(duration[1]);
      if (suiteDuration === undefined) invalidTimingCount++;
    }
  }

  if (pending) {
    if (items.length >= maxObservations - 1) return empty("Node TAP exceeds the observation limit.");
    if (diagnosticIndent === undefined) items.push(pending);
  }
  if (invalidTimingCount) addDiagnostic(diagnostics, "Node TAP contains invalid duration fields.");

  const observedCounts = emptyCounts();
  let topLevel = 0;
  let observedSuites = 0;
  let unknownTests = 0;
  const { idFor, ...base } = baseSpan(context, "node-test", context.evidenceId);
  const suite = label(context.suite ?? "node-test");
  const suiteId = idFor(suite);
  const ancestors: TapItem[] = [];
  for (let index = items.length - 1; index >= 0; index--) {
    const item = items[index];
    item.id = idFor(suite, String(index), item.name);
    while (ancestors.length && ancestors.at(-1)!.indent >= item.indent) ancestors.pop();
    item.parentId = ancestors.at(-1)?.id ?? suiteId;
    if (item.indent === 0) topLevel++;
    else if (!ancestors.length || ancestors.at(-1)!.indent !== item.indent - 4) invalidTotals = true;
    ancestors.push(item);
    if (item.type === "suite") observedSuites++;
    else if (tapItemOutcome(item) === "unknown") unknownTests++;
    else countOutcome(observedCounts, tapItemOutcome(item));
  }

  const hasSummary = plan !== undefined && tapCounters.every((key) => totals[key] !== undefined);
  const reconciled = hasSummary && !invalidTotals && plan === topLevel
    && totals.suites === observedSuites && totals.tests === items.length - observedSuites
    && totals.pass === observedCounts.passed && totals.fail === observedCounts.failed && totals.cancelled === observedCounts.cancelled
    && totals.skipped === observedCounts.skipped && totals.todo === unknownTests;
  const reportedFailure = observedCounts.failed + observedCounts.cancelled > 0;
  const exitMatches = context.exitCode === undefined || (context.exitCode === 0) === !reportedFailure;
  let outcome: Outcome;
  if (bailedOut || !hasSummary || diagnosticIndent !== undefined) {
    outcome = "interrupted";
    addDiagnostic(diagnostics, "Node TAP ended without a complete runner summary.");
  } else if (!reconciled || !exitMatches) {
    outcome = "unknown";
    addDiagnostic(diagnostics, "Node TAP runner summary disagrees with case outcomes, plan, or command exit.");
  } else {
    outcome = reportedFailure ? "failed" : "passed";
  }
  if (totals.todo) addDiagnostic(diagnostics, "Node TAP reports TODO cases, which remain outside pass/fail/skip/cancelled counts.");

  const timing = wallTime(context.startedAt, context.endedAt, diagnostics, "Node TAP command");
  const duration = outcome === "failed" || outcome === "passed" ? suiteDuration : undefined;
  const observations: Span[] = [{
    ...base, id: suiteId, suite, reason: "node-test-report", confidence: "exact",
    timingRole: "envelope", outcome, ...timing, ...(duration === undefined ? {} : { elapsedMs: duration }),
    ...(outcome === "failed" || outcome === "passed" ? { counts: observedCounts } : {}),
  }];
  for (const item of items) {
    const isSuite = item.type === "suite";
    observations.push({
      ...base, id: item.id!, parentId: item.parentId, suite: isSuite ? item.name : suite,
      ...(isSuite ? { phase: "test-suite", timingRole: "envelope" as const } : { testCase: item.name }),
      reason: isSuite ? "node-test-suite" : "node-test-case",
      confidence: "exact", outcome: tapItemOutcome(item),
      ...(item.elapsedMs === undefined ? {} : { elapsedMs: item.elapsedMs }),
    });
  }
  return { observations, diagnostics };
}


