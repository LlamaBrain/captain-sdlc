export type UserRequestSourceInput = {
    projectRoot: string;
    sessionId: string;
    turnId: string;
    prompt: string;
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
/** Verify observed children without assigning historical sources new positions. */
export declare function readDispatchInstructions(data: string, source: UserRequestSourceReceipt): Promise<{
    id: string;
    sourceId: string;
    text: string;
    holdOnly?: boolean;
}[] | undefined>;
/** A new message in a live turn is evidence, never a replacement request or a grant. */
export declare function recordPromptSubmission(data: string, input: UserRequestSourceInput): Promise<{
    source: UserRequestSourceReceipt;
    supplementId?: undefined;
} | {
    source: UserRequestSourceReceipt;
    supplementId: string;
}>;
