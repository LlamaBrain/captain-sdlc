import { createHash } from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { putAuthorizedOnceExact, readAuthorizedReadOnly } from "./authority.js";
import { DraftPublicationService, type DraftCheckpoint, type DraftPublicationEffect, type DraftPublicationHost,
  type DraftPublicationRequest, type DraftPublicationText } from "./draft-publication.js";
import { createGitHubHostTransport } from "./github-host-transport.js";
import { checkpointStatus, hasUntestableReview, isPendingPlanReview, type LifecycleStore, type Run } from "./lifecycle.js";
import { assertSafeGitAttributesAtCommit, assertWorktreeBinding, git, gitForGitHub, sourceState } from "./workspace.js";

type Repository = DraftPublicationRequest["scope"]["repository"];
type Mode = DraftPublicationRequest["mode"];
type WatchedDraft = { schemaVersion: 1; intentId: string; commonGitDir: string; repository: Repository;
  targetRef: string; publicText: DraftPublicationText; approval: string; existingPullNumber?: number };
export type DraftSelection = { intentId: string; sessionId: string; repository: Repository; targetRef: string;
  sourceHead: string; targetHead: string; expectedRemoteHead: string | null; publicText: DraftPublicationText;
  existingPullNumber?: number; checkpoint?: DraftCheckpoint };

type DraftTransport = { host: Omit<DraftPublicationHost, "pushRef">; publishRef: typeof publishExactRef };
const approvalsBucket = "draft-publication-selections";
const policyPath = ".captain-sdlc/publication-policy.json";
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const isMissing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === "ENOENT";
const branchPattern = /^refs\/heads\/[A-Za-z0-9_-][A-Za-z0-9._/-]*$/;
const repoPattern = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/;
const oidPattern = /^[a-f0-9]{40}$/;

function require(condition: unknown, reason: string): asserts condition {
  if (!condition) throw new Error(reason);
}

async function origin(run: Run, repository: Repository) {
  require(Number.isSafeInteger(repository.id) && repository.id > 0 && repoPattern.test(repository.fullName), "Specify the exact GitHub repository identity");
  const url = await git(["config", "--local", "--get-all", "remote.origin.url"], run.projectRoot);
  const match = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([^\s]+)$/i.exec(url.replace(/\.git$/i, ""));
  require(match && match[1].toLowerCase() === repository.fullName.toLowerCase(), "Draft repository does not match the task's exact GitHub origin");
  return `https://github.com/${repository.fullName}.git`;
}

async function readPublicationPolicy(run: Run, repository: Repository, targetRef: string): Promise<{ mode: Mode; authority?: string }> {
  const pathAtBase = await git(["ls-tree", run.baseHead, "--", policyPath], run.projectRoot);
  if (!pathAtBase) return { mode: "manual" };
  const objectAtBase = /^100644 blob ([a-f0-9]{40})\t\.captain-sdlc\/publication-policy\.json$/.exec(pathAtBase);
  require(objectAtBase, "The captured publication policy is not an ordinary committed file");
  const policy = JSON.parse(await git(["cat-file", "blob", objectAtBase[1]], run.projectRoot)) as {
    schema_version?: number; mode?: Mode; repository?: Repository; target_ref?: string;
  };
  require(policy.schema_version === 1 && (policy.mode === "manual" || policy.mode === "local-only" || policy.mode === "solo"), "Unsupported draft publication policy");
  if (policy.mode !== "solo") return { mode: policy.mode };
  require(policy.repository?.id === repository.id && policy.repository.fullName === repository.fullName && policy.target_ref === targetRef,
    "Solo draft publication policy does not authorize this exact repository and base ref");
  const current = await git(["ls-tree", targetRef, "--", policyPath], run.projectRoot);
  require(pathAtBase === current, "The live local target no longer carries the captured draft policy");
  return { mode: "solo", authority: `policy:${objectAtBase[1]}` };
}

