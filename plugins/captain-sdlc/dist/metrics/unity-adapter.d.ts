import { type MetricsReference, type Span } from "./contract.js";
export declare function projectUnityBuild(text: string, context: {
    reference: MetricsReference;
    evidenceId: string;
}): {
    observations: Span[];
    diagnostics: string[];
};
