import { createHash } from "node:crypto";
import { lstat, realpath } from "node:fs/promises";
import path from "node:path";
import { readAuthorizedLeaseSnapshotReadOnly, readAuthorizedReadOnly } from "./authority.js";
import {
  branchLeaseGeneration, branchLeaseResourceId, readAuthorityInventory, readLeaseInventory,
  type AuthorityInventoryEntry, type AuthorizedLeaseInventoryEntry, type AuthorizedLeaseSnapshot,
} from "./branch-lease-recovery.js";
import { verifiedFailedBeginCancellationMarker } from "./failed-begin-cancellation.js";
import { formatIntentDisplay } from "./intent-display.js";
import { LifecycleStore } from "./lifecycle.js";
import { recordedRetirement, type MergeRecord } from "./merge-workflow.js";
import { diagnoseMergeTarget } from "./target-diagnostics.js";
import { gitRaw, readOnlyWorktreeStatus, withReadOnlyGit } from "./workspace.js";

export type RepositoryAuditArgs = { checkout: string; target_ref?: string; session_id?: string };
type Verdict = "safe_to_retire" | "preserve_work_first" | "recover_first" | "keep_active" | "unknown";
type EvidenceRecord = AuthorityInventoryEntry["value"];
type Target = { ref: string; oid: string };
type Ref = Target & { upstream?: string };
type Blocker = { code: string; reason: string; next_action: string };
type Registration = { intent_id: string; common_git_dir: string; worktree_path: string; branch: string; git_dir?: string };
type Worktree = { checkout: string; head?: string; ref?: string; detached: boolean; locked: boolean; prunable: boolean };
type WorktreeState = Worktree & {
  git_dir?: string; inspection: "verified" | "unavailable" | "changed";
  staged: string[]; unstaged: string[]; untracked: string[]; ignored: string[]; operations: string[]; uninspected_paths?: string[];
};
type Work = WorktreeState & {
  target: Target | null; integration: "ancestral" | "equivalent" | "remaining" | "unknown";
  unique_commits: string[]; remaining_paths: string[]; upstream?: { ref: string; oid?: string; cache_only: true; ahead?: number; behind?: number };
  verified_retained_head?: boolean;
};
type Resource = {
  resource_id: string; kind: string; state: "held"; role: "exclusive"; owner_id: string;
  owner_resolution: "verified" | "missing_record" | "conflicting";
  revision: number | null; generation?: string; ref?: string; acquisition_reason: string; dependents: string[]; next_action: string;
};
type IntentRow = ReturnType<typeof formatIntentDisplay> & {
  status?: string; phase?: string; branch?: string; checkout?: string;
  last_verified_activity?: { kind: string; at?: string };
  target: Target | null; recorded_target_ref?: string; recorded_target_oid?: string;
  holdings: Resource[]; work?: Work; retained_stashes: Array<{ oid: string; finalization_id: string }>;
  verdict: Verdict; blockers: Blocker[]; next_action: string;
  evidence: Array<{ bucket: string; id: string; revision?: number }>;
};

const hash = (input: string) => createHash("sha256").update(input).digest("hex");
const digest = (value: unknown) => hash(JSON.stringify(value));
const samePath = (a: string, b: string) => process.platform === "win32"
  ? path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase()
  : path.resolve(a) === path.resolve(b);
const oid = (value: unknown): value is string => typeof value === "string" && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(value);
const id = (value: unknown): value is string => typeof value === "string" && /^[a-zA-Z0-9_-]+$/.test(value);
const absolute = (value: unknown): value is string => typeof value === "string" && path.isAbsolute(value) && !value.includes("\0");
const strings = (values: unknown[]) => values.filter((value): value is string => typeof value === "string");
const localRef = (branch: string) => branch.startsWith("refs/heads/") ? branch : "refs/heads/" + branch;
const validDate = (value: unknown): value is string => typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value);
const knownOperationNames = new Set([
  "integration", "integration-branch", "integration-worktree", "ordinary-worktree-active", "session-active",
  "begin-attempt", "worktree-mutation", "prepared-commit", "worktree-cleanup", "bookkeeping-attempt",
  "bookkeeping-branch", "bookkeeping-worktree", "branch-repossession-attempt", "failed-begin-repossession-attempt",
]);
const readGit = (checkout: string, ...args: string[]) => gitRaw(["--no-optional-locks", "--no-lazy-fetch", ...args], checkout);
const fields = (value: string) => value.split("\0").filter(Boolean);
const absent = (error: unknown) => (error as NodeJS.ErrnoException)?.code === "ENOENT";
const exitOne = (error: unknown) => (error as { code?: unknown })?.code === 1;

async function repositoryIdentity(checkout: string) {
  const canonical = await realpath(path.resolve(checkout));
  const topLevel = path.resolve((await readGit(canonical, "rev-parse", "--show-toplevel")).trim());
  if (!samePath(canonical, topLevel)) throw new Error("Audit checkout must name a Git worktree root");
  const common = await realpath((await readGit(topLevel, "rev-parse", "--path-format=absolute", "--git-common-dir")).trim());
  return { checkout: topLevel, common_git_dir: common };
}

function decodeWorktreeList(raw: string): Worktree[] {
  return raw.split("\0\0").filter(Boolean).map(row => {
    const record = new Map(fields(row).map(item => {
      const space = item.indexOf(" ");
      return space < 0 ? [item, ""] : [item.slice(0, space), item.slice(space + 1)];
    }));
    const checkout = record.get("worktree"), head = record.get("HEAD");
    if (!absolute(checkout)) throw new Error("Git worktree inventory has an invalid checkout binding");
    return { checkout, head: oid(head) ? head : undefined, ref: record.get("branch"),
      detached: record.has("detached"), locked: record.has("locked"), prunable: record.has("prunable") };
  });
}

