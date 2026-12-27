import { activities, type Activity, type Span } from "./contract.js";
import { dependencyTime, validParents } from "./dependencies.js";
import { intervalLength, subtract, timeSpan, union, type Diagnostic, type Interval } from "./intervals.js";

const active = (activity: Activity) => activity !== "waiting" && activity !== "human-attention";

type ActivityTotal = {
  observed: number; wallSamples: number; elapsedSamples: number;
  inclusiveMs: number | null; exclusiveMs: number | null; processMs: number | null;
};
type Point = { at: number; activity: Activity; change: 1 | -1 };

function wallTotals(points: Point[], totals: Record<Activity, ActivityTotal>) {
  const activeKnown = activities.some(activity => active(activity) && totals[activity].wallSamples);
  let activeWallMs = activeKnown ? 0 : null, overlapMs = activeKnown ? 0 : null;
  let waitingOverlapWithWorkMs = totals.waiting.wallSamples && activeKnown ? 0 : null;
  const open = new Map<Activity, number>();
  let previous = 0;
  for (const { at, activity, change } of points.sort((a, b) => a.at - b.at)) {
    const elapsed = at - previous;
    if (elapsed && open.size) {
      let activeCount = 0;
      for (const [name, concurrent] of open) if (active(name)) activeCount += concurrent;
      if (activeCount) activeWallMs! += elapsed;
      if (activeCount > 1) overlapMs! += elapsed;
      if (activeCount && open.has("waiting")) waitingOverlapWithWorkMs! += elapsed;
      if (open.size === 1) totals[open.keys().next().value!].exclusiveMs! += elapsed;
    }
    const count = (open.get(activity) ?? 0) + change;
    if (count) open.set(activity, count);
    else open.delete(activity);
    previous = at;
  }
  return { activeWallMs, overlapMs, waitingOverlapWithWorkMs };
}

export function accountSpans(spans: Span[], diagnostic: Diagnostic) {
  const timed = spans.map(span => timeSpan(span, diagnostic));
  const lookup = new Map(timed.map(value => [value.key, value]));
  const covered = new Map<string, Interval[]>();
  const untimedChildren = new Set<string>();
  for (const [childKey, parentKey] of validParents(timed, lookup, diagnostic)) {
    const child = lookup.get(childKey)!, parent = lookup.get(parentKey)!;
    if (child.interval && parent.interval) {
      const intervals = covered.get(parentKey) ?? [];
      intervals.push(child.interval);
      covered.set(parentKey, intervals);
    } else {
      untimedChildren.add(childKey);
    }
  }

  const totals = Object.fromEntries(activities.map(activity => [activity, {
    observed: 0, wallSamples: 0, elapsedSamples: 0, inclusiveMs: null, exclusiveMs: null, processMs: null,
  }])) as Record<Activity, ActivityTotal>;
  const points: Point[] = [];
  const inclusive = new Map<Activity, Interval[]>();
  const processBySpan = new Map<string, number>();
  let processMs: number | null = null;
  for (const node of timed) {
    if (node.span.timingRole === "envelope") continue;
    const activity = node.span.activity;
    const total = totals[activity];
    total.observed++;
    if (node.elapsed !== undefined) total.elapsedSamples++;
    if (node.interval) {
      total.wallSamples++;
      const intervals = inclusive.get(activity) ?? [];
      intervals.push(node.interval);
      inclusive.set(activity, intervals);
    }
    const clipped = union(covered.get(node.key) ?? []);
    if (node.elapsed !== undefined && !untimedChildren.has(node.key)) {
      const elapsed = Math.max(0, node.elapsed - intervalLength(clipped));
      processBySpan.set(node.key, elapsed);
      total.processMs = (total.processMs ?? 0) + elapsed;
      if (active(activity)) processMs = (processMs ?? 0) + elapsed;
    }
    if (node.interval) {
      for (const [start, end] of subtract(node.interval, clipped)) {
        points.push({ at: start, activity, change: 1 }, { at: end, activity, change: -1 });
      }
    }
  }
  for (const [activity, intervals] of inclusive) {
    totals[activity].inclusiveMs = intervalLength(union(intervals));
    totals[activity].exclusiveMs = 0;
  }
  return {
    activities: totals, processMs, ...wallTotals(points, totals),
    explicitHumanMs: totals["human-attention"].processMs,
    ...dependencyTime(timed, lookup, diagnostic),
    unknownWallSpans: timed.filter(value => !value.interval && value.span.timingRole !== "envelope").length,
    unknownElapsedSpans: timed.filter(value => value.elapsed === undefined).length,
    timed, processBySpan,
  };
}



