import { createHash } from "node:crypto";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { putAuthorizedOnceExact, readAuthorizedReadOnly, writeAuthorized } from "./authority.js";
import { projectCaptainEvidenceAttempt } from "./captain-evidence-projection.js";
import { readRepositoryDraftPublications } from "./draft-publication.js";
import { createGitHubHostTransport } from "./github-host-transport.js";
import { capturedNativePolicyBlob, verifyLiveRepositoryNativePolicy } from "./issue-publication-binding.js";
import { readPublishedTaskIssue } from "./issue-publication.js";
import type { LifecycleStore, Run } from "./lifecycle.js";
import { MergeWorkflowStore } from "./merge-workflow.js";
import { reserveTaskEvidenceBytes, taskEvidenceReservations } from "./task-evidence-budget.js";
import { prepareTaskEvidenceCandidate, type TaskEvidenceCandidate } from "./task-evidence-candidate.js";
import { readTaskEvidenceCapture, type EvidenceCaptureFile } from "./task-evidence-capture.js";
import { projectTaskEvidenceContext, type TaskEvidenceContextInput } from "./task-evidence-context.js";
import { TaskEvidenceCustodyService } from "./task-evidence-custody.js";
import { gitEvidenceManifestBytes, TaskEvidenceGitPublication, type TaskEvidenceGitApproval } from "./task-evidence-git-publication.js";
import { createGitHubEvidencePublicationTransport } from "./task-evidence-github-transport.js";
import { makeTaskEvidenceSelection, taskEvidenceRecordPath } from "./task-evidence-selection.js";
import type { TaskEvidenceManifest } from "./task-evidence.js";
import { assertWorktreeBinding, git } from "./workspace.js";

type OwnedSelection = { intentId: string; sessionId: string };
type StageSelection = OwnedSelection & { receiptIndex: number; captures: readonly EvidenceCaptureFile[];
  scopeSummary?: TaskEvidenceContextInput["scopeSummary"]; merge?: { id: string; targetBase: string } };
type StagedSelection = OwnedSelection & { stageId: string };
type StagedEvidence = {
  schemaVersion: 1;
  stageId: string;
  task: string;
  policyBlob: string;
  targetRef: string;
  visibility: "public" | "private";
  ref: string;
  bytes: number;
  manifest: TaskEvidenceManifest;
  candidate: TaskEvidenceCandidate;
};
type StagePlan = Omit<StagedEvidence, "candidate" | "bytes"> & { recordBase64: string };
type Dependencies = {
  selectTarget?: typeof selectTarget;
  readContext?: ReturnType<typeof createGitHubHostTransport>["issuePublication"]["readContext"];
  verifyPolicy?: typeof verifyLiveRepositoryNativePolicy;
  evidenceTransport?: typeof createGitHubEvidencePublicationTransport;
};

const provider = createGitHubHostTransport();
const stageBucket = "task-evidence-selections";
const planBucket = "task-evidence-selection-plans";
const requestedBucket = "task-evidence-publication-requests";
const startupBucket = "task-evidence-publication-startup";
const operation = "publish-task-evidence";
const oid = /^[a-f0-9]{40}$/;
const digest = /^[a-f0-9]{64}$/;
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const maxBlobBytes = 9_000_000;
type PublicationRequest = { schemaVersion: 1; stageId: string; intentId: string; actorId: number; approvalId: string };
type StartupStatus = { schemaVersion: 1; stageId: string; state: string; retryAt: number; attempts: number };

