import { createHash } from "node:crypto";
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

export const hostedProposalFreshnessMs = 24 * 60 * 60 * 1000;
const statement = z.string().trim().min(1).max(2_000);
const repository = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/);
const timestamp = z.string().datetime({ offset: true }).refine(value => Number.isFinite(Date.parse(value)));
const source = z.enum(["github", "fixture", "operator"]);
const milliseconds = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).nullable();
const sha256 = z.string().regex(/^[a-f0-9]{64}$/);
const policyRevision = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/)
  .refine(revision => /[1-9a-f]/.test(revision), "Select the exact policy revision");
const maximumSafeguardsPerInput = 100;
const safeguards = z.array(statement).max(maximumSafeguardsPerInput);
const evidence = z.array(z.record(z.unknown())).min(1).max(1_000);

const exactFile = z.string().min(1).max(512).refine(file =>
  file === file.trim() && !/[\x00-\x1f\x7f\\:*?\[\]]/.test(file)
  && file.split("/").every(segment => segment && segment !== "." && segment !== ".."),
{ message: "Scope requires exact repository-relative file paths" });

const hostedProposalRequestSchema = z.object({
  findingId: statement,
  scope: z.object({
    repository,
    files: z.array(exactFile).min(1).max(100),
  }).strict(),
  estimate: z.object({
    expectedRunnerMs: milliseconds,
    basis: statement,
  }).strict(),
  candidatePolicy: z.object({
    ref: statement,
    revision: policyRevision,
    requiredChecks: z.array(statement).max(100),
    approvalRequirement: statement,
  }).strict(),
  safeguards,
  validation: z.object({
    before: statement,
    after: statement,
    nextMeasurement: statement,
  }).strict(),
  disposition: z.object({
    decision: z.enum(["accept", "deny", "defer"]),
    comment: statement,
  }).strict().optional(),
}).strict();

export type HostedProposalRequest = z.infer<typeof hostedProposalRequestSchema>;

const priorReceiptSchema = hostedProposalRequestSchema.extend({
  schema_version: z.literal(1),
  proposalId: z.string().regex(/^hosted-actions-proposal:[a-f0-9]{64}$/),
  classification: statement,
  source,
  observedAt: timestamp,
  discoveryTask: z.literal("CAP-PERF-DISC"),
  targetTask: z.literal("CAP-PERF-RECON"),
  recoverableRunnerMs: milliseconds,
  evidence,
  evidenceDigest: sha256,
  receiptDigest: sha256,
  disposition: hostedProposalRequestSchema.shape.disposition.unwrap().nullable(),
  approvalRequired: z.literal(true),
  safeguards: z.array(statement).max(maximumSafeguardsPerInput * 2),
});

export type HostedProposal = z.infer<typeof priorReceiptSchema>;

const reportHeader = z.object({ source, observedAt: timestamp });
const selectedFinding = z.object({
  id: statement,
  classification: statement,
  disposition: z.literal("candidate", { errorMap: () => ({ message: "A proposal requires a discovery candidate" }) }),
  repository,
  evidence,
  recoverableRunnerMs: milliseconds,
  safeguards: safeguards.default([]),
});

function digest(value: unknown): string {
  const json = JSON.stringify(value, (_, entry: unknown) => {
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) return entry;
    const fields = Object.entries(entry);
    fields.sort(([left], [right]) => left < right ? -1 : Number(left > right));
    return Object.fromEntries(fields);
  });
  return createHash("sha256").update(json).digest("hex");
}

function readPriorReceipt(previous: unknown): HostedProposal {
  const result = priorReceiptSchema.safeParse(previous);
  if (!result.success) throw new Error("The prior hosted Actions proposal receipt is malformed");
  const { receiptDigest, ...content } = result.data;
  if (digest(content) !== receiptDigest) {
    throw new Error("The prior hosted Actions proposal receipt does not match its content digest");
  }
  return result.data;
}

/**
 * Creates a read-only handoff. The content digest binds the report and proposal
 * fields for resumption. Captain's task approval remains a separate signed act.
 */
export function createHostedProposal(
  report: HostedProposalReport,
  request: unknown,
  previous?: unknown,
  now = new Date(),
): HostedProposal {
  const { source, observedAt } = reportHeader.parse(report);
  const observedMs = Date.parse(observedAt);
  const currentMs = now.getTime();
  if (!Number.isFinite(currentMs)) throw new Error("The proposal clock is invalid");
  if (observedMs > currentMs) throw new Error("Hosted Actions evidence is dated in the future");
  if (currentMs - observedMs > hostedProposalFreshnessMs) {
    throw new Error("Hosted Actions evidence is stale; refresh the report before recording the proposal");
  }

  const input = hostedProposalRequestSchema.parse(request);
  if (!Array.isArray(report.findings)) throw new Error("Hosted Actions report is missing its findings");
  const matches = report.findings.filter(finding => finding?.id === input.findingId);
  if (matches.length !== 1) throw new Error("Select one unambiguous hosted Actions finding");
  const finding = selectedFinding.parse(matches[0]);
  if (input.scope.repository.toLowerCase() !== finding.repository.toLowerCase()) {
    throw new Error("The proposal repository must match the discovery finding");
  }
  const { estimate } = input;
  if (estimate.expectedRunnerMs !== null
    && (finding.recoverableRunnerMs === null || estimate.expectedRunnerMs > finding.recoverableRunnerMs)) {
    throw new Error("Estimated savings exceed the finding's recoverable runner execution bound");
  }

  const scope = { repository: finding.repository, files: [...new Set(input.scope.files)].sort() };
  const candidatePolicy = {
    ...input.candidatePolicy,
    requiredChecks: [...new Set(input.candidatePolicy.requiredChecks)].sort(),
  };
  const retainedSafeguards = [...new Set([...finding.safeguards, ...input.safeguards])];
  const proposalId = "hosted-actions-proposal:" + digest([finding.repository.toLowerCase(), finding.id]);
  const evidenceDigest = digest({ source, ...finding });
  const validation = input.validation;
  let disposition = input.disposition ?? null;

  if (previous !== undefined) {
    const prior = readPriorReceipt(previous);
    if (prior.proposalId !== proposalId || prior.findingId !== finding.id) {
      throw new Error("The prior proposal receipt belongs to a different finding");
    }
    if (Date.parse(prior.observedAt) > observedMs) {
      throw new Error("The proposal report predates its prior receipt; refresh the evidence");
    }
    if (digest(prior.scope) !== digest(scope)) {
      throw new Error("The proposal scope changed; submit a new proposal for explicit approval");
    }
    if (digest(prior.candidatePolicy) !== digest(candidatePolicy)) {
      throw new Error("The candidate policy changed; submit a new proposal for explicit approval");
    }
    const sameBasis = prior.evidenceDigest === evidenceDigest
      && digest([prior.estimate, prior.safeguards, prior.validation]) === digest([estimate, retainedSafeguards, validation]);
    if (!disposition && (sameBasis || prior.disposition?.decision !== "accept")) {
      disposition = prior.disposition;
    }
  }

  const content = {
    schema_version: 1,
    proposalId,
    findingId: finding.id,
    classification: finding.classification,
    source,
    observedAt,
    discoveryTask: "CAP-PERF-DISC",
    targetTask: "CAP-PERF-RECON",
    scope,
    estimate,
    candidatePolicy,
    safeguards: retainedSafeguards,
    validation,
    recoverableRunnerMs: finding.recoverableRunnerMs,
    evidence: finding.evidence,
    evidenceDigest,
    disposition,
    approvalRequired: true,
  } as const;
  return { ...content, receiptDigest: digest(content) };
}
