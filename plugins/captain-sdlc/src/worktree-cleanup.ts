import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, readdir, realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { acquireAuthorizedLease, putAuthorizedOnceExact, readAuthorized, readAuthorizedLease, readAuthorizedLeaseSnapshotReadOnly, readAuthorizedReadOnly, releaseAuthorizedLease, releaseAuthorizedLeaseAtGeneration } from "./authority.js";
import { LifecycleStore, type Run } from "./lifecycle.js";
import { assertWorktreeBinding, gateRunner, git, gitRaw, primaryRepositoryRoot, removeVerifiedWorktree } from "./workspace.js";
import { readWorktreeRegistration, storageRegistrationId, type WorktreeRegistration } from "./worktree-storage.js";
import { outputRoot } from "./output-retention.js";
import { WorktreeCompaction } from "./worktree-compaction.js";
import { ordinaryStorageMutationId } from "./storage-activity.js";

export type CleanupCandidate = { registration: WorktreeRegistration; head: string; evidencePaths?: string[]; outputRoots?: string[]; retentionReason?: string;
  externalApproval?: CleanupApproval };
export type WorktreeCleanupResult = { removed_worktrees: string[]; retained_worktrees: Array<{ worktree: string; reason: string }>; evidence_root?: string; removed_heads?: Record<string, string> };
export type EvidenceFile = { relative: string; sha256: string; bytes: number };
export type CleanupApproval = { target: Awaited<ReturnType<typeof assertWorktreeBinding>>; evidence: EvidenceFile[] };
type CleanupPlan = { schema_version: 1; cleanup_id: string; registration: WorktreeRegistration; head: string;
  target_worktree: string; target_branch: string; target_common_git_dir: string; target_head: string; evidence: EvidenceFile[] };
export type WorktreeCleanupCompletion = { schema_version: 1; cleanup_id: string; plan_sha256: string; worktree: string; head: string };
export const dirtyRetirementSourceReason = "Source worktree must be clean before retirement. Local changes were detected.";
type CleanupAttempt = { schema_version: 1; cleanup_id: string; registration: WorktreeRegistration; head: string };
const digest = (value: unknown) => createHash("sha256").update(typeof value === "string" || Buffer.isBuffer(value) ? value : JSON.stringify(value)).digest("hex");
const same = (a: string, b: string) => process.platform === "win32" ? path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase() : path.resolve(a) === path.resolve(b);
const within = (root: string, child: string) => { const relative = path.relative(path.resolve(root), path.resolve(child)); return relative === "" || (!relative.startsWith(".." + path.sep) && relative !== ".." && !path.isAbsolute(relative)); };
const missing = (error: any) => error?.code === "ENOENT";
const lines = (text: string) => text.split(/\r?\n/).filter(Boolean);
const cleanupId = (registration: WorktreeRegistration, head: string) => digest(`${storageRegistrationId(registration.common_git_dir, registration.worktree_path)}\0${head}`);
const branchLeaseId = (common: string, branch: string) => digest(`${path.resolve(common)}\0refs/heads/${branch}`.toLowerCase());
const evidenceDirectory = (dataRoot: string, id: string) => path.join(dataRoot, "worktree-evidence", id);
const budget = 16 * 1024 * 1024;
const generated = new Set(["library", "temp", "logs", "build", "builds", "dist", "artifacts", "node_modules", "bin", "obj", "coverage", ".captain-proof"]);

