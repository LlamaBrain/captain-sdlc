import { z } from "zod";
import { createGitHubHostTransport, GitHubHostError, githubWorkflowPath, type GitHubActionsReader, type GitHubInvocation } from "../github-host-transport.js";
import type { HostedRepository } from "../hosted-squash.js";
import { maxSourceBytes } from "./contract.js";

const maxRepositories = 8;
const maxRuns = 40;
const maxJobsPerAttempt = 250;
const maxArtifactsPerSeed = 32;
const maxDefinitionsPerSeed = 4;
const maxHistoryMs = 93 * 24 * 60 * 60 * 1000;
const maxJobBytes = 2 * 1024 * 1024;
const maxMetadataBytes = 4 * 1024 * 1024;

const id = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const oid = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
const timestamp = z.string().datetime({ offset: true }).refine(value => Number.isFinite(Date.parse(value)));
const publicText = z.string().min(1).max(512).regex(/^[^\x00-\x1f\x7f]+$/);
const repositoryIdentity = z.object({
  id, fullName: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/)
    .refine(name => !/\/(?:\.|\.\.)$/.test(name), "invalid GitHub repository"),
}).strict();

const windowSchema = z.object({ start: timestamp, end: timestamp }).strict()
  .refine(({ start, end }) => {
    const duration = Date.parse(end) - Date.parse(start);
    return duration > 0 && duration <= maxHistoryMs;
  }, "Actions history requires an increasing window of at most 93 days");

const stepSchema = z.object({
  name: publicText, number: id, status: publicText, conclusion: publicText.nullable(),
  startedAt: timestamp.nullable(), completedAt: timestamp.nullable(),
}).strict();

const jobSchema = z.object({
  id, name: publicText, headSha: oid.nullable(), status: publicText, conclusion: publicText.nullable(),
  createdAt: timestamp.nullable(), startedAt: timestamp.nullable(), completedAt: timestamp.nullable(),
  url: publicText, labels: z.array(publicText).max(32), runnerId: id.nullable(), runnerGroupId: id.nullable(),
  checkRunId: id.nullable(), steps: z.array(stepSchema).max(128),
}).strict();

const referencedWorkflowSchema = z.object({ path: publicText, sha: oid }).strict();
const attemptSchema = z.object({
  number: id, status: publicText, conclusion: publicText.nullable(), startedAt: timestamp.nullable(),
  headSha: oid, checkSuiteId: id.nullable(), jobs: z.array(jobSchema).max(maxJobsPerAttempt),
  complete: z.boolean(), readAt: timestamp, source: z.enum(["github", "cache"]).optional(),
  referencedWorkflows: z.array(referencedWorkflowSchema).max(32).optional(),
}).strict();
const pullSchema = z.object({
  number: id, headSha: oid.nullable(), headRef: publicText.nullable(), headRepositoryId: id.nullable(),
  baseSha: oid.nullable(), baseRef: publicText.nullable(), baseRepositoryId: id.nullable(),
}).strict();
const artifactSchema = z.object({
  id, name: publicText, sizeBytes: count, expired: z.boolean(),
  digest: z.string().regex(/^sha256:[a-f0-9]{64}$/).nullable(), url: publicText,
}).strict();
const definitionSchema = z.object({
  path: z.string().regex(githubWorkflowPath), revision: oid, blob: oid, url: publicText,
}).strict();
const runSchema = z.object({
  id, workflowId: id, path: publicText.nullable(), event: publicText, headSha: oid, headBranch: publicText.nullable(),
  headRepositoryId: id.nullable(), createdAt: timestamp, updatedAt: timestamp, status: publicText,
  conclusion: publicText.nullable(), runAttempt: id, url: publicText,
  pullRequests: z.array(pullSchema).max(32), referencedWorkflows: z.array(referencedWorkflowSchema).max(32).optional(),
  attempts: z.array(attemptSchema).max(10),
  artifacts: z.object({ complete: z.boolean(), entries: z.array(artifactSchema).max(maxArtifactsPerSeed) }).strict().optional(),
  workflowDefinitions: z.array(definitionSchema).max(maxDefinitionsPerSeed).optional(),
}).strict();
const runHeaderSchema = runSchema.omit({ attempts: true, artifacts: true, workflowDefinitions: true })
  .extend({ startedAt: timestamp.nullable(), checkSuiteId: id.nullable() });

