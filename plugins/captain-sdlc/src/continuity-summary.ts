import { createHash } from "node:crypto";
import { readdir } from "node:fs/promises";
import path from "node:path";
import { readAuthorizedReadOnly } from "./authority.js";
import { readRepositoryDraftAttempts, readRepositoryDraftPublications, type SignedDraftAttemptFinding, type SignedDraftPublication } from "./draft-publication.js";
import { checkpointStatus, type Intent, type Run } from "./lifecycle.js";
import { recordedRetirement, type MergeRecord } from "./merge-workflow.js";
import { continuityEvidenceDigest, draftPublicationReceipt, hostedPullBlocker, projectHostedObservation, sameHostedRepository,
  type ContinuityEvidence, type RepositoryHostedSnapshot } from "./repository-audit.js";
import { executionHead, isSupportedRunSchema } from "./run-validation.js";
import { WorktreeCompaction } from "./worktree-compaction.js";
import { git, primaryRepositoryRoot, withReadOnlyGit } from "./workspace.js";

type TaskState = "awaiting_begin" | "blocked" | "paused" | "active" | "locally_verified" | "unknown" |
  "draft" | "ready" | "integrated" | "integrated_with_open_requirements" | "retirement_pending";
type Task = ContinuityEvidence & { task_id?: string; ref?: string; head?: string; evidence_digest?: string;
  state: TaskState; next_action: string; pending_publication_attempts?: string[];
  local_checkpoint?: ReturnType<typeof checkpointStatus>;
  publication_receipt?: ReturnType<typeof draftPublicationReceipt>; live_pull_head?: string; live_branch_head?: string };
type SignedTask = { description: Task; run?: Run };
type Branch = { ref: string; head: string; state: "unassigned"; next_action: string };
export type RepositoryContinuity = { observed_at: string; coverage: "verified" | "incomplete"; observations: string[];
  task_count: number; legacy_branch_count: number; tasks: Task[]; legacy_branches: Branch[];
  last_verified_snapshot?: { observed_at: string; tasks: Task[]; legacy_branches: Branch[] } };

const localFreshnessMs = 2_000;
const startupScanLimit = 1_024;
const startupResultLimit = 12;
const authorityReadConcurrency = 16;
const maximumCachedRepositories = 64;
const mergeScanLimit = 128;
const priorityStates = new Set<TaskState>(["blocked", "retirement_pending", "integrated_with_open_requirements"]);
const oid = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const safeId = /^[a-zA-Z0-9_-]+$/;
const keyPath = (value: string) => process.platform === "win32" ? path.resolve(value).toLowerCase() : path.resolve(value);
const fileMissing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === "ENOENT";
const recordHash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
type LocalContinuity = { summary: RepositoryContinuity; publications: readonly SignedDraftPublication[] };
type CachedContinuity = { observed: number; pending: boolean; invalidated: boolean; snapshot: Promise<LocalContinuity>;
  lastVerified?: RepositoryContinuity["last_verified_snapshot"] };
const cache = new Map<string, CachedContinuity>();
const summaryKey = (dataRoot: string, common: string) => `${keyPath(dataRoot)}\0${keyPath(common)}`;

export function invalidateRepositoryContinuity(dataRoot: string, common: string) {
  const entry = cache.get(summaryKey(dataRoot, common));
  if (entry) entry.invalidated = true;
}

function describeTask(intent: Intent, run: Run | undefined, registered: ReadonlySet<string>): Task {
  const base = { intent_id: intent.intentId, ...(intent.taskId ? { task_id: intent.taskId } : {}) };
  if (!run) return intent.consumed
    ? { ...base, state: "blocked", next_action: "Inspect the signed Begin checkpoints for this intent before retrying the original task." }
    : { ...base, state: "awaiting_begin", next_action: "Continue through Begin using the existing scoped intent and signed owner." };
  const ref = run.branch.startsWith("refs/heads/") ? run.branch : `refs/heads/${run.branch}`;
  const head = executionHead(run);
  const exact = { ...base, ref, ...(oid.test(head) ? { head } : {}) };
  if (!isSupportedRunSchema(run)) return { ...exact, state: "unknown", next_action: "Inspect this signed run with a runtime that supports its schema." };
  if (run.status === "paused") return { ...exact, state: "paused", next_action: "Resume the original signed handoff with its existing ownership." };
  if (run.status === "red") return { ...exact, state: "blocked", next_action: "Review the failed verification receipt and continue the original task." };
  if (run.status === "green") return { ...exact, state: "locally_verified", next_action: "Check publication, integration, outstanding acceptance and retirement separately." };
  if (!registered.has(keyPath(run.worktreePath))) return { ...exact, state: "unknown", next_action: "Verify the original checkout and ownership using the full audit." };
  return { ...exact, state: "active", next_action: "Continue with the current owner or recover an eligible interrupted session." };
}

