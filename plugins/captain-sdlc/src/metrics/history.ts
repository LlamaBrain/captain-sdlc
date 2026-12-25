import { createHash } from "node:crypto";
import { attemptKey, maxObservations, observationKey, observationSchema, type MetricsReference, type Observation } from "./contract.js";
import {
  buildHistoryCheckpoint, exactHistoryBoundary, readHistorySnapshots, readHistoryTaskMarker, type HistoryBoundary, type HistoryCheckpoint,
} from "./history-checkpoint.js";
import { addHistoryMeasurements, historyMeasurementReport, newHistoryMeasurements } from "./history-measurements.js";
import { distribution } from "./intervals.js";

export { buildHistoryCheckpoint, writeHistoryCheckpoint, writeHistoryTaskMarker } from "./history-checkpoint.js";
export type { HistoryCheckpoint, HistoryCheckpointMetadata, HistoryTaskMarker, HistoryTaskMarkerOptions } from "./history-checkpoint.js";

type CaptainLocator = { repository: string; intentId: string };
export type PortableHistoryInput = {
  observations: readonly Observation[];
  authenticatedCaptain?: readonly Observation[];
};
export interface HistoryReportOptions {
  authorityRoot?: string;
  authenticatedCaptain?: Iterable<Observation> | AsyncIterable<Observation>;
  loadCaptain?: (locator: CaptainLocator) => Promise<readonly Observation[]>;
  portable?: Iterable<PortableHistoryInput> | AsyncIterable<PortableHistoryInput>;
}

type TaskKey = string;
type TaskEvidence = {
  repository: string;
  attempts: Set<string>;
  milestones: Set<string>;
  milestonesByRevision: Map<string, Set<string>>;
  boundaries: Map<string, HistoryBoundary | null>;
  measurements: ReturnType<typeof newHistoryMeasurements>;
};

type Outcome = "accepted" | "cancelled" | "unfinished" | "unverified";
type TaskSummary = {
  repository: string;
  milestone: string;
  outcome: Outcome;
  leadTimeMs?: number;
  approvedStartDayUtc: string;
  terminalDayUtc: string;
};
type Counts = { population: number } & Record<Outcome, number>;
type Rollup = Counts & { leadTimes: number[]; measurements: ReturnType<typeof newHistoryMeasurements> };
type HistoryIssue =
  | "unreadable-latest-snapshot" | "invalid-history-scope"
  | "unverified-task-projection" | "captain-lookup-failed" | "conflicting-task-boundary"
  | "reversed-task-boundaries" | "conflicting-milestone"
  | "invalid-portable-observation" | "portable-batch-limit" | "conflicting-portable-scope";

function taskKey(reference: MetricsReference): TaskKey | undefined {
  return reference.taskId ? JSON.stringify([reference.repository, reference.taskId]) : undefined;
}

function runAttemptKey(reference: MetricsReference): string {
  return JSON.stringify([reference.repository, reference.taskId, reference.runId, reference.attemptId]);
}

function addReference(tasks: Map<TaskKey, TaskEvidence>, reference: MetricsReference): TaskKey | undefined {
  const key = taskKey(reference);
  if (!key) return undefined;
  const task = tasks.get(key) ?? {
    repository: reference.repository, attempts: new Set<string>(), milestones: new Set<string>(),
    milestonesByRevision: new Map<string, Set<string>>(), boundaries: new Map<string, HistoryBoundary | null>(),
    measurements: newHistoryMeasurements(),
  };
  task.attempts.add(runAttemptKey(reference));
  if (reference.milestone) {
    task.milestones.add(reference.milestone);
    const scope = attemptKey(reference);
    const milestones = task.milestonesByRevision.get(scope) ?? new Set<string>();
    milestones.add(reference.milestone);
    task.milestonesByRevision.set(scope, milestones);
  }
  tasks.set(key, task);
  return key;
}

function firstKnown(values: HistoryBoundary[]): HistoryBoundary | undefined {
  return [...values].sort((a, b) => {
    const time = (a.timestamp ?? "\uffff").localeCompare(b.timestamp ?? "\uffff");
    return time || observationKey(a).localeCompare(observationKey(b));
  })[0];
}