export function proofProgress(run: Run): DraftCheckpoint | undefined {
  const local = checkpointStatus(run);
  const head = run.committedState?.head;
  const review = run.evidence.filter(entry => entry.kind === "plan_review").at(-1);
  if (head && local.full_proof && local.head === head && local.tree === run.committedState?.tree) {
    if (isPendingPlanReview(run)) {
      const unable = hasUntestableReview(run);
      return { progress: unable ? "unable-to-test" : "pending-review", verifiedHead: head };
    }
    if (run.phase === "implement" && review?.proofHead === head && review.decision === "needs_changes")
      return { progress: "changes-requested", verifiedHead: head };
    if (run.phase === "complete" && run.status === "green") return { progress: "verified", verifiedHead: head };
  }
  if (run.status === "red") return { progress: "verification-failed", verifiedHead: null };
  return undefined;
}

function verifyCheckpoint(run: Run, checkpoint: DraftCheckpoint | undefined) {
  if (!checkpoint) return;
  if (["pending-review", "unable-to-test", "changes-requested", "verified", "verification-failed"].includes(checkpoint.progress)) {
    const expected = proofProgress(run);
    require(expected?.progress === checkpoint.progress && expected.verifiedHead === checkpoint.verifiedHead,
      "Checkpoint progress and verified head must match the signed proof and review");
    return;
  }
  const lastProven = run.status === "green" ? run.committedState?.head : undefined;
  require(checkpoint.verifiedHead === null || checkpoint.verifiedHead === lastProven, "The checkpoint's verified head does not match signed proof");
  require(checkpoint.progress !== "paused" || run.status === "paused", "Pause the original run before reporting its paused checkpoint");
}

async function prepare(store: LifecycleStore, selection: DraftSelection) {
  const run = await store.draftPublicationRun(selection.intentId, selection.sessionId);
  require(branchPattern.test(selection.targetRef) && !selection.targetRef.includes(".."), "Specify a full exact target branch ref");
  for (const head of [selection.sourceHead, selection.targetHead, selection.expectedRemoteHead].filter(head => head !== null)) {
    require(oidPattern.test(head), "Specify exact full Git commit IDs for draft publication");
  }
  require(run.branch !== selection.targetRef.slice("refs/heads/".length), "Draft publication requires a dedicated source branch");
  verifyCheckpoint(run, selection.checkpoint);
  const url = await origin(run, selection.repository);
  const policy = await readPublicationPolicy(run, selection.repository, selection.targetRef);
  const request: DraftPublicationRequest = { scope: { intentId: run.intentId, commonGitDir: run.commonGitDir,
    repository: selection.repository, sourceRef: `refs/heads/${run.branch}`, targetRef: selection.targetRef },
    sourceHead: selection.sourceHead, targetHead: selection.targetHead, expectedRemoteHead: selection.expectedRemoteHead,
    mode: policy.mode, publicText: selection.publicText, ...(selection.existingPullNumber ? { existingPullNumber: selection.existingPullNumber } : {}) };
  const approval = digest({ schemaVersion: 1, request, checkpoint: selection.checkpoint ?? null });
  return { run, url, request, approval, policy };
}

export async function previewDraftPublication(store: LifecycleStore, selection: DraftSelection) {
  const { request, approval } = await prepare(store, selection);
  return { read_only: true, publication: request, checkpoint: selection.checkpoint ?? null,
    approval_digest: approval, authorization_instruction: `Approve draft publication ${approval}` };
}

async function verifiedAuthorization(store: LifecycleStore, run: Run, approval: string, targetRef: string) {
  const { receipts } = await store.userAuthorizations({ projectRoot: run.projectRoot, intentId: run.intentId, operation: "publish-draft" });
  const latest = receipts.filter(item => item.source === "UserPromptSubmit" && item.draftPublicationDigest === approval &&
    (!item.targetBranch || item.targetBranch === targetRef)).at(-1);
  return latest?.decision === "approve" ? latest.id : null;
}

