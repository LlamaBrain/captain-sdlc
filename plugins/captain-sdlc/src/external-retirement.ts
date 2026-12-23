import { createHash, randomUUID } from "node:crypto";
import { lstat, readdir, realpath } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { MergeWorkflowStore } from "./merge-workflow.js";
import { acquireAuthorizedLease, putAuthorizedOnceExact, readAuthorizedLeaseSnapshotReadOnly, readAuthorizedReadOnly,
  releaseAuthorizedLease, releaseAuthorizedLeaseAtGeneration } from "./authority.js";
import { userAuthorizationStatus, type ExternalRetirementSelection } from "./user-authorization.js";
import { captureWorktreeCleanupEvidence, cleanupRegisteredWorktrees, dirtyRetirementSourceReason, externalRetirementBucket, readExternalCleanupDisposition, readWorktreeCleanupCompletion, readWorktreeCleanupRecovery,
  type CleanupApproval, type WorktreeCleanupCompletion } from "./worktree-cleanup.js";
import { readWorktreeRegistration, storageRegistrationId, type WorktreeRegistration } from "./worktree-storage.js";
import { assertWorktreeBinding, git, primaryRepositoryRoot, withReadOnlyGit } from "./workspace.js";

export type ExternalRetirementRequest = ExternalRetirementSelection & ({ user_authorization: string; authorization_id?: never } |
  { authorization_id: string; user_authorization?: never });
type Binding = Awaited<ReturnType<typeof assertWorktreeBinding>>;
type Directory = { device: string; inode: string; created: string };
type Checkout = Binding & { checkout: Directory; administration: Directory };
type Authorization = { kind: "ordinary-operator"; statement: string } | { kind: "signed-user-receipt"; id: string };
type Obligation = { schema_version: 1; operation_id: string; operation: "external-registered-worktree-retirement";
  common_git_dir: string; repository: Directory; project_root: string; registration: WorktreeRegistration;
  source: Checkout | Binding; destination: Checkout; approval: CleanupApproval; authorization: Authorization; evidence_paths: string[];
  steps: ["archive-approved-evidence", "retire-registered-worktree"] };
type Completion = { schema_version: 1; operation_id: string; obligation_sha256: string; cleanup: WorktreeCleanupCompletion };
type Recovery = { operation_id: string; state: "complete" | "blocked"; reason?: string; next_action?: string; evidence_root?: string };
type Claim = { intentId: string; leaseToken: string; operation: "external-retirement"; obligationSha256: string; ownerHost: string; ownerPid: number };

const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const key = (value: string) => process.platform === "win32" ? path.resolve(value).toLowerCase() : path.resolve(value);
const fullOid = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const signedId = /^[a-f0-9]{64}$/;
const completionBucket = "external-retirement-completions";
const claimId = (record: Obligation) => `external-retirement-${record.operation_id}`;
const generation = (leaseId: string, revision: number, payload: Claim) => digest({ leaseId, revision, state: "held", payload });
const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === "ENOENT";
const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

async function optionalRecord<T>(dataRoot: string, namespace: string, id: string): Promise<T | undefined> {
  try { return await readAuthorizedReadOnly<T>(dataRoot, namespace, id); }
  catch (error) { if (missing(error)) return undefined; throw error; }
}

async function present(directory: string) {
  try { await lstat(directory); return true; }
  catch (error) { if (missing(error)) return false; throw error; }
}

async function identity(directory: string): Promise<Directory> {
  const info = await lstat(directory, { bigint: true });
  if (!info.isDirectory() || info.isSymbolicLink() || !info.ino || key(await realpath(directory)) !== key(directory)) {
    throw new Error(`External retirement requires a real directory identity: ${directory}`);
  }
  return { device: String(info.dev), inode: String(info.ino), created: String(info.birthtimeNs) };
}

async function captureCheckout(binding: Binding): Promise<Checkout> {
  return { ...binding, checkout: await identity(binding.topLevel), administration: await identity(binding.gitDir) };
}