async function exists(file: string) { try { await lstat(file); return true; } catch (error) { if (missing(error)) return false; throw error; } }
async function safeAncestors(file: string) {
  for (let cursor = path.resolve(file); ; cursor = path.dirname(cursor)) {
    try { if ((await lstat(cursor)).isSymbolicLink()) throw new Error("cleanup path crosses a reparse point"); } catch (error) { if (!missing(error)) throw error; }
    if (cursor === path.dirname(cursor)) break;
  }
}
function relativeFile(value: string) {
  const normalized = value.replaceAll("\\", "/");
  if (!normalized || path.isAbsolute(value) || /^[A-Za-z]:/.test(value) || normalized.split("/").some(part => !part || part === "." || part === ".." || part.toLowerCase() === ".git") || value.includes("\0")) throw new Error("retained evidence requires a safe relative path");
  return normalized;
}
async function readOptional<T>(root: string, bucket: string, id: string): Promise<T | undefined> {
  try { return await readAuthorized<T>(root, bucket, id); } catch (error) { if (missing(error)) return undefined; throw error; }
}

/** A removal receipt is useful only while its retained report bytes still authenticate. */
export async function readWorktreeCleanupCompletion(dataRoot: string, registration: WorktreeRegistration, head: string,
  externalApproval?: CleanupApproval): Promise<WorktreeCleanupCompletion | undefined> {
  const id = cleanupId(registration, head), completion = await readOptional<WorktreeCleanupCompletion>(dataRoot, "worktree-cleanup-completions", id);
  if (!completion) return undefined;
  const plan = await readAuthorized<CleanupPlan>(dataRoot, "worktree-cleanup-plans", id);
  if (completion.schema_version !== 1 || completion.cleanup_id !== id || completion.worktree !== registration.worktree_path || completion.head !== head ||
      completion.plan_sha256 !== digest(plan) || plan.cleanup_id !== id || digest(plan.registration) !== digest(registration) || plan.head !== head) throw new Error("signed worktree cleanup receipt binding is invalid");
  if (externalApproval) await assertApprovedPlan(plan, externalApproval);
  await validateArchive(dataRoot, plan);
  return completion;
}

async function assertApprovedPlan(plan: CleanupPlan, approval: CleanupApproval) {
  const { target, evidence } = approval;
  if (!same(plan.target_worktree, target.topLevel) || !same(plan.target_common_git_dir, target.commonGitDir) ||
      plan.target_branch !== target.branch || digest(plan.evidence) !== digest(evidence) || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(plan.target_head)) {
    throw new Error("Cleanup journal differs from the approved external destination or evidence.");
  }
  await git(["--no-lazy-fetch", "merge-base", "--is-ancestor", target.head, plan.target_head], target.topLevel);
}

export function externalRetirementBucket(commonGitDir: string) {
  const scope = process.platform === "win32" ? path.resolve(commonGitDir).toLowerCase() : path.resolve(commonGitDir);
  return `external-retirements-${digest(JSON.stringify(scope))}`;
}

async function assertExternalEvidencePreserved(dataRoot: string, plan: CleanupPlan, target: CleanupApproval["target"]) {
  const bucket = externalRetirementBucket(plan.registration.common_git_dir);
  const names = await readdir(path.join(dataRoot, bucket)).catch(error => {
    if (missing(error)) return [];
    throw error;
  });
  for (const name of names) {
    const id = /^([a-f0-9]{64})\.json$/.exec(name)?.[1];
    if (!id) continue;
    const record = await readAuthorizedReadOnly<{ schema_version: number; operation_id: string; operation: string;
      registration: WorktreeRegistration; source: { head: string }; approval: CleanupApproval }>(dataRoot, bucket, id);
    if (digest(record.registration) !== digest(plan.registration) || record.source.head !== plan.head) continue;
    try {
      if (record.schema_version !== 1 || record.operation_id !== id || record.operation !== "external-registered-worktree-retirement" ||
          !same(record.approval.target.gitDir, target.gitDir)) throw new Error("External retirement destination binding differs.");
      await assertApprovedPlan(plan, record.approval);
    } catch (error) {
      throw new Error(`Signed external retirement ${id} requires its exact destination and evidence before this checkout can be removed.`, { cause: error });
    }
  }
}

