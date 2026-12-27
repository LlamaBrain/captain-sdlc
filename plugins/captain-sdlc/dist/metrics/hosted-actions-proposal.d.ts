import { z } from "zod";
export interface HostedProposalReport {
    source: "github" | "fixture" | "operator";
    observedAt: string;
    findings: readonly {
        id: string;
        classification: string;
        disposition: "candidate" | "incomplete" | "retained";
        repository: string;
        evidence: readonly unknown[];
        recoverableRunnerMs: number | null;
        safeguards?: readonly string[];
    }[];
}
export declare const hostedProposalFreshnessMs: number;
declare const hostedProposalRequestSchema: z.ZodObject<{
    findingId: z.ZodString;
    scope: z.ZodObject<{
        repository: z.ZodString;
        files: z.ZodArray<z.ZodEffects<z.ZodString, string, string>, "many">;
    }, "strict", z.ZodTypeAny, {
        repository: string;
        files: string[];
    }, {
        repository: string;
        files: string[];
    }>;
    estimate: z.ZodObject<{
        expectedRunnerMs: z.ZodNullable<z.ZodNumber>;
        basis: z.ZodString;
    }, "strict", z.ZodTypeAny, {
        basis: string;
        expectedRunnerMs: number | null;
    }, {
        basis: string;
        expectedRunnerMs: number | null;
    }>;
    candidatePolicy: z.ZodObject<{
        ref: z.ZodString;
        revision: z.ZodEffects<z.ZodString, string, string>;
        requiredChecks: z.ZodArray<z.ZodString, "many">;
        approvalRequirement: z.ZodString;
    }, "strict", z.ZodTypeAny, {
        revision: string;
        ref: string;
        requiredChecks: string[];
        approvalRequirement: string;
    }, {
        revision: string;
        ref: string;
        requiredChecks: string[];
        approvalRequirement: string;
    }>;
    safeguards: z.ZodArray<z.ZodString, "many">;
    validation: z.ZodObject<{
        before: z.ZodString;
        after: z.ZodString;
        nextMeasurement: z.ZodString;
    }, "strict", z.ZodTypeAny, {
        before: string;
        after: string;
        nextMeasurement: string;
    }, {
        before: string;
        after: string;
        nextMeasurement: string;
    }>;
    disposition: z.ZodOptional<z.ZodObject<{
        decision: z.ZodEnum<["accept", "deny", "defer"]>;
        comment: z.ZodString;
    }, "strict", z.ZodTypeAny, {
        comment: string;
        decision: "accept" | "deny" | "defer";
    }, {
        comment: string;
        decision: "accept" | "deny" | "defer";
    }>>;
}, "strict", z.ZodTypeAny, {
    validation: {
        before: string;
        after: string;
        nextMeasurement: string;
    };
    scope: {
        repository: string;
        files: string[];
    };
    findingId: string;
    estimate: {
        basis: string;
        expectedRunnerMs: number | null;
    };
    candidatePolicy: {
        revision: string;
        ref: string;
        requiredChecks: string[];
        approvalRequirement: string;
    };
    safeguards: string[];
    disposition?: {
        comment: string;
        decision: "accept" | "deny" | "defer";
    } | undefined;
}, {
    validation: {
        before: string;
        after: string;
        nextMeasurement: string;
    };
    scope: {
        repository: string;
        files: string[];
    };
    findingId: string;
    estimate: {
        basis: string;
        expectedRunnerMs: number | null;
    };
    candidatePolicy: {
        revision: string;
        ref: string;
        requiredChecks: string[];
        approvalRequirement: string;
    };
    safeguards: string[];
    disposition?: {
        comment: string;
        decision: "accept" | "deny" | "defer";
    } | undefined;
}>;
export type HostedProposalRequest = z.infer<typeof hostedProposalRequestSchema>;
declare const priorReceiptSchema: z.ZodObject<{
    findingId: z.ZodString;
    scope: z.ZodObject<{
        repository: z.ZodString;
        files: z.ZodArray<z.ZodEffects<z.ZodString, string, string>, "many">;
    }, "strict", z.ZodTypeAny, {
        repository: string;
        files: string[];
    }, {
        repository: string;
        files: string[];
    }>;
    estimate: z.ZodObject<{
        expectedRunnerMs: z.ZodNullable<z.ZodNumber>;
        basis: z.ZodString;
    }, "strict", z.ZodTypeAny, {
        basis: string;
        expectedRunnerMs: number | null;
    }, {
        basis: string;
        expectedRunnerMs: number | null;
    }>;
    candidatePolicy: z.ZodObject<{
        ref: z.ZodString;
        revision: z.ZodEffects<z.ZodString, string, string>;
        requiredChecks: z.ZodArray<z.ZodString, "many">;
        approvalRequirement: z.ZodString;
    }, "strict", z.ZodTypeAny, {
        revision: string;
        ref: string;
        requiredChecks: string[];
        approvalRequirement: string;
    }, {
        revision: string;
        ref: string;
        requiredChecks: string[];
        approvalRequirement: string;
    }>;
    validation: z.ZodObject<{
        before: z.ZodString;
        after: z.ZodString;
        nextMeasurement: z.ZodString;
    }, "strict", z.ZodTypeAny, {
        before: string;
        after: string;
        nextMeasurement: string;
    }, {
        before: string;
        after: string;
        nextMeasurement: string;
    }>;
} & {
    schema_version: z.ZodLiteral<1>;
    proposalId: z.ZodString;
    classification: z.ZodString;
    source: z.ZodEnum<["github", "fixture", "operator"]>;
    observedAt: z.ZodEffects<z.ZodString, string, string>;
    discoveryTask: z.ZodLiteral<"CAP-PERF-DISC">;
    targetTask: z.ZodLiteral<"CAP-PERF-RECON">;
    recoverableRunnerMs: z.ZodNullable<z.ZodNumber>;
    evidence: z.ZodArray<z.ZodRecord<z.ZodString, z.ZodUnknown>, "many">;
    evidenceDigest: z.ZodString;
    receiptDigest: z.ZodString;
    disposition: z.ZodNullable<z.ZodObject<{
        decision: z.ZodEnum<["accept", "deny", "defer"]>;
        comment: z.ZodString;
    }, "strict", z.ZodTypeAny, {
        comment: string;
        decision: "accept" | "deny" | "defer";
    }, {
        comment: string;
        decision: "accept" | "deny" | "defer";
    }>>;
    approvalRequired: z.ZodLiteral<true>;
    safeguards: z.ZodArray<z.ZodString, "many">;
}, "strict", z.ZodTypeAny, {
    schema_version: 1;
    validation: {
        before: string;
        after: string;
        nextMeasurement: string;
    };
    evidence: Record<string, unknown>[];
    scope: {
        repository: string;
        files: string[];
    };
    source: "operator" | "github" | "fixture";
    disposition: {
        comment: string;
        decision: "accept" | "deny" | "defer";
    } | null;
    observedAt: string;
    findingId: string;
    estimate: {
        basis: string;
        expectedRunnerMs: number | null;
    };
    candidatePolicy: {
        revision: string;
        ref: string;
        requiredChecks: string[];
        approvalRequirement: string;
    };
    safeguards: string[];
    proposalId: string;
    classification: string;
    discoveryTask: "CAP-PERF-DISC";
    targetTask: "CAP-PERF-RECON";
    recoverableRunnerMs: number | null;
    evidenceDigest: string;
    receiptDigest: string;
    approvalRequired: true;
}, {
    schema_version: 1;
    validation: {
        before: string;
        after: string;
        nextMeasurement: string;
    };
    evidence: Record<string, unknown>[];
    scope: {
        repository: string;
        files: string[];
    };
    source: "operator" | "github" | "fixture";
    disposition: {
        comment: string;
        decision: "accept" | "deny" | "defer";
    } | null;
    observedAt: string;
    findingId: string;
    estimate: {
        basis: string;
        expectedRunnerMs: number | null;
    };
    candidatePolicy: {
        revision: string;
        ref: string;
        requiredChecks: string[];
        approvalRequirement: string;
    };
    safeguards: string[];
    proposalId: string;
    classification: string;
    discoveryTask: "CAP-PERF-DISC";
    targetTask: "CAP-PERF-RECON";
    recoverableRunnerMs: number | null;
    evidenceDigest: string;
    receiptDigest: string;
    approvalRequired: true;
}>;
export type HostedProposal = z.infer<typeof priorReceiptSchema>;
/**
 * Creates a read-only handoff. The content digest binds the report and proposal
 * fields for resumption. Captain's task approval remains a separate signed act.
 */
export declare function createHostedProposal(report: HostedProposalReport, request: unknown, previous?: unknown, now?: Date): HostedProposal;
export {};
