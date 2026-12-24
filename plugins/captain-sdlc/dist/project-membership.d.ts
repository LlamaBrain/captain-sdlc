import type { GitHubNativeProjectObservation, GitHubNativeProjectRequest, GitHubNativeProjectSelection } from "./github-native-project.js";
import type { HostedRepository } from "./hosted-squash.js";
import type { IssuePublicationCheckpoint } from "./issue-publication.js";
import type { IssueIdentity } from "./task-association.js";
type Project = Omit<GitHubNativeProjectSelection, "statusField">;
export type ProjectMembershipScope = {
    repository: HostedRepository;
    repositoryVisibility: "public" | "private";
    taskId: string;
    targetRef: string;
    issue: IssueIdentity;
    project: Project;
};
export type ProjectMembershipGrant = {
    schemaVersion: 1;
    scope: ProjectMembershipScope;
    checkpoint: IssuePublicationCheckpoint;
    actorId: number;
};
export type ProjectMembershipRequest = {
    mode?: "local-only" | "repository-native";
    scope: ProjectMembershipScope;
    checkpoint: IssuePublicationCheckpoint;
    grantId: string;
};
type ProjectMutationBinding = {
    scope: ProjectMembershipScope;
    actorId: number;
};
export interface ProjectMembershipHost {
    readActor(): Promise<number>;
    observe(request: GitHubNativeProjectRequest): Promise<GitHubNativeProjectObservation>;
    /** Verify the acting account and the exact Project's current update permission. */
    canAdd(input: ProjectMutationBinding): Promise<boolean>;
    /** Revalidate the binding and send one addProjectV2ItemById, without retrying an uncertain response. */
    addProjectV2ItemById(input: ProjectMutationBinding & {
        clientMutationId: string;
    }): Promise<void>;
}
export interface ProjectMembershipDependencies {
    host: ProjectMembershipHost;
    /** Verify current local ownership, signed grant liveness, and the exact clean checkpoint. */
    verifyCheckpoint(request: Readonly<ProjectMembershipRequest>): Promise<boolean>;
}
type MembershipState = "local-only" | "awaiting-verification" | "denied" | "pending" | "blocked" | "linked";
export type ProjectMembershipResult = {
    state: MembershipState;
    operationId?: string;
    reason?: string;
    itemNodeId?: string;
    archived?: boolean;
    source?: "preexisting" | "readback";
};
export declare const projectMembershipGrantBucket = "project-membership-grants";
export declare const projectMembershipAttemptBucket = "project-membership-attempts";
export declare const projectMembershipReceiptBucket = "project-membership-receipts";
/** Authorize an exact membership effect. Project field values remain human-owned observations. */
export declare class ProjectMembershipService {
    private readonly dataRoot;
    private readonly dependencies;
    constructor(dataRoot: string, dependencies: ProjectMembershipDependencies);
    /** Recover the original signed attempt with a remote read only. */
    reconcileScope(input: ProjectMembershipScope): Promise<ProjectMembershipResult | {
        state: "unassociated";
        operationId?: never;
        itemNodeId?: never;
        archived?: never;
    }>;
    link(input: ProjectMembershipRequest): Promise<ProjectMembershipResult>;
    private readAttempt;
    private verifyActor;
    private observe;
    private reconcile;
}
export {};
