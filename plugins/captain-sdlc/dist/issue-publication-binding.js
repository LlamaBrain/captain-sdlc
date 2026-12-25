import { createHash } from "node:crypto";
import { putAuthorizedOnceExact } from "./authority.js";
import { readNativeTaskIssue } from "./configured-native-task.js";
import { verifiedSourcePublication } from "./draft-publication-binding.js";
import { createGitHubHostTransport } from "./github-host-transport.js";
import { IssuePublicationService, issuePublicationGrantBucket, issuePublicationTextDigest } from "./issue-publication.js";
import { checkpointStatus } from "./lifecycle.js";
import { git } from "./workspace.js";
const defaultTransport = createGitHubHostTransport();
const defaultHost = defaultTransport.issuePublication;
const nativePolicyPath = ".captain-sdlc/codex-policy.json";
const defaultPolicyRead = { readBranchHead: defaultTransport.readBranchHead, readPolicyBlob: defaultTransport.tasks.readPolicyBlob };
export async function reconcilePublishedTaskIssue(dataRoot, run, host = defaultHost) {
    const policy = run.policy.repositoryNative;
    if (!policy || !run.taskId)
        return undefined;
    const service = new IssuePublicationService(dataRoot, { host, async verifyCheckpoint() { return false; } });
    const result = await service.reconcileScope({
        repository: policy.repository, visibility: policy.visibility, taskId: run.taskId, targetRef: policy.targetRef,
    });
    return result.state === "unassociated" ? undefined : result;
}
export async function verifyLiveRepositoryNativePolicy(policy, blob, transport = defaultPolicyRead) {
    try {
        const head = await transport.readBranchHead(policy.repository, policy.targetRef);
        const remote = await transport.readPolicyBlob(policy.repository, head);
        return remote.repository.id === policy.repository.id && remote.repository.fullName === policy.repository.fullName &&
            remote.visibility === policy.visibility && remote.blob === blob &&
            await transport.readBranchHead(policy.repository, policy.targetRef) === head;
    }
    catch {
        return false;
    }
}
export async function capturedNativePolicyBlob(run) {
    const policy = run.policy.repositoryNative;
    if (!policy)
        return undefined;
    const [origin, captured, current] = await Promise.all([
        git(["config", "--local", "--get-all", "remote.origin.url"], run.projectRoot),
        git(["ls-tree", run.baseHead, "--", nativePolicyPath], run.projectRoot),
        git(["ls-tree", policy.targetRef, "--", nativePolicyPath], run.projectRoot),
    ]);
    const match = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([^\s]+)$/i.exec(origin.replace(/\.git$/i, ""));
    const blob = /^100644 blob ([a-f0-9]{40})\t\.captain-sdlc\/codex-policy\.json$/.exec(captured)?.[1];
    if (!match || match[1].toLowerCase() !== policy.repository.fullName.toLowerCase() || !blob || captured !== current)
        return undefined;
    return blob;
}
export async function localNativePublicationPolicyBlob(run, selected) {
    const checkpoint = checkpointStatus(run);
    const receipt = checkpoint.verification_receipt;
    if (checkpoint.verification !== "passed" || receipt?.head !== selected.head || receipt.tree !== selected.tree ||
        receipt.commandSha256 !== selected.commandSha256)
        return undefined;
    const blob = await capturedNativePolicyBlob(run);
    return blob && await verifiedSourcePublication(run, selected.head) ? blob : undefined;
}
function publicationGrant(run, selection, actorId) {
    const policy = run.policy.repositoryNative;
    if (!policy || !run.taskId || !Number.isSafeInteger(actorId) || actorId <= 0) {
        throw new Error("Issue publication requires a configured repository, an exact owned task and an authenticated actor");
    }
    const { head, tree, commandSha256 } = selection.checkpoint;
    const oid = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
    if (!oid.test(head) || !oid.test(tree) || !/^[a-f0-9]{64}$/.test(commandSha256)) {
        throw new Error("Issue publication requires an exact verified checkpoint");
    }
    return { schemaVersion: 1, scope: { repository: policy.repository, visibility: policy.visibility, taskId: run.taskId, targetRef: policy.targetRef },
        checkpoint: { head, tree, commandSha256 }, actorId, textSha256: issuePublicationTextDigest(selection.publicText) };
}
function approvalDigest(grant, intentId) {
    return createHash("sha256").update(JSON.stringify({ operation: "publish-task-issue", intentId, grant })).digest("hex");
}
async function matchingAuthorizations(store, run, approval) {
    const { receipts } = await store.userAuthorizations({ projectRoot: run.projectRoot, intentId: run.intentId, operation: "publish-task-issue" });
    return receipts.filter(receipt => receipt.operation === "publish-task-issue" && receipt.source === "UserPromptSubmit" &&
        receipt.issuePublicationDigest === approval && receipt.intentId === run.intentId && /^[a-f0-9]{64}$/.test(receipt.id));
}
export function createIssuePublicationBindings(dataRoot, store, dependencies = { host: defaultHost }) {
    const verifySource = dependencies.verifySource ?? localNativePublicationPolicyBlob;
    const verifyPolicy = dependencies.verifyPolicy ?? verifyLiveRepositoryNativePolicy;
    const owner = (selection) => store.draftPublicationRun(selection.intentId, selection.sessionId);
    const existingIssue = async (run) => {
        const selector = (await store.intentRecord(run.intentId))?.externalTaskReference;
        if (!selector)
            return undefined;
        const result = await readNativeTaskIssue(run, selector, (repository, number) => dependencies.host.readIssue(repository, number));
        if (result.state !== "observed") {
            return { state: "blocked", reason: "external_task_already_associated", association: result };
        }
        const { repository, number, nodeId, state } = result.issue;
        return { state: "existing-issue", issue: { repository, number, nodeId, issueState: state } };
    };
    return {
        async preview(selection) {
            const run = await owner(selection);
            const policy = run.policy.repositoryNative;
            if (!policy)
                return { state: "local-only" };
            const associated = await existingIssue(run) ?? await reconcilePublishedTaskIssue(dataRoot, run, dependencies.host);
            if (associated)
                return associated;
            const blob = await verifySource(run, selection.checkpoint);
            if (!blob)
                return { state: "awaiting-verification" };
            if (!await verifyPolicy(policy, blob))
                return { state: "blocked", reason: "target_policy_unverified" };
            const context = await dependencies.host.readContext(policy.repository);
            if (context.repository.id !== policy.repository.id || context.repository.fullName !== policy.repository.fullName ||
                context.visibility !== policy.visibility)
                return { state: "blocked", reason: "provider_identity_changed" };
            const grant = publicationGrant(run, selection, context.actorId);
            const digest = approvalDigest(grant, run.intentId);
            return { state: "preview", read_only: true, scope: grant.scope, checkpoint: grant.checkpoint,
                public_text: selection.publicText, actor_id: grant.actorId, approval_digest: digest,
                authorization_instruction: `Approve issue publication ${digest}` };
        },
        async publish(selection) {
            const run = await owner(selection);
            if (!run.policy.repositoryNative)
                return { state: "local-only" };
            const associated = await existingIssue(run) ?? await reconcilePublishedTaskIssue(dataRoot, run, dependencies.host);
            if (associated)
                return associated;
            const grant = publicationGrant(run, selection, selection.actorId);
            const digest = approvalDigest(grant, run.intentId);
            const receipts = await matchingAuthorizations(store, run, digest);
            const firstApproval = receipts.find(receipt => receipt.decision === "approve");
            if (!firstApproval)
                return { state: "denied", reason: "missing_issue_publication_authority" };
            await putAuthorizedOnceExact(dataRoot, issuePublicationGrantBucket, firstApproval.id, grant);
            const request = { mode: "repository-native", scope: grant.scope, checkpoint: grant.checkpoint,
                grantId: firstApproval.id, publicText: selection.publicText };
            return new IssuePublicationService(dataRoot, { host: dependencies.host, async verifyCheckpoint() {
                    const current = await owner(selection);
                    const policy = current.policy.repositoryNative;
                    if (!policy || await existingIssue(current) ||
                        approvalDigest(publicationGrant(current, selection, selection.actorId), current.intentId) !== digest)
                        return false;
                    const blob = await verifySource(current, selection.checkpoint);
                    if (!blob || !await verifyPolicy(policy, blob))
                        return false;
                    const latest = await matchingAuthorizations(store, current, digest);
                    return latest.at(-1)?.decision === "approve";
                } }).publish(request);
        },
    };
}