async function readGitInventory(checkout: string) {
  const [treeList, inventory, stash, shallow] = await Promise.all([
    readGit(checkout, "worktree", "list", "--porcelain", "-z"),
    readGit(checkout, "for-each-ref", "--format=%(refname)%00%(objectname)%00%(upstream)"),
    readGit(checkout, "reflog", "show", "--format=%H", "refs/stash").catch(error => {
      if ((error as { code?: unknown })?.code === 128 && /unknown revision|ambiguous argument/i.test(String((error as { stderr?: string }).stderr))) return "";
      throw error;
    }),
    readGit(checkout, "rev-parse", "--is-shallow-repository"),
  ]);
  const worktrees = decodeWorktreeList(treeList);
  const refs = inventory.trim().split(/\r?\n/).filter(Boolean).map(line => {
    const [ref, object, upstream] = line.split("\0");
    if (!ref || !oid(object)) throw new Error("Git ref inventory contains an invalid object");
    return { ref, oid: object, upstream: upstream || undefined };
  });
  const stashes = stash.trim().split(/\r?\n/).filter(oid);
  return { worktrees, refs, stashes, shallow: shallow.trim() === "true" };
}

const gitOperations = ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "REBASE_HEAD", "BISECT_LOG", "sequencer", "rebase-merge", "rebase-apply", "index.lock", "HEAD.lock"];
async function inspectWorktree(entry: Worktree, common: string): Promise<WorktreeState> {
  const result: WorktreeState = { ...entry, inspection: "verified", staged: [], unstaged: [], untracked: [], ignored: [], operations: [] };
  try {
    const actual = await repositoryIdentity(entry.checkout);
    const gitDir = path.resolve((await readGit(entry.checkout, "rev-parse", "--path-format=absolute", "--git-dir")).trim());
    result.git_dir = gitDir;
    if (!samePath(entry.checkout, actual.checkout) || !samePath(actual.common_git_dir, common)) return { ...result, inspection: "changed" };
    const [observedHead, observedRef] = await Promise.all([
      readGit(entry.checkout, "rev-parse", "--verify", "HEAD^{commit}"),
      readGit(entry.checkout, "symbolic-ref", "--quiet", "HEAD").catch(error => { if (exitOne(error)) return ""; throw error; }),
    ]);
    if (observedHead.trim() !== entry.head || (observedRef.trim() || undefined) !== entry.ref) return { ...result, inspection: "changed" };
    const observed = await readOnlyWorktreeStatus(entry.checkout, true);
    if (observed.uninspected.length) {
      result.uninspected_paths = observed.uninspected;
      result.inspection = "unavailable";
    }
    for (const item of fields(observed.status)) {
      const mode = item.slice(0, 2), file = item.slice(3);
      if (mode === "??") result.untracked.push(file);
      else if (mode === "!!") result.ignored.push(file);
      else {
        if (mode[0] !== " ") result.staged.push(file);
        if (mode[1] !== " ") result.unstaged.push(file);
      }
    }
    for (const item of gitOperations) {
      try { await lstat(path.join(gitDir, item)); result.operations.push(item); }
      catch (error) { if (!absent(error)) throw error; }
    }
  } catch { result.inspection = "unavailable"; }
  return result;
}

async function commitWork(checkout: string, worktree: WorktreeState, target: Target | null, refs: Ref[], shallow: boolean): Promise<Work> {
  const result: Work = { ...worktree, target, integration: "unknown", unique_commits: [], remaining_paths: [] };
  const branch = refs.find(ref => ref.ref === worktree.ref);
  const upstream = branch?.upstream ? refs.find(ref => ref.ref === branch.upstream) : undefined;
  if (branch?.upstream) result.upstream = { ref: branch.upstream, oid: upstream?.oid, cache_only: true };
  if (!worktree.head || worktree.inspection !== "verified") return result;
  try {
    if (upstream && result.upstream) {
      const [behind, ahead] = (await readGit(checkout, "rev-list", "--left-right", "--count", upstream.oid + "..." + worktree.head)).trim().split(/\s+/).map(Number);
      Object.assign(result.upstream, { behind, ahead });
    }
    if (!target || shallow) return result;
    const head = worktree.head, pinned = target.oid;
    const commits = await readGit(checkout, "rev-list", pinned + ".." + head);
    result.unique_commits = commits.trim().split(/\r?\n/).filter(oid);
    if (!result.unique_commits.length) { result.integration = "ancestral"; return result; }
    const base = (await readGit(checkout, "merge-base", pinned, head)).trim();
    if (!oid(base)) return result;
    const [taskDelta, tipDelta] = await Promise.all([base + ".." + head, pinned + ".." + head].map(range =>
      readGit(checkout, "diff", "--name-only", "--no-ext-diff", "--no-textconv", "--no-renames", "-z", range, "--")));
    const changedByTask = new Set(fields(taskDelta));
    result.remaining_paths = fields(tipDelta).filter(file => changedByTask.has(file));
    if (result.remaining_paths.length) { result.integration = "remaining"; return result; }
    // Equal full trees establish the material delta. If unrelated target paths
    // differ, also require patch equivalence for every non-ancestral source commit.
    if (!tipDelta) { result.integration = "equivalent"; return result; }
    const cherries = (await readGit(checkout, "cherry", pinned, head)).trim().split(/\r?\n/);
    const equivalent = new Set(cherries.filter(line => line.startsWith("- ")).map(line => line.slice(2)));
    if (result.unique_commits.every(commit => equivalent.has(commit))) result.integration = "equivalent";
  } catch { /* Unsupported or missing object evidence is inconclusive. */ }
  return result;
}

