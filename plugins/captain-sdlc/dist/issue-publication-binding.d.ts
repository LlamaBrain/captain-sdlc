import { type IssuePublicationCheckpoint, type IssuePublicationHost, type IssuePublicationText } from "./issue-publication.js";
import { type LifecycleStore, type Run } from "./lifecycle.js";
import type { RepositoryNativePolicy } from "./repository-native-policy.js";
export type IssuePublicationSelection = {
    intentId: string;
    sessionId: string;
    checkpoint: IssuePublicationCheckpoint;
    publicText: IssuePublicationText;
};
type Dependencies = {
    host: IssuePublicationHost;
    verifySource?: typeof localNativePublicationPolicyBlob;
};
declare const defaultTransport: import("./github-host-transport.js").GitHubHostTransport & {
    openActionsRepository(repository: import("./hosted-squash.js").HostedRepository, control: {
        signal: AbortSignal;
        beforeRequest(): void;
        exhaustedRateLimit(): void;
    }): Promise<import("./github-host-transport.js").GitHubActionsReader>;
    observeRepository(fullName: string): Promise<import("./github-host-transport.js").GitHubRepositoryObservation>;
    changeDraft(input: {
        repository: import("./hosted-squash.js").HostedRepository;
        pullNumber: number;
        sourceRef: string;
        targetRef: string;
        sourceHead: string;
        targetHead: string;
        mergeHead: string;
    }, effect: "ready" | "restore", authorize: () => Promise<boolean>): Promise<void>;
    draftReader(repository: import("./hosted-squash.js").HostedRepository): (args: string[]) => Promise<string>;
    draft: Omit<import("./draft-publication.js").DraftPublicationHost, "pushRef">;
    tasks: {
        readIssue(repository: import("./hosted-squash.js").HostedRepository, number: number): Promise<import("./github-host-transport.js").GitHubIssueObservation>;
        readProject: ReturnType<typeof import("./github-native-project.js").createGitHubNativeProjectReader>;
        readPolicyBlob(repository: import("./hosted-squash.js").HostedRepository, commit: string): Promise<{
            repository: import("./hosted-squash.js").HostedRepository;
            visibility: import("./github-host-transport.js").GitHubTaskVisibility;
            blob: string;
        }>;
    };
    issuePublication: IssuePublicationHost;
    issueProgress: import("./issue-progress.js").IssueProgressHost;
    projectMembership: import("./project-membership.js").ProjectMembershipHost;
    evidenceReader(ref: string): import("./task-evidence.js").TaskEvidenceReader;
};
type PolicyRead = Pick<typeof defaultTransport, "readBranchHead"> & Pick<typeof defaultTransport.tasks, "readPolicyBlob">;
export declare function reconcilePublishedTaskIssue(dataRoot: string, run: Run, host?: IssuePublicationHost): Promise<import("./issue-publication.js").IssuePublicationResult | undefined>;
export declare function verifyLiveRepositoryNativePolicy(policy: RepositoryNativePolicy, blob: string, transport?: PolicyRead): Promise<boolean>;
export declare function capturedNativePolicyBlob(run: Run): Promise<string | undefined>;
export declare function localNativePublicationPolicyBlob(run: Run, selected: IssuePublicationCheckpoint): Promise<string | undefined>;
export declare function createIssuePublicationBindings(dataRoot: string, store: LifecycleStore, dependencies?: Dependencies & {
    verifyPolicy?: typeof verifyLiveRepositoryNativePolicy;
}): {
    preview(selection: IssuePublicationSelection): Promise<import("./issue-publication.js").IssuePublicationResult | {
        state: "blocked";
        reason: string;
        association: {
            state: "local_only" | "unavailable";
        } | {
            state: "blocked";
            reason: string;
        };
        issue?: undefined;
    } | {
        state: "existing-issue";
        issue: {
            repository: import("./hosted-squash.js").HostedRepository;
            number: number;
            nodeId: string;
            issueState: "open" | "closed";
        };
        reason?: undefined;
        association?: undefined;
    } | {
        state: "preview";
        read_only: boolean;
        scope: import("./issue-publication.js").IssuePublicationScope;
        checkpoint: IssuePublicationCheckpoint;
        public_text: IssuePublicationText;
        actor_id: number;
        approval_digest: string;
        authorization_instruction: string;
    }>;
    publish(selection: IssuePublicationSelection & {
        actorId: number;
    }): Promise<import("./issue-publication.js").IssuePublicationResult | {
        state: "blocked";
        reason: string;
        association: {
            state: "local_only" | "unavailable";
        } | {
            state: "blocked";
            reason: string;
        };
        issue?: undefined;
    } | {
        state: "existing-issue";
        issue: {
            repository: import("./hosted-squash.js").HostedRepository;
            number: number;
            nodeId: string;
            issueState: "open" | "closed";
        };
        reason?: undefined;
        association?: undefined;
    }>;
};
export {};