async function hasAncestor(ancestor: string, descendant: string, checkout: string) {
  try { await git(["merge-base", "--is-ancestor", ancestor, descendant], checkout); return true; }
  catch (error) { if ((error as { code?: unknown }).code === 1) return false; throw error; }
}

async function substantiveCommit(run: Run, targetHead: string, sourceHead: string) {
  if (sourceHead === run.baseHead || sourceHead === targetHead) return false;
  if (run.committedState?.head !== sourceHead && run.accountedCommit?.head !== sourceHead) return false;
  const [sourceTree, targetTree] = await Promise.all([git(["rev-parse", `${sourceHead}^{tree}`], run.worktreePath),
    git(["rev-parse", `${targetHead}^{tree}`], run.worktreePath)]);
  return sourceTree !== targetTree;
}

export async function verifiedSourcePublication(run: Run, head: string) {
  const committed = run.committedState;
  const checkpoint = checkpointStatus(run);
  if (!committed || committed.head !== head || run.status === "paused" || run.accountedCommit ||
      checkpoint.head !== head || checkpoint.tree !== committed.tree || checkpoint.operation_pending) return false;
  if (checkpoint.verification !== "passed" && !checkpoint.full_proof) return false;
  if (checkpoint.verification === "failed") {
    const subsequent = run.evidence.slice(run.evidence.lastIndexOf(checkpoint.verification_receipt!) + 1);
    if (!subsequent.some(item => item.kind === "proof_passed" && item.head === head && item.tree === committed.tree)) return false;
  }
  const verifiedManifest = checkpoint.verification === "passed" ? checkpoint.verification_receipt?.sourceManifest : undefined;
  if (committed.status && (typeof verifiedManifest !== "string" || !/^[a-f0-9]{64}$/.test(verifiedManifest))) return false;
  await assertWorktreeBinding(run.worktreePath, run.branch, run.commonGitDir, head, false, run.gitDir);
  const manifest = verifiedManifest ?? committed.manifest;
  if (manifest) {
    const observed = await sourceState(run.worktreePath, run.policy);
    if (observed.head !== head || observed.tree !== committed.tree || observed.status || observed.manifest !== manifest) return false;
  } else if (await git(["rev-parse", `${head}^{tree}`], run.worktreePath) !== committed.tree) return false;
  return await git(["--no-optional-locks", "status", "--porcelain", "--untracked-files=all"], run.worktreePath) === "";
}

async function publishExactRef(run: Run, url: string, ref: string, head: string, expected: string | null) {
  require(!await assertSafeGitAttributesAtCommit(run.worktreePath, head), "Use the existing approved publication route for the Git LFS source.");
  const parent = await realpath(tmpdir());
  const isolated = await mkdtemp(path.join(parent, "captain-draft-transport-"));
  try {
    await git(["init", "--bare", "--template="], isolated);
    await git(["config", "--local", "http.followRedirects", "false"], isolated);
    await git(["fetch", "--no-tags", "--no-write-fetch-head", "--no-recurse-submodules", run.worktreePath, head], isolated);
    require(await git(["rev-parse", "--verify", `${head}^{commit}`], isolated) === head, "The isolated publication transport lacks the approved commit.");
    await gitForGitHub(["push", "--porcelain", `--force-with-lease=${ref}:${expected ?? ""}`, url, `${head}:${ref}`], isolated);
  } finally {
    if (path.dirname(isolated) === parent && path.basename(isolated).startsWith("captain-draft-transport-")) await rm(isolated, { recursive: true });
  }
}