function readTarget(refs: Ref[], ref: string | undefined): Target | null {
  if (!ref) return null;
  const resolved = refs.find(candidate => candidate.ref === localRef(ref));
  return resolved ? { ref: resolved.ref, oid: resolved.oid } : null;
}

async function readCaptainInventory(dataRoot: string, probeResource: string) {
  // The existing lease reader verifies the authority key even for a missing ID.
  await readAuthorizedLeaseSnapshotReadOnly(dataRoot, probeResource);
  const [entries, leases] = await Promise.all([readAuthorityInventory(dataRoot), readLeaseInventory(dataRoot)]);
  return { entries: entries.sort((a, b) => a.bucket.localeCompare(b.bucket) || a.id.localeCompare(b.id)),
    leases: leases.sort((a, b) => a.id.localeCompare(b.id)) };
}

function authorityFingerprint(authority: Awaited<ReturnType<typeof readCaptainInventory>>): string {
  const fingerprint = createHash("sha256");
  for (const record of authority.entries) fingerprint.update(JSON.stringify(record)).update("\0");
  fingerprint.update("\0");
  for (const lease of authority.leases) fingerprint.update(JSON.stringify(lease)).update("\0");
  return fingerprint.digest("hex");
}

function groups(records: AuthorityInventoryEntry[], bucket: string) {
  return records.filter(entry => entry.bucket === bucket && !entry.historical);
}

function boundToRepo(value: EvidenceRecord | undefined, common: string, trees: Worktree[]) {
  if (!value) return false;
  const binding = value.commonGitDir ?? value.common_git_dir;
  if (absolute(binding)) return samePath(binding, common);
  const root = value.projectRoot ?? value.project_root;
  return absolute(root) && trees.some(tree => samePath(tree.checkout, root));
}

function lastActivity(run: EvidenceRecord | undefined, begin: EvidenceRecord | undefined, intent: EvidenceRecord | undefined) {
  const last = Array.isArray(run?.evidence) ? run.evidence.at(-1) : undefined;
  if (last && typeof last.kind === "string" && /^[a-z0-9_-]{1,80}$/.test(last.kind)) {
    return { kind: last.kind, at: [last.recordedAt, last.at, last.recorded_at].find(validDate) };
  }
  if (run || begin) return { kind: run ? "run_started" : "begin_reserved", at: [run?.startedAt, begin?.startedAt].find(validDate) };
  if (intent) return { kind: "intent_registered", at: [intent.issuedAt, intent.createdAt].find(validDate) };
  return undefined;
}

type AuditContext = { dataRoot: string; repository: Awaited<ReturnType<typeof repositoryIdentity>>; git: Awaited<ReturnType<typeof readGitInventory>>;
  worktrees: WorktreeState[]; records: AuthorityInventoryEntry[]; leases: AuthorizedLeaseInventoryEntry[]; target: Target | null; targetOverride: boolean };

function verifyTaskClaim(
  record: AuthorizedLeaseInventoryEntry, ref: string | undefined, entries: AuthorityInventoryEntry[], operations: EvidenceRecord[],
  scopedRuns: AuthorityInventoryEntry[],
): boolean {
  const { id: resourceId, snapshot: { payload } } = record;
  const run = entries.find(entry => entry.bucket === "run-revisions" || entry.bucket === "runs")?.value;
  const begin = entries.find(entry => entry.bucket === "begin-operations")?.value;
  const merge = operations.find(operation => operation.merge_id === payload.intentId);
  if (merge && merge.session_id === payload.sessionId) {
    if (payload.operation === "integration") return resourceId === hash("merge-operation\0" + payload.intentId);
    if (payload.operation === "integration-branch") return [merge.source_binding, merge.target_binding].some(binding =>
      absolute(binding?.commonGitDir) && typeof binding.branch === "string" && localRef(binding.branch) === ref &&
      branchLeaseResourceId(binding.commonGitDir, ref) === resourceId && binding.head === payload.targetOid);
    if (payload.operation === "integration-worktree") return scopedRuns.some(({ value }) => typeof value.runId === "string" &&
      value.sessionId === merge.session_id && absolute(value.worktreePath) && absolute(merge.source_worktree) &&
      samePath(value.worktreePath, merge.source_worktree) && resourceId === hash("worktree-mutation\0" + value.runId));
  }
  const bookkeeping = operations.find(operation => operation.finalization_id === payload.intentId);
  if (bookkeeping && bookkeeping.session_id === payload.sessionId) {
    if (payload.operation === "bookkeeping-attempt") return resourceId === hash("bookkeeping-operation\0" + payload.intentId);
    return Array.isArray(bookkeeping.lease_specs) && bookkeeping.lease_specs.some(spec =>
      spec.id === resourceId && spec.operation === payload.operation && spec.token === payload.leaseToken);
  }
  if (payload.operation === "begin-attempt") return Boolean(begin && resourceId === "begin-attempt-" + hash(payload.intentId));
  if (payload.operation === "session-active") return Boolean(run && run.sessionId === payload.sessionId &&
    run.sessionLeaseId === resourceId && run.sessionLeaseToken === payload.leaseToken);
  if (payload.operation === "prepared-commit" || payload.operation === "worktree-mutation") {
    const operation = payload.operation === "prepared-commit" ? run?.commitOperation : run?.mutationOperation;
    return Boolean(run && run.runId === payload.runId && operation?.leaseId === resourceId && operation.leaseToken === payload.leaseToken);
  }
  if (ref && run?.leaseId === resourceId && run.leaseToken === payload.leaseToken) return true;
  if (ref && begin?.leaseToken === payload.leaseToken && begin.operationToken === payload.operationToken) {
    return entries.some(entry => entry.bucket === "begin-leases" && entry.value.leaseId === resourceId &&
      entry.value.leaseToken === payload.leaseToken && entry.value.leaseRevision === record.snapshot.revision);
  }
  return false;
}

