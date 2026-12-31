import { prepareDraftChild, type ChildSelection } from "./draft-commit.js";
import { driveReadyDraft } from "./draft-prepared.js";
import { evaluateReadiness, type ReadyObservation } from "./draft-readiness.js";
import type { ReadyEvidenceProvider } from "./draft-ready-policy.js";
import type { MergeStatus } from "./merge-workflow.js";
import { observeReadyGitHub } from "./draft-ready-github.js";
import { beforeDraftWrite, afterDraftWrite, planDraftCommit, type DraftReadDeps } from "./draft-actions.js";
import type { DraftPublicationDependencies, SignedDraftPublication } from "./draft-publication.js";
import { createHash } from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { putAuthorizedOnceExact, readAuthorizedReadOnly } from "./authority.js";
import { readRepositoryDraftAttempts, readRepositoryDraftPublications, DraftPublicationService, type DraftCheckpoint, type DraftPublicationEffect, type DraftPublicationHost,
  type DraftPublicationRequest, type DraftPublicationText } from "./draft-publication.js";
import { createGitHubHostTransport } from "./github-host-transport.js";
import { checkpointStatus, type LifecycleStore, type Run } from "./lifecycle.js";
import { assertSafeGitAttributesAtCommit, assertWorktreeBinding, git, gitRaw, gitForGitHub, sourceState } from "./workspace.js";

type Repository = DraftPublicationRequest["scope"]["repository"];
type Mode = DraftPublicationRequest["mode"];
type WatchedDraft = { schemaVersion: 1; intentId: string; commonGitDir: string; repository: Repository;
  targetRef: string; publicText: DraftPublicationText; approval: string; existingPullNumber?: number };
export type DraftSelection = { intentId: string; sessionId: string; repository: Repository; targetRef: string;
  sourceHead: string; targetHead: string; expectedRemoteHead: string | null; publicText: DraftPublicationText;
  existingPullNumber?: number; checkpoint?: DraftCheckpoint };

type DraftTransport = { signer?: DraftSigner; ready?: ReadyServices; actions?: DraftPublicationDependencies["actions"]; host: Omit<DraftPublicationHost, "pushRef">; publishRef: typeof publishExactRef };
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
  if (!pathAtBase) {
    const current = await git(["ls-tree", targetRef, "--", policyPath], run.projectRoot);
    require(!current, "The target acquired a publication policy. Reconcile its rules before publishing.");
    // This selects the default route only. Each effect still needs the authenticated selection.
    return { mode: "solo", authority: "default:verified-draft-v1" };
  }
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

