import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import { z } from "zod";
import { normalizeObservations } from "./aggregate.js";
import type { Span } from "./contract.js";
import type { HostedActionsAttempt, HostedActionsJob, HostedActionsRun, HostedActionsSnapshot } from "./hosted-actions-collector.js";
import { intervalLength, union, type Interval } from "./intervals.js";

const naturalId = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const oid = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const text = z.string().trim().min(1).max(180).regex(/^[^\x00-\x1f\x7f]+$/);
const stableRef = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:/@+#-]{0,179}$/);
const jobReference = z.object({ runId: naturalId, attempt: naturalId, jobId: naturalId }).strict();
const proofSchema = jobReference.extend({
  repositoryId: naturalId,
  taskId: stableRef.optional(),
  purpose: text,
  jobKey: text,
  lineage: text,
  baseSha: oid.nullable(),
  testedSha: oid,
  workflowSha: oid,
  configuration: digest,
  dependencies: z.union([digest, z.literal("none")]),
  artifacts: z.union([digest, z.literal("none")]),
  runnerProfile: text,
  checkName: text,
  checkAppId: naturalId,
  requirement: z.enum(["optional", "required", "independent", "release"]),
  evidenceReference: text,
  supersededBy: jobReference.optional(),
}).strict();

const milliseconds = z.number().nonnegative().finite().max(Number.MAX_SAFE_INTEGER);
const optimizationSchema = z.object({
  successFloorMs: milliseconds, minimumImprovementMs: milliseconds.positive(),
  budgetMs: milliseconds, spentMs: milliseconds,
  samplesMs: z.array(milliseconds).max(50),
  mandatoryProof: z.array(text).max(32), signedHandoff: text.nullable(),
}).strict();

export const hostedActionsAnalysisContext = z.object({
  proofs: z.array(proofSchema).max(512).default([]),
  optimization: optimizationSchema.optional(),
}).strict();

type Proof = z.infer<typeof proofSchema>;
type Context = z.input<typeof hostedActionsAnalysisContext>;
type JobReference = z.infer<typeof jobReference>;
type Subject = {
  repository: { id: number; fullName: string };
  run: HostedActionsRun;
  attempt: HostedActionsAttempt;
  job: HostedActionsJob;
  executionMs: number | null;
  queueMs: number | null;
  setupMs: number | null;
  source: HostedActionsSnapshot["source"] | "cache";
  proof?: Proof;
};
type Classification = "overlapping-trigger" | "overlapping-stage" | "unchanged-rerun" |
  "superseded-head" | "failed-verification" | "required-verification";