function collectClaims(context: AuditContext, tasks: Map<string, AuthorityInventoryEntry[]>, operations: EvidenceRecord[], registrations: Registration[]): Resource[] {
  const { common_git_dir: common } = context.repository;
  const branchKeys = new Map(context.git.refs.filter(ref => ref.ref.startsWith("refs/heads/")).map(ref => [branchLeaseResourceId(common, ref.ref), ref.ref]));
  const operationOwners = new Set(operations.map(operation => operation.merge_id ?? operation.finalization_id ?? operation.cleanup_id));
  const registrationOwners = new Set(groups(context.records, "worktree-registrations")
    .filter(entry => boundToRepo(entry.value, common, context.git.worktrees)).map(entry => "ordinary-" + entry.id));
  const scopedRuns = [...tasks.values()].flatMap(entries => entries.filter(entry => entry.bucket === "runs" || entry.bucket === "run-revisions"));
  return context.leases.filter(({ snapshot }) => snapshot.state === "held").flatMap(claim => {
    const { id: resource_id, snapshot } = claim;
    const payload = snapshot.payload;
    const binding = payload.commonGitDir ?? payload.common_git_dir;
    const explicitRef = typeof payload.targetBranch === "string" ? localRef(payload.targetBranch) : undefined;
    const registered = registrations.find(value => absolute(payload.worktree_path) && samePath(payload.worktree_path, value.worktree_path));
    const ref = branchKeys.get(resource_id) ?? (absolute(binding) && samePath(binding, common) && explicitRef && branchLeaseResourceId(common, explicitRef) === resource_id ? explicitRef : undefined);
    const belongs = Boolean(ref || absolute(binding) && samePath(binding, common) || registered || tasks.has(payload.intentId) || operationOwners.has(payload.intentId) || registrationOwners.has(payload.intentId));
    if (!belongs) return [];
    const hasOwner = tasks.has(payload.intentId) || operationOwners.has(payload.intentId) || registrationOwners.has(payload.intentId);
    const exactOrdinary = registered && ref === localRef(registered.branch) && payload.operation === "ordinary-worktree-active" &&
      registrationOwners.has(payload.intentId) && String(payload.registration_id) === payload.intentId.slice("ordinary-".length) &&
      absolute(payload.git_dir) && absolute(registered.git_dir) && samePath(payload.git_dir, registered.git_dir);
    const verified = exactOrdinary || verifyTaskClaim(claim, ref, tasks.get(payload.intentId) ?? [], operations, scopedRuns);
    const conflict = !id(payload.intentId) || absolute(binding) && !samePath(binding, common) ||
      Boolean(ref && explicitRef && explicitRef !== ref) || hasOwner && !verified;
    const kind = typeof payload.operation === "string" && knownOperationNames.has(payload.operation) ? payload.operation : ref ? "branch-reservation" : "unclassified";
    const next_action = kind.startsWith("integration") ? "The owning session can open captain_merge_status and follow its signed lease guidance." :
      kind === "prepared-commit" || kind === "worktree-mutation" ? "Open the original implementation or prepared commit recovery." :
      kind.startsWith("bookkeeping") ? "Open captain_bookkeeping_status for the signed finalization." :
      ref ? "Open the authenticated target lease diagnosis for this exact ref, checkout and current generation." :
      "Verify this claim through its signed owner and resource generation.";
    return [{ resource_id, kind, state: "held", role: "exclusive", owner_id: id(payload.intentId) ? payload.intentId : "unreadable",
      owner_resolution: conflict ? "conflicting" : verified ? "verified" : "missing_record",
      revision: snapshot.revision, generation: branchLeaseGeneration(resource_id, snapshot), ref,
      acquisition_reason: kind, next_action, dependents: ref ? operations.filter(operation => operation.state !== "merged" &&
        typeof operation.target_branch === "string" && localRef(operation.target_branch) === ref && operation.merge_id !== payload.intentId).map(operation => operation.merge_id).sort() : [] }];
  });
}

async function verifiedCancellation(context: AuditContext, intentId: string, marker: EvidenceRecord): Promise<boolean> {
  try {
    const store = new LifecycleStore(context.dataRoot, async () => { throw new Error("Audit cannot run gates"); });
    const evidence = await store.readBeginCancellationEvidence(intentId);
    const verified = verifiedFailedBeginCancellationMarker({
      intent_id: intentId, session_id: marker.sessionId, project_root: marker.projectRoot,
      target_worktree: marker.targetWorktree, target_branch: marker.targetBranch, expected_lease_revision: marker.expectedLeaseRevision,
      resource_generation: marker.resourceGeneration,
    }, evidence);
    if (digest(marker) !== digest(verified)) return false;
    if (!samePath(evidence.repository.commonGitDir, context.repository.common_git_dir)) return false;
    const lease = context.leases.find(item => item.id === verified.leaseId)?.snapshot;
    const expected = verified.expectedLeaseRevision;
    if (!lease || lease.revision === null || !Number.isSafeInteger(expected) || lease.revision <= expected) return false;
    // The inventory authenticated the entire lease chain. A historical release
    // can prove this intent ended even when the latest generation has a new owner.
    const released = await readAuthorizedReadOnly<AuthorizedLeaseSnapshot>(context.dataRoot, "lease-revisions", verified.leaseId + "-" + (expected + 1));
    return released.state === "released" && released.revision === expected + 1 &&
      released.payload.intentId === intentId && released.payload.leaseToken === verified.leaseToken &&
      branchLeaseGeneration(verified.leaseId, { ...released, state: "held", revision: expected, legacy: false }) === verified.resourceGeneration;
  } catch { return false; }
}