async function assertAncestry(cwd: string, older: string, newer: string, failure: string) {
  try { await git(["--no-lazy-fetch", "merge-base", "--is-ancestor", older, newer], cwd); }
  catch (error) { if ((error as { code?: number }).code === 1) throw new Error(failure); throw error; }
}

async function assertDestination(record: Obligation, live?: Binding) {
  const pin = record.destination;
  const target = live ?? await assertWorktreeBinding(pin.topLevel, pin.branch, record.common_git_dir, undefined, false, pin.gitDir);
  if (key(target.topLevel) !== key(pin.topLevel) || target.branch !== pin.branch || key(target.commonGitDir) !== key(record.common_git_dir) ||
      key(target.gitDir) !== key(pin.gitDir) || digest(await identity(target.topLevel)) !== digest(pin.checkout) ||
      digest(await identity(target.gitDir)) !== digest(pin.administration)) throw new Error("External retirement destination identity changed.");
  await assertAncestry(target.topLevel, record.approval.target.head, target.head, "Retained destination no longer descends from the approved integration.");
  return target;
}

function contains(root: string, candidate: string) {
  const relative = path.relative(key(root), key(candidate));
  return !relative || (!path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(`..${path.sep}`));
}

async function assertOriginalApproval(dataRoot: string, selection: ExternalRetirementSelection, id: string) {
  if (!signedId.test(id)) throw new Error("Enrolled external retirement requires an exact signed human approval receipt ID.");
  const { receipts } = await userAuthorizationStatus(dataRoot, { projectRoot: selection.target_worktree,
    operation: "external-worktree-retirement", targetBranch: selection.target_branch, externalRetirement: selection });
  const approved = receipts.find(receipt => receipt.id === id && receipt.decision === "approve");
  if (!approved) throw new Error("No captured human approval binds this exact repository, source, destination, heads and evidence.");
  if (receipts.some(receipt => receipt.decision === "revoke" && (receipt.sessionId === approved.sessionId && receipt.turnId === approved.turnId
    ? receipt.instructionIndex > approved.instructionIndex : receipt.recordedAt >= approved.recordedAt))) {
    throw new Error("The exact external retirement approval was revoked.");
  }
}

async function publishCompletion(dataRoot: string, record: Obligation, cleanup: WorktreeCleanupCompletion) {
  await putAuthorizedOnceExact(dataRoot, completionBucket, record.operation_id, { schema_version: 1, operation_id: record.operation_id,
    obligation_sha256: digest(record), cleanup } satisfies Completion);
}

