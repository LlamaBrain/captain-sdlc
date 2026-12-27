import assert from "node:assert/strict";
import test from "node:test";
import {
  createHostedProposal,
  type HostedProposalReport,
  type HostedProposalRequest,
} from "../src/metrics/hosted-actions-proposal.js";

const now = new Date("2026-12-25T18:05:00.000Z");
const repository = "fixtures/consumer";
const findingId = "hosted-actions-fixture-duplicate";

const report: HostedProposalReport = {
  source: "fixture",
  observedAt: "2026-12-25T18:00:00.000Z",
  findings: [{
    id: findingId,
    classification: "duplicate-trigger",
    disposition: "candidate",
    repository,
    evidence: [
      { runId: 12, attempt: 1, jobId: 45, revision: "1".repeat(40), url: "https://github.com/fixtures/consumer/actions/runs/12/job/45" },
      { runId: 13, attempt: 1, jobId: 46, revision: "1".repeat(40), url: "https://github.com/fixtures/consumer/actions/runs/13/job/46" },
    ],
    recoverableRunnerMs: 45_000,
    safeguards: ["Retain required independent Linux verification."],
  }],
};

const request: HostedProposalRequest = {
  findingId,
  scope: { repository, files: [".github/workflows/verify.yml"] },
  estimate: { expectedRunnerMs: 45_000, basis: "Matched fixture job execution time per avoided run." },
  candidatePolicy: {
    ref: "fixtures/consumer@1111111111111111111111111111111111111111:.captain-sdlc/codex-policy.json",
    revision: "1".repeat(40),
    requiredChecks: ["verify (ubuntu-latest)"],
    approvalRequirement: "Capture approval in a separate Captain reconciliation task.",
  },
  safeguards: ["Preserve the original source and signed evidence references."],
  validation: {
    before: "Replay the original duplicate-trigger fixture with equivalent inputs.",
    after: "Replay the candidate trigger selection and observe the required check on the same input.",
    nextMeasurement: "Count runner execution time and queue time separately for matched inputs.",
  },
};

test("builds a deterministic reconciliation receipt while retaining exact fixture evidence and proof", () => {
  const proposal = createHostedProposal(report, request, undefined, now);
  assert.equal(proposal.schema_version, 1);
  assert.equal(proposal.source, "fixture");
  assert.equal(proposal.discoveryTask, "CAP-PERF-DISC");
  assert.equal(proposal.targetTask, "CAP-PERF-RECON");
  assert.equal(proposal.findingId, findingId);
  assert.equal(proposal.disposition, null);
  assert.equal(proposal.approvalRequired, true);
  assert.deepEqual(proposal.scope, request.scope);
  assert.deepEqual(proposal.evidence, report.findings[0].evidence);
  assert.deepEqual(proposal.estimate, request.estimate);
  assert.deepEqual(proposal.candidatePolicy, request.candidatePolicy);
  assert.deepEqual(proposal.validation, request.validation);
  assert.deepEqual(proposal.safeguards, [...report.findings[0].safeguards!, ...request.safeguards]);
  assert.match(proposal.evidenceDigest, /^[a-f0-9]{64}$/);
  assert.match(proposal.receiptDigest, /^[a-f0-9]{64}$/);
  assert.deepEqual(createHostedProposal(report, request, undefined, now), proposal);
});

test("round-trips an interrupted handoff through defer and denial on the same finding", () => {
  const pending = createHostedProposal(report, request, undefined, now);
  const deferred = createHostedProposal(report, {
    ...request, disposition: { decision: "defer", comment: "Review merge applicability first." },
  }, JSON.parse(JSON.stringify(pending)), now);
  const resumed = createHostedProposal(report, request, JSON.parse(JSON.stringify(deferred)), now);
  assert.deepEqual(resumed, deferred);
  assert.equal(deferred.proposalId, pending.proposalId);
  assert.equal(deferred.evidenceDigest, pending.evidenceDigest);
  assert.notEqual(deferred.receiptDigest, pending.receiptDigest);

  const denied = createHostedProposal(report, {
    ...request, disposition: { decision: "deny", comment: "The retained check needs independent verification." },
  }, resumed, now);
  assert.equal(denied.disposition?.decision, "deny");
  assert.equal(denied.proposalId, pending.proposalId);
  assert.equal(denied.approvalRequired, true);
  assert.deepEqual(createHostedProposal(report, request, denied, now), denied);
});

