import { capturedNativePolicyBlob, verifyLiveRepositoryNativePolicy } from "./issue-publication-binding.js";
import { type IssueProgressEvent, type IssueProgressHost, type IssueProgressResult, type IssueProgressScope } from "./issue-progress.js";
import { type LifecycleStore, type Run } from "./lifecycle.js";
import type { IssueIdentity } from "./task-association.js";
type Selection = {
    intentId: string;
    sessionId: string;
    publicBody: string;
};
type Dependencies = {
    host: IssueProgressHost;
    resolveIssue?: (run: Run) => Promise<IssueIdentity | undefined>;
    readPolicyBlob?: typeof capturedNativePolicyBlob;
    verifyPolicy?: typeof verifyLiveRepositoryNativePolicy;
};
export declare function reconcileTaskIssueProgress(root: string, run: Run, issue: IssueIdentity, host: IssueProgressHost): Promise<IssueProgressResult[] | undefined>;
export declare function createIssueProgressBindings(root: string, store: LifecycleStore, dependencies: Dependencies): {
    preview(selection: Selection): Promise<{
        state: "local-only";
        reason?: undefined;
    } | {
        state: "blocked";
        reason: string;
    } | {
        state: "closed";
        reason: string;
        read_only?: undefined;
        scope?: undefined;
        event?: undefined;
        public_body?: undefined;
        actor_id?: undefined;
        approval_digest?: undefined;
        authorization_instruction?: undefined;
    } | {
        state: "preview";
        read_only: boolean;
        scope: IssueProgressScope;
        event: IssueProgressEvent;
        public_body: string;
        actor_id: number;
        approval_digest: string;
        authorization_instruction: string;
        reason?: undefined;
    }>;
    publish(selection: Selection & {
        actorId: number;
    }): Promise<IssueProgressResult | {
        state: "local-only";
        reason?: undefined;
    } | {
        state: "blocked";
        reason: string;
    }>;
};
export {};
