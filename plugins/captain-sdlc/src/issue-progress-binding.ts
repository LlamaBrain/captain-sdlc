import { createHash } from "node:crypto";
import { readdir } from "node:fs/promises";
import path from "node:path";
import { putAuthorizedOnceExact, readAuthorizedReadOnly, writeAuthorized } from "./authority.js";
import { readNativeTaskIssue } from "./configured-native-task.js";
import { capturedNativePolicyBlob, reconcilePublishedTaskIssue, verifyLiveRepositoryNativePolicy } from "./issue-publication-binding.js";
import { IssueProgressService, issueProgressBodyDigest, issueProgressGrantBucket,
  type IssueProgressEvent, type IssueProgressGrant, type IssueProgressHost,
  type IssueProgressResult, type IssueProgressScope } from "./issue-progress.js";
import { checkpointStatus, type LifecycleStore, type Run } from "./lifecycle.js";
import type { IssueIdentity } from "./task-association.js";

type Selection = { intentId: string; sessionId: string; publicBody: string };
type Dependencies = {
  host: IssueProgressHost;
  resolveIssue?: (run: Run) => Promise<IssueIdentity | undefined>;
  readPolicyBlob?: typeof capturedNativePolicyBlob;
  verifyPolicy?: typeof verifyLiveRepositoryNativePolicy;
};
const operation = "publish-issue-progress";
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const journal = (run: Run) => path.join("issue-progress-by-run", digest([run.intentId, run.runId]));

function scopeFor(run: Run, issue: IssueIdentity): IssueProgressScope | undefined {
  const policy = run.policy.repositoryNative;
  if (!policy || !run.taskId || issue.repositoryId !== policy.repository.id) return undefined;
  return { repository: policy.repository, visibility: policy.visibility, taskId: run.taskId, targetRef: policy.targetRef, issue };
}

function checkpointEvent(run: Run): IssueProgressEvent {
  return { runId: run.runId, revision: run.revision, sha256: digest(run) };
}

function postedBody(run: Run, selection: Selection) {
  const checkpoint = checkpointStatus(run);
  return `Captain lifecycle checkpoint (${run.phase}, ${run.status}, verification ${checkpoint.verification}).\n\n${selection.publicBody}`;
}

