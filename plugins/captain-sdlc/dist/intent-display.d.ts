export declare function safeTaskTitle(title: unknown): string | undefined;
export declare function formatIntentDisplay(input: {
    intentId: string;
    projectRoot: string;
    taskId?: string;
    taskTitle?: string;
    milestone?: string;
}): {
    intent_id: string;
    short_id: string;
    project: string;
    title: string;
    milestone: string | undefined;
    label: string;
};
export declare function namedIntentBranch(intentId: string, title: string): string;
export declare const intentBranchDisambiguator: (intentId: string) => string;
export declare const isNamedIntentBranch: (branch: string, reserved: string) => boolean;
export declare function newIntentDisplay(intentId: string, taskId?: string, explicitTitle?: string, milestone?: string): {
    milestone?: string | undefined;
    taskTitle: string;
    generatedBranch: string;
};
