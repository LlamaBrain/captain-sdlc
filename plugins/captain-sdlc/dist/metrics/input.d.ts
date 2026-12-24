import { z } from "zod";
export declare function readMetricsInput(path: string, limit?: number, preserveBom?: boolean): Promise<string>;
declare const inputDiagnostic: z.ZodObject<{
    code: z.ZodEnum<["producer-diagnostic", "invalid-observation", "producer-identity-conflict"]>;
    count: z.ZodNumber;
}, "strict", z.ZodTypeAny, {
    code: "invalid-observation" | "producer-identity-conflict" | "producer-diagnostic";
    count: number;
}, {
    code: "invalid-observation" | "producer-identity-conflict" | "producer-diagnostic";
    count: number;
}>;
export type InputDiagnostic = z.infer<typeof inputDiagnostic>;
export declare function readBundle(text: string): {
    observations: unknown[];
    diagnostics: InputDiagnostic[];
};
export declare function combineInputDiagnostics(notes: InputDiagnostic[]): InputDiagnostic[];
export declare function readBundles(paths: string[]): Promise<{
    observations: unknown[];
    diagnostics: {
        code: "invalid-observation" | "producer-identity-conflict" | "producer-diagnostic";
        count: number;
    }[];
}>;
export {};
