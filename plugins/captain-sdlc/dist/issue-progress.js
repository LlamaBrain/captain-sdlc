import { createHash, randomBytes } from "node:crypto";
import { putAuthorizedOnceExact, readAuthorizedReadOnly } from "./authority.js";
export const issueProgressGrantBucket = "issue-progress-grants";
export const issueProgressAttemptBucket = "issue-progress-attempts";
export const issueProgressReceiptBucket = "issue-progress-receipts";
const markerPrefix = "captain-issue-progress:";
const sha256 = /^[a-f0-9]{64}$/;
const nodeId = /^[A-Za-z0-9+/_=-]{1,256}$/;
const repoName = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/;
const branchRef = /^refs\/heads\/[A-Za-z0-9_-][A-Za-z0-9._-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9._-]*)*$/;
const positiveId = (value) => Number.isSafeInteger(value) && value > 0;
const sameRepository = (a, b) => a.id === b.id && a.fullName === b.fullName;
const sameIssue = (a, b) => a.repositoryId === b.repositoryId && a.number === b.number && a.nodeId === b.nodeId;
const sameEvent = (a, b) => a.runId === b.runId && a.revision === b.revision && a.sha256 === b.sha256;
const sameScope = (a, b) => sameRepository(a.repository, b.repository) &&
    a.visibility === b.visibility && a.taskId === b.taskId && a.targetRef === b.targetRef && sameIssue(a.issue, b.issue);
