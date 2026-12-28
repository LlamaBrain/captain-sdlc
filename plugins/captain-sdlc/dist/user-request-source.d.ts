export type UserRequestSourceInput = {
    projectRoot: string;
    sessionId: string;
    turnId: string;
    prompt: string;
    eventId?: string;
    requestKind?: "instruction" | "goal";
    source: "UserPromptSubmit";
};
export type UserRequestSourceQuery = {
    projectRoot: string;
    sessionId: string;
    turnId: string;
    sourceId?: string;
};
export type UserRequestSourceReceipt = {
    schemaVersion: 1;
    id: string;
    eventId?: string;
    parentSourceId?: string;
    instructionSequence?: number;
    originalText: string;
    commonGitDir: string;
    source: "UserPromptSubmit";
    sessionId: string;
    turnId: string;
    requestKind?: "instruction" | "goal";
    recordedAt: string;
};
export declare function readUserRequestSource(data: string, query: UserRequestSourceQuery): Promise<UserRequestSourceReceipt | undefined>;
export declare function recordUserRequestSource(data: string, input: UserRequestSourceInput): Promise<UserRequestSourceReceipt>;
/** Publish each instruction once. Clients without message ids deduplicate exact text within the turn. */
export declare function recordPromptSubmission(data: string, input: UserRequestSourceInput): Promise<{
    source: UserRequestSourceReceipt;
    supplementId?: undefined;
} | {
    source: UserRequestSourceReceipt;
    supplementId: string;
}>;
export declare function hookIntentId(sourceId: string): string;