/** This explicit operator entry records an existing authorization and positive integration. It performs no cleanup. */
export async function recordExternalRetirement(dataRoot: string, request: ExternalRetirementRequest) {
  return withReadOnlyGit(async () => {
    const evidencePaths = [...(request.evidence_paths ?? [])].sort();
    if (!request.target_branch || !fullOid.test(request.source_head) ||
        !fullOid.test(request.integrated_head) || evidencePaths.length > 32) throw new Error("External retirement requires exact heads, destination, and explicit original authorization.");
    const target = await assertWorktreeBinding(path.resolve(request.target_worktree), request.target_branch);
    const projectRoot = await primaryRepositoryRoot(target.topLevel, target.commonGitDir);
    const sourcePath = path.resolve(request.source_worktree);
    const registration = await readWorktreeRegistration(dataRoot, target.commonGitDir, sourcePath);
    if (!registration || key(registration.project_root) !== key(projectRoot)) throw new Error("External retirement requires the existing exact signed worktree registration.");
    if (contains(sourcePath, target.topLevel) || contains(sourcePath, dataRoot) || key(sourcePath) === key(projectRoot) || registration.branch === target.branch) {
      throw new Error("External retirement requires a distinct registered source and retained destination outside the source.");
    }
    let authorization: Authorization;
    if (request.authorization_id !== undefined) {
      await assertOriginalApproval(dataRoot, request, request.authorization_id);
      authorization = { kind: "signed-user-receipt", id: request.authorization_id };
    } else {
      const statement = request.user_authorization.trim();
      if (!statement || statement.length > 4096) throw new Error("Ordinary external retirement requires explicit original local operator direction.");
      authorization = { kind: "ordinary-operator", statement };
    }
    await assertAncestry(target.topLevel, request.source_head, request.integrated_head, "The pinned destination does not contain the exact source integration.");
    await assertAncestry(target.topLevel, request.integrated_head, target.head, "The live destination does not descend from the approved integration.");
    const operationId = digest({ common: key(target.commonGitDir), registration: storageRegistrationId(target.commonGitDir, sourcePath),
      sourceHead: request.source_head, approval: request.authorization_id ?? null });
    const targetPin = { ...target, head: request.integrated_head };
    const existing = await optionalRecord<Obligation>(dataRoot, externalRetirementBucket(target.commonGitDir), operationId);
    if (existing && (digest(existing.authorization) !== digest(authorization) || digest(existing.evidence_paths) !== digest(evidencePaths) ||
      digest(existing.approval.target) !== digest(targetPin))) throw new Error("External retirement already has different signed authorization, destination or evidence.");
    if (existing && await checkCompletion(dataRoot, existing)) return { operation_id: operationId, state: "complete" as const };

    const sourcePresent = await present(sourcePath);
    const disposition = sourcePresent ? undefined : await readExternalCleanupDisposition(dataRoot, registration, request.source_head, targetPin, evidencePaths);
    if (!sourcePresent && !disposition) throw new Error("Missing source has no independently verified exact cleanup disposition.");
    const source: Binding = sourcePresent
      ? await assertWorktreeBinding(sourcePath, registration.branch, target.commonGitDir, request.source_head, false, registration.git_dir)
      : { branch: registration.branch, commonGitDir: target.commonGitDir, gitDir: registration.git_dir, topLevel: registration.worktree_path, head: request.source_head };
    const evidence = disposition?.evidence ?? await captureWorktreeCleanupEvidence(sourcePath, evidencePaths);
    const obligation: Obligation = { schema_version: 1, operation_id: operationId, operation: "external-registered-worktree-retirement",
      common_git_dir: target.commonGitDir, repository: await identity(target.commonGitDir), project_root: projectRoot, registration,
      source: sourcePresent ? await captureCheckout(source) : source, destination: await captureCheckout(targetPin), approval: { target: targetPin, evidence },
      authorization, evidence_paths: evidencePaths, steps: ["archive-approved-evidence", "retire-registered-worktree"] };
    const authenticated = disposition ? existing ?? obligation : obligation;
    await assertDestination(authenticated);
    if (sourcePresent && digest(await captureCheckout(await assertWorktreeBinding(sourcePath, registration.branch, target.commonGitDir,
      request.source_head, false, registration.git_dir))) !== digest(obligation.source) || digest(await identity(target.commonGitDir)) !== digest(authenticated.repository)) {
      throw new Error("External retirement checkout or repository identity changed during authorization.");
    }
    if (disposition && digest(disposition.evidence) !== digest(authenticated.approval.evidence)) throw new Error("Completed cleanup archive differs from the signed external obligation.");
    await putAuthorizedOnceExact(dataRoot, externalRetirementBucket(target.commonGitDir), operationId, authenticated);
    if (disposition) {
      await publishCompletion(dataRoot, authenticated, disposition.cleanup);
      return { operation_id: operationId, state: "complete" as const };
    }
    return { operation_id: operationId, state: "pending" as const };
  });
}

async function checkCompletion(dataRoot: string, record: Obligation) {
  const completed = await optionalRecord<Completion>(dataRoot, completionBucket, record.operation_id);
  if (!completed) return false;
  const cleanup = await readWorktreeCleanupCompletion(dataRoot, record.registration, record.source.head);
  const expected = { schema_version: 1, operation_id: record.operation_id, obligation_sha256: digest(record), cleanup };
  if (!cleanup || digest(completed) !== digest(expected)) throw new Error("External retirement completion conflicts with its original obligation or archive.");
  return true;
}