async function prepareTaskPublication(transport: DraftTransport, dataRoot: string, store: LifecycleStore,
  selection: DraftSelection, automatic?: WatchedDraft) {
  const { run, url, request, approval, policy } = await prepare(store, selection);
  const manual = !automatic && policy.mode !== "local-only" ? await verifiedAuthorization(store, run, approval, request.scope.targetRef) : null;
  if (automatic && (policy.mode !== "solo" || automatic.intentId !== run.intentId || automatic.commonGitDir !== run.commonGitDir ||
    automatic.targetRef !== request.scope.targetRef || digest(automatic.publicText) !== digest(request.publicText))) {
    throw new Error("Automatic draft operation no longer matches the retained public selection and solo policy");
  }
  if (manual && !selection.checkpoint && policy.mode === "solo") {
    const watched: WatchedDraft = { schemaVersion: 1, intentId: run.intentId, commonGitDir: run.commonGitDir,
      repository: selection.repository, targetRef: selection.targetRef, publicText: selection.publicText,
      approval, ...(selection.existingPullNumber ? { existingPullNumber: selection.existingPullNumber } : {}) };
    try { await putAuthorizedOnceExact(dataRoot, approvalsBucket, run.intentId, watched); }
    catch (error) {
      const existing = await readAuthorizedReadOnly<WatchedDraft>(dataRoot, approvalsBucket, run.intentId);
      if (digest({ ...existing, approval: watched.approval }) !== digest(watched)) throw error;
    }
  }
  const readRun = () => store.draftPublicationRun(run.intentId, selection.sessionId);
  const service = new DraftPublicationService(dataRoot, {
    host: { ...transport.host,
      async createDraft(input) {
        const current = await readRun();
        await origin(current, input.repository);
        require(input.sourceHead === request.sourceHead && await verifiedSourcePublication(current, input.sourceHead),
          "The exact signed source verification changed before draft creation");
        return transport.host.createDraft(input);
      },
      async pushRef({ repository, ref, head, expectedHead }) {
        const current = await readRun();
        await origin(current, repository);
        require(ref === request.scope.sourceRef && head === request.sourceHead && expectedHead === request.expectedRemoteHead,
          "The authorized draft source changed before push");
        require(await verifiedSourcePublication(current, head), "The exact signed source verification changed before push");
        require(expectedHead === null || await hasAncestor(expectedHead, head, current.worktreePath), "Refusing to replace unpublished remote work");
        await transport.publishRef(current, url, ref, head, expectedHead);
      },
    },
    async inspectLocal(candidate) {
      const current = await readRun();
      const pinned = await assertWorktreeBinding(current.worktreePath, current.branch, current.commonGitDir, undefined, false, current.gitDir);
      const targetHead = await git(["rev-parse", "--verify", `${candidate.scope.targetRef}^{commit}`], current.projectRoot);
      return { owned: true, sourceHead: pinned.head, targetHead,
        hasChanges: await substantiveCommit(current, targetHead, pinned.head),
        containsExpectedRemoteHead: candidate.expectedRemoteHead === null || await hasAncestor(candidate.expectedRemoteHead, pinned.head, current.worktreePath) };
    },
    async verifySourcePublication(candidate) { return verifiedSourcePublication(await readRun(), candidate.sourceHead); },
    async authorize(_candidate, effect: DraftPublicationEffect) {
      const current = await readRun();
      verifyCheckpoint(current, selection.checkpoint);
      if (effect !== "comment" && current.status === "paused") return null;
      if (automatic && effect !== "bind") {
        const original = await verifiedAuthorization(store, current, automatic.approval, automatic.targetRef);
        const currentPolicy = await readPublicationPolicy(current, request.scope.repository, request.scope.targetRef);
        return original && currentPolicy.authority ? `${currentPolicy.authority}:${original}` : null;
      }
      return manual ? verifiedAuthorization(store, current, approval, request.scope.targetRef) : null;
    },
  });
  return { service, request };
}