export async function readExternalCleanupDisposition(dataRoot: string, registration: WorktreeRegistration, head: string,
  target: CleanupApproval["target"], evidencePaths: string[]) {
  const cleanup = await readWorktreeCleanupCompletion(dataRoot, registration, head);
  if (!cleanup) return;
  const plan = await readAuthorized<CleanupPlan>(dataRoot, "worktree-cleanup-plans", cleanup.cleanup_id);
  if (digest(plan) !== cleanup.plan_sha256) throw new Error("Verified cleanup archive plan changed during external reconciliation.");
  await assertApprovedPlan(plan, { target, evidence: plan.evidence });
  for (const requested of evidencePaths) {
    const name = relativeFile(requested.replace(/\/$/, ""));
    if (!plan.evidence.some(file => file.relative === name || file.relative.startsWith(name + "/"))) {
      throw new Error(`Existing cleanup archive does not contain the approved evidence: ${name}`);
    }
  }
  if (await exists(registration.worktree_path) || await exists(registration.git_dir) ||
      (await registeredTrees(target.topLevel)).some(tree => same(tree.path, registration.worktree_path))) {
    throw new Error("The exact externally completed checkout or its administration directory still exists.");
  }
  return { cleanup, evidence: plan.evidence };
}
async function validateArchive(dataRoot: string, plan: CleanupPlan) {
  for (const item of plan.evidence) {
    const file = path.join(evidenceDirectory(dataRoot, plan.cleanup_id), relativeFile(item.relative));
    await safeAncestors(file);
    const content = await readFile(file);
    if (content.length !== item.bytes || digest(content) !== item.sha256) throw new Error("retained worktree proof archive changed");
  }
}

/** Authenticate an unfinished cleanup without acquiring its leases or writing a receipt. */
export async function readWorktreeCleanupRecovery(dataRoot: string, registration: WorktreeRegistration, head: string,
  target: Awaited<ReturnType<typeof assertWorktreeBinding>>): Promise<{ id: string; sourceMissing: boolean } | undefined> {
  const id = cleanupId(registration, head);
  const attempt = await readOptional<CleanupAttempt>(dataRoot, "worktree-cleanup-attempts", id);
  if (!attempt) return;
  if (digest(attempt) !== digest({ schema_version: 1, cleanup_id: id, registration, head })) {
    throw new Error("Worktree cleanup attempt differs from the exact retirement binding.");
  }
  const sourceMissing = !await exists(registration.worktree_path);
  if (sourceMissing) {
    const plan = await readOptional<CleanupPlan>(dataRoot, "worktree-cleanup-plans", id);
    if (!plan || plan.schema_version !== 1 || plan.cleanup_id !== id || plan.head !== head ||
        digest(plan.registration) !== digest(registration) || !same(plan.target_worktree, target.topLevel) ||
        plan.target_branch !== target.branch || !same(plan.target_common_git_dir, target.commonGitDir) ||
        (await registeredTrees(target.topLevel)).some(tree => same(tree.path, registration.worktree_path))) {
      throw new Error("Missing worktree has no authenticated retirement plan for this destination.");
    }
    await git(["merge-base", "--is-ancestor", plan.target_head, target.head], target.topLevel);
    await validateArchive(dataRoot, plan);
  }
  return { id, sourceMissing };
}

export async function retainedWorktreeHead(dataRoot: string, registration: WorktreeRegistration): Promise<string | undefined> {
  let names: string[];
  try { names = await readdir(path.join(dataRoot, "worktree-cleanup-completions")); } catch (error) { if (missing(error)) return undefined; throw error; }
  for (const name of names.filter(item => /^[0-9a-f]{64}\.json$/.test(item))) {
    const receipt = await readAuthorized<WorktreeCleanupCompletion>(dataRoot, "worktree-cleanup-completions", name.slice(0, -5));
    if (!same(receipt.worktree, registration.worktree_path)) continue;
    if (await readWorktreeCleanupCompletion(dataRoot, registration, receipt.head)) return receipt.head;
  }
  return undefined;
}