const finding = (code: string, reason: string, next_action: string): Blocker => ({ code, reason, next_action });
function blockersForWork(work: Work): Blocker[] {
  const findings: Blocker[] = [];
  if (work.inspection !== "verified") findings.push(finding("checkout_unavailable", "The checkout changed, is missing, or could not be read.", "Verify the exact registered checkout and Git directory."));
  if (work.locked || work.prunable) findings.push(finding("git_worktree_protected", "Git marks the worktree locked or prunable.", "Resolve the Git worktree disposition with its owner."));
  if (work.operations.length) findings.push(finding("git_operation_pending", "The worktree contains an unfinished Git operation or lock.", "Recover the existing Git or Captain operation."));
  if (work.staged.length || work.unstaged.length || work.untracked.length || work.ignored.length) findings.push(finding("local_changes", "The checkout contains local material that requires preservation or review.", "Preserve the reported staged, unstaged, untracked and ignored inputs."));
  if (work.integration === "remaining" || work.unique_commits.length && work.integration === "unknown") findings.push(finding("outside_target", "The target does not establish that all source commit changes are integrated.", "Integrate the remaining source work or retain it under an accepted handoff."));
  if (work.upstream && (!work.upstream.oid || work.upstream.behind)) findings.push(finding("upstream_changed", "Cached upstream information is missing or has commits outside the inspected checkout.", "Verify publication and upstream movement with the owner."));
  if (!work.target || work.integration === "unknown") findings.push(finding("integration_unverified", "Integration at the proposed target could not be verified.", "Supply the intended local target ref and complete Git evidence."));
  return findings;
}

function chooseVerdict(blockers: Blocker[], terminal: boolean, active: boolean, moving: boolean): Verdict {
  const has = (...codes: string[]) => blockers.some(item => codes.includes(item.code));
  if (moving) return "unknown";
  if (has("local_changes", "outside_target", "retained_stash")) return "preserve_work_first";
  if (has("pending_commit", "pending_bookkeeping", "git_operation_pending", "terminal_claim", "resource_conflict")) return "recover_first";
  if (active) return "keep_active";
  if (terminal && !blockers.length) return "safe_to_retire";
  return "unknown";
}

function entryEvidence(record: AuthorityInventoryEntry) {
  return { bucket: record.bucket, id: record.id, revision: Number.isSafeInteger(record.value.revision) ? record.value.revision as number : undefined };
}

function buildTaskInputs(context: AuditContext, registrations: Registration[]) {
  const intentBuckets = new Set(["intents", "begin-operations", "runs", "run-revisions", "pause-handoffs", "begin-cancellations", "resume-operations"]);
  const tasks = new Map<string, AuthorityInventoryEntry[]>();
  const relatedByOperation = new Map<string, AuthorityInventoryEntry[]>();
  for (const entry of context.records) {
    const token = entry.value.operationToken;
    if (id(token) && ["begin-repositories", "begin-workspaces", "begin-leases", "begin-intent-consumed"].includes(entry.bucket)) {
      const items = relatedByOperation.get(token) ?? [];
      items.push(entry); relatedByOperation.set(token, items);
    }
    if (entry.historical || !intentBuckets.has(entry.bucket) || !id(entry.value.intentId)) continue;
    const items = tasks.get(entry.value.intentId) ?? [];
    items.push(entry); tasks.set(entry.value.intentId, items);
  }
  for (const [intentId, entries] of tasks) {
    const operation = entries.find(entry => entry.bucket === "begin-operations")?.value.operationToken;
    if (id(operation)) entries.push(...relatedByOperation.get(operation) ?? []);
    if (!entries.some(entry => boundToRepo(entry.value, context.repository.common_git_dir, context.git.worktrees)) &&
      !registrations.some(registration => registration.intent_id === intentId)) tasks.delete(intentId);
  }
  // A signed registration can survive loss of the corresponding task record.
  // Keep the checkout in unmatched Git work until the intent itself verifies.
  return tasks;
}

function operationsForRepo(context: AuditContext) {
  const project = context.repository.common_git_dir, trees = context.git.worktrees;
  return context.records.filter(entry => !entry.historical && (
    entry.bucket === "merge-revisions" && (boundToRepo(entry.value.source_binding, project, trees) || boundToRepo(entry.value.target_binding, project, trees)) ||
    entry.bucket === "bookkeeping-revisions" && boundToRepo(entry.value.before, project, trees) ||
    entry.bucket === "worktree-cleanup-attempts" && boundToRepo(entry.value.registration, project, trees)
  )).map(entry => entry.value);
}