function verifyCheckpoint(run: Run, checkpoint: DraftCheckpoint | undefined) {
  if (!checkpoint) return;
  const lastProven = run.status === "green" ? run.committedState?.head : undefined;
  require(checkpoint.verifiedHead === null || checkpoint.verifiedHead === lastProven, "The checkpoint's verified head does not match signed proof");
  require(checkpoint.progress !== "paused" || run.status === "paused", "Pause the original run before reporting its paused checkpoint");
  require(checkpoint.progress !== "verified" || Boolean(lastProven), "A verified checkpoint requires the signed proof result");
  require(checkpoint.progress !== "verification-failed" || run.status === "red", "A failed checkpoint requires a signed failed verification");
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

async function publishExactRef(run: Run, url: string, ref: string, head: string, expected: string | null, repository: Repository,
  authorize?: () => Promise<boolean>) {
  require(!await assertSafeGitAttributesAtCommit(run.worktreePath, head), "Use the existing approved publication route for the Git LFS source.");
  const parent = await realpath(tmpdir());
  const isolated = await mkdtemp(path.join(parent, "captain-draft-transport-"));
  try {
    await git(["init", "--bare", "--template="], isolated);
    await git(["config", "--local", "http.followRedirects", "false"], isolated);
    await git(["fetch", "--no-tags", "--no-write-fetch-head", "--no-recurse-submodules", run.worktreePath, head], isolated);
    require(await git(["rev-parse", "--verify", `${head}^{commit}`], isolated) === head, "The isolated publication transport lacks the approved commit.");
    require(await github.draft.readRef(repository, ref) === expected, "The draft source changed before publication.");
    if (authorize) require(await authorize(), "Publication authority changed before push");
    await gitForGitHub(["push", "--porcelain", "--no-follow-tags", url, `${head}:${ref}`], isolated);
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
  const authorization = async (effect: DraftPublicationEffect) => {
    const current = await readRun();
    verifyCheckpoint(current, selection.checkpoint);
    const active = await readPublicationPolicy(current, request.scope.repository, request.scope.targetRef);
    if (active.mode !== policy.mode || active.authority !== policy.authority) return null;
    await origin(current, request.scope.repository);
    if (effect !== "comment" && current.status === "paused") return null;
    if (automatic && effect !== "bind") {
      const original = await verifiedAuthorization(store, current, automatic.approval, automatic.targetRef);
      return original && active.authority ? `${active.authority}:${original}` : null;
    }
    return manual ? verifiedAuthorization(store, current, approval, request.scope.targetRef) : null;
  };
  const deps = workflowReader(run, request.scope.repository);
  const service = new DraftPublicationService(dataRoot, {
    actions: transport.actions ?? {
      before: input => beforeDraftWrite(input, deps),
      after: (input, baseline) => afterDraftWrite(input, deps, baseline),
    },
    host: { ...transport.host,
      async createDraft(input) {
        const current = await readRun();
        await origin(current, input.repository);
        require(input.sourceHead === request.sourceHead && await verifiedSourcePublication(current, input.sourceHead),
          "The exact signed source verification changed before draft creation");
        require(await authorization("create"), "Draft creation authority was withdrawn");
        return transport.host.createDraft(input);
      },
      async appendComment(input) {
        require(await authorization("comment"), "Draft comment authority was withdrawn");
        return transport.host.appendComment(input);
      },
      async pushRef({ repository, ref, head, expectedHead }) {
        const current = await readRun();
        await origin(current, repository);
        require(ref === request.scope.sourceRef && head === request.sourceHead && expectedHead === request.expectedRemoteHead,
          "The authorized draft source changed before push");
        require(await verifiedSourcePublication(current, head), "The exact signed source verification changed before push");
        require(expectedHead === null || await hasAncestor(expectedHead, head, current.worktreePath), "Refusing to replace unpublished remote work");
        await transport.publishRef(current, url, ref, head, expectedHead, repository,
          async () => !!await authorization("push") && await verifiedSourcePublication(await readRun(), head));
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
    authorize: (_candidate, effect) => authorization(effect),
  });
  async function publish() {
    const result = await service.publish(request);
    if (result.state !== "blocked" || !result.reason?.startsWith("Draft head needs [skip ci]") ||
        (selection.expectedRemoteHead !== selection.sourceHead && result.publishedHead !== selection.sourceHead)) return result;
    const candidate = await prepareBoundChild(transport, dataRoot, store, selection, "suppress", automatic);
    return { ...result, reason: result.reason + ". " + candidate.reason,
      ...(candidate.state === "candidate" ? { child: candidate.child } : {}) };
  }
  return { service, request, publish };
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
    const { service, request, publish } = await prepareTaskPublication(transport, dataRoot, store, selection, saved);
    if (!checkpoint) return await publish();
    const recovered = await service.reconcile(request);
    if (recovered && (recovered.state === "offline" || recovered.state === "uncertain" || recovered.state === "blocked")) return recovered;
    let publishedHead = recovered?.pullNumber ? recovered.publishedHead : known?.publishedHead;
    if (!publishedHead) {
      if (checkpoint.progress === "verified" && checkpoint.verifiedHead === current.head) return await publish();
      return recovered ?? { state: "unpushed", reason: "The task has no signed hosted draft binding yet." };
    }
    if (checkpoint.progress === "verified" && checkpoint.verifiedHead === current.head && current.head !== publishedHead) {
      const advanced = await publish();
      if (advanced.state !== "draft" || advanced.publishedHead !== current.head) return advanced;
      publishedHead = advanced.publishedHead;
    }
    const event = await prepareTaskPublication(transport, dataRoot, store, { ...selection,
      expectedRemoteHead: publishedHead, checkpoint }, saved);
    return await event.service.checkpoint(event.request, checkpoint);
  } catch {
    return { state: "blocked", reason: "The saved draft selection, local pins, or configured publication authority could not be confirmed." };
  }
}

/** Configured by a trusted host. The owner cannot inject a key, signer or approval through tool arguments. */
export interface DraftSigner {
  authorize(input: Readonly<ChildSelection>): Promise<string | null>;
  sign(input: Readonly<ChildSelection>, message: string): Promise<string>;
  verifySignature(input: Readonly<ChildSelection>, head: string): Promise<boolean>;
}

async function prepareBoundChild(transport: DraftTransport, dataRoot: string, store: LifecycleStore,
  selection: DraftSelection, purpose: ChildSelection["purpose"], watch?: WatchedDraft) {
  const blocked = (reason: string) => ({ state: "blocked" as const, reason });
  const signer = transport.signer;
  if (!signer) return blocked("A separately authorized configured signer is required for a same-tree candidate.");
  try {
    const { run, request, approval } = await prepare(store, selection);
    const tree = run.committedState?.tree;
    if (!tree || request.mode !== "solo" || selection.checkpoint) return blocked("Missing clean signed parent or eligible draft policy.");
    const pins: ChildSelection = { task: run.intentId, owner: run.sessionId, repository: request.scope.repository,
      ref: request.scope.sourceRef, parent: selection.sourceHead, tree, base: selection.targetHead, purpose };
    const child = await prepareDraftChild(dataRoot, pins, {
      async inspect() {
        const active = await prepare(store, selection);
        const { run: current } = active;
        const authority = await verifiedAuthorization(store, current, watch?.approval ?? approval, selection.targetRef);
        require(authority && active.approval === approval && current.runId === run.runId &&
          current.revision === run.revision && current.status !== "paused" &&
          await verifiedSourcePublication(current, pins.parent), "Missing verified publication owner");
        const [remote, base, local] = await Promise.all([
          transport.host.readRef(pins.repository, pins.ref), transport.host.readRef(pins.repository, selection.targetRef),
          git(["rev-parse", "HEAD"], run.worktreePath),
        ]);
        require(remote === pins.parent && base === pins.base && local === remote, "The remote child pins changed");
        const marked = (await git(["show", "-s", "--format=%B", local], run.worktreePath)).includes("[skip ci]");
        require(marked === (purpose === "integration"), "A child is not applicable to this parent");
        const permit = await signer!.authorize(structuredClone(pins));
        return { ...pins, local, remote, authorization: permit && digest([authority, permit]), eligible: !!permit };
      },
      sign: message => signer.sign(structuredClone(pins), message),
      async verify(head) {
        const raw = await git(["show", "-s", "--format=%P%n%T%n%B", head], run.worktreePath);
        const [parents, childTree, ...message] = raw.split("\n");
        return { head, parents: parents.split(" "), tree: childTree,
          signed: await signer!.verifySignature(structuredClone(pins), head), message: message.join("\n") };
      },
    });
    return { state: "candidate" as const, child,
      reason: "Use the approved adoption route and repeat exact local checks and independent review before publication." };
  } catch {
    return blocked("Reconcile the exact signed parent, owner, child purpose, independent approval and configured signature.");
  }
}

type ReadyServices = {
  provider?: ReadyEvidenceProvider;
  dispatch?(observation: ReadyObservation, authorize: () => Promise<boolean>): Promise<void>;
};

async function advancePrepared(services: ReadyServices | undefined, dataRoot: string, store: LifecycleStore,
  prep: MergeStatus, draft: SignedDraftPublication) {
  const { scope, pullNumber, publishedHead } = draft;
  const blocked = (reason: string) => ({ state: "blocked" as const, merge: false as const, reason });
  const finalHead = prep.ready_inputs?.source.head;
  const base = prep.target_binding.head;
  if (!finalHead || prep.state !== "ready" || prep.source_binding.head !== finalHead ||
      (prep.hosted_repository && (prep.hosted_repository.id !== scope.repository.id ||
        prep.hosted_repository.fullName !== scope.repository.fullName)) ||
      "refs/heads/" + prep.source_binding.branch !== scope.sourceRef ||
      "refs/heads/" + prep.target_branch !== scope.targetRef || base !== draft.targetHead)
    return blocked("Refresh signed Prep for this exact draft, source and target.");
  if (!services?.provider) return blocked("Missing authenticated grant and independent review provider.");
  try {
    const owner = () => store.draftPublicationRun(scope.intentId, prep.session_id);
    const run = await owner();
    const { intentId, runId, sessionId, revision } = run;
    const selector = { key: { repository: scope.repository, pullNumber }, run: { intentId, runId, sessionId, revision },
      mergeId: prep.merge_id, mergeRevision: prep.revision, sourceRef: scope.sourceRef,
      targetRef: scope.targetRef, publishedHead, base, finalHead };
    const deps = workflowReader(run, scope.repository);
    return await driveReadyDraft(dataRoot, selector, {
      provider: services.provider,
      async inspectLocal() {
        const current = await owner();
        if (current.runId !== runId || current.revision !== revision || current.status !== "green" ||
            current.worktreePath !== prep.source_worktree || current.commonGitDir !== prep.source_binding.commonGitDir ||
            (await readPublicationPolicy(current, scope.repository, scope.targetRef)).mode !== "solo" ||
            !await verifiedSourcePublication(current, finalHead)) return false;
        await origin(current, scope.repository);
        await assertWorktreeBinding(prep.target_worktree, prep.target_branch, current.commonGitDir, base, true, prep.target_binding.gitDir);
        const links = await readRepositoryDraftPublications(dataRoot, current.commonGitDir);
        const pending = await readRepositoryDraftAttempts(dataRoot, current.commonGitDir);
        return links.some(item => digest(item) === digest(draft)) &&
          !pending.some(item => item.scope.intentId === intentId && item.state === "pending");
      },
      async observeGitHub(trusted) {
        const decision = evaluateReadiness(trusted);
        if (decision.route === "dispatch" && !services.dispatch)
          throw Error("Readiness unverified: missing authorized dispatch adapter");
        if (trusted.binding.finalHead !== trusted.binding.sourceHead) {
          const raw = await git(["show", "-s", "--format=%P%n%T%n%B", finalHead], run.worktreePath);
          const [parent, tree, ...message] = raw.split("\n");
          require(parent === publishedHead && tree === trusted.binding.tree &&
            !/\[(?:skip ci|ci skip|no ci|skip actions|actions skip)\]/i.test(message.join("\n")),
            "Unverified integration child");
          await git(["verify-commit", finalHead], run.worktreePath);
        }
        return observeReadyGitHub(trusted, deps);
      },
      async apply(binding, effect, observed, authorize) {
        if (effect === "dispatch") {
          require(services.dispatch, "Missing trusted dispatch adapter");
          return services.dispatch(observed, authorize);
        }
        if (effect === "push") {
          require(observed.child?.signed && !observed.child.marked && observed.head === publishedHead &&
            observed.child.parent === publishedHead && observed.child.head === finalHead && observed.child.tree === binding.tree &&
            binding.finalHead === finalHead && !observed.draft, "Invalid signed integration child");
          const url = await origin(run, scope.repository);
          return publishExactRef(run, url, scope.sourceRef, finalHead, publishedHead, scope.repository, authorize);
        }
        require(observed.mergeHead, "Unknown PR test merge");
        await github.changeDraft({ repository: scope.repository, pullNumber, sourceRef: scope.sourceRef,
          sourceHead: observed.head, targetRef: scope.targetRef, targetHead: base, mergeHead: observed.mergeHead }, effect, authorize);
      },
    });
  } catch {
    return blocked("Reconcile the current owner, signed draft, validated source and merge evidence.");
  }
}

export function createDraftPublicationBindings(transport: DraftTransport) {
  return {
    prepareTaskChild(dataRoot: string, store: LifecycleStore, selection: DraftSelection, purpose: ChildSelection["purpose"]) {
      return prepareBoundChild(transport, dataRoot, store, selection, purpose);
    },
    advancePreparedDraft(dataRoot: string, store: LifecycleStore, prep: MergeStatus, draft: SignedDraftPublication,
      provider?: ReadyEvidenceProvider) {
      return advancePrepared(provider ? { ...transport.ready, provider } : transport.ready, dataRoot, store, prep, draft);
    },
    async publishTaskDraft(dataRoot: string, store: LifecycleStore, selection: DraftSelection) {
      const { service, request, publish } = await prepareTaskPublication(transport, dataRoot, store, selection);
      return selection.checkpoint ? service.checkpoint(request, selection.checkpoint) : publish();
    },
    refreshTaskDraft(dataRoot: string, store: LifecycleStore, run: Run, checkpoint?: DraftCheckpoint) {
      return refreshBoundDraft(transport, dataRoot, store, run, checkpoint);
    },
  };
}

const github = createGitHubHostTransport();
function workflowReader(run: Run, repository: Repository): DraftReadDeps {
  return { git: args => gitRaw(args, run.worktreePath), gh: github.draftReader(repository) };
}

/** Compute a staged message only for the signed watched selection. Any missing
 * coverage keeps the commit local. No authorization is inferred from a remote. */
export async function planTaskDraftCommit(dataRoot: string, store: LifecycleStore, owner: Run, tree: string,
  reader = workflowReader): Promise<"local-only" | "suppress" | "no-match"> {
  try {
    const saved = await readAuthorizedReadOnly<WatchedDraft>(dataRoot, approvalsBucket, owner.intentId);
    const run = await store.draftPublicationRun(owner.intentId, owner.sessionId);
    if (saved.schemaVersion !== 1 || saved.intentId !== run.intentId || saved.commonGitDir !== run.commonGitDir ||
        run.runId !== owner.runId || run.status === "paused" || run.branch !== owner.branch ||
        !await verifiedAuthorization(store, run, saved.approval, saved.targetRef)) return "local-only";
    await origin(run, saved.repository);
    if ((await readPublicationPolicy(run, saved.repository, saved.targetRef)).mode !== "solo") return "local-only";
    const sourceRef = "refs/heads/" + run.branch;
    const targetHead = await git(["rev-parse", "--verify", saved.targetRef + "^{commit}"], run.projectRoot);
    const records = await readRepositoryDraftPublications(dataRoot, run.commonGitDir);
    const previous = records.find(item => item.scope.intentId === run.intentId &&
      item.scope.repository.id === saved.repository.id && item.scope.sourceRef === sourceRef && item.scope.targetRef === saved.targetRef);
    return await planDraftCommit({ repository: saved.repository, sourceRef, targetRef: saved.targetRef, sourceHead: tree,
      targetHead, expectedRemoteHead: previous?.publishedHead ?? null, effect: "push",
      pullNumber: previous?.pullNumber ?? saved.existingPullNumber }, reader(run, saved.repository));
  } catch {
    // A local commit must remain possible offline. The independent publication
    // fence requires coverage and a marked actual head wherever applicable.
    return "local-only";
  }
}

export const { publishTaskDraft, refreshTaskDraft, advancePreparedDraft } = createDraftPublicationBindings({
  host: github.draft, publishRef: publishExactRef,
});

export { driveReadyDraft } from "./draft-prepared.js";
