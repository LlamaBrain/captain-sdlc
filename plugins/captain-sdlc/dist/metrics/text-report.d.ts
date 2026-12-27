import type { aggregateMetrics } from "./aggregate.js";
import type { InputDiagnostic } from "./input.js";
type MetricsReport = ReturnType<typeof aggregateMetrics>;
export declare function formatMetricsReport(report: MetricsReport & {
    inputDiagnostics?: InputDiagnostic[];
}): string;
export {};