async function intentRows(context: AuditContext, tasks: Map<string, AuthorityInventoryEntry[]>, registrations: Registration[], resources: Resource[], operations: EvidenceRecord[]) {
  const { git: state, repository } = context;
  return Promise.all([...tasks.entries()].sort(([left], [right]) => left.localeCompare(right)).map(async ([intentId, entries]): Promise<IntentRow> => {
    const intent = entries.find(entry => entry.bucket === "intents")?.value;
    const run = entries.find(entry => entry.bucket === "run-revisions" || entry.bucket === "runs")?.value;
    const begin = entries.find(entry => entry.bucket === "begin-operations")?.value;
    const beginWorkspace = entries.find(entry => entry.bucket === "begin-workspaces")?.value;
    const marker = entries.find(entry => entry.bucket === "begin-cancellations")?.value;
    const associated = registrations.filter(item => item.intent_id === intentId);
    const location = run?.worktreePath ?? beginWorkspace?.worktreePath ?? associated[0]?.worktree_path;
    const branch = run?.branch ?? beginWorkspace?.branch ?? associated[0]?.branch;
    const expectedGitDir = run?.gitDir ?? beginWorkspace?.gitDir ?? associated[0]?.git_dir;
    const found = absolute(location) ? context.worktrees.find(item => samePath(item.checkout, location)) : undefined;
    const bindingChanged = Boolean(found && (typeof branch === "string" && found.ref !== localRef(branch) ||
      absolute(expectedGitDir) && found.git_dir && !samePath(expectedGitDir, found.git_dir)));
    const blockers: Blocker[] = [];
    const rowTargetRef = [run?.targetBranch, begin?.targetBranch, intent?.targetBranch]
      .find((value): value is string => typeof value === "string");
    const target = context.targetOverride || !rowTargetRef ? context.target : readTarget(state.refs, rowTargetRef);
    const work = found ? await commitWork(repository.checkout, found, target, state.refs, state.shallow) : undefined;
    const matchingOperations = operations.filter(operation =>
      absolute(location) && [operation.source_worktree, operation.target_worktree, operation.worktree].some(candidate =>
        absolute(candidate) && samePath(candidate, location)));
    const taskMerges = matchingOperations.filter(operation => operation.merge_id && operation.state !== "merged");
    const retained_stashes = matchingOperations.filter(operation => run && id(operation.finalization_id) &&
      operation.state === "stashed" && operation.task_id === run.taskId && operation.session_id === run.sessionId &&
      oid(operation.stash_oid) && state.stashes.includes(operation.stash_oid))
      .map(operation => ({ oid: operation.stash_oid as string, finalization_id: operation.finalization_id as string }));
    const holdings = resources.filter(resource => resource.owner_id === intentId);
    const possibleFootprint = state.refs.some(ref => [begin?.generatedBranch, intent?.generatedBranch, "captain/" + intentId]
      .some(expected => typeof expected === "string" && ref.ref === localRef(expected))) ||
      state.worktrees.some(tree => path.basename(tree.checkout) === intentId);
    const cancelled = marker && !run && !beginWorkspace && !associated.length && !holdings.length && !possibleFootprint
      ? await verifiedCancellation(context, intentId, marker) : false;
    const signedTerminal = run?.phase === "complete" && run.status === "green";
    const terminal = Boolean((signedTerminal && work) || cancelled);
    const active = run?.status === "running" || run?.status === "paused" && !run?.preparedCommit || holdings.some(resource => resource.kind === "session-active");
    if (work) blockers.push(...blockersForWork(work));
    if (retained_stashes.length) blockers.push(finding("retained_stash", "A verified bookkeeping receipt still retains work in a repository stash.", "Preserve that exact stash OID or record its accepted disposition."));
    if (absolute(location) && !found) blockers.push(finding("checkout_unavailable", "The signed checkout is absent from the live worktree registry.", "Verify the retained checkout or its signed cleanup receipt."));
    if (bindingChanged || associated.length > 1 || entries.some(entry => absolute(entry.value.commonGitDir) && !samePath(entry.value.commonGitDir, repository.common_git_dir))) {
      blockers.push(finding("resource_conflict", "The signed checkout or branch binding conflicts with Git or another signed record.", "Resolve the identity mismatch through the original task."));
    }
    if (run?.preparedCommit || run?.commitOperation || run?.terminalCommit || run?.mutationOperation) blockers.push(finding("pending_commit", "A signed commit or worktree mutation is unfinished.", "Recover the existing transaction through the same signed task."));
    if (matchingOperations.some(operation => operation.finalization_id && !["committed", "stashed"].includes(operation.state))) blockers.push(finding("pending_bookkeeping", "A bookkeeping transaction is unfinished.", "Resume captain_finalize_bookkeeping using the existing finalization ID."));
    if (taskMerges.length) blockers.push(finding("merge_dependency", "A signed merge still references this checkout.", "Resume the signed merge or establish that its dependency has ended."));
    const review = Array.isArray(run?.evidence) ? run.evidence.filter(item => item.kind === "plan_review").at(-1) : undefined;
    if (run?.phase === "hitl" || run?.policy?.hitlChecks?.length && review?.decision !== "accept") blockers.push(finding("review_pending", "The signed scope has an outstanding review obligation.", "Return to the recorded review before retiring."));
    if (holdings.length && (signedTerminal || marker)) blockers.push(finding("terminal_claim", "The task has a terminal record and still holds a resource.", "Verify and use the supported exact-generation terminal cleanup."));
    if (holdings.some(resource => resource.owner_resolution === "conflicting")) blockers.push(finding("resource_conflict", "A resource claim contradicts the checkout or repository binding.", "Inspect the owner and exact resource generation."));
    if (marker && !cancelled && !signedTerminal) blockers.push(finding("cancellation_unverified", "The recorded cancellation is incomplete or its exact release could not be verified.", "Run the original failed Begin or operator revocation diagnostic."));
    if (run?.status === "paused" && !run?.preparedCommit && !run?.commitOperation) blockers.push(finding("retained_handoff", "The signed run retains responsibility for possible work.", "Resume the signed handoff or record an explicit accepted transfer."));
    if (!run && !marker) blockers.push(finding("no_terminal_evidence", "The registered intent has no verified terminal outcome.", begin ? "Use the exact signed Begin diagnosis for this reservation." : "Verify the task's intended disposition in its originating workflow."));
    if (signedTerminal && !absolute(location)) blockers.push(finding("checkout_unavailable", "The terminal run has no verifiable checkout location.", "Find the signed checkout or preservation record."));
    const verdict = chooseVerdict(blockers, terminal, active, found?.inspection === "changed");
    const label = formatIntentDisplay({
      intentId, projectRoot: state.worktrees[0]?.checkout ?? repository.checkout, taskId: run?.taskId ?? begin?.taskId ?? intent?.taskId,
      taskTitle: intent?.taskTitle ?? run?.taskTitle ?? begin?.taskTitle, milestone: intent?.milestone ?? run?.milestone,
    });
    return { ...label, phase: run?.phase, status: run?.status, branch, checkout: absolute(location) ? location : undefined,
      last_verified_activity: lastActivity(run, begin, intent), target, recorded_target_ref: rowTargetRef ? localRef(rowTargetRef) : undefined,
      recorded_target_oid: [begin?.targetOid, intent?.targetOid].find(oid), holdings, work, retained_stashes, verdict, blockers,
      next_action: verdict === "safe_to_retire" ? "Revalidate the current snapshot before any separately authorized retirement." :
        blockers[0]?.next_action ?? "Verify the retained task and its current ownership.",
      evidence: entries.map(entryEvidence) };
  }));
}