async function releaseStoppedClaim(dataRoot: string, record: Obligation) {
  const id = claimId(record);
  const previous = await readAuthorizedLeaseSnapshotReadOnly<Claim>(dataRoot, id);
  if (!previous || previous.state !== "held") return true;
  const { payload, revision } = previous;
  if (previous.legacy || revision === null || payload.intentId !== record.operation_id || payload.operation !== "external-retirement" ||
      payload.obligationSha256 !== digest(record) || payload.ownerHost !== os.hostname() || !Number.isSafeInteger(payload.ownerPid) || payload.ownerPid <= 0) return false;
  try { process.kill(payload.ownerPid, 0); return false; }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") return false; }
  await releaseAuthorizedLeaseAtGeneration(dataRoot, id, payload.intentId, payload.leaseToken, revision, generation(id, revision, payload));
  return true;
}

async function withClaim<T>(dataRoot: string, record: Obligation, work: (assertClaim: () => Promise<void>) => Promise<T>) {
  const id = claimId(record);
  if (!await releaseStoppedClaim(dataRoot, record)) throw new Error("The external retirement claim has an active or unverified owner.");
  const payload: Claim = { intentId: record.operation_id, leaseToken: randomUUID(), operation: "external-retirement",
    obligationSha256: digest(record), ownerHost: os.hostname(), ownerPid: process.pid };
  await acquireAuthorizedLease(dataRoot, id, payload);
  let revision: number | undefined;
  try {
    const snapshot = await readAuthorizedLeaseSnapshotReadOnly<Claim>(dataRoot, id);
    if (snapshot?.state !== "held" || snapshot.revision === null || digest(snapshot.payload) !== digest(payload)) {
      throw new Error("The exact external retirement claim was not established.");
    }
    revision = snapshot.revision;
    return await work(async () => {
      const current = await readAuthorizedLeaseSnapshotReadOnly<Claim>(dataRoot, id);
      if (current?.state !== "held" || current.revision !== revision || digest(current.payload) !== digest(payload)) {
        throw new Error("The external retirement claim changed.");
      }
    });
  } finally {
    if (revision === undefined) await releaseAuthorizedLease(dataRoot, id, payload.intentId, payload.leaseToken);
    else await releaseAuthorizedLeaseAtGeneration(dataRoot, id, payload.intentId, payload.leaseToken, revision, generation(id, revision, payload));
  }
}

async function replay(dataRoot: string, record: Obligation, assertClaim: () => Promise<void>) {
  const { registration, source, operation_id: operationId } = record;
  const managed = new MergeWorkflowStore(dataRoot);
  const assertAuthority = async () => {
    await assertClaim();
    const current = await readAuthorizedReadOnly<Obligation>(dataRoot, externalRetirementBucket(record.common_git_dir), operationId);
    if (digest(current) !== digest(record) || digest(await identity(record.common_git_dir)) !== digest(record.repository)) {
      throw new Error("The external authorization or canonical repository identity changed.");
    }
    const target = await assertDestination(record);
    if (record.authorization.kind === "signed-user-receipt") {
      await assertOriginalApproval(dataRoot, { source_worktree: source.topLevel, source_head: source.head, target_worktree: target.topLevel,
        target_branch: target.branch, integrated_head: record.approval.target.head, evidence_paths: record.evidence_paths }, record.authorization.id);
    }
    if (await present(source.topLevel)) {
      const live = await assertWorktreeBinding(source.topLevel, source.branch, record.common_git_dir, source.head, false, source.gitDir);
      if (digest(await captureCheckout(live)) !== digest(source)) throw new Error("External retirement source identity changed.");
      await managed.assertExternalSourceAvailable(live, record.approval.evidence);
    } else if ("checkout" in source) {
      const head = await git(["--no-lazy-fetch", "rev-parse", "--verify", `refs/heads/${source.branch}^{commit}`], target.topLevel)
        .catch(() => undefined);
      if (head !== source.head) throw new Error("The recorded source ref is absent or advanced before the retirement receipt.");
    }
  };
  await assertAuthority();
  if (!("checkout" in source)) {
    const disposition = await readExternalCleanupDisposition(dataRoot, registration, source.head, record.approval.target, record.evidence_paths);
    if (!disposition || digest(disposition.evidence) !== digest(record.approval.evidence)) throw new Error("Previously completed external disposition is no longer authenticated.");
    await assertClaim();
    await publishCompletion(dataRoot, record, disposition.cleanup);
    return undefined;
  }
  if (!await present(source.topLevel) && (await present(source.gitDir) ||
      !await readWorktreeCleanupRecovery(dataRoot, registration, source.head, await assertDestination(record)))) {
    throw new Error("Missing source has no exact authorized removal journal or verified external disposition.");
  }
  const result = await cleanupRegisteredWorktrees(dataRoot, record.destination.topLevel, [{
    registration, head: source.head, evidencePaths: record.evidence_paths, externalApproval: record.approval,
  }], assertAuthority, async (_candidate, target) => { await assertDestination(record, target); });
  if (result.retained_worktrees.length) throw new Error(result.retained_worktrees[0].reason);
  const cleanup = await readWorktreeCleanupCompletion(dataRoot, registration, source.head, record.approval);
  if (!cleanup || await present(source.topLevel) || await present(source.gitDir)) throw new Error("Exact external cleanup completion is unverified.");
  await assertClaim();
  await publishCompletion(dataRoot, record, cleanup);
  return result.evidence_root;
}

