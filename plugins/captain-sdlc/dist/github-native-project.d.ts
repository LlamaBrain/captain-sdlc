import type { GitHubInvocation } from "./github-host-transport.js";
import type { HostedRepository } from "./hosted-squash.js";
import type { IssueIdentity } from "./task-association.js";
type Visibility = "public" | "private";
export type GitHubNativeProjectStatusField = {
    nodeId: string;
    name: string;
    allowedOptionIds: readonly string[];
};
export type GitHubNativeProjectSelection = {
    ownerType: "user" | "organization";
    ownerLogin: string;
    number: number;
    nodeId: string;
    visibility: Visibility;
    statusField?: GitHubNativeProjectStatusField;
};
export type GitHubNativeProjectRequest = {
    repository: HostedRepository;
    repositoryVisibility: Visibility;
    issue: IssueIdentity;
    project?: GitHubNativeProjectSelection;
};
type ProjectSelection = {
    projectNodeId: string;
    projectVisibility: Visibility;
};
type ProjectStatus = {
    state: "not-configured";
} | {
    state: "unset";
    fieldNodeId: string;
} | {
    state: "observed";
    fieldNodeId: string;
    optionId: string;
} | {
    state: "unavailable";
    reason: string;
};
export type GitHubNativeProjectObservation = {
    state: "disabled";
} | {
    state: "pending" | "blocked";
    reason: string;
} | ({
    state: "not-linked";
} & ProjectSelection) | ({
    state: "linked";
    itemNodeId: string;
    archived: boolean;
    status: ProjectStatus;
} & ProjectSelection);
/** Observations carry no lifecycle authority and never change Project membership or fields. */
export declare function createGitHubNativeProjectReader(invoke: GitHubInvocation): (input?: GitHubNativeProjectRequest) => Promise<GitHubNativeProjectObservation>;
export {};
