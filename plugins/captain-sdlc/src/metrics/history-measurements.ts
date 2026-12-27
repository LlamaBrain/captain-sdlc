import { z } from "zod";
import { accountSpans } from "./accounting.js";
import { activities, maxObservations, type Observation, type Span, type Usage } from "./contract.js";
import { usageSummary } from "./summaries.js";

const maxNamedPhases = 16;
const maxUsageGroups = 8;
const count = z.number().int().min(0).max(maxObservations);
const maximum = Number.MAX_SAFE_INTEGER;
const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:/@+#-]{0,179}$/);
const timingTotal = z.object({
  samples: count, total: z.number().finite().min(0).max(maximum).nullable(), overflow: z.boolean(),
}).strict();
const timingRow = z.object({
  activity: z.enum(activities), observations: count, elapsedMs: timingTotal, processMs: timingTotal,
}).strict();
const phaseRow = timingRow.extend({ phase: id }).strict();
const tokenTotal = z.object({
  tokens: z.number().int().min(0).max(maximum).nullable(),
  observed: count, missing: count, overflow: z.boolean(),
}).strict();
const usageFields = ["input", "output", "cachedInput", "cacheWrite", "reasoningOutput"] as const;
const usageRow = z.object({
  provider: id, model: id.nullable(), observations: count,
  tokens: z.object({
    input: tokenTotal, output: tokenTotal, cachedInput: tokenTotal, cacheWrite: tokenTotal, reasoningOutput: tokenTotal,
  }).strict(),
}).strict();

export const historyMeasurementsSchema = z.object({
  scopeCount: z.literal(1), processMs: timingTotal,
  activities: z.array(timingRow).max(activities.length),
  phases: z.array(phaseRow).max(maxNamedPhases),
  usage: z.array(usageRow).max(maxUsageGroups),
  omittedPhaseGroups: count,
  omittedUsageGroups: count,
  omittedUsageObservations: count,
}).strict();

type DurationTotal = z.infer<typeof timingTotal>;
type TimingRow = z.infer<typeof timingRow>;
type PhaseRow = z.infer<typeof phaseRow>;
type TokenTotal = z.infer<typeof tokenTotal>;
type UsageRow = z.infer<typeof usageRow>;
type SnapshotMeasurements = z.infer<typeof historyMeasurementsSchema>;
type Measurements = Omit<SnapshotMeasurements, "scopeCount"> & { scopeCount: number };

type AccumulatedMeasurements = Omit<Measurements, "activities" | "phases" | "usage"> & {
  activities: Map<TimingRow["activity"], TimingRow>;
  phases: Map<string, PhaseRow>;
  usage: Map<string, UsageRow>;
};

const emptyTime = (): DurationTotal => ({ samples: 0, total: null, overflow: false });
const emptyTokens = (): TokenTotal => ({ tokens: null, observed: 0, missing: 0, overflow: false });

function addTime(sum: DurationTotal, next: DurationTotal): void {
  sum.samples += next.samples;
  if (sum.overflow || next.overflow || (sum.total ?? 0) + (next.total ?? 0) > maximum) {
    sum.overflow = true;
    sum.total = null;
  } else if (next.total !== null) {
    sum.total = (sum.total ?? 0) + next.total;
  }
}

function sampleTime(sum: DurationTotal, time: number | null | undefined): void {
  if (time == null) return;
  addTime(sum, { samples: 1, total: time, overflow: false });
}

function addTimingRow<K, T extends TimingRow>(target: Map<K, T>, key: K, next: T): void {
  const row = target.get(key) ?? { ...next, observations: 0, elapsedMs: emptyTime(), processMs: emptyTime() };
  row.observations += next.observations;
  addTime(row.elapsedMs, next.elapsedMs);
  addTime(row.processMs, next.processMs);
  target.set(key, row);
}

export function newHistoryMeasurements(): AccumulatedMeasurements {
  return {
    scopeCount: 0, processMs: emptyTime(), activities: new Map(), phases: new Map(), usage: new Map(),
    omittedPhaseGroups: 0, omittedUsageGroups: 0, omittedUsageObservations: 0,
  };
}

