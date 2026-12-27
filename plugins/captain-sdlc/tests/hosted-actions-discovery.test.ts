import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const head = "1".repeat(40);
const nextHead = "2".repeat(40);
const base = "3".repeat(40);
const workflow = "4".repeat(40);
const fingerprint = "a".repeat(64);
const repository = { id: 31, fullName: "Example/Consumer" };
const at = (minute: number) => new Date(Date.UTC(2026, 11, 24, 12, minute)).toISOString();

function run(id: number, event: string, options: { headSha?: string; conclusion?: string; started?: number; completed?: number; attempt?: number } = {}) {
  const headSha = options.headSha ?? head;
  const started = options.started ?? id;
  const completed = options.completed ?? started + 6;
  const conclusion = options.conclusion ?? "success";
  return {
    id, event, headSha, workflowId: 41, path: ".github/workflows/ci.yml", headBranch: "feature",
    headRepositoryId: repository.id, createdAt: at(started - 1), updatedAt: at(completed),
    status: "completed", conclusion, runAttempt: options.attempt ?? 1,
    url: `https://github.com/Example/Consumer/actions/runs/${id}`, pullRequests: [],
    attempts: [{
      number: options.attempt ?? 1, status: "completed", conclusion, startedAt: at(started),
      headSha, checkSuiteId: 100 + id, complete: true, readAt: at(55),
      jobs: [{
        id: 200 + id, name: "Verify (Linux)", headSha, status: "completed", conclusion,
        createdAt: at(started - 1), startedAt: at(started), completedAt: at(completed),
        url: `https://github.com/Example/Consumer/actions/runs/${id}/job/${200 + id}`,
        labels: ["ubuntu-latest"], runnerId: 1, runnerGroupId: 2, checkRunId: 200 + id, steps: [],
      }],
    }],
  };
}

function proof(id: number, overrides = {}) {
  return {
    repositoryId: repository.id, runId: id, attempt: 1, jobId: 200 + id,
    purpose: "consumer validation", jobKey: "verify:linux", lineage: "pr:9",
    baseSha: base, testedSha: head, workflowSha: workflow, configuration: fingerprint,
    dependencies: "none", artifacts: "none", runnerProfile: "linux:ubuntu",
    checkName: "Verify (Linux)", checkAppId: 9, requirement: "optional",
    evidenceReference: "fixture:consumer-proof", ...overrides,
  };
}

function snapshot(runs: ReturnType<typeof run>[]) {
  return {
    schemaVersion: 1 as const, source: "fixture" as const, observedAt: at(55),
    window: { start: at(0), end: at(54) },
    repositories: [{ repository, runs, coverage: { state: "complete" as const, gaps: [] } }],
    overhead: { requests: 0, elapsedMs: 0, reusedAttempts: 0 },
  };
}

test("matches exact cross-trigger proof and reuses the same observation and finding IDs", async () => {
  const { analyzeHostedActions } = await import("../src/metrics/hosted-actions.js");
  const push = run(10, "push");
  const pull = run(14, "pull_request");
  const context = { proofs: [proof(10), proof(14, { requirement: "required" })] };
  const report = analyzeHostedActions(snapshot([push, pull, push]), context);
  assert.equal(report.observations.length, 2);
  assert.equal(report.executionMs, 720_000);
  assert.equal(report.queueMs, 120_000);
  assert.equal(report.billing.observedMinutes, null);
  const finding = report.findings.find((row: { disposition: string }) => row.disposition === "candidate");
  assert.ok(finding);
  assert.equal(finding.classification, "overlapping-trigger");
  assert.equal(finding.recoverableRunnerMs, 360_000);
  assert.equal(finding.evidence.length, 2);
  assert.equal(analyzeHostedActions(snapshot([pull, push]), context).findings.find((row: { disposition: string }) => row.disposition === "candidate")?.id, finding.id);
});

test("preserves a changed base, workflow, config, dependencies, artifact, platform, or required evidence", async () => {
  const { analyzeHostedActions } = await import("../src/metrics/hosted-actions.js");
  const input = snapshot([run(10, "push"), run(14, "pull_request")]);
  const differences = [
    { baseSha: nextHead }, { workflowSha: nextHead }, { configuration: "b".repeat(64) },
    { dependencies: "b".repeat(64) }, { artifacts: "b".repeat(64) },
    { runnerProfile: "windows" }, { checkAppId: 10 }, { requirement: "independent" },
    { requirement: "release" },
  ];
  for (const difference of differences) {
    const result = analyzeHostedActions(input, {
      proofs: [proof(10, difference), proof(14, { requirement: "required" })],
    });
    assert.equal(result.findings.some((row: { disposition: string }) => row.disposition === "candidate"), false, JSON.stringify(difference));
  }
  const unknown = analyzeHostedActions(input);
  assert.ok(unknown.findings.some((row: { disposition: string }) => row.disposition === "incomplete"));
  assert.equal(unknown.findings.every((row: { recoverableRunnerMs: number | null }) => row.recoverableRunnerMs === null), true);
});