async function refreshBoundDraft(transport: DraftTransport, dataRoot: string, store: LifecycleStore, run: Run,
  checkpoint?: DraftCheckpoint) {
  try {
    let saved: WatchedDraft;
    try { saved = await readAuthorizedReadOnly<WatchedDraft>(dataRoot, approvalsBucket, run.intentId); }
    catch (error) { if (isMissing(error)) return; throw error; }
    require(saved.schemaVersion === 1 && saved.intentId === run.intentId && saved.commonGitDir === run.commonGitDir,
      "Signed public draft selection no longer matches the task");
    const policy = await readPublicationPolicy(run, saved.repository, saved.targetRef);
    if (policy.mode !== "solo") return { state: "local-only", reason: "Current publication policy does not enable automatic updates." };
    verifyCheckpoint(run, checkpoint);
    const sourceRef = `refs/heads/${run.branch}`;
    const current = await assertWorktreeBinding(run.worktreePath, run.branch, run.commonGitDir, undefined, false, run.gitDir);
    const targetHead = await git(["rev-parse", "--verify", `${saved.targetRef}^{commit}`], run.projectRoot);
    const known = await new DraftPublicationService(dataRoot, {
      host: { ...transport.host, pushRef: async () => { throw new Error("read-only publication status"); } },
      inspectLocal: async () => { throw new Error("read-only publication status"); }, authorize: async () => null,
    }).status({ intentId: run.intentId, commonGitDir: run.commonGitDir, repository: saved.repository, sourceRef, targetRef: saved.targetRef });
    const selection: DraftSelection = { intentId: run.intentId, sessionId: run.sessionId,
      repository: saved.repository, targetRef: saved.targetRef, sourceHead: current.head, targetHead,
      expectedRemoteHead: known?.publishedHead ?? null, publicText: saved.publicText,
      ...(saved.existingPullNumber ? { existingPullNumber: saved.existingPullNumber } : {}) };
    const { service, request } = await prepareTaskPublication(transport, dataRoot, store, selection, saved);
    if (!checkpoint) return await service.publish(request);
    const recovered = await service.reconcile(request);
    if (recovered && (recovered.state === "offline" || recovered.state === "uncertain" || recovered.state === "blocked")) return recovered;
    let publishedHead = recovered?.pullNumber ? recovered.publishedHead : known?.publishedHead;
    const canAdvance = checkpoint.progress === "verified" || checkpoint.progress === "pending-review";
    if (canAdvance && checkpoint.verifiedHead === current.head && publishedHead !== current.head) {
      const advanced = await service.publish(request);
      if (!advanced.pullNumber || advanced.publishedHead !== current.head ||
          (advanced.state !== "draft" && advanced.state !== "ready")) return advanced;
      publishedHead = advanced.publishedHead;
    }
    if (!publishedHead) {
      return recovered ?? { state: "unpushed", reason: "The task has no signed hosted draft binding yet." };
    }
    const event = await prepareTaskPublication(transport, dataRoot, store, { ...selection,
      expectedRemoteHead: publishedHead, checkpoint }, saved);
    return await event.service.checkpoint(event.request, checkpoint);
  } catch {
    return { state: "blocked", reason: "The saved draft selection, local pins, or configured publication authority could not be confirmed." };
  }
}

export function createDraftPublicationBindings(transport: DraftTransport) {
  return {
    async publishTaskDraft(dataRoot: string, store: LifecycleStore, selection: DraftSelection) {
      const { service, request } = await prepareTaskPublication(transport, dataRoot, store, selection);
      return selection.checkpoint ? service.checkpoint(request, selection.checkpoint) : service.publish(request);
    },
    refreshTaskDraft(dataRoot: string, store: LifecycleStore, run: Run, checkpoint?: DraftCheckpoint) {
      return refreshBoundDraft(transport, dataRoot, store, run, checkpoint);
    },
  };
}

export const { publishTaskDraft, refreshTaskDraft } = createDraftPublicationBindings({
  host: createGitHubHostTransport().draft, publishRef: publishExactRef,
});

export async function refreshProofDraft(dataRoot: string, store: LifecycleStore, run: Run, refresh = refreshTaskDraft) {
  const progress = proofProgress(run);
  if (progress) return refresh(dataRoot, store, run, progress);
}