async function readSigned<T>(root: string, bucket: string, id: string): Promise<T | undefined> {
  try { return await readAuthorizedReadOnly<T>(root, bucket, id); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

async function recordPosted(root: string, bucket: string, event: IssueProgressEvent, result: IssueProgressResult) {
  if (result.state === "posted") {
    await putAuthorizedOnceExact(root, bucket, `posted-${event.revision}`, { event, commentId: result.commentId });
  }
}

export async function reconcileTaskIssueProgress(root: string, run: Run, issue: IssueIdentity, host: IssueProgressHost) {
  const scope = scopeFor(run, issue);
  if (!scope) return undefined;
  const bucket = journal(run);
  let names: string[];
  try { names = await readdir(path.join(root, bucket)); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  const revisions = names.flatMap(name => {
    const match = /^event-([0-9]+)\.json$/.exec(name);
    return match ? [Number(match[1])] : [];
  }).sort((a, b) => a - b);
  const cursor = await readSigned<{ revision: number }>(root, bucket, "cursor");
  const after = revisions.findIndex(revision => revision > (cursor?.revision ?? -1));
  const order = after > 0 ? [...revisions.slice(after), ...revisions.slice(0, after)] : revisions;
  const pending: IssueProgressResult[] = [];
  const service = new IssueProgressService(root, { host, async verifyEvent() { return false; } });
  for (const revision of order) {
    const event = await readSigned<IssueProgressEvent>(root, bucket, `event-${revision}`);
    if (!event || event.runId !== run.runId || event.revision !== revision || event.revision > run.revision) {
      throw new Error("Issue progress journal differs from its signed lifecycle binding");
    }
    const posted = await readSigned<{ event: IssueProgressEvent; commentId: number }>(root, bucket, `posted-${revision}`);
    if (posted) {
      if (digest(posted.event) !== digest(event)) throw new Error("Issue progress receipt binding changed");
      continue;
    }
    const result = await service.reconcileScope(scope, event);
    if (result.state === "unassociated") continue;
    await recordPosted(root, bucket, event, result);
    pending.push(result);
    if (pending.length === 4) {
      await writeAuthorized(root, bucket, "cursor", { revision });
      break;
    }
  }
  return pending.length ? pending : undefined;
}

export function createIssueProgressBindings(root: string, store: LifecycleStore, dependencies: Dependencies) {
  const { host } = dependencies;
  const readPolicyBlob = dependencies.readPolicyBlob ?? capturedNativePolicyBlob;
  const verifyPolicy = dependencies.verifyPolicy ?? verifyLiveRepositoryNativePolicy;
  const resolveIssue = dependencies.resolveIssue ?? (async (run: Run) => {
    const selector = (await store.intentRecord(run.intentId))?.externalTaskReference;
    if (!selector) return (await reconcilePublishedTaskIssue(root, run))?.issue;
    const observed = await readNativeTaskIssue(run, selector, host.readIssue);
    if (observed.state !== "observed") return undefined;
    const { repository, number, nodeId } = observed.issue;
    return { repositoryId: repository.id, number, nodeId };
  });
  const owner = (selection: Selection) => store.draftPublicationRun(selection.intentId, selection.sessionId);
  const prepare = async (run: Run, selection: Selection) => {
    if (!run.policy.repositoryNative) return { result: { state: "local-only" as const } };
    const issue = await resolveIssue(run);
    const scope = issue && scopeFor(run, issue);
    if (!scope) return { result: { state: "blocked" as const, reason: "exact_task_issue_unavailable" } };
    const publicBody = postedBody(run, selection);
    if (!selection.publicBody.trim() || Buffer.byteLength(publicBody) > 8192 ||
        Buffer.from(publicBody).toString("utf8") !== publicBody || /\x00|captain-issue-progress:/.test(publicBody)) {
      return { result: { state: "blocked" as const, reason: "invalid_public_body" } };
    }
    return { scope, event: checkpointEvent(run), publicBody };
  };
  const matchingAuthority = async (run: Run, approval: string) => {
    const { receipts } = await store.userAuthorizations({ projectRoot: run.projectRoot, intentId: run.intentId,
      sessionId: run.sessionId, operation, issueProgressDigest: approval });
    return receipts.filter(receipt => receipt.operation === operation && (receipt.intentId === run.intentId ||
      (receipt.intentId === undefined && receipt.sessionId === run.sessionId)) &&
      receipt.source === "UserPromptSubmit" && receipt.repositoryNativeActionDigest === approval &&
      /^[a-f0-9]{64}$/.test(receipt.id));
  };
  const grantFor = (prepared: { scope: IssueProgressScope; event: IssueProgressEvent; publicBody: string },
    actorId: number): IssueProgressGrant => ({
    schemaVersion: 1, scope: prepared.scope, event: prepared.event, actorId,
    bodySha256: issueProgressBodyDigest(prepared.publicBody),
  });
  const approvalFor = (run: Run, grant: IssueProgressGrant) => digest({ operation, intentId: run.intentId, grant });
  return {
    async preview(selection: Selection) {
      const run = await owner(selection);
      const prepared = await prepare(run, selection);
      if (prepared.result) return prepared.result;
      const blob = await readPolicyBlob(run);
      if (!blob || !await verifyPolicy(run.policy.repositoryNative!, blob)) {
        return { state: "blocked" as const, reason: "target_policy_unverified" };
      }
      const { scope } = prepared;
      const context = await host.readContext(scope.repository);
      if (digest(context.repository) !== digest(scope.repository) || context.visibility !== scope.visibility) {
        return { state: "blocked" as const, reason: "provider_identity_changed" };
      }
      const issue = await host.readIssue(scope.repository, scope.issue.number);
      if (issue.number !== scope.issue.number || issue.nodeId !== scope.issue.nodeId ||
          digest(issue.repository) !== digest(scope.repository) || issue.visibility !== scope.visibility) {
        return { state: "blocked" as const, reason: "provider_identity_changed" };
      }
      if (issue.state === "closed" || issue.locked) return { state: "closed" as const, reason: "issue_closed_or_locked" };
      const approval = approvalFor(run, grantFor(prepared, context.actorId));
      return { state: "preview" as const, read_only: true, scope, event: prepared.event,
        public_body: prepared.publicBody, actor_id: context.actorId, approval_digest: approval,
        authorization_instruction: `Approve issue progress ${approval}` };
    },
    async publish(selection: Selection & { actorId: number }) {
      const run = await owner(selection);
      const prepared = await prepare(run, selection);
      if (prepared.result) return prepared.result;
      const grant = grantFor(prepared, selection.actorId);
      const approval = approvalFor(run, grant);
      const receipts = await matchingAuthority(run, approval);
      const first = receipts.find(receipt => receipt.decision === "approve");
      if (!first || receipts.at(-1)?.decision !== "approve") {
        return { state: "denied" as const, reason: "issue_progress_authority_missing" };
      }
      await putAuthorizedOnceExact(root, issueProgressGrantBucket, first.id, grant);
      const bucket = journal(run);
      const service = new IssueProgressService(root, { host, async indexAttempt(event) {
        await putAuthorizedOnceExact(root, bucket, `event-${event.revision}`, event);
      }, async verifyEvent() {
        const current = await owner(selection);
        if (digest(checkpointEvent(current)) !== digest(grant.event)) return false;
        const checked = await prepare(current, selection);
        if (checked.result || approvalFor(current, grantFor(checked, grant.actorId)) !== approval) return false;
        const blob = await readPolicyBlob(current);
        return Boolean(blob && await verifyPolicy(current.policy.repositoryNative!, blob) &&
          (await matchingAuthority(current, approval)).at(-1)?.decision === "approve");
      } });
      const result = await service.publish({ mode: "repository-native", scope: grant.scope, event: grant.event,
        grantId: first.id, publicBody: prepared.publicBody });
      await recordPosted(root, bucket, grant.event, result);
      return result;
    },
  };
}