test("retains checks when provider workflow and PR facts contradict a claimed equivalence", async () => {
  const { analyzeHostedActions } = await import("../src/metrics/hosted-actions.js");
  const before = run(10, "push");
  const later = run(14, "pull_request");
  const pins = (value: string) => [{
    path: "Example/Consumer/.github/workflows/reusable.yml@refs/heads/dev", sha: value,
  }];
  const withPins = (row: typeof before, value: string) => ({
    ...row, attempts: row.attempts.map(attempt => ({ ...attempt, referencedWorkflows: pins(value) })),
  });
  const pull = (number: number, baseRef: string) => ({
    number, baseRef, headSha: head, headRef: "feature", headRepositoryId: repository.id,
    baseSha: base, baseRepositoryId: repository.id,
  });
  const contexts = { proofs: [proof(10), proof(14, { requirement: "required" })] };
  const cases = [
    [withPins(before, head), withPins(later, nextHead)],
    [{ ...before, path: `${before.path}@${nextHead}` }, { ...later, path: `${later.path}@${nextHead}` }],
    [{ ...before, pullRequests: [pull(7, "dev")] }, { ...later, pullRequests: [pull(8, "release")] }],
    [{ ...before, pullRequests: [pull(7, "dev")] }, { ...later, pullRequests: [pull(7, "release")] }],
  ];
  for (const [earlier, newer] of cases) {
    assert.equal(analyzeHostedActions(snapshot([earlier, newer]), contexts)
      .findings.some(row => row.disposition === "candidate"), false);
  }
  assert.ok(analyzeHostedActions(snapshot([withPins(before, head), withPins(later, head)]), contexts)
    .findings.some(row => row.disposition === "candidate"));
});

test("bounds recoverable execution after a proven supersession and retains failures", async () => {
  const { analyzeHostedActions } = await import("../src/metrics/hosted-actions.js");
  const before = run(10, "pull_request", { started: 10, completed: 20 });
  const after = run(14, "pull_request", { headSha: nextHead });
  const failed = run(19, "pull_request", { conclusion: "failure" });
  const result = analyzeHostedActions(snapshot([before, after, failed]), {
    proofs: [
      proof(10, { supersededBy: { runId: 14, attempt: 1, jobId: 214 } }),
      proof(14, { testedSha: nextHead, requirement: "required" }),
    ],
  });
  const stale = result.findings.find((row: { classification: string }) => row.classification === "superseded-head");
  assert.equal(stale?.disposition, "candidate");
  assert.equal(stale?.recoverableRunnerMs, 7 * 60_000);
  assert.ok(result.findings.some((row: { classification: string, disposition: string }) =>
    row.classification === "failed-verification" && row.disposition === "retained"));
});

test("an optimization stop preserves exact mandatory proof and the signed handoff", async () => {
  const { recommendHostedStop } = await import("../src/metrics/hosted-actions.js");
  const base = { successFloorMs: 100, minimumImprovementMs: 10, budgetMs: 1_000, spentMs: 300,
    mandatoryProof: ["release/windows"], signedHandoff: "intent-retained-handoff" };
  const floor = recommendHostedStop({ ...base, samplesMs: [200, 98] });
  assert.equal(floor.disposition, "stop-discretionary");
  assert.equal(floor.reason, "success-floor");
  assert.deepEqual(floor.mandatoryProof, base.mandatoryProof);
  assert.equal(floor.signedHandoff, base.signedHandoff);
  assert.equal(recommendHostedStop({ ...base, samplesMs: [250, 245, 243] }).reason, "plateau");
  assert.equal(recommendHostedStop({ ...base, samplesMs: [500], spentMs: 1_000 }).reason, "budget");
  assert.equal(recommendHostedStop({ ...base, samplesMs: [500, 400] }).disposition, "retain-and-reassess");
});

test("distinguishes an unchanged rerun from retrying a genuine failed attempt", async () => {
  const { analyzeHostedActions } = await import("../src/metrics/hosted-actions.js");
  const original = run(10, "push");
  const later = run(19, "push", { attempt: 2 }).attempts[0];
  const repeated = { ...original, runAttempt: 2, updatedAt: at(25), attempts: [...original.attempts, later] };
  const proofs = [proof(10, { requirement: "required" }), proof(10, { attempt: 2, jobId: 219 })];
  const result = analyzeHostedActions(snapshot([repeated]), { proofs });
  assert.equal(result.findings.find(row => row.disposition === "candidate")?.classification, "unchanged-rerun");
  repeated.attempts[0].jobs[0].conclusion = "failure";
  const failed = analyzeHostedActions(snapshot([repeated]), { proofs });
  assert.equal(failed.findings.some(row => row.disposition === "candidate"), false);
  assert.ok(failed.findings.some(row => row.classification === "failed-verification"));
});

