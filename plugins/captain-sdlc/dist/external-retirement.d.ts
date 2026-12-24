import { type ExternalRetirementSelection } from "./user-authorization.js";
export type ExternalRetirementRequest = ExternalRetirementSelection & ({
    user_authorization: string;
    authorization_id?: never;
} | {
    authorization_id: string;
    user_authorization?: never;
});
type Recovery = {
    operation_id: string;
    state: "complete" | "blocked";
    reason?: string;
    next_action?: string;
    evidence_root?: string;
};
/** This explicit operator entry records an existing authorization and positive integration. It performs no cleanup. */
export declare function recordExternalRetirement(dataRoot: string, request: ExternalRetirementRequest): Promise<{
    operation_id: string;
    state: "complete";
} | {
    operation_id: string;
    state: "pending";
}>;
/** Start from an existing retained checkout. Importing an obligation is a separate operator action. */
export declare function resumeExternalRetirements(dataRoot: string, invocation: string, commonGitDir: string, selectedTask?: string): Promise<Recovery[]>;
export {};
