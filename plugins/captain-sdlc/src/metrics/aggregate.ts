import { accountSpans } from "./accounting.js";
import { maxObservations, observationKey, observationSchema, type Observation, type Span, type Usage } from "./contract.js";
import { distribution, type Diagnostic } from "./intervals.js";
import { group, summarizeActivity, summarizeBottlenecks, summarizeVerification, usageSummary } from "./summaries.js";

function isSpanClosure(open: Observation, closed: Observation): boolean {
  if (open.kind !== "span" || closed.kind !== "span" || open.outcome !== "open" || closed.outcome === "open"
    || !open.timestamp || !closed.timestamp || (closed.end === undefined && closed.elapsedMs === undefined)
    || open.elapsedMs !== undefined) return false;
  if (open.timestamp !== closed.timestamp
    && open.producer.name !== "captain-metrics-capture") return false;
  const facts = (span: Span) => {
    const { outcome, timestamp, end, elapsedMs, evidence, wallClock, ...identity } = span;
    return JSON.stringify({ ...identity, authority: evidence.authority,
      wallClock: span.producer.name === "captain-metrics-capture" ? undefined : wallClock });
  };
  return facts(open) === facts(closed);
}

type Variant = { observation: Observation; occurrences: number };

export function normalizeObservations(input: unknown[], diagnostic: Diagnostic) {
  if (input.length > maxObservations) throw new Error("observation limit exceeded");
  const records = new Map<string, Map<string, Variant>>();
  for (const candidate of input) {
    const result = observationSchema.safeParse(candidate);
    if (!result.success) {
      diagnostic("invalid-observation");
      continue;
    }
    const observation = result.data;
    if (observation.timestamp) observation.timestamp = new Date(observation.timestamp).toISOString();
    if (observation.kind === "span" && observation.end) observation.end = new Date(observation.end).toISOString();
    // Provider records have a stable source identity even if an importer assigns
    // the same response to a different Captain task or attempt.
    const key = observation.kind === "usage" ? JSON.stringify([observation.producer.name, observation.id]) : observationKey(observation);
    const facts = JSON.stringify({ ...observation, evidence: { authority: observation.evidence.authority } });
    const variants = records.get(key) ?? new Map<string, Variant>();
    const prior = variants.get(facts);
    if (!prior) variants.set(facts, { observation, occurrences: 1 });
    else {
      prior.occurrences++;
      if (JSON.stringify(observation.evidence) < JSON.stringify(prior.observation.evidence)) prior.observation = observation;
    }
    records.set(key, variants);
  }

  const observations: Observation[] = [];
  let duplicates = 0, conflictedIdentities = 0;
  for (const [, variants] of [...records].sort(([a], [b]) => a.localeCompare(b))) {
    const states = [...variants.values()];
    const [first, second] = states;
    duplicates += states.reduce((total, state) => total + state.occurrences - 1, 0);
    if (states.length === 1) observations.push(first.observation);
    else if (states.length === 2 && isSpanClosure(first.observation, second.observation)) observations.push(second.observation);
    else if (states.length === 2 && isSpanClosure(second.observation, first.observation)) observations.push(first.observation);
    else {
      conflictedIdentities++;
      diagnostic("producer-identity-conflict", states.map(state => state.observation.evidence.id).sort()[0]);
    }
  }
  return { observations, duplicates, conflictedIdentities };
}


function taskStatus(values: Observation[], diagnostic: Diagnostic) {
  const boundaries = values.filter((value): value is Extract<Observation, { kind: "task" }> => value.kind === "task"
    && value.evidence.authority === "captain" && value.confidence === "exact");
  const start = boundaries.filter(value => value.outcome === "approved-start").flatMap(value => value.timestamp ?? []).sort()[0];
  const accepted = boundaries.filter(value => value.outcome === "accepted");
  const acceptance = [...accepted].sort((a, b) => (a.timestamp ?? "\uffff").localeCompare(b.timestamp ?? "\uffff"))[0];
  const finish = acceptance?.timestamp;
  const cancelled = boundaries.find(value => value.outcome === "cancelled");
  let leadMs: number | null = null;
  if (start && finish) {
    const elapsed = Date.parse(finish) - Date.parse(start);
    if (elapsed >= 0) leadMs = elapsed;
    else diagnostic("reversed-task-boundaries", accepted[0].evidence.id);
  }
  return {
    outcome: accepted.length ? "accepted" as const : cancelled ? "cancelled" as const : "unfinished" as const,
    startedAt: start ?? null, acceptedAt: finish ?? null, leadMs,
    terminalReference: (acceptance ?? cancelled)?.reference ?? null,
  };
}

function taskSummary(values: Observation[], diagnostic: Diagnostic) {
  const reference = values[0].reference;
  const spans = values.filter((value): value is Span => value.kind === "span");
  const records = [...values].sort((a, b) => (a.timestamp ?? "\uffff").localeCompare(b.timestamp ?? "\uffff"));
  const { timed, processBySpan, ...totals } = accountSpans(spans, diagnostic);
  return {
    timeline: records,
    timing: timed.map(({ span, elapsed, key }) => ({ span, elapsed, process: processBySpan.get(key) })),
    summary: {
      repository: reference.repository, taskId: reference.taskId,
      ...taskStatus(values, diagnostic), ...totals,
      observations: values.length, attempts: group(values, value =>
        JSON.stringify([value.reference.runId, value.reference.attemptId])).length,
      retries: spans.filter(span => span.retry).length,
    },
  };
}