/** Start from an existing retained checkout. Importing an obligation is a separate operator action. */
export async function resumeExternalRetirements(dataRoot: string, invocation: string, commonGitDir: string, selectedTask?: string): Promise<Recovery[]> {
  return withReadOnlyGit(async () => {
    const namespace = externalRetirementBucket(commonGitDir);
    let names: string[];
    try { names = await readdir(path.join(dataRoot, namespace)); }
    catch (error) { if (missing(error)) return []; throw error; }
    const projectRoot = await primaryRepositoryRoot(invocation, commonGitDir);
    const results: Recovery[] = [];
    for (const name of names.sort()) {
      const id = name.slice(0, -5);
      if (!name.endsWith(".json") || !signedId.test(id)) continue;
      try {
        const record = await readAuthorizedReadOnly<Obligation>(dataRoot, namespace, id);
        if (record.schema_version !== 1 || record.operation_id !== id || record.operation !== "external-registered-worktree-retirement" ||
            key(record.common_git_dir) !== key(commonGitDir) || key(record.project_root) !== key(projectRoot)) {
          throw new Error("Signed external retirement belongs to another repository or operation.");
        }
        if (await checkCompletion(dataRoot, record)) {
          await releaseStoppedClaim(dataRoot, record);
          continue;
        }
        if (contains(record.source.topLevel, invocation) || contains(record.source.topLevel, process.cwd()) ||
            record.registration.intent_id === selectedTask) throw new Error("The pending source is the invoking or selected task checkout.");
        for (const delay of [0, 50, 150]) {
          if (delay) await wait(delay);
          if (await checkCompletion(dataRoot, record)) break;
          try {
            await withClaim(dataRoot, record, async assertClaim => {
              if (await checkCompletion(dataRoot, record)) return;
              const evidenceRoot = await replay(dataRoot, record, assertClaim);
              results.push({ operation_id: id, state: "complete", evidence_root: evidenceRoot });
            });
            break;
          } catch (error) {
            if (await checkCompletion(dataRoot, record)) break;
            if (delay === 150 || (!missing(error) && !/claim has an active|cleanup lease owner is active|already leased by another Captain operation/i.test((error as Error).message))) throw error;
          }
        }
      } catch (error) {
        const reason = (error as Error).message;
        results.push({ operation_id: id, state: "blocked", reason,
          next_action: reason === dirtyRetirementSourceReason
            ? "Preserve or reconcile the source changes, then retry retirement from the retained checkout."
            : "Resolve the recorded blocker before retrying from the retained checkout." });
      }
    }
    return results;
  });
}
