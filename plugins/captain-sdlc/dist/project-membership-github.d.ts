import type { GitHubInvocation } from "./github-host-transport.js";
import type { GitHubNativeProjectObservation, GitHubNativeProjectRequest } from "./github-native-project.js";
import type { ProjectMembershipHost } from "./project-membership.js";
type ErrorKind = "read" | "refused" | "indeterminate";
type GitHubProjectMembershipDependencies = {
    invoke: GitHubInvocation;
    readActor(): Promise<number>;
    readProject(input: GitHubNativeProjectRequest): Promise<GitHubNativeProjectObservation>;
};
export declare class GitHubProjectMembershipError extends Error {
    readonly kind: ErrorKind;
    readonly status?: number | undefined;
    constructor(kind: ErrorKind, message: string, status?: number | undefined);
}
export declare function createGitHubProjectMembershipHost(dependencies: GitHubProjectMembershipDependencies): ProjectMembershipHost;
export {};