const noCounts = { total: null, counts: null };
const emptyGit = { worktrees: [] as Work[], branches: [] as Array<Ref & { work?: Work }>, stashes: [] as Array<{ oid: string; owner: "unassigned" }>, checkpoint_refs: [] as Ref[], recorded_missing_checkouts: [] as Array<{ checkout: string; intent_id: string }> };
const operatorCommand = "Run node plugins/captain-sdlc/scripts/repository-diagnostics.mjs audit --checkout <checkout> using the local identity authorized to read that Captain authority store.";

/** Read a repository-scoped inventory. Operator permission is supplied by the
 * trusted transport, never by a session selector in caller arguments. */
type AuditAccess = { operator: boolean; afterSnapshot?: () => Promise<void> };
export function auditRepository(dataRoot: string, args: RepositoryAuditArgs, access: AuditAccess) {
  return withReadOnlyGit(() => auditBoundRepository(dataRoot, args, access));
}

async function auditBoundRepository(dataRoot: string, args: RepositoryAuditArgs, access: AuditAccess) {
  const repository = await repositoryIdentity(args.checkout);
  const snapshot_at = new Date().toISOString();
  const git = await readGitInventory(repository.checkout);
  const baseTarget = readTarget(git.refs, args.target_ref);
  const gaps: Blocker[] = [];
  if (args.target_ref && !baseTarget) gaps.push(finding("requested_target_missing", "The requested target is not an existing local ref.", "Choose an exact local refs/heads/ target."));
  const empty = (coverage: "restricted" | "incomplete") => ({
    read_only: true as const, coverage, coverage_gaps: gaps, repository, target: baseTarget, snapshot_at,
    summary: noCounts, safe_to_retire: [] as IntentRow[], at_risk: [] as IntentRow[],
    shared_blockers: [] as Resource[], intents: [] as IntentRow[], resources: [] as Resource[],
    unmatched_git: emptyGit, merge_operations: [], target_diagnostics: [] as Awaited<ReturnType<typeof diagnoseMergeTarget>>[],
    changed_during_inspection: false,
  });
  if (!access.operator) {
    gaps.push(finding("operator_access_required", "This transport cannot authenticate repository-wide cross-session access.", operatorCommand));
    return empty("restricted");
  }
  const probeResource = branchLeaseResourceId(repository.common_git_dir, baseTarget?.ref ?? "refs/heads/captain-audit-absent");
  let authority: Awaited<ReturnType<typeof readCaptainInventory>> | undefined;
  try { authority = await readCaptainInventory(dataRoot, probeResource); }
  catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    gaps.push(finding(code === "EACCES" || code === "EPERM" ? "authority_access_denied" : code === "ENOENT" ? "authority_unavailable" : "authority_inconsistent",
      "The Captain authority store or signed history could not be verified.", operatorCommand));
    return empty("incomplete");
  }
  const authorityAtStart = authorityFingerprint(authority);
  const worktrees = await Promise.all(git.worktrees.map(item => inspectWorktree(item, repository.common_git_dir)));
  if (worktrees.some(item => item.inspection !== "verified")) gaps.push(finding("worktree_coverage_gap",
    "At least one registered Git worktree could not be fully inspected.", "Review the affected checkout rows and verify their original paths."));
  const context: AuditContext = { dataRoot, repository, git, records: authority.entries, leases: authority.leases, worktrees, target: baseTarget, targetOverride: Boolean(args.target_ref) };
  const registeredValues = [...groups(context.records, "worktree-creations"), ...groups(context.records, "worktree-registrations")]
    .filter(entry => boundToRepo(entry.value, repository.common_git_dir, git.worktrees))
    .map(entry => entry.value as Registration);
  const registrations = [...new Map(registeredValues.map(item => [item.worktree_path + "\0" + item.intent_id, item])).values()];
  const tasks = buildTaskInputs(context, registrations), operations = operationsForRepo(context);
  const selected = new Set([...tasks.values()].flatMap(entries => entries.flatMap(entry => strings([entry.value.targetBranch])))
    .concat(operations.flatMap(operation => strings([operation.target_branch]))).map(localRef));
  context.target ??= !args.target_ref && selected.size === 1 ? readTarget(git.refs, [...selected][0]) : null;
  if (!context.target && !args.target_ref) gaps.push(finding("target_unverified", selected.size > 1 ? "Signed records name different integration targets." : "The repository has no established local integration target.", "Provide the intended local target with target_ref or inspect each row's recorded target."));
  if (git.shallow) gaps.push(finding("shallow_history", "History is shallow, so ancestry and equivalence are inconclusive.", "Inspect the same clone when its Git history is complete."));
  const resources = collectClaims(context, tasks, operations, registrations);
  const intents = await intentRows(context, tasks, registrations, resources, operations);
  const merge_operations = operations.filter(operation => operation.merge_id).map(operation => ({
    merge_id: operation.merge_id as string, source_checkout: operation.source_worktree as string,
    target_checkout: operation.target_worktree as string, target_ref: localRef(operation.target_branch),
    state: operation.state as string, source_pin: (operation.source_binding as EvidenceRecord | undefined)?.head as string | undefined,
    target_pin: (operation.target_binding as EvidenceRecord | undefined)?.head as string | undefined, revision: operation.revision as number,
    retirement: recordedRetirement(operation as unknown as MergeRecord),
  }));
  const shared_blockers = resources.filter(resource => resource.dependents.length > 0);
  const targetRefs = new Set(merge_operations.filter(operation => operation.state !== "merged").map(operation => operation.target_ref));
  if (context.target) targetRefs.add(context.target.ref);
  const target_diagnostics: Awaited<ReturnType<typeof diagnoseMergeTarget>>[] = [];
  for (const ref of targetRefs) {
    const checkout = worktrees.find(item => item.ref === ref && item.inspection === "verified")?.checkout;
    if (!checkout) {
      gaps.push(finding("target_checkout_unavailable", "No readable worktree is bound to " + ref + ".", "Use the target's exact registered checkout for target blocker diagnosis."));
      continue;
    }
    const source_refs = [...new Set(operations.filter(operation => operation.target_branch && localRef(operation.target_branch) === ref &&
      operation.state !== "merged" && typeof operation.source_binding?.branch === "string")
      .map(operation => localRef(operation.source_binding.branch))
      .filter(source => source !== ref && git.refs.some(candidate => candidate.ref === source)))];
    try { target_diagnostics.push(await diagnoseMergeTarget(dataRoot, { target_worktree: checkout, target_ref: ref, session_id: args.session_id, source_refs }, access, context.records)); }
    catch { gaps.push(finding("target_diagnosis_unavailable", "The checked-out target could not be verified for " + ref + ".", "Rerun the read-only target diagnostic with the exact checkout and full ref.")); }
  }
  const gitUnmatched = worktrees.filter(item => !intents.some(row => row.checkout && samePath(row.checkout, item.checkout)));
  const branchUnmatched = git.refs.filter(ref => ref.ref.startsWith("refs/heads/") && !git.worktrees.some(tree => tree.ref === ref.ref));
  const assignedStashes = new Set(intents.flatMap(row => row.retained_stashes.map(stash => stash.oid)));
  const unmatched_git = {
    worktrees: await Promise.all(gitUnmatched.map(item => commitWork(repository.checkout, item, context.target, git.refs, git.shallow))),
    branches: await Promise.all(branchUnmatched.map(async ref => ({ ...ref,
      work: await commitWork(repository.checkout, { checkout: repository.checkout, head: ref.oid, ref: ref.ref,
        locked: false, prunable: false, detached: false, inspection: "verified", staged: [], unstaged: [], untracked: [], ignored: [], operations: [] }, context.target, git.refs, git.shallow) }))),
    stashes: git.stashes.filter(object => !assignedStashes.has(object)).map(object => ({ oid: object, owner: "unassigned" as const })),
    checkpoint_refs: git.refs.filter(ref => !ref.ref.startsWith("refs/heads/") && !ref.ref.startsWith("refs/remotes/") && !ref.ref.startsWith("refs/tags/") && ref.ref !== "refs/stash"),
    recorded_missing_checkouts: registrations.filter(record => !worktrees.some(tree => samePath(tree.checkout, record.worktree_path)))
      .map(record => ({ intent_id: record.intent_id, checkout: record.worktree_path })),
  };
  context.records = [];
  context.leases = [];
  authority = undefined;
  let changed_during_inspection = false;
  try {
    await access.afterSnapshot?.();
    const [afterGit, afterAuthority, afterWorktrees] = await Promise.all([
      readGitInventory(repository.checkout), readCaptainInventory(dataRoot, probeResource),
      Promise.all(git.worktrees.map(item => inspectWorktree(item, repository.common_git_dir))),
    ]);
    changed_during_inspection = digest(afterGit) !== digest(git) || authorityFingerprint(afterAuthority) !== authorityAtStart ||
      digest(afterWorktrees) !== digest(worktrees) || worktrees.some(item => item.inspection === "changed") ||
      target_diagnostics.some(item => item.changed_during_inspection);
  } catch { changed_during_inspection = true; }
  if (changed_during_inspection) {
    // Reused per-target evidence depends on this same signed snapshot.
    target_diagnostics.length = 0;
    const blocker = finding("snapshot_changed", "Git or signed Captain evidence changed while the audit was running.", "Repeat the read-only audit against a stable snapshot.");
    gaps.push(blocker);
    for (const row of intents) {
      row.blockers.push(blocker);
      row.verdict = "unknown";
      row.next_action = blocker.next_action;
    }
  }
  const counts = { safe_to_retire: 0, preserve_work_first: 0, recover_first: 0, keep_active: 0, unknown: 0 };
  for (const row of intents) counts[row.verdict]++;
  return {
    read_only: true as const, coverage: gaps.length ? "incomplete" as const : "verified" as const,
    coverage_gaps: gaps, repository, target: context.target, snapshot_at, summary: { total: intents.length, counts },
    safe_to_retire: intents.filter(row => row.verdict === "safe_to_retire"),
    at_risk: intents.filter(row => row.verdict === "preserve_work_first"),
    shared_blockers, intents, resources, unmatched_git, merge_operations, target_diagnostics, changed_during_inspection,
  };
}