async function collectEvidence(root: string, requested: string[]) {
  const files = new Map<string, Buffer>(); let bytes = 0, directories = 0;
  async function collect(relative: string) {
    const full = path.join(root, relative); await safeAncestors(full);
    const info = await lstat(full);
    if (info.isDirectory()) {
      if (++directories > 4096) throw new Error("required compact proof exceeds the directory retention budget");
      for (const name of (await readdir(full)).sort()) {
        if (name.toLowerCase() === ".git") throw new Error("retained evidence contains a nested repository");
        await collect(relativeFile(relative + "/" + name));
      }
    } else if (info.isFile()) {
      if (files.has(relative)) return;
      if (files.size >= 2048) throw new Error("required compact proof exceeds the 2048-file retention budget");
      if (bytes + info.size > budget) throw new Error("required compact proof exceeds the 16 MiB retention budget; preserve it explicitly before cleanup");
      const content = await readFile(full); bytes += content.length;
      if (bytes > budget) throw new Error("required proof changed beyond the retention budget");
      files.set(relative, content);
    } else throw new Error("retained evidence is not a regular file or directory");
  }
  for (const raw of requested) { const relative = relativeFile(raw.replace(/\/$/, "")); await collect(relative); }
  // Local task handoffs are small operational records, rather than disposable builds.
  for (const relative of [".captain-sdlc/tasks", ".captain-sdlc/handoffs", ".captain-sdlc/closeouts", ".captain-sdlc/notebook"]) if (await exists(path.join(root, relative))) await collect(relative);
  return [...files].sort(([a], [b]) => a.localeCompare(b));
}

function evidenceManifest(files: Array<[string, Buffer]>): EvidenceFile[] {
  return files.map(([relative, content]) => ({ relative, sha256: digest(content), bytes: content.length }));
}

export async function captureWorktreeCleanupEvidence(root: string, requested: string[]): Promise<EvidenceFile[]> {
  return evidenceManifest(await collectEvidence(root, requested));
}

async function archiveEvidence(dataRoot: string, id: string, root: string, requested: string[], approved?: EvidenceFile[],
  assertEvidence?: (manifest: EvidenceFile[]) => Promise<void>) {
  const files = await collectEvidence(root, requested);
  const manifest = evidenceManifest(files);
  if (approved && digest(manifest) !== digest(approved)) throw new Error("Source evidence changed after external retirement was authorized.");
  await assertEvidence?.(manifest);
  for (const [relative, content] of files) {
    const full = path.join(evidenceDirectory(dataRoot, id), relative); await safeAncestors(full); await mkdir(path.dirname(full), { recursive: true });
    if (await exists(full)) { if (!(await readFile(full)).equals(content)) throw new Error("retained proof conflicts with an existing cleanup attempt"); }
    else await writeFile(full, content, { flag: "wx", mode: 0o600 });
  }
  return manifest;
}

