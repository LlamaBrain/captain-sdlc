import { observationKey, type Span } from "./contract.js";

export type Interval = [start: number, end: number];
export type TimedSpan = { span: Span; interval?: Interval; elapsed?: number; key: string };
export type Diagnostic = (code: string, evidence?: string) => void;

export function distribution(samples: number[]) {
  const sorted = [...samples].sort((a, b) => a - b);
  const sampleCount = sorted.length;
  const middle = Math.floor(sampleCount / 2);
  return {
    sampleCount,
    totalMs: sampleCount ? sorted.reduce((sum, value) => sum + value, 0) : null,
    medianMs: !sampleCount ? null : sampleCount % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2,
    maxMs: sorted.at(-1) ?? null,
    p95Ms: sampleCount >= 20 ? sorted[Math.ceil(sampleCount * 0.95) - 1] : null,
    p99Ms: sampleCount >= 100 ? sorted[Math.ceil(sampleCount * 0.99) - 1] : null,
  };
}

export function union(intervals: Interval[]): Interval[] {
  const merged: Interval[] = [];
  for (const [start, end] of [...intervals].sort((a, b) => a[0] - b[0] || a[1] - b[1])) {
    const last = merged.at(-1);
    if (!last || start > last[1]) merged.push([start, end]);
    else last[1] = Math.max(last[1], end);
  }
  return merged;
}

export function intervalLength(intervals: Interval[]): number {
  return intervals.reduce((sum, [start, end]) => sum + end - start, 0);
}

export function subtract(interval: Interval, covered: Interval[]): Interval[] {
  const [start, end] = interval;
  const remaining: Interval[] = [];
  let cursor = start;
  for (const [left, right] of union(covered)) {
    if (left > cursor) remaining.push([cursor, left]);
    cursor = Math.max(cursor, right);
  }
  if (end > cursor) remaining.push([cursor, end]);
  return remaining;
}

export function timeSpan(span: Span, diagnostic: Diagnostic): TimedSpan {
  const result: TimedSpan = { span, key: observationKey(span) };
  if (span.confidence === "unavailable" || span.confidence === "estimated") return result;
  result.elapsed = span.elapsedMs;
  if (!span.timestamp || !span.end || span.wallClock === "uncertain") return result;
  const start = Date.parse(span.timestamp), end = Date.parse(span.end);
  // The clock readings have millisecond precision and are sampled separately.
  // Preserve monotonic elapsed when the disagreement exceeds that tolerance.
  if (span.elapsedMs !== undefined && Math.abs(end - start - span.elapsedMs) > 2) {
    diagnostic("clock-disagreement", span.evidence.id);
    return result;
  }
  result.interval = [start, end];
  result.elapsed ??= end - start;
  return result;
}



