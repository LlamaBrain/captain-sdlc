import type { MetricsReference, Observation } from "./contract.js";
type Span = Extract<Observation, {
    kind: "span";
}>;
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
/** Read an explicit AITH RuntimeSmoke build-gate report, whose verdict belongs to AITH. */
export declare function projectAithGate(text: string, context: TestSourceContext): TestProjection;
/** Read Node's TAP 13 reporter and keep only allowlisted numeric fields and test labels. */
export declare function projectNodeTap(text: string, context: NodeTapContext): TestProjection;
export {};