function summarizeTask(task: TaskEvidence, issue: (code: HistoryIssue) => void): TaskSummary {
  const boundaries = [...task.boundaries.values()].filter((value): value is HistoryBoundary => value !== null);
  const start = firstKnown(boundaries.filter(value => value.outcome === "approved-start"));
  const accepted = firstKnown(boundaries.filter(value => value.outcome === "accepted"));
  const cancelled = firstKnown(boundaries.filter(value => value.outcome === "cancelled"));
  const terminal = accepted ?? cancelled;
  const outcome = accepted ? "accepted" : cancelled ? "cancelled" : boundaries.length ? "unfinished" : "unverified";
  let leadTimeMs: number | undefined;
  if (start?.timestamp && accepted?.timestamp) {
    const elapsed = Date.parse(accepted.timestamp) - Date.parse(start.timestamp);
    if (elapsed >= 0) leadTimeMs = elapsed;
    else issue("reversed-task-boundaries");
  }
  const boundMilestones = terminal && task.milestonesByRevision.get(attemptKey(terminal.reference));
  const knownMilestones = boundMilestones?.size ? boundMilestones : task.milestones;
  const trustedMilestone = terminal?.reference.milestone ?? (!terminal ? start?.reference.milestone : undefined);
  const milestone = trustedMilestone ?? (knownMilestones.size === 1 ? [...knownMilestones][0] : "unknown");
  if (!trustedMilestone && knownMilestones.size > 1) issue("conflicting-milestone");
  return {
    repository: task.repository, milestone, outcome, leadTimeMs,
    approvedStartDayUtc: start?.timestamp?.slice(0, 10) ?? "unknown",
    terminalDayUtc: terminal?.timestamp?.slice(0, 10) ?? "unknown",
  };
}

function emptyCounts(): Counts {
  return { population: 0, accepted: 0, cancelled: 0, unfinished: 0, unverified: 0 };
}

function sourceKey(reference: MetricsReference, sourceId: string): string {
  return JSON.stringify([attemptKey(reference), sourceId]);
}