function hash(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function subjectKey(repositoryId: number, ref: JobReference): string {
  return [repositoryId, ref.runId, ref.attempt, ref.jobId].join("/");
}

function ref({ run, attempt, job }: Subject): JobReference {
  return { runId: run.id, attempt: attempt.number, jobId: job.id };
}

function key(subject: Subject): string {
  return subjectKey(subject.repository.id, ref(subject));
}

function epoch(value: string | null | undefined): number | null {
  const time = value ? Date.parse(value) : NaN;
  return Number.isFinite(time) ? time : null;
}

function interval(start: string | null | undefined, end: string | null | undefined): Interval | null {
  const left = epoch(start);
  const right = epoch(end);
  return left !== null && right !== null && right >= left ? [left, right] : null;
}

function elapsed(start: string | null | undefined, end: string | null | undefined) {
  const span = interval(start, end);
  return span ? span[1] - span[0] : null;
}

function setupTime(job: HostedActionsJob): number | null {
  const execution = interval(job.startedAt, job.completedAt);
  if (!execution || !job.steps?.length) return null;
  const setup = job.steps.filter(step => /^(?:set up job|checkout\b|set up\b)/i.test(step.name));
  const spans = setup.map(step => interval(step.startedAt, step.completedAt));
  if (spans.some(span => !span || span[0] < execution[0] || span[1] > execution[1])) return null;
  return intervalLength(union(spans.filter((span): span is Interval => span !== null)));
}

function reusableWorkflowPins(subject: Subject) {
  const pins = subject.attempt.referencedWorkflows
    ?? (subject.attempt.number === subject.run.runAttempt ? subject.run.referencedWorkflows : undefined);
  if (!pins) return null;
  const unique = new Map(pins.map(pin => [JSON.stringify([pin.path, pin.sha]), pin]));
  return [...unique].sort(([left], [right]) => left.localeCompare(right)).map(([, pin]) => pin);
}

function matchingPullContext(left: Subject, right: Subject): boolean {
  const leftPulls = left.run.pullRequests;
  const rightPulls = right.run.pullRequests;
  if (!leftPulls.length || !rightPulls.length) return true;
  return leftPulls.some(a => rightPulls.some(b => a.number === b.number
    && (a.baseRef === null || b.baseRef === null || a.baseRef === b.baseRef)
    && (a.baseRepositoryId === null || b.baseRepositoryId === null || a.baseRepositoryId === b.baseRepositoryId)));
}

function link(subject: Subject) {
  const root = `https://github.com/${subject.repository.fullName}/actions/runs/${subject.run.id}`;
  return {
    repositoryId: subject.repository.id,
    ...ref(subject),
    workflowId: subject.run.workflowId,
    workflowPath: subject.run.path,
    workflowDefinitions: subject.run.workflowDefinitions ?? [],
    referencedWorkflows: reusableWorkflowPins(subject),
    runArtifacts: subject.run.artifacts ?? null,
    event: subject.run.event,
    pullRequests: subject.run.pullRequests,
    headSha: subject.run.headSha,
    jobHeadSha: subject.job.headSha,
    runnerLabels: subject.job.labels,
    runnerId: subject.job.runnerId,
    runnerGroupId: subject.job.runnerGroupId,
    checkRunId: subject.job.checkRunId,
    observationSource: subject.source,
    runUrl: `${root}/attempts/${subject.attempt.number}`,
    jobUrl: `${root}/job/${subject.job.id}`,
    conclusion: subject.job.conclusion,
    queueMs: subject.queueMs,
    executionMs: subject.executionMs,
    setupMs: subject.setupMs,
    proof: subject.proof ?? null,
  };
}

function measurement(subject: Subject): Span {
  const { job, run, attempt, repository, executionMs } = subject;
  const revision = attempt.headSha ?? run.headSha;
  const startedAt = epoch(job.startedAt);
  const outcome = job.conclusion === "success" ? "passed"
    : job.conclusion === "failure" ? "failed"
    : job.conclusion === "cancelled" ? "cancelled"
    : job.conclusion === "skipped" ? "skipped"
    : job.status === "completed" ? "unknown" : "open";
  const id = `github-actions:${key(subject)}`;
  return {
    schemaVersion: 1, kind: "span", id, activity: "verification",
    reason: "github-actions-job", outcome, tool: "github-actions", timingRole: "activity",
    sourceRunId: String(run.id), sourceStageId: String(run.workflowId), retry: attempt.number > 1,
    reference: { schemaVersion: 1, repository: repository.fullName, runId: String(run.id),
      attemptId: String(attempt.number), revision },
    producer: { name: "github-actions", version: "1" },
    confidence: executionMs === null ? "unavailable" : "exact",
    timestamp: startedAt === null ? undefined : new Date(startedAt).toISOString(),
    end: executionMs === null || outcome === "open" ? undefined : job.completedAt ?? undefined,
    elapsedMs: executionMs === null || outcome === "open" ? undefined : executionMs,
    // Provenance travels with the hosted evidence. The portable timing stays
    // identical when the same provider record is read again through a cache.
    evidence: { id, sha256: hash({ runId: run.id, attempt: attempt.number, job }) },
  };
}

function sameWorkflow(subject: Subject): unknown[] {
  return [subject.repository.id, subject.run.workflowId, subject.run.path,
    subject.run.headRepositoryId, subject.job.runnerGroupId, [...subject.job.labels].sort()];
}

function applicable(subject: Subject): string | null {
  const { proof, run, attempt, job } = subject;
  if (!proof || !attempt.complete || !job.labels.length || epoch(job.startedAt) === null) return null;
  if (job.headSha && job.headSha !== run.headSha && job.headSha !== proof.testedSha) return null;
  if (attempt.headSha && attempt.headSha !== run.headSha) return null;
  const primaryPin = run.path?.match(/@([a-f0-9]{40}|[a-f0-9]{64})$/)?.[1];
  if (primaryPin && primaryPin !== proof.workflowSha) return null;
  const reportedBases = run.pullRequests.flatMap(pull => pull.baseSha ?? []);
  if (reportedBases.length && (!proof.baseSha || !reportedBases.includes(proof.baseSha))) return null;
  return JSON.stringify([sameWorkflow(subject), run.headSha, proof.purpose, proof.jobKey, proof.lineage,
    proof.baseSha, proof.testedSha, proof.workflowSha, proof.configuration, proof.dependencies,
    proof.artifacts, proof.runnerProfile, proof.checkName, proof.checkAppId, reusableWorkflowPins(subject)]);
}

function compareTime(left: Subject, right: Subject): number {
  return (epoch(left.job.completedAt) ?? Infinity) - (epoch(right.job.completedAt) ?? Infinity)
    || left.run.id - right.run.id || left.attempt.number - right.attempt.number || left.job.id - right.job.id;
}

function group(subjects: Subject[], identity: (row: Subject) => string | null) {
  const groups = new Map<string, Subject[]>();
  for (const subject of subjects) {
    const id = identity(subject);
    if (id === null) continue;
    const members = groups.get(id) ?? [];
    members.push(subject);
    groups.set(id, members);
  }
  return groups.values();
}

function classification(left: Subject, right: Subject): Classification {
  if (left.run.id === right.run.id && left.attempt.number !== right.attempt.number) return "unchanged-rerun";
  return left.run.event !== right.run.event ? "overlapping-trigger" : "overlapping-stage";
}

function finding(
  category: Classification, disposition: "candidate" | "incomplete" | "retained", subject: Subject,
  reason: string, comparison?: Subject, recoverableRunnerMs: number | null = null,
) {
  const sources = comparison ? [subject, comparison] : [subject];
  const brief = {
    "overlapping-trigger": "Review trigger overlap against the exact required-check identity.",
    "overlapping-stage": "Review whether the retained stage already supplies the same applicable proof.",
    "unchanged-rerun": "Review whether existing proof or a narrower permitted retry covers this input.",
    "superseded-head": "Review the stale-work window and reconcile only jobs explicitly allowed to stop.",
    "failed-verification": "Keep the failed evidence and identify its regression, infrastructure, or input cause.",
    "required-verification": "Retain the independent, release, or required check at its exact input.",
  }[category];
  const safeguards = ["Retain required check identities, protected branch checks and independent proof.",
    "Validate the exact base, tested revision, workflow, configuration, runner, dependencies and artifacts.",
    "Require a separately authorized CAP-PERF-RECON task before any remediation."];
  const findingsRoot = category === "overlapping-trigger" ? "trigger-overlap" : category;
  return {
    id: `hosted-${hash([category, key(subject), disposition === "incomplete" ? comparison && key(comparison) : null]).slice(0, 28)}`,
    classification: category, disposition, repository: subject.repository.fullName,
    feature: "CAP-PERF-DISC", targetTask: "CAP-PERF-RECON",
    taskRefs: [...new Set(sources.flatMap(row => row.proof?.taskId ?? []))],
    evidence: sources.map(link), reason,
    confidence: disposition === "incomplete" ? "unverified" : "evidence-backed",
    rootCause: findingsRoot,
    historicalRunnerMs: subject.executionMs, recoverableRunnerMs, criticalPathImpactMs: null,
    frequency: 1, billingIsKnown: false,
    uncertainty: "Execution is observed where timestamps exist. Quota and billing are unavailable.",
    remedy: brief, safeguards,
    validation: {
      before: sources.map(row => ({ ...ref(row), headSha: row.run.headSha,
        testedSha: row.proof?.testedSha ?? null, checkName: row.proof?.checkName ?? null,
        checkAppId: row.proof?.checkAppId ?? null })),
      after: "Replay matched inputs on existing fixtures, retain the same check obligations, and compare runner time only on separately authorized equivalent proof.",
    },
  };
}

function supersededTime(row: Subject, successor: Subject): number | null {
  if (!row.proof || !successor.proof || row.proof.requirement !== "optional"
      || !applicable(row) || !applicable(successor)
      || successor.job.conclusion !== "success" || row.run.headSha === successor.run.headSha
      || row.run.headBranch !== successor.run.headBranch || row.run.event !== successor.run.event
      || row.proof.lineage !== successor.proof.lineage || row.proof.purpose !== successor.proof.purpose
      || row.proof.jobKey !== successor.proof.jobKey
      || row.proof.checkName !== successor.proof.checkName || row.proof.checkAppId !== successor.proof.checkAppId
      || row.proof.runnerProfile !== successor.proof.runnerProfile
      || !matchingPullContext(row, successor)
      || JSON.stringify(sameWorkflow(row)) !== JSON.stringify(sameWorkflow(successor))) return null;
  if (row.job.conclusion !== "success" && row.job.conclusion !== "cancelled") return null;
  const oldCreated = epoch(row.run.createdAt);
  const newCreated = epoch(successor.run.createdAt);
  const execution = interval(row.job.startedAt, row.job.completedAt);
  if (!execution || oldCreated === null || newCreated === null || newCreated <= oldCreated) return null;
  return Math.max(0, execution[1] - Math.max(execution[0], newCreated));
}

export function recommendHostedStop(input: z.infer<typeof optimizationSchema>) {
  const { samplesMs, successFloorMs, minimumImprovementMs, budgetMs, spentMs, mandatoryProof, signedHandoff } =
    optimizationSchema.parse(input);
  const last = samplesMs.slice(-3);
  const reason = samplesMs.some(sample => sample <= successFloorMs) ? "success-floor"
    : spentMs >= budgetMs ? "budget"
    : last.length === 3 && last[0] - Math.min(...last) < minimumImprovementMs ? "plateau" : null;
  return { reason, disposition: reason ? "stop-discretionary" : "retain-and-reassess", mandatoryProof, signedHandoff };
}

type Finding = ReturnType<typeof finding>;

function analyzeFindings(rows: Subject[], subjects: ReadonlyMap<string, Subject>): Finding[] {
  const findings: Finding[] = [];
  const attributed = new Set<string>();
  for (const row of rows) {
    const successor = row.proof?.supersededBy && subjects.get(subjectKey(row.repository.id, row.proof.supersededBy));
    const recoverable = successor ? supersededTime(row, successor) : null;
    if (successor && recoverable && recoverable > 0) {
      attributed.add(key(row));
      findings.push(finding("superseded-head", "candidate", row,
        "The recorded lineage superseded this optional job while it was still executing.", successor, recoverable));
    }
    if (row.job.conclusion === "failure") {
      findings.push(finding("failed-verification", "retained", row, "The cause and rerun eligibility require diagnosis."));
    } else if (row.proof && row.proof.requirement !== "optional") {
      findings.push(finding("required-verification", "retained", row, "The supplied proof context reserves this check."));
    }
  }

  for (const matching of group(rows.filter(row => row.job.conclusion === "success"), applicable)) {
    if (matching.length < 2) continue;
    matching.sort((left, right) => Number(left.proof?.requirement === "optional")
      - Number(right.proof?.requirement === "optional") || compareTime(left, right));
    const retained = matching.find(row => !attributed.has(key(row)));
    if (!retained) continue;
    for (const row of matching) {
      if (row === retained || row.proof?.requirement !== "optional" || attributed.has(key(row))
          || !matchingPullContext(row, retained)
          || row.executionMs === null || row.executionMs <= 0) continue;
      attributed.add(key(row));
      findings.push(finding(classification(row, retained), "candidate", row,
        "The same recorded exact inputs have successful retained proof and this job is explicitly optional.",
        retained, row.executionMs));
    }
  }

  const coarseKey = (row: Subject) => JSON.stringify([sameWorkflow(row), row.run.headSha, row.job.name]);
  for (const matching of group(rows, coarseKey)) {
    if (matching.length < 2) continue;
    matching.sort(compareTime);
    const [first, ...rest] = matching;
    for (const row of rest) {
      if (attributed.has(key(row)) || (applicable(row) && applicable(first))) continue;
      const category = classification(row, first);
      findings.push(finding(category, "incomplete", row,
        "Provider identity suggests overlap. Resolve exact test inputs, job purpose, required checks and any failed-job diagnosis.",
        first));
    }
  }
  return findings.sort((left, right) => (right.recoverableRunnerMs ?? -1) - (left.recoverableRunnerMs ?? -1)
    || (left.disposition === "incomplete" ? 0 : 1) - (right.disposition === "incomplete" ? 0 : 1)
    || left.id.localeCompare(right.id));
}

function sumKnown(values: (number | null)[]): number | null {
  const known = values.filter((value): value is number => value !== null);
  return known.length ? known.reduce((sum, value) => sum + value, 0) : null;
}

export function analyzeHostedActions(snapshot: HostedActionsSnapshot, input: Context = {}) {
  const started = performance.now();
  const context = hostedActionsAnalysisContext.parse(input);
  const proofs = new Map<string, Proof>();
  const proofConflicts = new Set<string>();
  for (const proof of context.proofs) {
    const id = subjectKey(proof.repositoryId, proof);
    const prior = proofs.get(id);
    if (prior && hash(prior) !== hash(proof)) proofConflicts.add(id);
    proofs.set(id, proof);
  }
  const subjects = new Map<string, Subject>();
  const conflicts = new Set<string>();
  let duplicates = 0;
  for (const entry of snapshot.repositories) {
    for (const run of entry.runs) for (const attempt of run.attempts) for (const job of attempt.jobs) {
      const row: Subject = { repository: entry.repository, run, attempt, job,
        executionMs: elapsed(job.startedAt, job.completedAt),
        queueMs: elapsed(job.createdAt, job.startedAt),
        setupMs: setupTime(job),
        source: attempt.source === "cache" ? "cache" : snapshot.source,
      };
      const id = key(row);
      const prior = subjects.get(id);
      if (!prior) subjects.set(id, row);
      else if (hash({ ...link(prior), observationSource: row.source }) === hash(link(row))
        && hash(prior.job.steps) === hash(row.job.steps)) {
        duplicates++;
        if (row.source === "github") subjects.set(id, row);
      }
      else conflicts.add(id);
    }
  }
  for (const id of conflicts) subjects.delete(id);
  const rows = [...subjects.values()].sort((a, b) => key(a).localeCompare(key(b)));
  const source = snapshot.source === "github" && (context.proofs.length || rows.some(row => row.source === "cache"))
    ? "operator" : snapshot.source;
  for (const row of rows) {
    const id = key(row);
    if (!proofConflicts.has(id)) row.proof = proofs.get(id);
  }
  const analysisDiagnostics = { duplicateJobs: duplicates, conflictingJobs: conflicts.size, conflictingProofs: proofConflicts.size,
    invalidObservations: 0, unresolvedProofs: [...proofs.keys()].filter(id => !subjects.has(id)).length };
  const normalized = normalizeObservations(rows.map(measurement), () => analysisDiagnostics.invalidObservations++);
  const ranked = analyzeFindings(rows, subjects);
  const findings = ranked.slice(0, 200);
  const groups = new Map<string, { frequency: number; repositories: Set<string> }>();
  for (const finding of findings.filter(row => row.disposition === "candidate")) {
    const root = groups.get(finding.rootCause) ?? { frequency: 0, repositories: new Set<string>() };
    root.frequency++;
    root.repositories.add(finding.repository);
    groups.set(finding.rootCause, root);
  }
  const windows = rows.flatMap(row => {
    const span = interval(row.job.startedAt, row.job.completedAt);
    return span ? [span] : [];
  });
  const executionMs = sumKnown(rows.map(row => row.executionMs));
  return {
    schemaVersion: 1, source, observedAt: snapshot.observedAt, window: snapshot.window,
    billing: { observedMinutes: null, quotaPercent: null, source: "unavailable" },
    executionMs, queueMs: sumKnown(rows.map(row => row.queueMs)),
    setupMs: sumKnown(rows.map(row => row.setupMs)),
    cancelledExecutionMs: sumKnown(rows.filter(row => row.job.conclusion === "cancelled").map(row => row.executionMs)),
    overlappingExecutionMs: executionMs === null ? null : executionMs - intervalLength(union(windows)),
    recoverableRunnerMs: sumKnown(ranked.map(row => row.recoverableRunnerMs)),
    coverage: snapshot.repositories.map(({ repository, coverage, runs }) => ({
      repository, ...coverage, runs: runs.length,
      attempts: runs.reduce((total, run) => total + run.attempts.length, 0),
    })),
    unknownTiming: { execution: rows.filter(row => row.executionMs === null).length, queue: rows.filter(row => row.queueMs === null).length,
      setup: rows.filter(row => row.setupMs === null).length },
    observations: normalized.observations, analysisDiagnostics, findings, omittedFindings: ranked.length - findings.length,
    findingGroups: [...groups].map(([rootCause, value]) => ({ rootCause, frequency: value.frequency, repositories: [...value.repositories].sort() })),
    optimization: context.optimization ? recommendHostedStop(context.optimization) : null,
    provenance: {
      providerJobs: rows.filter(row => row.source === "github").length,
      cachedJobs: rows.filter(row => row.source === "cache").length,
      replayedJobs: rows.filter(row => row.source === "operator" || row.source === "fixture").length,
    },
    overhead: { ...snapshot.overhead, analysisMs: performance.now() - started },
  };
}

export type HostedActionsReport = ReturnType<typeof analyzeHostedActions>;
