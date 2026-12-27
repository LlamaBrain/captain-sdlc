import { createHash } from "node:crypto";
import { putAuthorizedOnceExact } from "./authority.js";
import { readNativeTaskIssue } from "./configured-native-task.js";
import { createGitHubHostTransport } from "./github-host-transport.js";
import { localNativePublicationPolicyBlob, reconcilePublishedTaskIssue, verifyLiveRepositoryNativePolicy } from "./issue-publication-binding.js";
import { ProjectMembershipService, projectMembershipGrantBucket, } from "./project-membership.js";
const transport = createGitHubHostTransport();
const operation = "link-task-project";
function projectScope(run, issue) {
    const policy = run.policy.repositoryNative;
    if (!policy?.project || !run.taskId || issue.repositoryId !== policy.repository.id)
        return undefined;
    const { statusField: _statusField, ...project } = policy.project;
    return { repository: policy.repository, repositoryVisibility: policy.visibility, taskId: run.taskId,
        targetRef: policy.targetRef, issue, project };
}
function actionDigest(run, grant) {
    return createHash("sha256").update(JSON.stringify({ operation, intentId: run.intentId, grant })).digest("hex");
}
export async function reconcileTaskProjectMembership(dataRoot, run, issue, host = transport.projectMembership) {
    const scope = projectScope(run, issue);
    if (!scope)
        return undefined;
    const service = new ProjectMembershipService(dataRoot, { host, async verifyCheckpoint() { return false; } });
    const result = await service.reconcileScope(scope);
    return result.state === "unassociated" ? undefined : result;
}
export function createProjectMembershipBindings(dataRoot, store, dependencies = { host: transport.projectMembership }) {
    const verifySource = dependencies.verifySource ?? localNativePublicationPolicyBlob;
    const verifyPolicy = dependencies.verifyPolicy ?? verifyLiveRepositoryNativePolicy;
    const resolveIssue = dependencies.resolveIssue ?? (async (run) => {
        const selector = (await store.intentRecord(run.intentId))?.externalTaskReference;
        if (!selector)
            return (await reconcilePublishedTaskIssue(dataRoot, run))?.issue;
        const observed = await readNativeTaskIssue(run, selector, transport.tasks.readIssue);
        if (observed.state !== "observed")
            return undefined;
        const { repository, number, nodeId } = observed.issue;
        return { repositoryId: repository.id, number, nodeId };
    });
    const matchingAuthority = async (run, digest) => {
        const { receipts } = await store.userAuthorizations({ projectRoot: run.projectRoot, intentId: run.intentId, operation });
        return receipts.filter(receipt => receipt.operation === operation && receipt.intentId === run.intentId &&
            receipt.source === "UserPromptSubmit" && receipt.repositoryNativeActionDigest === digest && /^[a-f0-9]{64}$/.test(receipt.id));
    };
    const prepare = async (selection) => {
        const run = await store.draftPublicationRun(selection.intentId, selection.sessionId);
        const policy = run.policy.repositoryNative;
        if (!policy?.project)
            return { result: { state: "local-only" } };
        if (policy.visibility === "private" && policy.project.visibility === "public") {
            return { result: { state: "blocked", reason: "visibility_separation" } };
        }
        const issue = await resolveIssue(run);
        const scope = issue && projectScope(run, issue);
        if (!scope || !issue)
            return { result: { state: "blocked", reason: "exact_task_issue_unavailable" } };
        const recovered = await reconcileTaskProjectMembership(dataRoot, run, issue, dependencies.host);
        return recovered ? { result: recovered } : { run, policy, scope };
    };
    return {
        async preview(selection) {
            const prepared = await prepare(selection);
            if ("result" in prepared)
                return prepared.result;
            const { run, policy, scope } = prepared;
            const blob = await verifySource(run, selection.checkpoint);
            if (!blob)
                return { state: "awaiting-verification" };
            if (!await verifyPolicy(policy, blob))
                return { state: "blocked", reason: "target_policy_unverified" };
            const actorId = await dependencies.host.readActor();
            const grant = { schemaVersion: 1, scope, checkpoint: selection.checkpoint, actorId };
            const digest = actionDigest(run, grant);
            return { state: "preview", read_only: true, scope, checkpoint: selection.checkpoint, actor_id: actorId,
                approval_digest: digest, authorization_instruction: `Approve project membership ${digest}` };
        },
        async link(selection) {
            const prepared = await prepare(selection);
            if ("result" in prepared)
                return prepared.result;
            const { run, scope } = prepared;
            const grant = { schemaVersion: 1, scope, checkpoint: selection.checkpoint, actorId: selection.actorId };
            const digest = actionDigest(run, grant);
            const receipts = await matchingAuthority(run, digest);
            const first = receipts.find(receipt => receipt.decision === "approve");
            if (!first)
                return { state: "denied", reason: "missing_project_membership_authority" };
            await putAuthorizedOnceExact(dataRoot, projectMembershipGrantBucket, first.id, grant);
            const service = new ProjectMembershipService(dataRoot, { host: dependencies.host, async verifyCheckpoint() {
                    const current = await store.draftPublicationRun(selection.intentId, selection.sessionId);
                    const policy = current.policy.repositoryNative;
                    const issue = await resolveIssue(current);
                    const currentScope = issue && projectScope(current, issue);
                    if (!policy || !currentScope || actionDigest(current, { ...grant, scope: currentScope }) !== digest)
                        return false;
                    const blob = await verifySource(current, selection.checkpoint);
                    if (!blob || !await verifyPolicy(policy, blob))
                        return false;
                    return (await matchingAuthority(current, digest)).at(-1)?.decision === "approve";
                } });
            return service.link({ mode: "repository-native", scope, checkpoint: grant.checkpoint, grantId: first.id });
        },
    };
}