function fingerprint(value: unknown): string {
  const encoded = JSON.stringify(value, (_key, part: unknown) => {
    if (!part || typeof part !== "object" || Array.isArray(part)) return part;
    return Object.fromEntries(Object.entries(part).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
  });
  return createHash("sha256").update(encoded).digest("hex");
}

function sourceSummary(snapshot: HistoryCheckpoint): string {
  const { observations, wallObservations, elapsedObservations, retries } = snapshot.coverage;
  return fingerprint([snapshot.reference, observations, wallObservations, elapsedObservations, retries, snapshot.measurements]);
}

function boundaryTime(boundary: HistoryBoundary): string | undefined {
  return boundary.timestamp && new Date(boundary.timestamp).toISOString();
}

type PortableSource = { snapshot: HistoryCheckpoint; contents: string };

function portableSource(records: Observation[], sourceId: string): PortableSource | undefined {
  const { reference } = records[0];
  const scopeReference = fingerprint(reference);
  let latest = -Infinity;
  for (const record of records) {
    if (fingerprint(record.reference) !== scopeReference) return undefined;
    const endpoint = record.kind === "span" ? record.end ?? record.timestamp : record.timestamp;
    if (endpoint) latest = Math.max(latest, Date.parse(endpoint));
  }
  const snapshot = buildHistoryCheckpoint(records, {
    reference, sourceId, generation: 1, evidenceId: sourceId,
    observedAt: Number.isFinite(latest) ? new Date(latest).toISOString() : undefined,
  });
  if (snapshot.coverage.conflictingIdentities) return undefined;
  const contents = fingerprint([...new Set(records.map(fingerprint))].sort());
  return { snapshot, contents };
}

export async function readHistoryReport(directory: string, options: HistoryReportOptions = {}) {
  const tasks = new Map<TaskKey, TaskEvidence>();
  const measurements = newHistoryMeasurements();
  const locators = new Map<string, { locator: CaptainLocator; allowedRuns: Set<string> }>();
  const diagnostics = new Map<HistoryIssue, number>();
  const issue = (code: HistoryIssue) => diagnostics.set(code, (diagnostics.get(code) ?? 0) + 1);
  const coverage = {
    latestSourceSnapshots: 0, latestTaskMarkers: 0, supersededSnapshots: 0, unreadableLatestSnapshots: 0,
    unassociatedSourceSnapshots: 0, inputObservations: 0, observations: 0, wallObservations: 0,
    elapsedObservations: 0, retries: 0, duplicateObservations: 0, conflictingIdentities: 0,
    invalidObservations: 0, portableTaskClaims: 0, attempts: 0, verifiedTaskBoundaries: 0,
    verifiedTaskMarkers: 0, verifiedLeadTime: 0,
  };
  let firstObservedAt: string | null = null, lastObservedAt: string | null = null;
  const localSources = options.portable ? new Map<string, string>() : undefined;

  function useBoundary(raw: Observation, allowedRuns?: Set<string>): void {
    const normalized = observationSchema.safeParse(raw);
    if (!normalized.success || !exactHistoryBoundary(normalized.data)) return;
    const boundary = normalized.data;
    const key = taskKey(boundary.reference);
    if (!key || (allowedRuns && !allowedRuns.has(JSON.stringify([key, boundary.reference.runId])))) return;
    addReference(tasks, boundary.reference);
    const task = tasks.get(key)!;
    boundary.timestamp = boundaryTime(boundary);
    const identity = observationKey(boundary);
    const previous = task.boundaries.get(identity);
    if (previous === null) return;
    if (previous && (previous.outcome !== boundary.outcome || previous.timestamp !== boundary.timestamp
      || previous.reference.milestone !== boundary.reference.milestone)) {
      task.boundaries.set(identity, null);
      issue("conflicting-task-boundary");
      return;
    }
    if (!previous || JSON.stringify(boundary.evidence) < JSON.stringify(previous.evidence)) {
      task.boundaries.set(identity, boundary);
    }
  }

  function observeAt(observedAt: string | undefined): void {
    if (!observedAt) return;
    if (!firstObservedAt || observedAt < firstObservedAt) firstObservedAt = observedAt;
    if (!lastObservedAt || observedAt > lastObservedAt) lastObservedAt = observedAt;
  }

  function useSource(snapshot: HistoryCheckpoint, key: TaskKey | undefined): void {
    coverage.latestSourceSnapshots++;
    if (!key) coverage.unassociatedSourceSnapshots++;
    if (snapshot.measurements) {
      addHistoryMeasurements(measurements, snapshot.measurements);
      if (key) addHistoryMeasurements(tasks.get(key)!.measurements, snapshot.measurements);
    }
    for (const field of Object.keys(snapshot.coverage) as (keyof typeof snapshot.coverage)[]) {
      coverage[field] += snapshot.coverage[field];
    }
  }

  for await (const result of readHistorySnapshots(directory)) {
    coverage.supersededSnapshots += result.superseded;
    if (result.issue) {
      coverage.unreadableLatestSnapshots++;
      issue(result.issue);
    }
    const snapshot = result.snapshot;
    if (!snapshot) continue;
    observeAt(snapshot.observedAt);
    const key = addReference(tasks, snapshot.reference);
    const { repository, runId } = snapshot.reference;
    if (options.loadCaptain && key && snapshot.captainIntentId) {
      const locator = { repository, intentId: snapshot.captainIntentId };
      const locatorKey = JSON.stringify(locator);
      const item = locators.get(locatorKey) ?? { locator, allowedRuns: new Set<string>() };
      item.allowedRuns.add(JSON.stringify([key, runId]));
      locators.set(locatorKey, item);
    }
    if ("projectionId" in snapshot) {
      coverage.latestTaskMarkers++;
      if (!options.authorityRoot) {
        issue("unverified-task-projection");
        continue;
      }
      try {
        const boundaries = await readHistoryTaskMarker(options.authorityRoot, snapshot);
        for (const boundary of boundaries) useBoundary(boundary);
        coverage.verifiedTaskMarkers++;
      } catch {
        issue("unverified-task-projection");
      }
      continue;
    }
    localSources?.set(sourceKey(snapshot.reference, snapshot.sourceId), sourceSummary(snapshot));
    useSource(snapshot, key);
  }
  if (options.authenticatedCaptain) {
    for await (const boundary of options.authenticatedCaptain) useBoundary(boundary);
  }
  if (options.loadCaptain) {
    for (const { locator, allowedRuns } of locators.values()) {
      try {
        for (const boundary of await options.loadCaptain(locator)) useBoundary(boundary, allowedRuns);
      } catch {
        issue("captain-lookup-failed");
      }
    }
  }
  if (options.portable) {
    const sources = new Map<string, HistoryCheckpoint>();
    const seen = new Map<string, string>();
    const conflicts = new Set<string>();
    const taskClaims = new Map<string, HistoryBoundary>();
    for await (const batch of options.portable) {
      if (batch.observations.length > maxObservations || (batch.authenticatedCaptain?.length ?? 0) > maxObservations) {
        issue("portable-batch-limit");
        continue;
      }
      for (const value of batch.authenticatedCaptain ?? []) useBoundary(value);
      const groups = new Map<string, Observation[]>();
      for (const value of batch.observations) {
        const parsed = observationSchema.safeParse(value);
        if (!parsed.success) {
          issue("invalid-portable-observation");
          continue;
        }
        const observation = parsed.data;
        if (observation.kind === "task") {
          const key = JSON.stringify([observationKey(observation), observation.outcome, boundaryTime(observation)]);
          taskClaims.set(key, observation);
          continue;
        }
        const key = sourceKey(observation.reference, observation.evidence.id);
        const group = groups.get(key) ?? [];
        group.push(observation);
        groups.set(key, group);
      }
      for (const [key, records] of groups) {
        if (conflicts.has(key)) continue;
        const candidate = portableSource(records, records[0].evidence.id);
        const local = localSources?.get(key);
        const prior = seen.get(key);
        if (!candidate || (local !== undefined && local !== sourceSummary(candidate.snapshot))
          || (prior !== undefined && prior !== candidate.contents)) {
          conflicts.add(key);
          sources.delete(key);
          issue("conflicting-portable-scope");
        } else if (prior === undefined) {
          seen.set(key, candidate.contents);
          if (local === undefined) sources.set(key, candidate.snapshot);
        }
      }
    }
    for (const [, snapshot] of [...sources].sort(([a], [b]) => a.localeCompare(b))) {
      observeAt(snapshot.observedAt);
      useSource(snapshot, addReference(tasks, snapshot.reference));
    }
    for (const claim of taskClaims.values()) {
      const key = taskKey(claim.reference);
      if (!key) continue;
      const task = tasks.get(key);
      const verified = task?.boundaries.get(observationKey(claim));
      if (verified?.outcome === claim.outcome && verified.timestamp === boundaryTime(claim)) continue;
      coverage.portableTaskClaims++;
      if (!task) addReference(tasks, claim.reference);
    }
  }

  const population = emptyCounts();
  const dimensions = {
    repository: new Map<string, Rollup>(),
    milestone: new Map<string, Rollup>(),
    approvedStartDayUtc: new Map<string, Rollup>(),
    terminalDayUtc: new Map<string, Rollup>(),
  };
  for (const task of tasks.values()) {
    const facts = summarizeTask(task, issue);
    const measured = historyMeasurementReport(task.measurements);
    coverage.attempts += task.attempts.size;
    coverage.verifiedTaskBoundaries += [...task.boundaries.values()].filter(Boolean).length;
    if (facts.leadTimeMs !== undefined) coverage.verifiedLeadTime++;
    population.population++;
    population[facts.outcome]++;
    for (const dimension of Object.keys(dimensions) as (keyof typeof dimensions)[]) {
      const key = facts[dimension];
      const map = dimensions[dimension];
      const row = map.get(key) ?? { ...emptyCounts(), leadTimes: [], measurements: newHistoryMeasurements() };
      row.population++;
      row[facts.outcome]++;
      if (facts.leadTimeMs !== undefined) row.leadTimes.push(facts.leadTimeMs);
      addHistoryMeasurements(row.measurements, measured);
      map.set(key, row);
    }
  }
  const rows = (values: Map<string, Rollup>) => [...values].sort(([a], [b]) => a.localeCompare(b))
    .map(([key, { leadTimes, measurements, ...counts }]) => ({
      key, ...counts, leadTime: distribution(leadTimes), measurements: historyMeasurementReport(measurements),
    }));
  return {
    schemaVersion: 1 as const,
    coverage: { ...coverage, firstObservedAt, lastObservedAt },
    population,
    measurements: historyMeasurementReport(measurements),
    rollups: {
      repository: rows(dimensions.repository), milestone: rows(dimensions.milestone),
      approvedStartDayUtc: rows(dimensions.approvedStartDayUtc), terminalDayUtc: rows(dimensions.terminalDayUtc),
    },
    diagnostics: [...diagnostics].sort(([a], [b]) => a.localeCompare(b)).map(([code, count]) => ({ code, count })),
  };
}