test("coalesces unchanged cached timing with provider timing while disclosing cache provenance", async () => {
  const { analyzeHostedActions } = await import("../src/metrics/hosted-actions.js");
  const { normalizeObservations } = await import("../src/metrics/aggregate.js");
  const original = run(10, "push");
  const live = analyzeHostedActions({ ...snapshot([original]), source: "github" });
  const cached = { ...original, attempts: [{ ...original.attempts[0], source: "cache" as const }] };
  const replay = analyzeHostedActions({ ...snapshot([cached]), source: "github" });
  const combined = normalizeObservations([...live.observations, ...replay.observations], assert.fail);
  assert.equal(combined.observations.length, 1);
  assert.equal(combined.duplicates, 1);
  assert.equal(replay.source, "operator");
  assert.equal(replay.provenance.cachedJobs, 1);
});

test("groups the recurring trigger pattern without merging distinct repository findings", async () => {
  const { analyzeHostedActions } = await import("../src/metrics/hosted-actions.js");
  const input = snapshot([run(10, "push"), run(14, "pull_request")]);
  const other = { id: 32, fullName: "Example/AnotherConsumer" };
  input.repositories.push({
    ...input.repositories[0],
    repository: other,
    runs: input.repositories[0].runs.map(row => ({
      ...row, headRepositoryId: other.id,
      url: row.url.replace(repository.fullName, other.fullName),
      attempts: row.attempts.map(attempt => ({
        ...attempt, jobs: attempt.jobs.map(job => ({ ...job, url: job.url.replace(repository.fullName, other.fullName) })),
      })),
    })),
  });
  const result = analyzeHostedActions(input, {
    proofs: [proof(10), proof(14, { requirement: "required" }),
      proof(10, { repositoryId: other.id }), proof(14, { repositoryId: other.id, requirement: "required" })],
  });
  assert.deepEqual(result.findingGroups, [{
    rootCause: "trigger-overlap", frequency: 2, repositories: [other.fullName, repository.fullName],
  }]);
  assert.equal(new Set(result.findings.filter(row => row.disposition === "candidate").map(row => row.id)).size, 2);
});

test("public CLI replays a bounded fixture, reuses metrics, and produces a reconciliation handoff", async t => {
  const fixture = snapshot([run(10, "push"), run(14, "pull_request")]);
  fixture.observedAt = new Date().toISOString();
  const directory = await mkdtemp(path.join(tmpdir(), "captain-hosted-actions-"));
  t.after(async () => {
    const { rm } = await import("node:fs/promises");
    await rm(directory, { recursive: true, force: true });
  });
  const write = async (name: string, value: unknown) => {
    const filename = path.join(directory, name);
    await writeFile(filename, JSON.stringify(value));
    return filename;
  };
  const source = await write("snapshot.json", fixture);
  const context = await write("context.json", { proofs: [proof(10), proof(14, { requirement: "required" })] });
  const cli = fileURLToPath(new URL("../dist/metrics/cli.js", import.meta.url));
  const invoke = (...args: string[]) => JSON.parse(execFileSync(process.execPath, [cli, ...args],
    { encoding: "utf8", windowsHide: true }));
  const report = invoke("hosted-discover", "--replay", source, "--context", context);
  const finding = report.findings.find((row: { disposition: string }) => row.disposition === "candidate");
  assert.equal(report.source, "fixture");
  const reportPath = await write("report.json", report);
  assert.doesNotThrow(() => invoke("report", reportPath));
  const request = await write("request.json", {
    findingId: finding.id, scope: { repository: repository.fullName, files: [".github/workflows/ci.yml"] },
    estimate: { expectedRunnerMs: finding.recoverableRunnerMs, basis: "Measured fixture job." },
    candidatePolicy: { ref: "dev", revision: base, requiredChecks: ["Verify (Linux)"], approvalRequirement: "Signed reconciler task." },
    safeguards: ["Retain the active required check."],
    validation: { before: "Retain exact proof inputs.", after: "Replay the exact matched fixture.",
      nextMeasurement: "Compare only the same runner and inputs." },
  });
  const receipt = invoke("hosted-propose", "--replay", source, "--context", context, "--request", request);
  assert.equal(receipt.findingId, finding.id);
  assert.equal(receipt.targetTask, "CAP-PERF-RECON");
  assert.equal(receipt.approvalRequired, true);
  assert.equal(receipt.disposition, null);
});
