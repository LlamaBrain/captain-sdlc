import { localNativePublicationPolicyBlob, verifyLiveRepositoryNativePolicy } from "./issue-publication-binding.js";
import type { IssuePublicationCheckpoint } from "./issue-publication.js";
import type { LifecycleStore, Run } from "./lifecycle.js";
import { type ProjectMembershipHost, type ProjectMembershipScope } from "./project-membership.js";
import type { IssueIdentity } from "./task-association.js";
type Selection = {
    intentId: string;
    sessionId: string;
    checkpoint: IssuePublicationCheckpoint;
};
type Dependencies = {
    host: ProjectMembershipHost;
    resolveIssue?: (run: Run) => Promise<IssueIdentity | undefined>;
    verifySource?: typeof localNativePublicationPolicyBlob;
    verifyPolicy?: typeof verifyLiveRepositoryNativePolicy;
};
export declare function reconcileTaskProjectMembership(dataRoot: string, run: Run, issue: IssueIdentity, host?: ProjectMembershipHost): Promise<import("./project-membership.js").ProjectMembershipResult | undefined>;
export declare function createProjectMembershipBindings(dataRoot: string, store: LifecycleStore, dependencies?: Dependencies): {
    preview(selection: Selection): Promise<import("./project-membership.js").ProjectMembershipResult | {
        state: "preview";
        read_only: boolean;
        scope: ProjectMembershipScope;
        checkpoint: IssuePublicationCheckpoint;
        actor_id: number;
        approval_digest: string;
        authorization_instruction: string;
    } | undefined>;
    link(selection: Selection & {
        actorId: number;
    }): Promise<import("./project-membership.js").ProjectMembershipResult | undefined>;
};
export {};
