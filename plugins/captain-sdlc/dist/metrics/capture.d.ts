import { type Activity, type MetricsReference, type Span } from "./contract.js";
export type CaptureMetricsOptions = {
    reference: MetricsReference;
    id: string;
    evidenceId: string;
    activity: Activity;
    reason: string;
    cwd: string;
    executable: string;
    args: string[];
    outputDirectory: string;
    tool?: string;
    timingRole?: Span["timingRole"];
    retry?: boolean;
    dependsOn?: string[];
};
/** Run an explicitly selected executable and measure this invocation without retaining its arguments or output. */
export declare function captureMetrics(options: CaptureMetricsOptions): Promise<number>;