const gapSchema = z.object({ code: publicText, nextRead: publicText }).strict();
const repositorySchema = z.object({
  repository: repositoryIdentity, runs: z.array(runSchema).max(maxRuns),
  coverage: z.object({ state: z.enum(["complete", "partial", "unavailable"]), gaps: z.array(gapSchema).max(200) }).strict(),
}).strict();

export const hostedActionsSnapshotSchema = z.object({
  schemaVersion: z.literal(1), source: z.enum(["github", "fixture", "operator"]), observedAt: timestamp, window: windowSchema,
  repositories: z.array(repositorySchema).max(maxRepositories),
  overhead: z.object({ requests: count, elapsedMs: count, reusedAttempts: count, retainedJobBytes: count.optional() }).strict(),
}).strict();

const limitSchema = z.object({
  pageSize: id.max(100), runPages: id.max(10), jobPages: id.max(10), maxRunsPerRepository: id.max(maxRuns),
  maxAttemptsPerRun: id.max(10), maxRequests: id.max(128), maxElapsedMs: id.max(60_000), cacheTtlMs: count.max(3_600_000),
}).strict();

export const hostedActionsQuerySchema = z.object({
  repositories: z.array(repositoryIdentity).min(1).max(maxRepositories),
  start: timestamp, end: timestamp, limits: limitSchema.partial().optional(),
  seeds: z.array(z.object({ repositoryId: id, runId: id }).strict()).max(32).optional(),
  enrichSeeds: z.boolean().optional(),
  previous: hostedActionsSnapshotSchema.optional(),
}).strict().superRefine((query, ctx) => {
  if (!windowSchema.safeParse({ start: query.start, end: query.end }).success) {
    ctx.addIssue({ code: "custom", message: "Actions history requires an increasing window of at most 93 days" });
  }
  const ids = new Set(query.repositories.map(repository => repository.id));
  const names = new Set(query.repositories.map(repository => repository.fullName.toLowerCase()));
  if (ids.size !== query.repositories.length || names.size !== query.repositories.length) {
    ctx.addIssue({ code: "custom", message: "Selected GitHub repository identities must be unique" });
  }
  if (query.seeds?.some(seed => !ids.has(seed.repositoryId))) {
    ctx.addIssue({ code: "custom", message: "Every seed run must belong to a selected GitHub repository" });
  }
});

export type HostedActionsLimits = z.infer<typeof limitSchema>;
export type HostedActionsQuery = z.infer<typeof hostedActionsQuerySchema>;
export type HostedActionsSnapshot = z.infer<typeof hostedActionsSnapshotSchema>;
export type HostedActionsRepository = z.infer<typeof repositorySchema>;
export type HostedActionsRun = z.infer<typeof runSchema>;
export type HostedActionsAttempt = z.infer<typeof attemptSchema>;
export type HostedActionsJob = z.infer<typeof jobSchema>;

const defaults: HostedActionsLimits = {
  pageSize: 25, runPages: 2, jobPages: 2, maxRunsPerRepository: 12,
  maxAttemptsPerRun: 3, maxRequests: 64, maxElapsedMs: 30_000, cacheTtlMs: 120_000,
};

type Gap = z.infer<typeof gapSchema>;
type Read = (path: string, action: () => Promise<unknown>) => Promise<unknown>;
type RunHeader = z.infer<typeof runHeaderSchema>;
type WorkflowDefinition = z.infer<typeof definitionSchema>;

class ReadLimit extends Error {
  constructor(readonly code: string) { super(code); }
}

