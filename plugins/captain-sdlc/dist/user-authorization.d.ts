export type ExternalRetirementSelection = {
    source_worktree: string;
    source_head: string;
    target_worktree: string;
    target_branch: string;
    integrated_head: string;
    evidence_paths?: string[];
};
export type MergeSupersessionSelection = {
    mergeId: string;
    revision: number;
    integratedHead: string;
    pullRequest?: {
        number: number;
        repository: string;
    };
    archivedReplacement?: {
        archivedRef: string;
        archivedHead: string;
        replacementHead: string;
        historicalCommonGitDir: string;
        repositoryId: number;
    };
};
export type UserAuthorization = {
    operation: "implement" | "resume" | "commit" | "merge" | "supersede-merge-prep" | "external-worktree-retirement" | "publish-draft" | "publish-task-issue" | "link-task-project" | "publish-task-evidence" | "publish-issue-progress";
    decision: "approve" | "revoke";
    targetBranch?: string;
    requestedSourceBranch?: string;
    quote: string;
    supersession?: MergeSupersessionSelection;
    externalRetirement?: ExternalRetirementSelection;
    draftPublicationDigest?: string;
    issuePublicationDigest?: string;
    repositoryNativeActionDigest?: string;
};
export type AuthorizationReceipt = UserAuthorization & {
    schemaVersion: 1;
    id: string;
    source: "UserPromptSubmit" | "client-adapter";
    sessionId: string;
    turnId: string;
    instructionIndex: number;
    supplementId?: string;
    sourceRequestId?: string;
    instructionSequence?: number;
    intentId?: string;
    taskId?: string;
    projectRoot: string;
    commonGitDir: string;
    sourceBranch: string;
    recordedAt: string;
};
type RecordInput = {
    projectRoot: string;
    sessionId: string;
    turnId: string;
    prompt: string;
    intentId?: string;
    taskId?: string;
    supplementId?: string;
    sourceRequestId?: string;
    recordedAt?: string;
    instructionSequence?: number;
    source: AuthorizationReceipt["source"];
};
export type AuthorizationQuery = {
    projectRoot: string;
    sessionId?: string;
    intentId?: string;
    operation?: UserAuthorization["operation"];
    targetBranch?: string;
    sourceBranch?: string;
    externalRetirement?: ExternalRetirementSelection;
    issueProgressDigest?: string;
};
/** Only the user's own instruction lines can affect either task scope or operation consent. */
export declare function directInstructionLines(prompt: string): string[];
export declare function parseUserAuthorizations(prompt: string): UserAuthorization[];
export declare function recordUserAuthorizations(data: string, input: RecordInput): Promise<AuthorizationReceipt[]>;
export declare function userAuthorizationStatus(data: string, query: AuthorizationQuery): Promise<{
    receipts: AuthorizationReceipt[];
    guidance: string;
}>;
export {};