async function signedOptional<T>(dataRoot: string, bucket: string, id: string) {
  try { return await readAuthorizedReadOnly<T>(dataRoot, bucket, id); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

function taskBudgetKey(run: Run) {
  const policy = run.policy.repositoryNative;
  return policy && run.taskId ? hash({ repositoryId: policy.repository.id, taskId: run.taskId, targetRef: policy.targetRef }) : undefined;
}

async function selectTarget(run: Run) {
  const policyBlob = await capturedNativePolicyBlob(run);
  const policy = run.policy.repositoryNative;
  if (!policyBlob || !policy) return undefined;
  const target = await git(["--no-replace-objects", "rev-parse", "--verify", `${policy.targetRef}^{commit}`], run.projectRoot);
  return { target, policyBlob };
}

function stageReference(staged: StagedEvidence) {
  const { commit, manifest } = staged.candidate;
  return { repository: staged.manifest.binding.repository, commit, ...manifest };
}

function stageReply(staged: StagedEvidence, retainedBytes: number) {
  return { state: "staged" as const, stage_id: staged.stageId, ref: staged.ref, staged_bytes: staged.bytes,
    retained_bytes: retainedBytes, reference: stageReference(staged), retain_original: true };
}

function actionDigest(staged: StagedEvidence, actorId: number) {
  return hash({ operation, stage: staged.stageId, intentId: staged.manifest.binding.intentId, reference: stageReference(staged),
    visibility: staged.visibility, ref: staged.ref, targetRef: staged.targetRef, policyBlob: staged.policyBlob, actorId });
}

export function createTaskEvidenceBindings(dataRoot: string, store: LifecycleStore, dependencies: Dependencies = {}) {
  const captureTarget = dependencies.selectTarget ?? selectTarget;
  const verifyPolicy = dependencies.verifyPolicy ?? verifyLiveRepositoryNativePolicy;
  const readContext = dependencies.readContext ?? provider.issuePublication.readContext;
  const makeTransport = dependencies.evidenceTransport ?? createGitHubEvidencePublicationTransport;
  const owner = (selection: OwnedSelection) => store.draftPublicationRun(selection.intentId, selection.sessionId);
  const loadStage = async (run: Run, stageId: string) => {
    if (!digest.test(stageId)) throw new Error("Specify the exact staged evidence identity");
    const staged = await readAuthorizedReadOnly<StagedEvidence>(dataRoot, stageBucket, stageId);
    const binding = staged.manifest.binding;
    const policy = run.policy.repositoryNative;
    if (staged.schemaVersion !== 1 || staged.stageId !== stageId || binding.intentId !== run.intentId || binding.runId !== run.runId ||
        binding.taskId !== run.taskId || !policy?.evidence || binding.repository.id !== policy.repository.id ||
        binding.repository.fullName !== policy.repository.fullName || policy.visibility !== staged.visibility ||
        policy.targetRef !== staged.targetRef) throw new Error("Signed staged evidence belongs to another task or repository policy");
    return staged;
  };
  const bindings = {
    async stage(selection: StageSelection) {
      const run = await owner(selection);
      const policy = run.policy.repositoryNative;
      if (!policy?.evidence) return { state: "local-only" as const, retain_original: true };
      const origin = projectCaptainEvidenceAttempt(run, selection.receiptIndex, "1");
      const task = taskBudgetKey(run)!;
      const files = selection.captures.map(({ path, sourcePath, sha256, byteLength, mediaType, encoding, visibility, required }) =>
        ({ path, sourcePath, sha256, byteLength, mediaType, encoding, visibility, required }))
        .sort((left, right) => left.path < right.path ? -1 : left.path === right.path ? 0 : 1);
      const stageId = hash({ task, attempt: origin.binding.attemptId, files, visibility: policy.visibility,
        scopeSummary: selection.scopeSummary, merge: selection.merge });
      const previous = await signedOptional<StagedEvidence>(dataRoot, stageBucket, stageId);
      if (previous) {
        const staged = await loadStage(run, stageId);
        const reservations = await taskEvidenceReservations(dataRoot, task);
        if (!reservations.some(entry => entry.selection === stageId && entry.bytes === staged.bytes)) {
          throw new Error("Staged evidence reservation is unavailable");
        }
        return stageReply(staged, reservations.reduce((total, entry) => total + entry.bytes, 0));
      }
      if (files.length) {
        await assertWorktreeBinding(run.worktreePath, run.branch, run.commonGitDir, origin.revisions.tested, true, run.gitDir);
      }
      const captures = await readTaskEvidenceCapture(run.worktreePath, policy.evidence, files);
      let plan = await signedOptional<StagePlan>(dataRoot, planBucket, stageId);
      if (!plan) {
        const target = await captureTarget(run);
        if (!target || !oid.test(target.target) || !oid.test(target.policyBlob)) {
          return { state: "blocked" as const, reason: "target_policy_unverified", retain_original: true };
        }
        const integration = selection.merge ? await new MergeWorkflowStore(dataRoot).readTaskEvidenceIntegration({
          mergeId: selection.merge.id, repository: policy.repository, commonGitDir: run.commonGitDir, sourceRef: origin.sourceRef,
          testedHead: origin.revisions.tested, testedTree: origin.revisions.testedTree, targetRef: policy.targetRef,
          targetBase: selection.merge.targetBase,
        }) : undefined;
        if (integration && integration.state !== "integrated") {
          return { state: "blocked" as const, reason: integration.reason, retain_original: true };
        }
        const evidenceTarget = selection.merge?.targetBase ?? target.target;
        const issueScope = { repository: policy.repository, visibility: policy.visibility, targetRef: policy.targetRef, taskId: origin.binding.taskId };
        const [intent, request, drafts, issue] = await Promise.all([
          store.intentRecord(run.intentId),
          store.userRequests({ projectRoot: run.projectRoot, intentId: run.intentId }),
          readRepositoryDraftPublications(dataRoot, run.commonGitDir),
          readPublishedTaskIssue(dataRoot, issueScope),
        ]);
        if (!intent) throw new Error("Signed evidence task intent is unavailable");
        const draft = drafts.find(draft => draft.scope.intentId === run.intentId && draft.scope.repository.id === policy.repository.id &&
          draft.scope.sourceRef === origin.sourceRef && draft.scope.targetRef === policy.targetRef &&
          draft.publishedHead === origin.revisions.tested && draft.targetHead === evidenceTarget);
        const context = projectTaskEvidenceContext({ run, intent, request, draft, sourceHead: origin.revisions.tested,
          targetHead: evidenceTarget, scopeSummary: selection.scopeSummary, ...(issue ? { issueAssociation: { issue,
            scope: { repositoryId: policy.repository.id, targetRef: policy.targetRef, taskId: origin.binding.taskId } } } : {}) });
        const selected = makeTaskEvidenceSelection({ origin, target: evidenceTarget, destinationVisibility: policy.visibility,
          artifacts: captures, context, integration });
        const record = selected.artifacts.find(artifact => artifact.path === taskEvidenceRecordPath);
        if (!record) throw new Error("Selected evidence task record is missing");
        const candidate: StagePlan = { schemaVersion: 1, stageId, task, policyBlob: target.policyBlob, targetRef: policy.targetRef,
          visibility: policy.visibility, ref: `refs/heads/captain/evidence/${stageId}`, manifest: selected.manifest,
          recordBase64: Buffer.from(record.bytes).toString("base64") };
        try { plan = await putAuthorizedOnceExact(dataRoot, planBucket, stageId, candidate); }
        catch (error) {
          plan = await signedOptional<StagePlan>(dataRoot, planBucket, stageId);
          if (!plan) throw error;
        }
      }
      if (plan.schemaVersion !== 1 || plan.stageId !== stageId || plan.task !== task || plan.visibility !== policy.visibility ||
          plan.targetRef !== policy.targetRef || plan.manifest.binding.attemptId !== origin.binding.attemptId ||
          plan.manifest.binding.runId !== run.runId) throw new Error("Signed evidence staging plan does not match the proof selection");
      const publication = { schemaVersion: 1 as const, artifacts: plan.manifest.artifacts.map(({ path, sha256, bytes }) => ({ path, sha256, bytes })) };
      const bytes = gitEvidenceManifestBytes(publication).byteLength + publication.artifacts.reduce((total, item) => total + item.bytes, 0);
      if (bytes > policy.evidence.maxSelectedBytes) return { state: "blocked" as const, reason: "selection_byte_budget", retain_original: true };
      const budget = await reserveTaskEvidenceBytes(dataRoot, { task, selection: stageId, bytes, limit: policy.evidence.maxRetainedBytes });
      if (budget.state === "blocked") {
        return { state: "blocked" as const, reason: budget.reason, retained_bytes: budget.retainedBytes, retain_original: true };
      }
      const stagingDirectory = path.join(dataRoot, "evidence-git");
      await mkdir(stagingDirectory, { recursive: true, mode: 0o700 });
      const candidate = await prepareTaskEvidenceCandidate({ authorityRoot: dataRoot, stagingDirectory, manifest: publication,
        artifacts: [...captures, { path: taskEvidenceRecordPath, bytes: Buffer.from(plan.recordBase64, "base64") }],
        limits: { maxFiles: 33, maxBlobBytes, maxBytes: bytes } });
      const { recordBase64: _recordBase64, ...stage } = plan;
      const record: StagedEvidence = { ...stage, bytes, candidate };
      const stored = await putAuthorizedOnceExact(dataRoot, stageBucket, stageId, record);
      return stageReply(stored, budget.retainedBytes);
    },
    async preview(selection: StagedSelection) {
      const staged = await loadStage(await owner(selection), selection.stageId);
      const repository = staged.manifest.binding.repository;
      const context = await readContext(repository);
      if (context.repository.id !== repository.id || context.repository.fullName !== repository.fullName ||
          context.visibility !== staged.visibility || !Number.isSafeInteger(context.actorId) || context.actorId <= 0) {
        return { state: "blocked" as const, reason: "provider_identity_changed", retain_original: true };
      }
      const approval = actionDigest(staged, context.actorId);
      const plan = await readAuthorizedReadOnly<StagePlan>(dataRoot, planBucket, staged.stageId);
      const record = JSON.parse(Buffer.from(plan.recordBase64, "base64").toString("utf8"));
      return { state: "preview" as const, reference: stageReference(staged), ref: staged.ref, actor_id: context.actorId,
        visibility: staged.visibility, artifacts: staged.manifest.artifacts, task_record: record, approval_digest: approval,
        authorization_instruction: `Approve evidence publication ${approval}` };
    },
    async publish(selection: StagedSelection & { actorId: number }) {
      const run = await owner(selection);
      const staged = await loadStage(run, selection.stageId);
      const approved = () => store.userAuthorizations({ projectRoot: run.projectRoot, intentId: run.intentId, operation })
        .then(({ receipts }) => receipts.filter(receipt => receipt.operation === operation && receipt.source === "UserPromptSubmit" &&
          receipt.intentId === run.intentId && receipt.repositoryNativeActionDigest === actionDigest(staged, selection.actorId) && digest.test(receipt.id)));
      const first = (await approved()).find(receipt => receipt.decision === "approve");
      if (!first) return { state: "denied" as const, reason: "missing_evidence_publication_authority" };
      const requested: PublicationRequest = { schemaVersion: 1, stageId: staged.stageId, intentId: run.intentId,
        actorId: selection.actorId, approvalId: first.id };
      await putAuthorizedOnceExact(dataRoot, requestedBucket, staged.stageId, requested);
      const reference = stageReference(staged);
      const repository = reference.repository;
      const exact = { repository, ref: staged.ref, commit: reference.commit, visibility: staged.visibility };
      const transport = makeTransport({ ...exact, origin: `https://github.com/${repository.fullName}.git`,
        candidateDirectory: staged.candidate.candidateDirectory, maxBytes: staged.bytes });
      const approval: TaskEvidenceGitApproval = { ...exact, authorizationId: first.id, manifestSha256: reference.sha256,
        maxBytes: staged.bytes };
      const verify = async () => {
        if ((await approved()).at(-1)?.decision !== "approve" || !await verifyPolicy(run.policy.repositoryNative!, staged.policyBlob)) return false;
        const context = await readContext(repository);
        return context.repository.id === repository.id && context.repository.fullName === repository.fullName &&
          context.visibility === staged.visibility && context.actorId === selection.actorId;
      };
      const gitPublication = new TaskEvidenceGitPublication(dataRoot, approval, { transport, verifyAuthorization: verify });
      let localCandidate: ReturnType<typeof transport.inspectCandidate> | undefined;
      const custody = new TaskEvidenceCustodyService(dataRoot, {
        maxPublishBytes: staged.bytes,
        async authorize(scope) { return await verify() ? { id: first.id, scopeSha256: scope.scopeSha256 } : undefined; },
        async readOriginal(path) {
          localCandidate ??= transport.inspectCandidate(reference.commit, staged.bytes);
          const entry = (await localCandidate).entries.find(item => item.path === path);
          if (!entry) throw new Error("Staged evidence artifact is unavailable");
          return entry.bytes;
        },
        reader: gitPublication.reader,
        publish: gitPublication.publish,
      });
      const result = await custody.run({ mode: "online", manifest: staged.manifest,
        selection: { ...exact, selectedPaths: staged.manifest.artifacts.map(artifact => artifact.path) } });
      return { ...result, ...(result.state === "verified" ? { manifest_reference: reference, ref: staged.ref } : {}) };
    },
    async resume(run: Run) {
      const task = taskBudgetKey(run);
      if (!run.policy.repositoryNative?.evidence || !task) return undefined;
      const entries = await taskEvidenceReservations(dataRoot, task);
      if (!entries.length) return undefined;
      const results = [];
      let attempted = 0;
      for (const { selection: stageId } of entries) {
        try {
          const request = await signedOptional<PublicationRequest>(dataRoot, requestedBucket, stageId);
          if (!request) {
            const staged = await signedOptional<StagedEvidence>(dataRoot, stageBucket, stageId);
            if (!staged || staged.manifest.binding.runId === run.runId) results.push({ stage_id: stageId,
              state: "pending", reason: staged ? "publication_approval_pending" : "staging_incomplete" });
            continue;
          }
          if (request.schemaVersion !== 1 || request.stageId !== stageId || request.intentId !== run.intentId ||
              !Number.isSafeInteger(request.actorId) || request.actorId <= 0 || !digest.test(request.approvalId)) continue;
          const before = await signedOptional<StartupStatus>(dataRoot, startupBucket, stageId);
          if (before?.state === "verified") {
            results.push({ stage_id: stageId, state: "verified" });
            continue;
          }
          if (attempted >= 2 || (before && before.retryAt > Date.now())) {
            results.push({ stage_id: stageId, state: "pending", reason: "evidence_recovery_backoff" });
            continue;
          }
          attempted++;
          const result = await bindings.publish({ intentId: run.intentId, sessionId: run.sessionId, actorId: request.actorId, stageId });
          results.push({ stage_id: stageId, ...result });
          const attempts = Math.min((before?.attempts ?? 0) + 1, 7);
          const status: StartupStatus = { schemaVersion: 1, stageId, attempts, state: result.state,
            retryAt: Date.now() + Math.min(300_000, 5_000 * (2 ** attempts)) };
          await writeAuthorized(dataRoot, startupBucket, stageId, status);
        } catch {
          results.push({ stage_id: stageId, state: "blocked", reason: "evidence_publication_reconciliation_unverified" });
        }
      }
      return { retained_bytes: entries.reduce((total, entry) => total + entry.bytes, 0), operations: results };
    },
  };
  return bindings;
}