function fields(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function validated<T>(schema: z.ZodType<T>, value: unknown): T | null {
  const result = schema.safeParse(value);
  return result.success ? result.data : null;
}

function iso(value: string) { return new Date(value).toISOString(); }
function time(value: unknown) {
  const parsed = validated(timestamp, value);
  return parsed && iso(parsed);
}
function records(value: unknown, cap: number): unknown[] {
  return Array.isArray(value) ? value.slice(0, cap) : [];
}

function projectRun(value: unknown, selected: HostedRepository): RunHeader | null {
  const run = fields(value), repository = fields(run.repository);
  if (repository.id !== selected.id || repository.full_name !== selected.fullName) return null;
  const pullRequests = records(run.pull_requests, 32).flatMap(raw => {
    const pull = fields(raw), head = fields(pull.head), base = fields(pull.base);
    const projected = validated(pullSchema, {
      number: pull.number, headSha: validated(oid, head.sha), headRef: validated(publicText, head.ref),
      headRepositoryId: validated(id, fields(head.repo).id), baseSha: validated(oid, base.sha),
      baseRef: validated(publicText, base.ref), baseRepositoryId: validated(id, fields(base.repo).id),
    });
    return projected ? [projected] : [];
  });
  const referencedWorkflows = records(run.referenced_workflows, 32).flatMap(raw => {
    const row = fields(raw);
    const entry = validated(referencedWorkflowSchema, { path: row.path, sha: row.sha });
    return entry ? [entry] : [];
  });
  return validated(runHeaderSchema, {
    id: run.id, workflowId: run.workflow_id, path: validated(publicText, run.path), event: run.event, headSha: run.head_sha,
    headBranch: validated(publicText, run.head_branch), headRepositoryId: validated(id, fields(run.head_repository).id),
    createdAt: time(run.created_at), updatedAt: time(run.updated_at), status: run.status,
    conclusion: validated(publicText, run.conclusion), runAttempt: run.run_attempt,
    url: "https://github.com/" + selected.fullName + "/actions/runs/" + run.id, pullRequests, referencedWorkflows,
    startedAt: time(run.run_started_at), checkSuiteId: validated(id, run.check_suite_id),
  });
}

function projectJob(value: unknown, repository: HostedRepository, runId: number, attempt: number): HostedActionsJob | null {
  const job = fields(value);
  if (job.run_id !== runId || (job.run_attempt !== undefined && job.run_attempt !== attempt)) return null;
  const checkPrefix = "https://api.github.com/repos/" + repository.fullName.toLowerCase() + "/check-runs/";
  const check = typeof job.check_run_url === "string" && job.check_run_url.toLowerCase().startsWith(checkPrefix)
    ? job.check_run_url.slice(checkPrefix.length) : "";
  const steps = records(job.steps, 128).flatMap(raw => {
    const step = fields(raw);
    const projected = validated(stepSchema, {
      number: step.number, name: step.name, status: step.status, conclusion: validated(publicText, step.conclusion),
      startedAt: time(step.started_at), completedAt: time(step.completed_at),
    });
    return projected ? [projected] : [];
  });
  return validated(jobSchema, {
    id: job.id, name: job.name, headSha: validated(oid, job.head_sha), status: job.status,
    conclusion: validated(publicText, job.conclusion), createdAt: time(job.created_at),
    startedAt: time(job.started_at), completedAt: time(job.completed_at),
    url: "https://github.com/" + repository.fullName + "/actions/runs/" + runId + "/job/" + job.id,
    labels: records(job.labels, 32).map(value => validated(publicText, value)).filter(value => value !== null),
    runnerId: validated(id, job.runner_id), runnerGroupId: validated(id, job.runner_group_id),
    checkRunId: /^\d+$/.test(check) ? validated(id, Number(check)) : null, steps,
  });
}

async function readPages<T extends { id: number }>(
  { pageSize, pages, rows, key }: { pageSize: number; pages: number; rows: number; key: "workflow_runs" | "jobs" | "artifacts" },
  read: (page: number) => Promise<unknown>, project: (raw: unknown) => T | null,
) {
  const items = new Map<number, T>();
  const conflicts = new Set<number>();
  let available = false, complete = false, consistent = true, previousTotal: number | undefined;
  for (let page = 1; page <= pages; page++) {
    const raw = fields(await read(page)), total = validated(count, raw.total_count), values = raw[key];
    if (!Array.isArray(values) || values.length > pageSize || total === null) break;
    if (previousTotal !== undefined && previousTotal !== total) consistent = false;
    previousTotal = total;
    available = true;
    for (const value of values) {
      const next = project(value);
      if (!next) { consistent = false; continue; }
      if (conflicts.has(next.id)) continue;
      const previous = items.get(next.id);
      if (previous && JSON.stringify(previous) !== JSON.stringify(next)) {
        conflicts.add(next.id);
        items.delete(next.id);
      } else if (items.size < rows || previous) {
        items.set(next.id, next);
      }
    }
    if (values.length < pageSize || items.size >= total) {
      // Filtered GitHub workflow searches can stop at 1,000 results.
      complete = consistent && conflicts.size === 0 && items.size === total && (key !== "workflow_runs" || total < 1000);
      break;
    }
    if (items.size >= rows) break;
  }
  return { values: [...items.values()], available, complete };
}

function priorAttempt(previous: HostedActionsRun | undefined, current: Omit<HostedActionsRun, "attempts">, number: number, now: number, ttl: number) {
  if (!previous || current.status !== "completed" || !ttl) return;
  const { attempts, artifacts: _artifacts, workflowDefinitions: _definitions, ...facts } = previous;
  if (JSON.stringify(facts) !== JSON.stringify(current)) return;
  const candidate = attempts.find(attempt => attempt.number === number && attempt.complete &&
    attempt.status === "completed" && attempt.headSha === current.headSha && attempt.source);
  if (!candidate) return;
  const age = now - Date.parse(candidate.readAt);
  if (age >= 0 && age < ttl) return candidate;
}

async function enrichSeed(
  run: HostedActionsRun, repository: HostedRepository, reader: GitHubActionsReader, limits: HostedActionsLimits,
  read: Read, gap: (code: string, path: string) => void, definitions: Map<string, WorkflowDefinition | null>,
) {
  const repositoryPath = "/repos/" + repository.fullName;
  const actionsPath = repositoryPath + "/actions/runs/" + run.id;
  const githubUrl = "https://github.com/" + repository.fullName;
  const artifactsPath = (page: number) => actionsPath + "/artifacts?" + new URLSearchParams({
    per_page: String(limits.pageSize), page: String(page),
  });
  const artifacts = await readPages({
    pageSize: limits.pageSize, pages: limits.jobPages, rows: maxArtifactsPerSeed, key: "artifacts",
  }, page => read(artifactsPath(page), () => reader.listArtifacts(run.id, page, limits.pageSize)), raw => {
    const artifact = fields(raw);
    const digest = typeof artifact.digest === "string" && /^sha256:[a-f0-9]{64}$/.test(artifact.digest) ? artifact.digest : null;
    return validated(artifactSchema, {
      id: artifact.id, name: artifact.name, sizeBytes: artifact.size_in_bytes, expired: artifact.expired, digest,
      url: githubUrl + "/actions/runs/" + run.id + "/artifacts/" + artifact.id,
    });
  });
  if (!artifacts.complete) gap("artifact-page-limit", artifactsPath(1));

  const [primaryPath, primaryRef] = (run.path ?? "").split("@");
  const primaryRevision = validated(oid, primaryRef);
  const pins = new Map<string, { path: string; revision: string }>();
  const include = (path: string, revision: string) => {
    if (githubWorkflowPath.test(path)) pins.set(path + "@" + revision, { path, revision });
  };
  if (primaryRevision) include(primaryPath, primaryRevision);
  else gap("workflow-revision-unknown", actionsPath);
  const prefix = repository.fullName + "/";
  for (const ref of [...(run.referencedWorkflows ?? []), ...run.attempts.flatMap(attempt => attempt.referencedWorkflows ?? [])]) {
    if (ref.path.toLowerCase().startsWith(prefix.toLowerCase())) include(ref.path.slice(prefix.length).split("@")[0], ref.sha);
  }
  if (pins.size > maxDefinitionsPerSeed) gap("workflow-definition-limit", actionsPath);
  const workflowDefinitions: WorkflowDefinition[] = [];
  for (const [key, { path, revision }] of [...pins].slice(0, maxDefinitionsPerSeed)) {
    const exactPath = repositoryPath + "/contents/" + path + "?ref=" + revision;
    if (!definitions.has(key)) {
      const value = fields(await read(exactPath, () => reader.readWorkflowDefinition(path, revision)));
      definitions.set(key, value.type === "file" && value.path === path ? validated(definitionSchema, {
        path, revision, blob: value.sha, url: githubUrl + "/blob/" + revision + "/" + path,
      }) : null);
    }
    const definition = definitions.get(key);
    if (definition) workflowDefinitions.push(definition);
    else gap("workflow-definition-unavailable", exactPath);
  }
  return { artifacts: { entries: artifacts.values, complete: artifacts.complete }, workflowDefinitions };
}

async function scanRepository(
  reader: GitHubActionsReader, repository: HostedRepository, query: HostedActionsQuery, limits: HostedActionsLimits,
  previous: HostedActionsRepository | undefined, read: Read, gap: (code: string, path: string) => void,
  reserveJobs: (jobs: HostedActionsJob[]) => boolean, reserveMetadata: (run: HostedActionsRun) => boolean,
  reused: () => void, now: () => number,
) {
  const path = "/repos/" + repository.fullName + "/actions/runs";
  const dates = { start: iso(query.start), end: iso(query.end) };
  const inWindow = (run: RunHeader) => run.createdAt >= dates.start && run.createdAt <= dates.end;
  const seedIds = new Set(query.seeds?.filter(seed => seed.repositoryId === repository.id).map(seed => seed.runId));
  const listPath = (page: number) => path + "?" + new URLSearchParams({
    created: dates.start + ".." + dates.end, per_page: String(limits.pageSize), page: String(page),
  });
  const history = await readPages({
    pageSize: limits.pageSize, pages: limits.runPages, rows: limits.maxRunsPerRepository, key: "workflow_runs",
  }, page => read(listPath(page), () => reader.listRuns(dates.start, dates.end, page, limits.pageSize)),
  value => {
    const run = projectRun(value, repository);
    if (run && !inWindow(run) && !seedIds.has(run.id)) {
      gap("run-outside-window", listPath(1));
      return null;
    }
    return run;
  });
  if (!history.complete) gap("run-page-limit", listPath(1));

  const byId = new Map(history.values.map(run => [run.id, run]));
  for (const seedId of seedIds) {
    if (byId.has(seedId)) continue;
    const seedPath = path + "/" + seedId;
    const run = projectRun(await read(seedPath, () => reader.readRun(seedId)), repository);
    if (run?.id === seedId) byId.set(seedId, run);
    else gap("seed-unavailable", seedPath);
  }
  const selected = [...byId.values()].sort((a, b) => Number(seedIds.has(b.id)) - Number(seedIds.has(a.id))
    || b.createdAt.localeCompare(a.createdAt) || b.id - a.id);
  if (selected.length > limits.maxRunsPerRepository) gap("run-limit", listPath(1));

  const runs: HostedActionsRun[] = [];
  const definitions = new Map<string, WorkflowDefinition | null>();
  for (const header of selected.slice(0, limits.maxRunsPerRepository)) {
    const { startedAt: _startedAt, checkSuiteId: _checkSuiteId, ...run } = header;
    const attempts: HostedActionsAttempt[] = [];
    const firstAttempt = Math.max(1, run.runAttempt - limits.maxAttemptsPerRun + 1);
    const prior = previous?.runs.find(value => value.id === run.id);
    const runPath = path + "/" + run.id;
    if (!inWindow(header)) gap("seed-outside-window", runPath);
    if (firstAttempt > 1) gap("attempt-limit", runPath + "/attempts/" + (firstAttempt - 1));
    const jobIds = new Set<number>();
    for (let number = firstAttempt; number <= run.runAttempt; number++) {
      const attemptPath = runPath + "/attempts/" + number;
      const cached = priorAttempt(prior, run, number, now(), limits.cacheTtlMs);
      const details = cached ? null : number === run.runAttempt ? header
        : projectRun(await read(attemptPath, () => reader.readAttempt(run.id, number)), repository);
      if (!cached && (!details || details.id !== run.id || details.workflowId !== run.workflowId ||
          details.runAttempt !== number || details.headSha !== run.headSha)) {
        gap("attempt-unavailable", attemptPath);
        continue;
      }
      const jobPath = (page: number) => attemptPath + "/jobs?" + new URLSearchParams({ per_page: String(limits.pageSize), page: String(page) });
      const jobPage = cached ? { complete: cached.complete, values: cached.jobs } : await readPages({
        pageSize: limits.pageSize, pages: limits.jobPages, rows: maxJobsPerAttempt, key: "jobs",
      }, page => read(jobPath(page), () => reader.listJobs(run.id, number, page, limits.pageSize)),
      value => projectJob(value, repository, run.id, number));
      if (!jobPage.complete) gap("job-page-limit", jobPath(1));
      const unique = jobPage.values.filter(job => {
        if (jobIds.has(job.id)) return false;
        jobIds.add(job.id);
        return true;
      });
      if (unique.length !== jobPage.values.length) gap("job-identity-conflict", jobPath(1));
      const retained = reserveJobs(unique);
      if (!retained) gap("storage-limit", jobPath(1));
      if (cached && retained) reused();
      const provenance = cached ?? details!;
      attempts.push({
        number, status: provenance.status, conclusion: provenance.conclusion, startedAt: provenance.startedAt,
        headSha: provenance.headSha, checkSuiteId: provenance.checkSuiteId, referencedWorkflows: provenance.referencedWorkflows,
        jobs: retained ? unique : [], complete: retained && jobPage.complete && unique.length === jobPage.values.length,
        readAt: cached?.readAt ?? new Date(now()).toISOString(), source: cached ? "cache" : "github",
      });
    }
    const collected = { ...run, attempts };
    const context = query.enrichSeeds && seedIds.has(run.id)
      ? await enrichSeed(collected, repository, reader, limits, read, gap, definitions) : {};
    const report = { ...collected, ...context };
    if (reserveMetadata(report)) runs.push(report);
    else gap("storage-limit", runPath);
  }
  runs.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id - a.id);
  return { runs, available: history.available || runs.length > 0 };
}

