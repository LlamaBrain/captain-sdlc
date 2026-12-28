export type Permit = {
    sessionId: string;
    turnId?: string;
    worktreePath: string;
    phase: string;
    intentId?: string;
    frozenPlanPaths?: string[];
};
export type MutationInput = {
    toolName: string;
    cwd: string;
    sessionId: string;
    permit: Permit | null;
    toolArgs?: Record<string, unknown>;
    command?: string;
    intentId?: string;
    diagnosticsScript?: string;
    codexExecutable?: string;
};
export declare function mutationDecision(input: MutationInput): {
    allow: boolean;
    reason?: string;
};
export declare function frozenPlanMutationReason(input: MutationInput): string | undefined;
export declare const repositoryDiagnosticOptions: {
    readonly audit: {
        readonly hosted: {
            readonly type: "boolean";
        };
        readonly "inventory-root": {
            readonly type: "string";
            readonly multiple: true;
        };
        readonly "target-ref": {
            readonly type: "string";
        };
        readonly "session-id": {
            readonly type: "string";
        };
        readonly checkout: {
            readonly type: "string";
        };
    };
    readonly reconcile: {
        readonly hosted: {
            readonly type: "boolean";
        };
        readonly "inventory-root": {
            readonly type: "string";
            readonly multiple: true;
        };
        readonly "target-ref": {
            readonly type: "string";
        };
        readonly "session-id": {
            readonly type: "string";
        };
        readonly checkout: {
            readonly type: "string";
        };
    };
    readonly "diagnose-target": {
        readonly "source-ref": {
            readonly type: "string";
            readonly multiple: true;
        };
        readonly "target-ref": {
            readonly type: "string";
        };
        readonly "session-id": {
            readonly type: "string";
        };
        readonly checkout: {
            readonly type: "string";
        };
    };
    readonly "lookup-intent": {
        readonly query: {
            readonly type: "string";
        };
        readonly checkout: {
            readonly type: "string";
        };
    };
};
export declare function repositoryDiagnosticsSelection(command: string, installedScript?: string): {
    checkout: string;
    inventoryRoots: string[];
} | undefined;
