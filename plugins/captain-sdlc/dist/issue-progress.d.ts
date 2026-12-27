import type { HostedRepository } from "./hosted-squash.js";
import type { IssuePublicationHost, IssuePublicationScope } from "./issue-publication.js";
import type { IssueIdentity } from "./task-association.js";
export type IssueProgressScope = IssuePublicationScope & {
    issue: IssueIdentity;
};
export type IssueProgressEvent = {
    runId: string;
    revision: number;
    sha256: string;
};
export type IssueProgressGrant = {
    schemaVersion: 1;
    scope: IssueProgressScope;
    event: IssueProgressEvent;
    actorId: number;
    bodySha256: string;
};
export type IssueProgressRequest = {
    mode?: "local-only" | "repository-native";
    scope: IssueProgressScope;
    event: IssueProgressEvent;
    grantId: string;
    publicBody: string;
};
type IssueProgressSubject = {
    repository: HostedRepository;
    visibility: IssueProgressScope["visibility"];
    number: number;
    nodeId: string;
    state: "open" | "closed";
    locked?: boolean;
};
export type IssueProgressComment = {
    id: number;
    actorId: number;
    repository: HostedRepository;
    issue: IssueIdentity;
    body: string;
};
export interface IssueProgressHost {
    readContext: IssuePublicationHost["readContext"];
    readIssue(repository: HostedRepository, number: number): Promise<IssueProgressSubject>;
    /** Search for the raw token across a complete, bounded discussion, including malformed or copied markers. */
    listComments(scope: IssueProgressScope, correlation: string): Promise<{
        complete: boolean;
        comments: readonly IssueProgressComment[];
    }>;
    readComment(scope: IssueProgressScope, commentId: number): Promise<IssueProgressComment>;
    /** Recheck the approved actor and open issue before a single POST. Never retransmit an uncertain request. */
    appendComment(input: {
        scope: IssueProgressScope;
        actorId: number;
        body: string;
        correlation: string;
    }): Promise<void>;
}
export interface IssueProgressDependencies {
    host: IssueProgressHost;
    /** Verify current ownership, issue association, authorization liveness and the exact signed lifecycle event. */
    verifyEvent(request: Readonly<IssueProgressRequest>): Promise<boolean>;
    /** Index the signed attempt for lifecycle discovery before any external write. */
    indexAttempt?(event: IssueProgressEvent): Promise<void>;
}
type ProgressState = "local-only" | "unassociated" | "closed" | "blocked" | "denied" | "offline" | "pending" | "posted";
export type IssueProgressResult = {
    state: ProgressState;
    operationId?: string;
    commentId?: number;
    reason?: string;
};
export declare const issueProgressGrantBucket = "issue-progress-grants";
export declare const issueProgressAttemptBucket = "issue-progress-attempts";
export declare const issueProgressReceiptBucket = "issue-progress-receipts";
export declare function issueProgressBodyDigest(body: string): string;
/** Publish an approved lifecycle projection without editing issue fields or any existing comment. */
export declare class IssueProgressService {
    private readonly dataRoot;
    private readonly dependencies;
    constructor(dataRoot: string, dependencies: IssueProgressDependencies);
    reconcileScope(input: IssueProgressScope, signedEvent: IssueProgressEvent): Promise<IssueProgressResult>;
    publish(input: IssueProgressRequest): Promise<IssueProgressResult>;
    private assertAttempt;
    private readAttempt;
    private verifyRemote;
    private list;
    private reconcile;
}
export {};