async function revisionIndex(dataRoot: string, bucket: string) {
  const names = await readdir(path.join(dataRoot, bucket)).catch(error => {
    if (fileMissing(error)) return [];
    throw error;
  });
  const records = new Map<string, { latest: number; count: number }>();
  for (const name of names) {
    const match = /^([A-Za-z0-9_-]+)-(0|[1-9][0-9]*)\.json$/.exec(name);
    if (!match) continue;
    const revision = Number(match[2]);
    if (!Number.isSafeInteger(revision)) throw new Error("Signed revision number is outside the supported bounds.");
    const prior = records.get(match[1]);
    records.set(match[1], { latest: Math.max(prior?.latest ?? -1, revision), count: (prior?.count ?? 0) + 1 });
  }
  return records;
}

type Revisions = Awaited<ReturnType<typeof revisionIndex>>;

async function readRunSnapshot(dataRoot: string, id: string, revisions: Revisions, watermarks: Revisions) {
  const tail = revisions.get(id), watermarkTail = watermarks.get(id);
  if (!tail && !watermarkTail) return readAuthorizedReadOnly<Run>(dataRoot, "runs", id).catch(error => {
    if (fileMissing(error)) return undefined;
    throw error;
  }).then(run => {
    if (run && (run.schemaVersion !== 1 || run.documentationScope)) throw new Error("The legacy run requires its authored revision history.");
    return run;
  });
  if (!tail || tail.latest + 1 !== tail.count || (watermarkTail?.latest ?? -1) > tail.latest)
    throw new Error("The startup run revision history is incomplete.");
  const [run, watermark] = await Promise.all([
    readAuthorizedReadOnly<Run>(dataRoot, "run-revisions", `${id}-${tail.latest}`),
    readAuthorizedReadOnly<{ intentId: string; runId: string; revision: number; runSha256: string }>(dataRoot, "run-watermarks", `${id}-${tail.latest}`),
  ]);
  if (run.revision !== tail.latest || watermark.intentId !== id || watermark.runId !== run.runId || watermark.revision !== tail.latest ||
      watermark.runSha256 !== recordHash(run)) throw new Error("The startup run watermark does not authenticate the latest revision.");
  return run;
}

async function listTasks(dataRoot: string, registered: ReadonlySet<string>, common: string, limit: number,
  observations: string[]): Promise<SignedTask[]> {
  let filenames: string[];
  try { filenames = await readdir(path.join(dataRoot, "intents")); }
  catch (error) {
    observations.push(fileMissing(error) ? "No signed intent directory was available." : "The signed intent directory could not be read.");
    return [];
  }
  const eligible = filenames.filter(name => name.endsWith(".json") && safeId.test(name.slice(0, -5))).sort();
  if (eligible.length > limit) observations.push("The startup signed-record scan reached its bound. Run the full repository audit for the remaining records.");
  const selected = eligible.slice(0, limit);
  const [revisions, watermarks] = await Promise.all([revisionIndex(dataRoot, "run-revisions"), revisionIndex(dataRoot, "run-watermarks")]);
  const tasks: SignedTask[] = [];
  let unreadable = false;
  for (let offset = 0; offset < selected.length; offset += authorityReadConcurrency) {
    const batch = await Promise.all(selected.slice(offset, offset + authorityReadConcurrency).map(async filename => {
      const id = filename.slice(0, -5);
      try {
        const intent = await readAuthorizedReadOnly<Intent>(dataRoot, "intents", id);
        if (intent.intentId !== id || typeof intent.projectRoot !== "string") throw new Error("Signed intent binding is inconsistent");
        if (intent.resumeOf || !registered.has(keyPath(intent.projectRoot))) return;
        let run: Run | undefined;
        if (intent.consumed) {
          try {
            run = await readRunSnapshot(dataRoot, id, revisions, watermarks);
            if (run && (run.intentId !== id || typeof run.commonGitDir !== "string" || keyPath(run.commonGitDir) !== keyPath(common) ||
                typeof run.branch !== "string" || typeof run.worktreePath !== "string")) throw new Error("Signed run binding is inconsistent");
          } catch (error) {
            unreadable = true;
            const description: Task = { intent_id: id, task_id: intent.taskId, state: "unknown",
              next_action: "Verify the signed run revision and its watermark through repository diagnostics." };
            return { description };
          }
        }
        return { description: describeTask(intent, run, registered), run };
      } catch {
        unreadable = true;
      }
    }));
    for (const task of batch) if (task) tasks.push(task);
  }
  if (unreadable) observations.push("One or more signed records could not be verified. Review them in the full audit.");
  return tasks;
}