export function addHistoryMeasurements(sum: AccumulatedMeasurements, next: Measurements): void {
  sum.scopeCount += next.scopeCount;
  addTime(sum.processMs, next.processMs);
  sum.omittedPhaseGroups += next.omittedPhaseGroups;
  sum.omittedUsageGroups += next.omittedUsageGroups;
  sum.omittedUsageObservations += next.omittedUsageObservations;
  for (const row of next.activities) addTimingRow(sum.activities, row.activity, row);
  for (const row of next.phases) addTimingRow(sum.phases, JSON.stringify([row.activity, row.phase]), row);
  for (const row of next.usage) {
    const key = JSON.stringify([row.provider, row.model]);
    const prior = sum.usage.get(key) ?? {
      provider: row.provider, model: row.model, observations: 0,
      tokens: { input: emptyTokens(), output: emptyTokens(), cachedInput: emptyTokens(),
        cacheWrite: emptyTokens(), reasoningOutput: emptyTokens() },
    };
    prior.observations += row.observations;
    for (const field of usageFields) {
      const sample = row.tokens[field], total = prior.tokens[field];
      total.observed += sample.observed;
      total.missing += sample.missing;
      const combined = (total.tokens ?? 0) + (sample.tokens ?? 0);
      total.overflow ||= sample.overflow || !Number.isSafeInteger(combined);
      if (total.overflow) total.tokens = null;
      else if (sample.tokens !== null) total.tokens = combined;
    }
    sum.usage.set(key, prior);
  }
}

export function historyMeasurementReport(sum: AccumulatedMeasurements) {
  const { activities: activityRows, phases, usage, ...totals } = sum;
  return {
    timeBasis: "cumulative-per-source-scope" as const,
    activeWallMs: null,
    overlapMs: null,
    ...totals,
    activities: activities.flatMap(activity => {
      const row = activityRows.get(activity);
      return row ? [row] : [];
    }),
    phases: [...phases.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, value]) => value),
    usage: [...usage.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, value]) => value),
  };
}

export function measureHistoryScope(observations: readonly Observation[]) {
  const spans = observations.filter((item): item is Span => item.kind === "span");
  const messages = observations.filter((item): item is Usage => item.kind === "usage");
  const accounted = accountSpans(spans, () => {});
  const activity = new Map<TimingRow["activity"], TimingRow>();
  const phases = new Map<string, PhaseRow>();
  let wallObservations = 0, elapsedObservations = 0, retries = 0;
  for (const { span, interval, elapsed, key } of accounted.timed) {
    if (interval) wallObservations++;
    if (elapsed !== undefined) elapsedObservations++;
    if (span.retry) retries++;
    const process = accounted.processBySpan.get(key);
    const measurements = { activity: span.activity, observations: 1, elapsedMs: emptyTime(), processMs: emptyTime() };
    sampleTime(measurements.elapsedMs, elapsed);
    sampleTime(measurements.processMs, process);
    if (span.timingRole !== "envelope") addTimingRow(activity, span.activity, measurements);
    if (span.phase) {
      const grouped = JSON.stringify([span.activity, span.phase]);
      addTimingRow(phases, grouped, { ...measurements, phase: span.phase });
    }
  }

  const processMs = emptyTime();
  sampleTime(processMs, accounted.processMs);
  const rankedPhases = [...phases.entries()].sort(([ak, a], [bk, b]) =>
    (b.elapsedMs.total ?? -1) - (a.elapsedMs.total ?? -1) || b.observations - a.observations || ak.localeCompare(bk));
  const rankedUsage = usageSummary(messages).sort((a, b) => b.observations - a.observations
    || a.provider.localeCompare(b.provider) || (a.model ?? "").localeCompare(b.model ?? ""));
  const measurements: SnapshotMeasurements = {
    scopeCount: 1, processMs,
    activities: activities.flatMap(name => {
      const row = activity.get(name);
      return row ? [row] : [];
    }),
    phases: rankedPhases.slice(0, maxNamedPhases).map(([, row]) => row),
    usage: rankedUsage.slice(0, maxUsageGroups).map(row => ({
      provider: row.provider, model: row.model, observations: row.observations,
      tokens: {
        input: row.tokens.input, output: row.tokens.output, cachedInput: row.tokens.cachedInput,
        cacheWrite: row.tokens.cacheWrite, reasoningOutput: row.tokens.reasoningOutput,
      },
    })),
    omittedPhaseGroups: Math.max(0, rankedPhases.length - maxNamedPhases),
    omittedUsageGroups: Math.max(0, rankedUsage.length - maxUsageGroups),
    omittedUsageObservations: rankedUsage.slice(maxUsageGroups).reduce((total, row) => total + row.observations, 0),
  };
  return { measurements, wallObservations, elapsedObservations, retries };
}