async function registeredTrees(root: string) {
  return (await git(["worktree", "list", "--porcelain"], root)).split(/\r?\n\r?\n/).map(block => ({
    path: /^worktree (.+)$/m.exec(block)?.[1], locked: /^locked(?: |$)/m.test(block),
  })).filter((item): item is { path: string; locked: boolean } => Boolean(item.path));
}
async function walkSafety(root: string, dir = root) {
  for (const item of await readdir(dir, { withFileTypes: true })) {
    if (item.name.toLowerCase() === ".git") { if (!same(root, dir)) throw new Error("worktree contains a nested Git repository"); continue; }
    const full = path.join(dir, item.name), info = await lstat(full);
    if (info.isSymbolicLink()) {
      const destination = await realpath(full);
      if (!within(root, destination)) throw new Error("worktree contains an external reparse point");
    } else if (info.isDirectory()) await walkSafety(root, full);
  }
}
async function sameContent(left: string, right: string): Promise<boolean> {
  try {
    const a = await lstat(left), b = await lstat(right);
    if (a.isSymbolicLink() || b.isSymbolicLink()) return false;
    if (a.isFile() && b.isFile()) return a.size === b.size && digest(await readFile(left)) === digest(await readFile(right));
    if (!a.isDirectory() || !b.isDirectory()) return false;
    const aa = (await readdir(left)).sort(), bb = (await readdir(right)).sort();
    if (digest(aa) !== digest(bb)) return false;
    for (const name of aa) if (!await sameContent(path.join(left, name), path.join(right, name))) return false;
    return true;
  } catch (error) { if (missing(error)) return false; throw error; }
}
async function configuredOutputRoots(dataRoot: string, registration: WorktreeRegistration, selected: string[], owners: Run[]) {
  const roots = [...selected, ...owners.flatMap(owner => Object.values(owner.policy.outputRetention?.roots ?? {}).flat())];
  const slot = await readOptional<{ schema_version: number; worktree_path: string; roots: Record<string, string[]> }>(dataRoot, "ordinary-output-slots", storageRegistrationId(registration.common_git_dir, registration.worktree_path));
  if (slot) {
    if (slot.schema_version !== 1 || !same(slot.worktree_path, registration.worktree_path) || !slot.roots ||
        Object.values(slot.roots).some(values => !Array.isArray(values))) throw new Error("signed ordinary output slot binding is invalid");
    roots.push(...Object.values(slot.roots).flat());
  }
  const verified = [...new Set(roots.map(outputRoot))];
  if (verified.length > 256) throw new Error("configured cleanup output roots exceed the bounded policy");
  return verified;
}
async function assertIgnoredDataSafe(registration: WorktreeRegistration, evidence: string[], outputRoots: string[]) {
  const ignored = (await gitRaw(["ls-files", "--others", "--ignored", "--exclude-standard", "--directory", "-z"], registration.worktree_path)).split("\0").filter(Boolean);
  const comparison = (value: string) => process.platform === "win32" ? value.toLowerCase() : value;
  const classified = [...evidence, ...outputRoots].map(comparison);
  async function check(relative: string): Promise<void> {
    const parts = relative.toLowerCase().split("/"), comparable = comparison(relative);
    if (parts.some(part => generated.has(part)) || classified.some(item => comparable === item || comparable.startsWith(item + "/")) ||
        /^\.captain-sdlc\/(tasks|handoffs|closeouts|notebook)(\/|$)/i.test(relative)) return;
    const full = path.join(registration.worktree_path, relative);
    if (classified.some(item => item.startsWith(comparable + "/")) && (await lstat(full)).isDirectory()) {
      for (const name of await readdir(full)) await check(relative + "/" + name);
      return;
    }
    if (await sameContent(full, path.join(registration.project_root, relative))) return;
    throw new Error(`unclassified ignored content requires preservation before cleanup: ${relative}`);
  }
  for (const raw of ignored) await check(raw.replaceAll("\\", "/").replace(/\/$/, ""));
}
async function completedOwners(dataRoot: string, root: string, intentId: string, commonGitDir: string): Promise<Run[]> {
  const lifecycle = new LifecycleStore(dataRoot, gateRunner);
  if ((await lifecycle.doctor(commonGitDir)).activeRuns.some(owner => same(owner.worktreePath, root))) throw new Error("worktree has an unfinished Captain task");
  let names: string[];
  try { names = await readdir(path.join(dataRoot, "run-revisions")); } catch (error) { if (missing(error)) names = []; else throw error; }
  const result: Run[] = [];
  for (const name of names.filter(value => value.endsWith("-0.json"))) {
    const initial = await readAuthorized<Run>(dataRoot, "run-revisions", name.slice(0, -5));
    if (!same(initial.worktreePath, root)) continue;
    const run = await lifecycle.status(name.slice(0, -7));
    if (!same(run.worktreePath, root)) continue;
    if (run.phase !== "complete" || run.status !== "green" || run.preparedCommit || run.commitOperation || run.mutationOperation) throw new Error("worktree has unfinished Captain authority");
    if (run.sessionLeaseId) {
      const session = await readAuthorizedLeaseSnapshotReadOnly<any>(dataRoot, run.sessionLeaseId);
      if (!run.sessionLeaseToken || session?.state === "held" && session.payload.intentId === run.intentId && session.payload.leaseToken === run.sessionLeaseToken)
        throw new Error("completed worktree still has held Captain session authority");
    }
    result.push(run);
  }
  const begin = await readOptional<{ intentId: string; runId: string }>(dataRoot, "begin-operations", intentId);
  if (begin && !result.some(owner => owner.intentId === begin.intentId && owner.runId === begin.runId)) throw new Error("worktree has an unfinished Captain Begin operation");
  const attempt = await readAuthorizedLeaseSnapshotReadOnly<any>(dataRoot, `begin-attempt-${digest(intentId)}`);
  if (attempt?.state === "held") throw new Error("worktree creation attempt is still active");
  return result;
}