async function readMergeSnapshots(dataRoot: string, common: string, observations: string[]) {
  const [revisions, watermarks] = await Promise.all([revisionIndex(dataRoot, "merge-revisions"), revisionIndex(dataRoot, "merge-watermarks")]);
  const ids = [...new Set([...revisions.keys(), ...watermarks.keys()])].sort();
  if (ids.length > mergeScanLimit) observations.push("The startup merge-receipt scan reached its bound. Use the full audit for remaining records.");
  const records: MergeRecord[] = [];
  let incomplete = false;
  for (let offset = 0; offset < Math.min(ids.length, mergeScanLimit); offset += authorityReadConcurrency) {
    const batch = await Promise.all(ids.slice(offset, Math.min(offset + authorityReadConcurrency, mergeScanLimit)).map(async id => {
      try {
        const tail = revisions.get(id);
        if (!tail) throw new Error("A signed merge watermark outlives its record.");
        const record = await readAuthorizedReadOnly<MergeRecord>(dataRoot, "merge-revisions", `${id}-${tail.latest}`);
        if (![record.source_binding?.commonGitDir, record.target_binding?.commonGitDir].some(directory =>
          typeof directory === "string" && keyPath(directory) === keyPath(common))) return;
        const watermark = await readAuthorizedReadOnly<{ merge_id: string; revision: number; sha256: string }>(dataRoot, "merge-watermarks", `${id}-${tail.latest}`);
        if (record.schema_version !== 1 || record.merge_id !== id || record.revision !== tail.latest || tail.count !== tail.latest + 1 ||
            watermarks.get(id)?.latest !== tail.latest || watermark.merge_id !== id || watermark.revision !== tail.latest ||
            watermark.sha256 !== recordHash(record)) throw new Error("The latest merge receipt did not match its signed watermark.");
        return record;
      } catch { incomplete = true; }
    }));
    for (const record of batch) if (record) records.push(record);
  }
  if (incomplete) observations.push("Some signed merge receipts could not be verified during startup. Use the full repository audit.");
  return records;
}

function describeContinuity(task: SignedTask, heads: ReadonlyMap<string, string>, merges: readonly MergeRecord[],
  publications: readonly SignedDraftPublication[], attempts: readonly SignedDraftAttemptFinding[],
  compactions: readonly { id: string; ownerId: string; worktreePath: string }[]): Task {
  const { description, run } = task;
  const localRef = description.ref;
  const localHead = localRef ? heads.get(localRef) : undefined;
  const publicationsForTask = publications.filter(item => item.scope.intentId === description.intent_id);
  const publication = publicationsForTask.length === 1 ? publicationsForTask[0] : undefined;
  const relevant = run && localRef ? merges.filter(record => typeof record.source_worktree === "string" &&
    keyPath(record.source_worktree) === keyPath(run.worktreePath) && record.source_binding?.branch &&
    (record.source_binding.branch.startsWith("refs/heads/") ? record.source_binding.branch : "refs/heads/" + record.source_binding.branch) === localRef) : [];
  const integrated = relevant.find(record => record.state === "merged" && oid.test(record.integrated_head ?? ""))?.integrated_head;
  const approval = Array.isArray(run?.evidence) ? run.evidence.filter(item => item.kind === "plan_review").at(-1) : undefined;
  const acceptance = Boolean(run?.phase === "hitl" || run?.policy?.hitlChecks?.length && approval?.decision !== "accept");
  const lastProof = Array.isArray(run?.evidence) ? run.evidence.filter(item => item.kind === "proof_passed" && typeof item.head === "string" && oid.test(item.head)).at(-1)?.head : undefined;
  const retirements = relevant.flatMap(record => {
    const retirement = recordedRetirement(record);
    return retirement && retirement.state !== "complete" ? [retirement.merge_id] : [];
  }).concat(compactions.filter(entry => entry.ownerId === description.intent_id || run && keyPath(entry.worktreePath) === keyPath(run.worktreePath)).map(entry => entry.id));
  const pendingPublication = attempts.filter(item => item.state === "pending" && item.scope.intentId === description.intent_id).map(item => item.attemptId);
  const evidence: ContinuityEvidence = { intent_id: description.intent_id, local_ref: localRef, local_head: localHead,
    last_verified_head: typeof lastProof === "string" ? lastProof : undefined, last_published_head: publication?.publishedHead,
    integrated_head: integrated, acceptance_pending: acceptance, pending_retirements: retirements };
  let { state, next_action } = description;
  if (publicationsForTask.length > 1) {
    state = "unknown";
    next_action = "Verify the exact signed publication ownership and pull request binding.";
  } else if (integrated && acceptance) {
    state = "integrated_with_open_requirements";
    next_action = "Return to the outstanding review recorded for this integrated task.";
  } else if (retirements.length) {
    state = "retirement_pending";
    next_action = "Use the full audit for the retained operation, its blocker and the authorized recovery action.";
  } else if (integrated) {
    state = "integrated";
  } else if (pendingPublication.length) {
    state = "blocked";
    next_action = "Reconcile the original authorized publication attempt with the host before any retry.";
  } else if (publication && description.state !== "blocked") {
    state = publication.state;
    next_action = localHead && localHead !== publication.publishedHead ? "Review the newer local revision before an authorized draft update." :
      "Refresh the exact hosted binding before publication or integration.";
  }
  return { ...description, ...evidence, evidence_digest: continuityEvidenceDigest(evidence), state, next_action,
    ...(run && isSupportedRunSchema(run) && Array.isArray(run.evidence) ? { local_checkpoint: checkpointStatus(run) } : {}),
    ...(publication ? { publication_receipt: draftPublicationReceipt(publication) } : {}),
    ...(pendingPublication.length ? { pending_publication_attempts: pendingPublication } : {}) };
}

