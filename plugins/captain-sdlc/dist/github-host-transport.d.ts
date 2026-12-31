import type { HostedMergeReceipt, HostedProvider, HostedPullRequest, HostedRepository } from "./hosted-squash.js";
import { type DraftPublicationHost } from "./draft-publication.js";
import { createGitHubNativeProjectReader } from "./github-native-project.js";
import type { ProjectMembershipHost } from "./project-membership.js";
import type { IssueProgressHost } from "./issue-progress.js";
import { type TaskEvidenceReader } from "./task-evidence.js";
import type { IssuePublicationHost } from "./issue-publication.js";
export interface GitHubPullRequest extends HostedPullRequest {
    state: "open" | "closed";
    draft: boolean;
    source: HostedPullRequest["source"] & {
        head: string;
    };
    target: HostedPullRequest["target"] & {
        repository: HostedRepository;
        head: string;
    };
}
export interface GitHubRepositoryObservation {
    repository: HostedRepository;
    branches: ReadonlyArray<{
        ref: string;
        head: string;
    }>;
    pulls: readonly GitHubPullRequest[];
    complete: boolean;
}
export type GitHubTaskVisibility = "public" | "private";
export interface GitHubIssueObservation {
    repository: HostedRepository;
    visibility: GitHubTaskVisibility;
    number: number;
    nodeId: string;
    title: string;
    body: string;
    state: "open" | "closed";
    locked: boolean;
    milestoneNumber: number | null;
}
export interface GitHubSquashRequest {
    repository: HostedRepository;
    number: number;
    sourceRef: string;
    targetRef: string;
    approvedHead: string;
    approvedBase?: string;
    beforeSubmit?: () => Promise<void>;
    nonce: string;
    commitTitle: string;
    commitMessage: string;
}
export interface GitHubHostTransport extends HostedProvider {
    readPullRequest(repository: HostedRepository, number: number): Promise<GitHubPullRequest>;
    readBranchHead(repository: HostedRepository, ref: string): Promise<string>;
    readCommitTree?(repository: HostedRepository, oid: string): Promise<string>;
    readTopicHead(repository: HostedRepository, ref: string): Promise<string | null>;
    listOpenPullRequests(repository: HostedRepository): Promise<GitHubPullRequest[]>;
    assertRequiredChecks(repository: HostedRepository, head: string, checks: readonly GitHubRequiredCheck[]): Promise<VerifiedGitHubCheck[]>;
    mergeSquash(request: GitHubSquashRequest): Promise<HostedMergeReceipt>;
}
export type GitHubRequiredCheck = {
    name: string;
    appId: number;
};
export type VerifiedGitHubCheck = GitHubRequiredCheck & {
    id: number;
    head: string;
};
export type GitHubInvocation = (args: string[], input?: string, signal?: AbortSignal) => Promise<{
    stdout: string;
    exitCode: number | null;
}>;
type GitHubActionsReadControl = {
    signal: AbortSignal;
    beforeRequest(): void;
    exhaustedRateLimit(): void;
};
export type GitHubActionsReader = {
    listRuns(start: string, end: string, page: number, perPage: number): Promise<unknown>;
    readRun(runId: number): Promise<unknown>;
    readAttempt(runId: number, attempt: number): Promise<unknown>;
    listJobs(runId: number, attempt: number, page: number, perPage: number): Promise<unknown>;
    listArtifacts(runId: number, page: number, perPage: number): Promise<unknown>;
    readWorkflowDefinition(path: string, revision: string): Promise<unknown>;
};
export declare const githubWorkflowPath: RegExp;
type GitHubEvidenceInvocation = (args: string[]) => Promise<{
    stdout: Buffer;
    exitCode: number | null;
}>;
export type GitHubHostErrorKind = "read" | "refused" | "indeterminate";
export declare class GitHubHostError extends Error {
    readonly kind: GitHubHostErrorKind;
    readonly status: number | undefined;
    constructor(kind: GitHubHostErrorKind, message: string, status?: number);
}
/**
 * The caller must bind this adapter to committed repository configuration and
 * persist the approved squash attempt before requesting a mutation.
 */
export declare function createGitHubHostTransport(invoke?: GitHubInvocation, invokeEvidence?: GitHubEvidenceInvocation): GitHubHostTransport & {
    openActionsRepository(repository: HostedRepository, control: GitHubActionsReadControl): Promise<GitHubActionsReader>;
    observeRepository(fullName: string): Promise<GitHubRepositoryObservation>;
    changeDraft(input: {
        repository: HostedRepository;
        pullNumber: number;
        sourceRef: string;
        targetRef: string;
        sourceHead: string;
        targetHead: string;
        mergeHead: string;
    }, effect: "ready" | "restore", authorize: () => Promise<boolean>): Promise<void>;
    draftReader(repository: HostedRepository): (args: string[]) => Promise<string>;
    draft: Omit<DraftPublicationHost, "pushRef">;
    tasks: {
        readIssue(repository: HostedRepository, number: number): Promise<GitHubIssueObservation>;
        readProject: ReturnType<typeof createGitHubNativeProjectReader>;
        readPolicyBlob(repository: HostedRepository, commit: string): Promise<{
            repository: HostedRepository;
            visibility: GitHubTaskVisibility;
            blob: string;
        }>;
    };
    issuePublication: IssuePublicationHost;
    issueProgress: IssueProgressHost;
    projectMembership: ProjectMembershipHost;
    evidenceReader(ref: string): TaskEvidenceReader;
};
export {};
