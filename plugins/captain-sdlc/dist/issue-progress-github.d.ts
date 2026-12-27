import type { HostedRepository } from "./hosted-squash.js";
import type { IssueProgressHost } from "./issue-progress.js";
type JsonObject = Record<string, unknown>;
type ErrorKind = "read" | "refused" | "indeterminate";
type IssueSubject = Awaited<ReturnType<IssueProgressHost["readIssue"]>> & {
    locked: boolean;
};
export type GitHubIssueProgressDependencies = {
    api(method: "GET" | "POST", endpoint: string, body?: JsonObject): Promise<unknown>;
    readIssue(repository: HostedRepository, number: number): Promise<IssueSubject>;
    readContext: IssueProgressHost["readContext"];
};
export declare class GitHubIssueProgressHostError extends Error {
    readonly kind: ErrorKind;
    readonly status?: number | undefined;
    constructor(kind: ErrorKind, message: string, status?: number | undefined);
}
/** Official issue-comment REST routes only. The caller owns the signed attempt and independent receipt. */
export declare function createGitHubIssueProgressHost(dependencies: GitHubIssueProgressDependencies): IssueProgressHost;
export {};