function compareTaskPriority(left: Task, right: Task) {
  return Number(priorityStates.has(right.state)) - Number(priorityStates.has(left.state)) || left.intent_id.localeCompare(right.intent_id);
}

function describeHostedDraft(task: Task, hosted: ReturnType<typeof projectHostedObservation>): Task {
  const receipt = task.publication_receipt;
  if (!receipt || !sameHostedRepository(hosted.repository, receipt.repository)) return task;
  const candidates = (hosted.pull_requests ?? []).filter(pull => pull.binding?.kind === "signed_draft" && pull.binding.intent_id === task.intent_id);
  const live = hosted.state === "verified" || hosted.state === "partial";
  const observed = candidates.length === 1 ? candidates[0] : undefined;
  const blocker = hostedPullBlocker(hosted.state, observed);
  const liveBranch = live ? hosted.branches?.find(branch => branch.ref === receipt.source_ref) : undefined;
  const result = { ...task, ...(live && observed ? { live_pull_head: observed.source_head } : {}),
    ...(liveBranch ? { live_branch_head: liveBranch.head } : {}) };
  if (task.state !== "draft" && task.state !== "ready" && task.state !== "blocked") return result;
  if (live && candidates.length > 1) return { ...result, state: "unknown",
    next_action: "Reconcile the conflicting signed identities and exact branch or pull request bindings." };
  if (blocker) return { ...result, state: "blocked", next_action: blocker };
  if (live && observed?.state === "open" && task.state !== "blocked")
    return { ...result, state: observed.draft ? "draft" : "ready" };
  return result;
}