/** Only exact, newly registered checkouts are eligible. Retention is explicit; integration remains successful. */
type CheckIntegratedCandidate = (candidate: CleanupCandidate, target: Awaited<ReturnType<typeof assertWorktreeBinding>>) => Promise<void>;
function assertAncestry(candidate: CleanupCandidate, target: Awaited<ReturnType<typeof assertWorktreeBinding>>) {
  return git(["merge-base", "--is-ancestor", candidate.head, target.head], target.topLevel);
}

export async function cleanupRegisteredWorktrees(dataRoot: string, targetWorktree: string, candidates: CleanupCandidate[],
  assertAuthority: () => Promise<void> = async () => {}, checkIntegration: CheckIntegratedCandidate = async (candidate, target) => {
    await assertAncestry(candidate, target);
  }): Promise<WorktreeCleanupResult> {
  const result: WorktreeCleanupResult = { removed_worktrees: [], retained_worktrees: [] };
  const target = await assertWorktreeBinding(targetWorktree);
  const compaction = new WorktreeCompaction(dataRoot);
  for (const candidate of candidates) {
    const { registration, head, externalApproval } = candidate, root = registration.worktree_path, id = cleanupId(registration, head);
    const held: Array<{ id: string; token: string }> = [];
    try {
      if (candidate.retentionReason) throw new Error(candidate.retentionReason);
      if (!/^[0-9a-f]{40,64}$/i.test(head)) throw new Error("cleanup requires an exact integrated commit");
      const verified = await readWorktreeRegistration(dataRoot, registration.common_git_dir, root);
      if (!verified || digest(verified) !== digest(registration)) throw new Error("worktree has no matching future creation registration");
      if (!same(target.commonGitDir, registration.common_git_dir) || same(root, registration.project_root) || within(root, targetWorktree) || within(root, dataRoot) ||
          !same(path.dirname(root), path.join(registration.project_root, ".captain-sdlc", "worktrees"))) throw new Error("cleanup path is outside its exact canonical task checkout");
      if (!same(await primaryRepositoryRoot(targetWorktree, registration.common_git_dir), registration.project_root)) throw new Error("cleanup primary repository binding diverged");
      await safeAncestors(root); await safeAncestors(dataRoot);
      await checkIntegration(candidate, target);
      const owners = await completedOwners(dataRoot, root, registration.intent_id, registration.common_git_dir);
      const originalAttempt = await readOptional<CleanupAttempt>(dataRoot, "worktree-cleanup-attempts", id);
      const attempt = { schema_version: 1, cleanup_id: id, registration, head };
      const mutationIds = owners.length ? owners.map(owner => digest(`worktree-mutation\0${owner.runId}`)) : [ordinaryStorageMutationId(registration)];
      const leaseIds = [branchLeaseId(registration.common_git_dir, registration.branch), ...mutationIds].sort();
      // A rejected recovery must never manufacture the historical journal it lacked.
      for (const leaseId of leaseIds) {
        const existing = await readAuthorizedLeaseSnapshotReadOnly<any>(dataRoot, leaseId);
        if (existing?.state === "held" && (!originalAttempt || digest(originalAttempt) !== digest(attempt))) throw new Error("worktree branch or mutation authority is leased without a matching original cleanup attempt journal");
      }
      await assertAuthority();
      await putAuthorizedOnceExact(dataRoot, "worktree-cleanup-attempts", id, attempt);
      for (const leaseId of leaseIds) {
        const stale = await readAuthorizedLeaseSnapshotReadOnly<any>(dataRoot, leaseId);
        if (stale?.state === "held") {
          const payload = stale.payload;
          if (!originalAttempt || digest(originalAttempt) !== digest(attempt) || stale.legacy || stale.revision === null || payload.intentId !== id || payload.operation !== "worktree-cleanup" ||
              payload.ownerHost !== os.hostname() || !Number.isSafeInteger(payload.ownerPid) || payload.ownerPid <= 0) throw new Error("worktree branch or mutation authority is still leased");
          let stopped = false;
          try { process.kill(payload.ownerPid, 0); } catch (error: any) { if (error.code === "ESRCH") stopped = true; }
          if (!stopped) throw new Error("cleanup lease owner is active or cannot be verified stopped");
          await releaseAuthorizedLeaseAtGeneration(dataRoot, leaseId, id, payload.leaseToken, stale.revision, digest({ leaseId, revision: stale.revision, state: "held", payload }));
        }
        await assertAuthority();
        const token = randomUUID(); await acquireAuthorizedLease(dataRoot, leaseId, { intentId: id, leaseToken: token, operation: "worktree-cleanup", ownerPid: process.pid, ownerHost: os.hostname() }); held.push({ id: leaseId, token });
      }
      const assertFences = async () => {
        for (const lease of held) { const actual = await readAuthorizedLease<any>(dataRoot, lease.id); if (actual.intentId !== id || actual.leaseToken !== lease.token) throw new Error("cleanup authority changed"); }
        await assertAuthority();
      };
      // Git removes the linked administration directory, including any compaction custody it still holds.
      if ((await compaction.pendingOwners(registration.common_git_dir)).some(owner => same(owner.worktreePath, root))) {
        throw new Error("Pending retained-storage compaction must be resolved before retiring this worktree. Retry its lifecycle recovery.");
      }
      const prior = await readWorktreeCleanupCompletion(dataRoot, registration, head, externalApproval);
      if (prior) {
        if (await exists(root) || (await registeredTrees(targetWorktree)).some(tree => same(tree.path, root))) throw new Error("a checkout reappeared after cleanup; preserve its replacement identity");
        result.removed_worktrees.push(root); (result.removed_heads ??= {})[root] = head; result.evidence_root = path.join(dataRoot, "worktree-evidence"); continue;
      }
      const plan = await readOptional<CleanupPlan>(dataRoot, "worktree-cleanup-plans", id);
      if (plan && externalApproval) await assertApprovedPlan(plan, externalApproval);
      if (!await exists(root)) {
        if (!plan || digest(plan.registration) !== digest(registration) || plan.head !== head || !same(plan.target_worktree, targetWorktree) ||
            (await registeredTrees(targetWorktree)).some(tree => same(tree.path, root))) throw new Error("missing worktree has no completed exact removal journal");
        await validateArchive(dataRoot, plan);
        const completion = { schema_version: 1 as const, cleanup_id: id, plan_sha256: digest(plan), worktree: root, head };
        await assertFences();
        await putAuthorizedOnceExact(dataRoot, "worktree-cleanup-completions", id, completion);
        await readWorktreeCleanupCompletion(dataRoot, registration, head, externalApproval);
        result.removed_worktrees.push(root); (result.removed_heads ??= {})[root] = head; result.evidence_root = path.join(dataRoot, "worktree-evidence"); continue;
      }
      const validate = async () => {
        await assertFences();
        await completedOwners(dataRoot, root, registration.intent_id, registration.common_git_dir);
        await assertWorktreeBinding(root, registration.branch, registration.common_git_dir, head, false, registration.git_dir);
        if (await git(["status", "--porcelain"], root)) throw new Error(dirtyRetirementSourceReason);
        for (const marker of ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "REBASE_HEAD", "BISECT_LOG", "BISECT_START", "rebase-merge", "rebase-apply", "sequencer", "index.lock"]) {
          if (await exists(path.join(registration.git_dir, marker))) throw new Error(`worktree has an unfinished Git operation or lock: ${marker}`);
        }
        const entries = await registeredTrees(targetWorktree), selected = entries.find(tree => same(tree.path, root));
        if (!selected || selected.locked) throw new Error("worktree is missing or locked");
        if (entries.some(tree => !same(tree.path, root) && within(root, tree.path))) throw new Error("worktree contains another registered worktree");
        const actualTarget = await assertWorktreeBinding(targetWorktree, target.branch, target.commonGitDir, target.head, false, target.gitDir);
        await checkIntegration(candidate, actualTarget);
      };
      await validate(); await walkSafety(root);
      const evidencePaths = (candidate.evidencePaths ?? []).map(item => relativeFile(item.replace(/\/$/, "")));
      const outputRoots = await configuredOutputRoots(dataRoot, registration, candidate.outputRoots ?? [], owners);
      await assertIgnoredDataSafe(registration, evidencePaths, outputRoots);
      let removal = plan;
      if (removal) {
        if (digest(removal.registration) !== digest(registration) || removal.head !== head || !same(removal.target_worktree, targetWorktree)) throw new Error("cleanup retry cannot adopt a replacement worktree");
        await validateArchive(dataRoot, removal);
      } else {
        await assertFences();
        const planFor = (evidence: EvidenceFile[]): CleanupPlan => ({ schema_version: 1, cleanup_id: id, registration, head,
          target_worktree: path.resolve(targetWorktree), target_branch: target.branch, target_common_git_dir: target.commonGitDir, target_head: target.head, evidence });
        const evidence = await archiveEvidence(dataRoot, id, root, evidencePaths, externalApproval?.evidence,
          manifest => assertExternalEvidencePreserved(dataRoot, planFor(manifest), target));
        await assertFences();
        removal = await putAuthorizedOnceExact(dataRoot, "worktree-cleanup-plans", id, planFor(evidence));
      }
      // Normal Git removal protects tracked/untracked dirt and registered locks. Never force deletion.
      const pinnedRemoval = removal;
      await removeVerifiedWorktree(registration, head, async () => {
        await validate(); await walkSafety(root);
        await assertIgnoredDataSafe(registration, evidencePaths, outputRoots);
        if (digest(evidenceManifest(await collectEvidence(root, evidencePaths))) !== digest(pinnedRemoval.evidence)) {
          throw new Error("Source proof scope or contents changed after the cleanup journal.");
        }
        await safeAncestors(root);
        await assertFences();
        await assertExternalEvidencePreserved(dataRoot, pinnedRemoval, target);
      });
      if (await exists(root) || (await registeredTrees(targetWorktree)).some(tree => same(tree.path, root))) throw new Error("Git did not complete the exact worktree removal");
      await assertFences();
      await putAuthorizedOnceExact(dataRoot, "worktree-cleanup-completions", id, { schema_version: 1, cleanup_id: id, plan_sha256: digest(removal), worktree: root, head });
      await readWorktreeCleanupCompletion(dataRoot, registration, head, externalApproval);
      result.removed_worktrees.push(root); (result.removed_heads ??= {})[root] = head; result.evidence_root = path.join(dataRoot, "worktree-evidence");
    } catch (error) { result.retained_worktrees.push({ worktree: root, reason: (error as Error).message }); }
    finally { for (const lease of held.reverse()) await releaseAuthorizedLease(dataRoot, lease.id, id, lease.token); }
  }
  return result;
}
