import { createHash } from "node:crypto";
import { readdir } from "node:fs/promises";
import path from "node:path";
import { putAuthorizedOnceExact, readAuthorizedReadOnly, writeAuthorized } from "./authority.js";
import { readNativeTaskIssue } from "./configured-native-task.js";
import { capturedNativePolicyBlob, reconcilePublishedTaskIssue, verifyLiveRepositoryNativePolicy } from "./issue-publication-binding.js";
import { IssueProgressService, issueProgressBodyDigest, issueProgressGrantBucket } from "./issue-progress.js";
import { checkpointStatus } from "./lifecycle.js";
const operation = "publish-issue-progress";
const digest = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const journal = (run) => path.join("issue-progress-by-run", digest([run.intentId, run.runId]));
function scopeFor(run, issue) {
    const policy = run.policy.repositoryNative;
    if (!policy || !run.taskId || issue.repositoryId !== policy.repository.id)
        return undefined;
    return { repository: policy.repository, visibility: policy.visibility, taskId: run.taskId, targetRef: policy.targetRef, issue };
}
function checkpointEvent(run) {
    return { runId: run.runId, revision: run.revision, sha256: digest(run) };
}
function postedBody(run, selection) {
    const checkpoint = checkpointStatus(run);
    return `Captain lifecycle checkpoint (${run.phase}, ${run.status}, verification ${checkpoint.verification}).\n\n${selection.publicBody}`;
}
async function readSigned(root, bucket, id) {
    try {
        return await readAuthorizedReadOnly(root, bucket, id);
    }
    catch (error) {
        if (error.code === "ENOENT")
            return undefined;
        throw error;
    }
}
async function recordPosted(root, bucket, event, result) {
    if (result.state === "posted") {
        await putAuthorizedOnceExact(root, bucket, `posted-${event.revision}`, { event, commentId: result.commentId });
    }
}
export async function reconcileTaskIssueProgress(root, run, issue, host) {
    const scope = scopeFor(run, issue);
    if (!scope)
        return undefined;
    const bucket = journal(run);
    let names;
    try {
        names = await readdir(path.join(root, bucket));
    }
    catch (error) {
        if (error.code === "ENOENT")
            return undefined;
        throw error;
    }
    const revisions = names.flatMap(name => {
        const match = /^event-([0-9]+)\.json$/.exec(name);
        return match ? [Number(match[1])] : [];
    }).sort((a, b) => a - b);
    const cursor = await readSigned(root, bucket, "cursor");
    const after = revisions.findIndex(revision => revision > (cursor?.revision ?? -1));
    const order = after > 0 ? [...revisions.slice(after), ...revisions.slice(0, after)] : revisions;
    const pending = [];
    const service = new IssueProgressService(root, { host, async verifyEvent() { return false; } });
    for (const revision of order) {
        const event = await readSigned(root, bucket, `event-${revision}`);
        if (!event || event.runId !== run.runId || event.revision !== revision || event.revision > run.revision) {
            throw new Error("Issue progress journal differs from its signed lifecycle binding");
        }
        const posted = await readSigned(root, bucket, `posted-${revision}`);
        if (posted) {
            if (digest(posted.event) !== digest(event))
                throw new Error("Issue progress receipt binding changed");
            continue;
        }
        const result = await service.reconcileScope(scope, event);
        if (result.state === "unassociated")
            continue;
        await recordPosted(root, bucket, event, result);
        pending.push(result);
        if (pending.length === 4) {
            await writeAuthorized(root, bucket, "cursor", { revision });
            break;
        }
    }
    return pending.length ? pending : undefined;
}
export function createIssueProgressBindings(root, store, dependencies) {
    const { host } = dependencies;
    const readPolicyBlob = dependencies.readPolicyBlob ?? capturedNativePolicyBlob;
    const verifyPolicy = dependencies.verifyPolicy ?? verifyLiveRepositoryNativePolicy;
    const resolveIssue = dependencies.resolveIssue ?? (async (run) => {
        const selector = (await store.intentRecord(run.intentId))?.externalTaskReference;
        if (!selector)
            return (await reconcilePublishedTaskIssue(root, run))?.issue;
        const observed = await readNativeTaskIssue(run, selector, host.readIssue);
        if (observed.state !== "observed")
            return undefined;
        const { repository, number, nodeId } = observed.issue;
        return { repositoryId: repository.id, number, nodeId };
    });
    const owner = (selection) => store.draftPublicationRun(selection.intentId, selection.sessionId);
    const prepare = async (run, selection) => {
        if (!run.policy.repositoryNative)
            return { result: { state: "local-only" } };
        const issue = await resolveIssue(run);
        const scope = issue && scopeFor(run, issue);
        if (!scope)
            return { result: { state: "blocked", reason: "exact_task_issue_unavailable" } };
        const publicBody = postedBody(run, selection);
        if (!selection.publicBody.trim() || Buffer.byteLength(publicBody) > 8192 ||
            Buffer.from(publicBody).toString("utf8") !== publicBody || /\x00|captain-issue-progress:/.test(publicBody)) {
            return { result: { state: "blocked", reason: "invalid_public_body" } };
        }
        return { scope, event: checkpointEvent(run), publicBody };
    };
    const matchingAuthority = async (run, approval) => {
        const { receipts } = await store.userAuthorizations({ projectRoot: run.projectRoot, intentId: run.intentId,
            sessionId: run.sessionId, operation, issueProgressDigest: approval });
        return receipts.filter(receipt => receipt.operation === operation && (receipt.intentId === run.intentId ||
            (receipt.intentId === undefined && receipt.sessionId === run.sessionId)) &&
            receipt.source === "UserPromptSubmit" && receipt.repositoryNativeActionDigest === approval &&
            /^[a-f0-9]{64}$/.test(receipt.id));
    };
    const grantFor = (prepared, actorId) => ({
        schemaVersion: 1, scope: prepared.scope, event: prepared.event, actorId,
        bodySha256: issueProgressBodyDigest(prepared.publicBody),
    });
    const approvalFor = (run, grant) => digest({ operation, intentId: run.intentId, grant });
    return {
        async preview(selection) {
            const run = await owner(selection);
            const prepared = await prepare(run, selection);
            if (prepared.result)
                return prepared.result;
            const blob = await readPolicyBlob(run);
            if (!blob || !await verifyPolicy(run.policy.repositoryNative, blob)) {
                return { state: "blocked", reason: "target_policy_unverified" };
            }
            const { scope } = prepared;
            const context = await host.readContext(scope.repository);
            if (digest(context.repository) !== digest(scope.repository) || context.visibility !== scope.visibility) {
                return { state: "blocked", reason: "provider_identity_changed" };
            }
            const issue = await host.readIssue(scope.repository, scope.issue.number);
            if (issue.number !== scope.issue.number || issue.nodeId !== scope.issue.nodeId ||
                digest(issue.repository) !== digest(scope.repository) || issue.visibility !== scope.visibility) {
                return { state: "blocked", reason: "provider_identity_changed" };
            }
            if (issue.state === "closed" || issue.locked)
                return { state: "closed", reason: "issue_closed_or_locked" };
            const approval = approvalFor(run, grantFor(prepared, context.actorId));
            return { state: "preview", read_only: true, scope, event: prepared.event,
                public_body: prepared.publicBody, actor_id: context.actorId, approval_digest: approval,
                authorization_instruction: `Approve issue progress ${approval}` };
        },
        async publish(selection) {
            const run = await owner(selection);
            const prepared = await prepare(run, selection);
            if (prepared.result)
                return prepared.result;
            const grant = grantFor(prepared, selection.actorId);
            const approval = approvalFor(run, grant);
            const receipts = await matchingAuthority(run, approval);
            const first = receipts.find(receipt => receipt.decision === "approve");
            if (!first || receipts.at(-1)?.decision !== "approve") {
                return { state: "denied", reason: "issue_progress_authority_missing" };
            }
            await putAuthorizedOnceExact(root, issueProgressGrantBucket, first.id, grant);
            const bucket = journal(run);
            const service = new IssueProgressService(root, { host, async indexAttempt(event) {
                    await putAuthorizedOnceExact(root, bucket, `event-${event.revision}`, event);
                }, async verifyEvent() {
                    const current = await owner(selection);
                    if (digest(checkpointEvent(current)) !== digest(grant.event))
                        return false;
                    const checked = await prepare(current, selection);
                    if (checked.result || approvalFor(current, grantFor(checked, grant.actorId)) !== approval)
                        return false;
                    const blob = await readPolicyBlob(current);
                    return Boolean(blob && await verifyPolicy(current.policy.repositoryNative, blob) &&
                        (await matchingAuthority(current, approval)).at(-1)?.decision === "approve");
                } });
            const result = await service.publish({ mode: "repository-native", scope: grant.scope, event: grant.event,
                grantId: first.id, publicBody: prepared.publicBody });
            await recordPosted(root, bucket, grant.event, result);
            return result;
        },
    };
}