async function collect(dataRoot: string, checkout: string, common: string, limit: number): Promise<LocalContinuity> {
  const primary = await primaryRepositoryRoot(checkout, common);
  const readGit = (...args: string[]) => git(["--no-optional-locks", ...args], primary);
  const observations: string[] = [];
  const [worktrees, refs, primaryRef] = await Promise.all([
    readGit("worktree", "list", "--porcelain", "-z"),
    readGit("for-each-ref", "--format=%(refname)%09%(objectname)", "refs/heads"),
    readGit("symbolic-ref", "--quiet", "HEAD").catch(() => ""),
  ]);
  const registered = new Set([primary, ...worktrees.split("\0").filter(line => line.startsWith("worktree "))
    .map(line => line.slice("worktree ".length))].map(keyPath));
  const [signedTasks, unintegrated, merges, drafts, attempts, compactions] = await Promise.all([
    listTasks(dataRoot, registered, common, limit, observations).catch(() => {
      observations.push("The startup task records could not be verified. Use the full audit."); return [];
    }),
    primaryRef ? readGit("for-each-ref", `--no-merged=${primaryRef}`, "--format=%(refname)", "refs/heads")
      .then(result => new Set(result.split(/\r?\n/).filter(Boolean))).catch(() => null) : Promise.resolve(null),
    readMergeSnapshots(dataRoot, common, observations).catch(() => {
      observations.push("The startup merge-receipt inventory could not be read. Use the full audit."); return [];
    }),
    readRepositoryDraftPublications(dataRoot, common).catch(() => {
      observations.push("Signed draft publication evidence could not be verified during startup."); return [];
    }),
    readRepositoryDraftAttempts(dataRoot, common).catch(() => {
      observations.push("Pending hosted publication evidence could not be verified during startup."); return [];
    }),
    new WorktreeCompaction(dataRoot).pendingOperations(common).catch(() => {
      observations.push("The retained compaction journals could not be verified during startup."); return [];
    }),
  ]);
  if (!unintegrated) observations.push("The primary comparison ref was unavailable. Branch integration remains unknown.");
  const heads = new Map<string, string>();
  for (const line of refs.split(/\r?\n/).filter(Boolean)) {
    const [ref, head] = line.split("\t");
    if (!oid.test(head ?? "")) throw new Error("Local Git ref inventory contains an invalid object ID");
    heads.set(ref, head);
  }
  const tasks = signedTasks.map(task => describeContinuity(task, heads, merges, drafts, attempts, compactions));
  // The full audit retains all rows. Report unresolved obligations first in the bounded startup view.
  tasks.sort(compareTaskPriority);
  const known = new Set(tasks.flatMap(task => task.ref ? [task.ref] : []));
  const branches: Branch[] = [];
  for (const [ref, head] of heads) {
    if (known.has(ref) || ref === primaryRef || (unintegrated && !unintegrated.has(ref))) continue;
    branches.push({ ref, head, state: "unassigned", next_action: "Inspect exact scope, integration evidence and ownership before associating this branch with a task." });
  }
  const incomplete = observations.length > 0;
  if (tasks.length > startupResultLimit || branches.length > startupResultLimit) observations.push("Use the full audit to expand the startup summary.");
  return { publications: drafts, summary: { observed_at: new Date().toISOString(), coverage: incomplete ? "incomplete" : "verified", observations,
    task_count: tasks.length, legacy_branch_count: branches.length, tasks, legacy_branches: branches.slice(0, startupResultLimit) } };
}

async function observeLocalContinuity(dataRoot: string, checkout: string): Promise<LocalContinuity> {
  return withReadOnlyGit(async () => {
    const common = await git(["--no-optional-locks", "rev-parse", "--path-format=absolute", "--git-common-dir"], checkout);
    const key = summaryKey(dataRoot, common);
    const current = cache.get(key);
    if (current && !current.invalidated && (current.pending || Date.now() - current.observed < localFreshnessMs)) return current.snapshot;
    if (cache.size >= maximumCachedRepositories && !current) {
      const oldest = cache.keys().next().value;
      if (oldest) cache.delete(oldest);
    }
    const entry: CachedContinuity = { observed: Date.now(), pending: true, invalidated: false, lastVerified: current?.lastVerified,
      snapshot: collect(dataRoot, checkout, common, startupScanLimit).catch(() => ({ summary: incompleteRepositoryContinuity(), publications: [] }))
      .then(({ summary: snapshot, publications }) => {
        if (snapshot.coverage === "verified") {
          entry.lastVerified = { observed_at: snapshot.observed_at, tasks: snapshot.tasks.slice(0, startupResultLimit),
            legacy_branches: snapshot.legacy_branches };
        }
        const summary = snapshot.coverage === "incomplete" && entry.lastVerified ? { ...snapshot, last_verified_snapshot: entry.lastVerified,
          observations: [...snapshot.observations, "The prior verified snapshot remains available for the unobserved scopes."] } : snapshot;
        return { summary, publications };
      }).finally(() => { entry.pending = false; }) };
    cache.set(key, entry);
    return entry.snapshot;
  });
}

export async function observeRepositoryContinuity(dataRoot: string, checkout: string,
  hosted?: RepositoryHostedSnapshot | Promise<RepositoryHostedSnapshot>): Promise<RepositoryContinuity> {
  const [{ summary: local, publications }, observation] = await Promise.all([observeLocalContinuity(dataRoot, checkout), hosted]);
  const projected = observation?.repository && publications.length ? projectHostedObservation(observation, [], publications) : undefined;
  const tasks = projected ? local.tasks.map(task => describeHostedDraft(task, projected)).sort(compareTaskPriority) : local.tasks;
  return { ...local, tasks: tasks.slice(0, startupResultLimit) };
}

export function incompleteRepositoryContinuity(): RepositoryContinuity {
  return { observed_at: new Date().toISOString(), coverage: "incomplete",
    observations: ["Startup repository reconciliation was unavailable. Run the read-only repository audit for the missing evidence."],
    task_count: 0, legacy_branch_count: 0, tasks: [], legacy_branches: [] };
}