const digest = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
export function issueProgressBodyDigest(body) {
    return createHash("sha256").update(body).digest("hex");
}
const operationIdentity = (scope, event) => digest(["captain-issue-progress-v1", scope.repository.id, scope.taskId, scope.issue.nodeId, event.runId, event.revision]);
const commentBody = (body, correlation) => `${body}\n\n<!-- ${markerPrefix}${correlation} -->`;
function exactCorrelation(body, correlation) {
    const matched = [...body.matchAll(/^<!-- captain-issue-progress:([a-f0-9]{64}) -->[ \t]*\r?$/gm)];
    return matched.length === 1 && matched[0][1] === correlation && body.indexOf(markerPrefix) === body.lastIndexOf(markerPrefix);
}
class ProgressStop extends Error {
    state;
    reason;
    constructor(state, reason) {
        super(reason);
        this.state = state;
        this.reason = reason;
    }
}
function requireBinding(condition, reason) {
    if (!condition)
        throw new ProgressStop("blocked", reason);
}
function exactScope({ repository, visibility, taskId, targetRef, issue }) {
    requireBinding(positiveId(repository.id) && typeof repository.fullName === "string" && repoName.test(repository.fullName) &&
        !/\/(?:\.|\.\.)$/.test(repository.fullName) && (visibility === "public" || visibility === "private") &&
        typeof taskId === "string" && taskId.length > 0 && taskId.length <= 512 && taskId.trim() === taskId && !/[\x00-\x1f\x7f]/.test(taskId) &&
        typeof targetRef === "string" && targetRef.length <= 1024 && branchRef.test(targetRef) && !targetRef.includes("..") &&
        !/\.(?:lock)?(?:\/|$)/.test(targetRef) && issue.repositoryId === repository.id && positiveId(issue.number) &&
        typeof issue.nodeId === "string" && nodeId.test(issue.nodeId), "invalid_scope");
    return { repository: { id: repository.id, fullName: repository.fullName }, visibility, taskId, targetRef,
        issue: { repositoryId: issue.repositoryId, number: issue.number, nodeId: issue.nodeId } };
}
function exactEvent({ runId, revision, sha256: eventDigest }) {
    requireBinding(typeof runId === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(runId) &&
        Number.isSafeInteger(revision) && revision >= 0 && typeof eventDigest === "string" && sha256.test(eventDigest), "invalid_event");
    return { runId, revision, sha256: eventDigest };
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
function readDenied(error) {
    const status = error?.status;
    return status === 401 || status === 403 || status === 404;
}
async function observe(read) {
    try {
        return await read();
    }
    catch (error) {
        if (readDenied(error))
            throw new ProgressStop("denied", "provider_access_unavailable");
        throw new ProgressStop("offline", "provider_unavailable");
    }
}
function verifyComment(comment, attempt) {
    requireBinding(positiveId(comment.id) && sameRepository(comment.repository, attempt.scope.repository) &&
        sameIssue(comment.issue, attempt.scope.issue) && typeof comment.body === "string" &&
        Buffer.from(comment.body, "utf8").toString("utf8") === comment.body, "comment_mismatch");
    requireBinding(comment.actorId === attempt.actorId, "actor_mismatch");
}
function verifyContent(comment, attempt) {
    requireBinding(exactCorrelation(comment.body, attempt.correlation), "unverified_correlation");
    requireBinding(issueProgressBodyDigest(comment.body) === attempt.postedBodySha256, "comment_content_mismatch");
}
function stopped(error, operationId) {
    if (error instanceof ProgressStop)
        return { state: error.state, operationId, reason: error.reason };
    return { state: "blocked", operationId, reason: "authority_unverified" };
}
/** Publish an approved lifecycle projection without editing issue fields or any existing comment. */
export class IssueProgressService {
    dataRoot;
    dependencies;
    constructor(dataRoot, dependencies) {
        this.dataRoot = dataRoot;
        this.dependencies = dependencies;
    }
    async reconcileScope(input, signedEvent) {
        let operationId;
        try {
            const scope = exactScope(input), event = exactEvent(signedEvent);
            operationId = operationIdentity(scope, event);
            const attempt = await this.readAttempt(operationId);
            if (!attempt)
                return { state: "unassociated" };
            this.assertAttempt(attempt, scope, event, operationId);
            const grant = await readSigned(this.dataRoot, issueProgressGrantBucket, attempt.grantId);
            requireBinding(grant && grant.schemaVersion === 1 && sameScope(grant.scope, scope) && sameEvent(grant.event, event) &&
                grant.actorId === attempt.actorId && grant.bodySha256 === attempt.bodySha256 && digest(grant) === attempt.grantSha256, "authority_unverified");
            return await this.reconcile(attempt);
        }
        catch (error) {
            return stopped(error, operationId);
        }
    }
    async publish(input) {
        if (input.mode !== "repository-native")
            return { state: "local-only" };
        let operationId;
        try {
            const scope = exactScope(input.scope), event = exactEvent(input.event);
            const { grantId, publicBody } = input;
            requireBinding(typeof grantId === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(grantId), "invalid_grant");
            requireBinding(typeof publicBody === "string" && publicBody.trim().length > 0 && Buffer.byteLength(publicBody) <= 8192 &&
                Buffer.from(publicBody, "utf8").toString("utf8") === publicBody && !publicBody.includes("\0") &&
                !publicBody.includes(markerPrefix), "invalid_public_body");
            const request = { mode: input.mode, scope, event, grantId, publicBody };
            operationId = operationIdentity(scope, event);
            const grant = await readSigned(this.dataRoot, issueProgressGrantBucket, grantId);
            const bodySha256 = issueProgressBodyDigest(publicBody);
            if (!grant)
                return { state: "denied", operationId, reason: "authorization_missing" };
            if (grant.schemaVersion !== 1 || !sameScope(grant.scope, scope) || !sameEvent(grant.event, event) ||
                !positiveId(grant.actorId) || grant.bodySha256 !== bodySha256) {
                return { state: "denied", operationId, reason: "authorization_mismatch" };
            }
            const expected = { schemaVersion: 1, operationId, scope, event, grantId, actorId: grant.actorId, bodySha256, grantSha256: digest(grant) };
            const verifyAttempt = (attempt) => {
                this.assertAttempt(attempt, scope, event, expected.operationId);
                requireBinding(attempt.grantId === grantId && attempt.grantSha256 === expected.grantSha256 && attempt.actorId === grant.actorId &&
                    attempt.bodySha256 === bodySha256 && attempt.postedBodySha256 === issueProgressBodyDigest(commentBody(publicBody, attempt.correlation)), "binding_drift");
                return attempt;
            };
            const existing = await this.readAttempt(operationId);
            if (existing) {
                const verified = verifyAttempt(existing);
                await this.dependencies.indexAttempt?.(event);
                return await this.reconcile(verified);
            }
            requireBinding(await this.dependencies.verifyEvent(request), "event_unverified");
            await this.verifyRemote(scope, grant.actorId, true);
            const correlation = randomBytes(32).toString("hex");
            requireBinding((await this.list(scope, correlation)).length === 0, "unowned_correlation");
            await this.verifyRemote(scope, grant.actorId, true);
            requireBinding(await this.dependencies.verifyEvent(request), "event_unverified");
            const body = commentBody(publicBody, correlation);
            const attempt = { ...expected, correlation, postedBodySha256: issueProgressBodyDigest(body) };
            try {
                await putAuthorizedOnceExact(this.dataRoot, issueProgressAttemptBucket, operationId, attempt);
            }
            catch (error) {
                const winner = await this.readAttempt(operationId);
                if (!winner)
                    throw error;
                return await this.reconcile(verifyAttempt(winner));
            }
            await this.dependencies.indexAttempt?.(event);
            try {
                await this.dependencies.host.appendComment({ scope, actorId: grant.actorId, body, correlation });
            }
            catch (error) {
                if (readDenied(error))
                    return { state: "denied", operationId, reason: "provider_access_unavailable" };
                return { state: "pending", operationId, reason: "uncertain_append" };
            }
            return await this.reconcile(attempt);
        }
        catch (error) {
            return stopped(error, operationId);
        }
    }
    assertAttempt(attempt, scope, event, operationId) {
        requireBinding(attempt.schemaVersion === 1 && attempt.operationId === operationId && sameScope(attempt.scope, scope) &&
            sameEvent(attempt.event, event) && positiveId(attempt.actorId) && /^[A-Za-z0-9_-]{1,128}$/.test(attempt.grantId) &&
            [attempt.grantSha256, attempt.bodySha256, attempt.postedBodySha256, attempt.correlation].every(value => sha256.test(value)), "binding_drift");
    }
    async readAttempt(operationId) {
        let attempt = await readSigned(this.dataRoot, issueProgressAttemptBucket, operationId);
        if (!attempt && await readSigned(this.dataRoot, issueProgressReceiptBucket, operationId)) {
            attempt = await readSigned(this.dataRoot, issueProgressAttemptBucket, operationId);
            requireBinding(attempt, "authority_unverified");
        }
        return attempt;
    }
    async verifyRemote(scope, actorId, appending) {
        const context = await observe(() => this.dependencies.host.readContext(scope.repository));
        requireBinding(sameRepository(context.repository, scope.repository), "repository_drift");
        requireBinding(context.visibility === scope.visibility, "visibility_drift");
        requireBinding(context.actorId === actorId, "actor_mismatch");
        const issue = await observe(() => this.dependencies.host.readIssue(scope.repository, scope.issue.number));
        requireBinding(sameRepository(issue.repository, scope.repository) && issue.number === scope.issue.number &&
            issue.nodeId === scope.issue.nodeId && (issue.state === "open" || issue.state === "closed"), "issue_mismatch");
        requireBinding(issue.visibility === scope.visibility, "visibility_drift");
        if (appending && issue.state === "closed")
            throw new ProgressStop("closed", "issue_closed");
        requireBinding(!appending || issue.locked !== true, "issue_locked");
    }
    async list(scope, correlation) {
        const result = await observe(() => this.dependencies.host.listComments(scope, correlation));
        if (result.complete !== true || !Array.isArray(result.comments) || result.comments.length > 1000 ||
            result.comments.some(comment => typeof comment?.body !== "string"))
            throw new ProgressStop("pending", "partial_listing");
        return result.comments.filter(comment => comment.body.includes(correlation));
    }
    async reconcile(attempt) {
        const { scope, operationId } = attempt;
        await this.verifyRemote(scope, attempt.actorId, false);
        const receipt = await readSigned(this.dataRoot, issueProgressReceiptBucket, operationId);
        const attemptSha256 = digest(attempt);
        let commentId;
        if (receipt) {
            requireBinding(receipt.schemaVersion === 1 && receipt.operationId === operationId && receipt.attemptSha256 === attemptSha256 &&
                positiveId(receipt.commentId), "authority_unverified");
            commentId = receipt.commentId;
        }
        else {
            const candidates = await this.list(scope, attempt.correlation);
            requireBinding(candidates.length <= 1, "ambiguous_correlation");
            if (!candidates.length)
                return { state: "pending", operationId, reason: "uncertain_append" };
            verifyComment(candidates[0], attempt);
            verifyContent(candidates[0], attempt);
            commentId = candidates[0].id;
        }
        const observed = await observe(() => this.dependencies.host.readComment(scope, commentId));
        verifyComment(observed, attempt);
        requireBinding(observed.id === commentId, "comment_mismatch");
        if (!receipt) {
            verifyContent(observed, attempt);
            await putAuthorizedOnceExact(this.dataRoot, issueProgressReceiptBucket, operationId, { schemaVersion: 1, operationId, attemptSha256, commentId });
        }
        return { state: "posted", operationId, commentId,
            ...(issueProgressBodyDigest(observed.body) === attempt.postedBodySha256 ? {} : { reason: "human_edit" }) };
    }
}
