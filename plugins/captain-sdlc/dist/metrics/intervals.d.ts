import { type Span } from "./contract.js";
export type Interval = [start: number, end: number];
export type TimedSpan = {
    span: Span;
    interval?: Interval;
    elapsed?: number;
    key: string;
};
export type Diagnostic = (code: string, evidence?: string) => void;
export declare function distribution(samples: number[]): {
    sampleCount: number;
    totalMs: number | null;
    medianMs: number | null;
    maxMs: number | null;
    p95Ms: number | null;
    p99Ms: number | null;
};
export declare function union(intervals: Interval[]): Interval[];
export declare function intervalLength(intervals: Interval[]): number;
export declare function subtract(interval: Interval, covered: Interval[]): Interval[];
export declare function timeSpan(span: Span, diagnostic: Diagnostic): TimedSpan;
