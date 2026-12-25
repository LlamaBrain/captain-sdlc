import type { HostedRepository } from "./hosted-squash.js";
import type { IssueIdentity } from "./task-association.js";
type Visibility = "public" | "private";
export type IssuePublicationScope = {
    repository: HostedRepository;
    visibility: Visibility;
    taskId: string;
    targetRef: string;
};
export type IssuePublicationCheckpoint = {
    head: string;
    tree: string;
    commandSha256: string;
};
export type IssuePublicationText = {
    title: string;
    body: string;
};
export type IssuePublicationRequest = {
    mode?: "local-only" | "repository-native";
    scope: IssuePublicationScope;
    checkpoint: IssuePublicationCheckpoint;
    publicText: IssuePublicationText;
    grantId: string;
};
export type IssuePublicationGrant = {
    schemaVersion: 1;
    scope: IssuePublicationScope;
    checkpoint: IssuePublicationCheckpoint;
    actorId: number;
    textSha256: string;
};
type IssuePublicationContext = {
    repository: HostedRepository;
    visibility: Visibility;
    actorId: number;
};
export type PublishedIssue = IssuePublicationContext & IssuePublicationText & {
    number: number;
    nodeId: string;
    state: "open" | "closed";
};
export interface IssuePublicationHost {
    readContext(repository: HostedRepository): Promise<IssuePublicationContext>;
    /** Include all states and every possible match, including copied or malformed correlations. */
    listIssues(repository: HostedRepository, correlation: string): Promise<{
        complete: boolean;
        issues: readonly PublishedIssue[];
    }>;
    readIssue(repository: HostedRepository, number: number): Promise<PublishedIssue>;
    createIssue(input: IssuePublicationContext & IssuePublicationText): Promise<void>;
}
export interface IssuePublicationDependencies {
    host: IssuePublicationHost;
    /** Check signed verification, active ownership, and the current exact clean checkpoint. */
    verifyCheckpoint(request: Readonly<IssuePublicationRequest>): Promise<boolean>;
}
type PublicationState = "local-only" | "awaiting-verification" | "pending" | "denied" | "offline" | "blocked" | "open" | "closed";
export type IssuePublicationResult = {
    state: PublicationState;
    operationId?: string;
    issue?: IssueIdentity;
    reason?: string;
};
export type PublishedIssueTaskSelector = Pick<IssuePublicationScope, "repository" | "visibility" | "targetRef"> & {
    number: number;
};
export declare const issuePublicationGrantBucket = "issue-publication-grants";
export declare const issuePublicationAttemptBucket = "issue-publication-attempts";
export declare const issuePublicationReceiptBucket = "issue-publication-receipts";
export declare function issuePublicationTextDigest(text: IssuePublicationText): string;
export declare function issuePublicationCorrelation(body: string): string | null;
/** Resolve a historical Captain publication using only its exact signed local authority. */
export declare function lookupPublishedIssueTask(dataRoot: string, selector: PublishedIssueTaskSelector): Promise<{
    taskId: string;
    nodeId: string;
} | undefined>;
/** Project an already verified publication without contacting GitHub. */
export declare function readPublishedTaskIssue(dataRoot: string, scope: IssuePublicationScope): Promise<IssueIdentity | undefined>;
export declare class IssuePublicationService {
    private readonly dataRoot;
    private readonly dependencies;
    constructor(dataRoot: string, dependencies: IssuePublicationDependencies);
    reconcileScope(scope: IssuePublicationScope): Promise<IssuePublicationResult | {
        state: "unassociated";
        issue?: never;
        operationId?: never;
    }>;
    publish(input: IssuePublicationRequest): Promise<IssuePublicationResult>;
    private readContext;
    private list;
    private reconcile;
}
export {};