type Task = ReturnType<typeof taskSummary>;
function rollups(tasks: Task[]) {
  const cohorts: Record<string, Map<string, Task[]>> = {};
  for (const task of tasks) {
    const refs = task.timeline.map(value => value.reference);
    const stratum = (ref: Observation["reference"]) => JSON.stringify([ref.repository, ref.revision,
      ref.taskType ?? null, ref.engine ?? null, ref.estimateBucket ?? null, ref.hardware ?? null,
      ref.lane ?? null, ref.buildMode ?? null]);
    const strata = refs.map(stratum);
    const dimensions = {
      repository: [task.summary.repository],
      project: refs.flatMap(ref => ref.project ?? []),
      milestone: refs.flatMap(ref => ref.milestone ?? []),
      approvedStartDayUtc: [task.summary.startedAt?.slice(0, 10) ?? "unknown"],
      tool: task.timing.map(value => value.span.tool ?? "unknown"),
      stratum: strata,
    };
    for (const [dimension, keys] of Object.entries(dimensions)) {
      const bucket = cohorts[dimension] ??= new Map();
      for (const key of new Set(keys.length ? keys : ["unknown"])) {
        const members = bucket.get(key) ?? [];
        members.push(task);
        bucket.set(key, members);
      }
    }
  }
  return Object.fromEntries(Object.entries(cohorts).map(([dimension, bucket]) => [
    dimension, [...bucket].sort(([a], [b]) => a.localeCompare(b)).map(([key, members]) => ({
      key, population: members.length,
      ...cohortResults(dimension, key, members),
    })),
  ]));
}

function cohortResults(dimension: string, key: string, members: Task[]) {
  const qualify = (value: Task) => {
    const ref = value.summary.terminalReference;
    if (dimension !== "stratum") return true;
    if (!ref) return false;
    return key === JSON.stringify([ref.repository, ref.revision, ref.taskType ?? null, ref.engine ?? null,
      ref.estimateBucket ?? null, ref.hardware ?? null, ref.lane ?? null, ref.buildMode ?? null]);
  };
  const outcomes = members.filter(qualify);
  const accepted = outcomes.filter(value => value.summary.outcome === "accepted");
  const cancelled = outcomes.filter(value => value.summary.outcome === "cancelled");
  return {
    accepted: accepted.length, cancelled: cancelled.length,
    unfinished: members.filter(value => value.summary.outcome === "unfinished").length,
    terminalInAnotherStratum: members.length - outcomes.length - (dimension === "stratum" ? members.filter(value => value.summary.outcome === "unfinished").length : 0),
    leadTime: distribution(accepted.flatMap(value => value.summary.leadMs ?? [])),
  };
}
export function aggregateMetrics(input: unknown[], authenticatedCaptain: Observation[] = []) {
  const issues = new Map<string, { code: string; count: number; evidence: string[] }>();
  const diagnostic: Diagnostic = (code, evidence) => {
    const item = issues.get(code) ?? { code, count: 0, evidence: [] };
    item.count++;
    if (evidence && item.evidence.length < 10 && !item.evidence.includes(evidence)) item.evidence.push(evidence);
    issues.set(code, item);
  };
  const portable = input.filter(value => !(value && typeof value === "object" && "kind" in value && value.kind === "task"));
  const trustedMarkers = new Map(authenticatedCaptain.filter(value => value.kind === "task")
    .map(value => [observationKey(value), value]));
  const unverifiedTaskBoundaries = input.filter(value => {
    if (!(value && typeof value === "object" && "kind" in value && value.kind === "task")) return false;
    const parsed = observationSchema.safeParse(value);
    if (!parsed.success || parsed.data.kind !== "task") return true;
    const trusted = trustedMarkers.get(observationKey(parsed.data));
    return trusted?.outcome !== parsed.data.outcome || trusted.timestamp !== parsed.data.timestamp;
  }).length;
  const { observations, duplicates, conflictedIdentities } = normalizeObservations([...portable, ...authenticatedCaptain], diagnostic);
  const tasks = group(observations.filter(value => value.reference.taskId !== undefined),
    value => JSON.stringify([value.reference.repository, value.reference.taskId]))
    .map(([, task]) => taskSummary(task, diagnostic));
  const unassociated = group(observations.filter(value => value.reference.taskId === undefined),
    value => JSON.stringify([value.reference.repository, value.reference.runId]))
    .map(([, workload]) => taskSummary(workload, diagnostic));
  const timing = [...tasks, ...unassociated].flatMap(task => task.timing);
  return {
    schemaVersion: 1 as const,
    association: "pending" as const,
    observationCount: observations.length, duplicates, conflictedIdentities, unverifiedTaskBoundaries,
    diagnostics: [...issues.values()].sort((a, b) => a.code.localeCompare(b.code)),
    tasks: tasks.map(({ summary, timeline }) => ({ ...summary, timeline })),
    unassociated: unassociated.map(({ summary, timeline }) => ({ ...summary, timeline })),
    rollups: rollups(tasks),
    activityRollups: summarizeActivity(timing),
    bottlenecks: summarizeBottlenecks(timing),
    verification: summarizeVerification(timing),
    usage: usageSummary(observations.filter((value): value is Usage => value.kind === "usage")),
  };
}