test("keeps the finding and proposal IDs after remeasurement and requires a fresh acceptance", () => {
  const decision = { decision: "accept", comment: "Advance to scoped reconciliation review." } as const;
  const accepted = createHostedProposal(report, { ...request, disposition: decision }, undefined, now);
  assert.equal(accepted.approvalRequired, true);
  assert.deepEqual(createHostedProposal(report, request, accepted, now).disposition, decision);

  const refreshed: HostedProposalReport = {
    ...report,
    observedAt: "2026-12-25T18:03:00.000Z",
    findings: [{
      ...report.findings[0],
      evidence: [{ runId: 14, attempt: 1, jobId: 61, url: "https://github.com/fixtures/consumer/actions/runs/14/job/61" }],
    }],
  };
  const remeasured = createHostedProposal(refreshed, request, accepted, now);
  assert.equal(remeasured.disposition, null);
  assert.equal(remeasured.findingId, accepted.findingId);
  assert.equal(remeasured.proposalId, accepted.proposalId);
  assert.notEqual(remeasured.evidenceDigest, accepted.evidenceDigest);
  assert.equal(createHostedProposal(refreshed, { ...request, disposition: decision }, remeasured, now).disposition?.decision, "accept");
});

test("refuses stale, future, retained and ambiguous evidence", () => {
  assert.throws(() => createHostedProposal({ ...report, observedAt: "2026-12-23T18:00:00.000Z" }, request, undefined, now), /stale/i);
  assert.throws(() => createHostedProposal({ ...report, observedAt: "2026-12-26T18:00:00.000Z" }, request, undefined, now), /future/i);
  for (const disposition of ["incomplete", "retained"] as const) {
    const unknown = { ...report, findings: [{ ...report.findings[0], disposition, recoverableRunnerMs: null }] };
    assert.throws(() => createHostedProposal(unknown, request, undefined, now), /candidate/i);
  }
  assert.throws(() => createHostedProposal({ ...report, findings: [...report.findings, ...report.findings] }, request, undefined, now), /finding/i);
});

test("enforces bounded claimed savings, repository scope and exact paths", () => {
  assert.throws(() => createHostedProposal(report, {
    ...request, estimate: { ...request.estimate, expectedRunnerMs: 45_001 },
  }, undefined, now), /savings|estimate/i);
  assert.throws(() => createHostedProposal(report, {
    ...request, scope: { ...request.scope, repository: "fixtures/different" },
  }, undefined, now), /repository/i);
  for (const file of ["../outside.txt", "C:/outside.txt", ".github/workflows/*.yml", "\\\\host\\file.yml"]) {
    assert.throws(() => createHostedProposal(report, {
      ...request, scope: { repository, files: [file] },
    }, undefined, now), /file|path/i);
  }
});

test("refuses scope expansion or a changed policy on resume and detects a modified receipt", () => {
  const previous = createHostedProposal(report, request, undefined, now);
  assert.throws(() => createHostedProposal(report, {
    ...request, scope: { repository, files: [...request.scope.files, ".github/workflows/deploy.yml"] },
  }, previous, now), /scope/i);
  assert.throws(() => createHostedProposal(report, {
    ...request, candidatePolicy: { ...request.candidatePolicy, requiredChecks: [] },
  }, previous, now), /policy/i);
  assert.throws(() => createHostedProposal(report, request, {
    ...previous, disposition: { decision: "accept", comment: "Forged prior receipt." },
  }, now), /receipt/i);
});

test("requires an immutable policy revision and refuses to carry approval to a different revision", () => {
  const previous = createHostedProposal(report, request, undefined, now);
  assert.throws(() => createHostedProposal(report, {
    ...request, candidatePolicy: { ...request.candidatePolicy, ref: "dev", revision: "dev" },
  }, undefined, now), /revision/i);
  assert.throws(() => createHostedProposal(report, {
    ...request, candidatePolicy: { ...request.candidatePolicy, revision: "2".repeat(40) },
  }, previous, now), /policy/i);
});

test("round-trips a proposal at the maximum combined safeguard bound", () => {
  const many = { ...request, safeguards: Array.from({ length: 100 }, (_, index) => `Retain request guard ${index}.`) };
  const enriched = {
    ...report, findings: [{ ...report.findings[0],
      safeguards: Array.from({ length: 100 }, (_, index) => `Retain report guard ${index}.`),
    }],
  };
  const pending = createHostedProposal(enriched, many, undefined, now);
  assert.equal(pending.safeguards.length, 200);
  assert.deepEqual(createHostedProposal(enriched, many, pending, now), pending);
});