export async function collectHostedActions(input: HostedActionsQuery, { invoke, now = Date.now }:
    { invoke?: GitHubInvocation; now?: () => number } = {}): Promise<HostedActionsSnapshot> {
  if (input.previous && Buffer.byteLength(JSON.stringify(input.previous)) > maxSourceBytes) {
    throw new Error("Previous hosted Actions snapshot exceeds the metrics input bound");
  }
  const query = hostedActionsQuerySchema.parse(input);
  const config = { ...defaults, ...query.limits };
  const started = now();
  const transport = createGitHubHostTransport(invoke);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.maxElapsedMs);
  let requests = 0, rateLimited = false, jobBytes = 0, metadataBytes = 0, reusedAttempts = 0;
  const stopReason = () => rateLimited ? "rate-limit"
    : controller.signal.aborted || now() - started >= config.maxElapsedMs ? "deadline"
      : requests >= config.maxRequests ? "request-limit" : undefined;
  const control = {
    signal: controller.signal,
    beforeRequest() {
      const reason = stopReason();
      if (reason) throw new ReadLimit(reason);
      requests++;
    },
    exhaustedRateLimit() { rateLimited = true; },
  };
  const repositories: HostedActionsRepository[] = [];
  try {
    for (const repository of query.repositories) {
      const gaps: Gap[] = [];
      const gap = (code: string, endpoint: string) => {
        const nextRead = "GET " + endpoint;
        if (gaps.length < 200 && !gaps.some(value => value.code === code && value.nextRead === nextRead)) {
          gaps.push({ code, nextRead });
        }
      };
      const endpoint = "/repos/" + repository.fullName;
      const read: Read = async (path, action) => {
        try {
          return await action();
        } catch (error) {
          gap(error instanceof ReadLimit ? error.code
            : rateLimited ? "rate-limit" : controller.signal.aborted ? "deadline" : "provider-unavailable", path);
        }
      };
      let reader: GitHubActionsReader;
      try {
        reader = await transport.openActionsRepository(repository, control);
      } catch (error) {
        gap(error instanceof ReadLimit ? error.code
          : rateLimited ? "rate-limit" : controller.signal.aborted ? "deadline"
            : error instanceof GitHubHostError ? "provider-unavailable" : "repository-identity", endpoint);
        repositories.push({ repository, runs: [], coverage: { state: "unavailable", gaps } });
        continue;
      }
      const previous = query.previous?.source === "github" ? query.previous.repositories.find(value =>
        value.repository.id === repository.id && value.repository.fullName === repository.fullName) : undefined;
      const { runs, available } = await scanRepository(reader, repository, query, config, previous, read, gap, jobs => {
        const added = Buffer.byteLength(JSON.stringify(jobs));
        if (jobBytes + added > maxJobBytes) return false;
        jobBytes += added;
        return true;
      }, run => {
        const metadata = { ...run, attempts: run.attempts.map(attempt => ({ ...attempt, jobs: [] })) };
        const added = Buffer.byteLength(JSON.stringify(metadata));
        if (metadataBytes + added > maxMetadataBytes) return false;
        metadataBytes += added;
        return true;
      }, () => reusedAttempts++, now);
      repositories.push({ repository, runs, coverage: { state: available ? gaps.length ? "partial" : "complete" : "unavailable", gaps } });
    }
  } finally {
    clearTimeout(timer);
  }
  const retainedJobBytes = repositories.reduce((total, repository) => total + repository.runs.reduce((sum, run) =>
    sum + run.attempts.reduce((bytes, attempt) => bytes + Buffer.byteLength(JSON.stringify(attempt.jobs)), 0), 0), 0);
  return {
    schemaVersion: 1, source: "github", observedAt: new Date(now()).toISOString(),
    window: { start: iso(query.start), end: iso(query.end) }, repositories,
    overhead: { requests, elapsedMs: Math.max(0, now() - started), reusedAttempts, retainedJobBytes },
  };
}
