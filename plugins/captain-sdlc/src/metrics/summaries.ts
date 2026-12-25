import type { Observation, Span, Usage } from "./contract.js";
import { distribution } from "./intervals.js";

export function group<T>(values: T[], key: (value: T) => string) {
  const buckets = new Map<string, T[]>();
  for (const value of values) {
    const name = key(value);
    const existing = buckets.get(name) ?? [];
    existing.push(value);
    buckets.set(name, existing);
  }
  return [...buckets].sort(([a], [b]) => a.localeCompare(b));
}

function evidenceIds(values: Observation[]) {
  return [...new Set(values.map(value => value.evidence.id))].sort();
}

export function usageSummary(usage: Usage[]) {
  const fields = ["input", "output", "cachedInput", "cacheWrite", "reasoningOutput"] as const;
  return group(usage, value => JSON.stringify([value.provider, value.model ?? null])).map(([, values]) => {
    const { provider, model } = values[0];
    return {
      provider, model: model ?? null, observations: values.length, evidence: evidenceIds(values),
      tokens: Object.fromEntries(fields.map(field => {
        const samples = values
          .filter(value => value.confidence === "exact" || value.confidence === "derived")
          .flatMap(value => value.usage[field] === undefined ? [] : [value.usage[field]!]);
        const total = samples.reduce((sum, value) => sum + value, 0);
        return [field, {
          observed: samples.length, missing: values.length - samples.length,
          tokens: samples.length && Number.isSafeInteger(total) ? total : null,
          overflow: !Number.isSafeInteger(total),
        }];
      })),
      equivalentCost: null,
      actualExpense: null,
    };
  });
}

type Timing = { span: Span; elapsed?: number; process?: number };

function workload(span: Span) {
  const ref = span.reference;
  return {
    repository: ref.repository, revision: ref.revision, project: ref.project ?? null,
    taskType: ref.taskType ?? null, estimateBucket: ref.estimateBucket ?? null,
    engine: ref.engine ?? null, hardware: ref.hardware ?? null, lane: ref.lane ?? null,
    buildMode: ref.buildMode ?? null, tool: span.tool ?? null,
    producer: span.producer,
  };
}

export function summarizeVerification(timing: Timing[]) {
  const verification = timing.filter(({ span }) => span.activity === "verification" || span.activity === "build");
  const buckets = group(verification, ({ span }) => JSON.stringify([
    workload(span), span.activity, span.suite ?? null, span.testCase ?? null, span.phase ?? null,
    span.timingRole ?? "activity",
  ]));
  return buckets.map(([, values]) => {
    const { span } = values[0];
    return {
      workload: workload(span), activity: span.activity, suite: span.suite ?? null,
      testCase: span.testCase ?? null, phase: span.phase ?? null, timingRole: span.timingRole ?? "activity",
      population: values.length,
      timing: distribution(values.flatMap(value => value.elapsed === undefined ? [] : [value.elapsed])),
      outcomes: Object.fromEntries(group(values, value => value.span.outcome).map(([outcome, group]) => [outcome, group.length])),
      retries: values.filter(value => value.span.retry).length,
      evidence: evidenceIds(values.map(value => value.span)),
    };
  }).sort((a, b) => (b.timing.totalMs ?? -1) - (a.timing.totalMs ?? -1));
}

export function summarizeBottlenecks(timing: Timing[]) {
  const candidates = timing.filter(({ span }) => span.timingRole !== "envelope"
    && ["verification", "build", "waiting", "tool-friction", "rework"].includes(span.activity));
  const buckets = group(candidates, ({ span }) => JSON.stringify([workload(span), span.activity, span.reason]));
  const ranked = buckets.map(([, values]) => {
    const { span } = values[0];
    return {
      activity: span.activity, reason: span.reason, workload: workload(span), recurrence: values.length,
      timing: distribution(values.flatMap(value => value.process === undefined ? [] : [value.process])),
      retries: values.filter(value => value.span.retry).length, criticalPathMs: null,
      confidence: [...new Set(values.map(value => value.span.confidence))].sort(),
      evidence: evidenceIds(values.map(value => value.span)),
    };
  }).sort((a, b) => (b.timing.totalMs ?? -1) - (a.timing.totalMs ?? -1) || b.recurrence - a.recurrence);
  const totals = new Map<string, number>();
  const cumulative = new Map<string, number>();
  for (const row of ranked) {
    const key = JSON.stringify(row.workload);
    totals.set(key, (totals.get(key) ?? 0) + (row.timing.totalMs ?? 0));
  }
  return ranked.map(row => {
    const key = JSON.stringify(row.workload);
    const total = totals.get(key)!;
    const next = (cumulative.get(key) ?? 0) + (row.timing.totalMs ?? 0);
    cumulative.set(key, next);
    return { ...row, cumulativeShareOfMeasuredBurden: total && row.timing.totalMs !== null ? next / total : null };
  });
}


export function summarizeActivity(timing: Timing[]) {
  const activity = timing.filter(({ span }) => span.timingRole !== "envelope");
  const dimension = (name: string, key: (value: Timing) => string) =>
    group(activity, value => JSON.stringify([key(value), value.span.activity])).map(([bucket, values]) => ({
      dimension: name, key: bucket, population: values.length,
      retries: values.filter(value => value.span.retry).length,
      process: distribution(values.flatMap(value => value.process ?? [])),
    }));
  return [
    ...dimension("tool", value => value.span.tool ?? "unknown"),
    ...dimension("dayUtc", value => value.span.timestamp?.slice(0, 10) ?? "unknown"),
    ...dimension("repository", value => value.span.reference.repository),
    ...dimension("project", value => value.span.reference.project ?? "unknown"),
    ...dimension("milestone", value => value.span.reference.milestone ?? "unknown"),
  ];
}


