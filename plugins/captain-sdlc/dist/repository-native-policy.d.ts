import type { GitHubIssueObservation, GitHubTaskVisibility } from "./github-host-transport.js";
import type { GitHubNativeProjectSelection } from "./github-native-project.js";
import type { HostedRepository } from "./hosted-squash.js";
import type { ExternalTaskReference } from "./lifecycle.js";
export type RepositoryNativeEvidencePolicy = {
    sourceRoots: readonly string[];
    maxSelectedBytes: number;
    maxRetainedBytes: number;
};
export type RepositoryNativeLineagePolicy = {
    manifestSha256: string;
    approvedPlan: {
        path: string;
        sha256: string;
    };
};
export type RepositoryNativePolicy = {
    schemaVersion: 1;
    repository: HostedRepository;
    visibility: GitHubTaskVisibility;
    targetRef: string;
    project?: GitHubNativeProjectSelection;
    evidence?: RepositoryNativeEvidencePolicy;
    lineage?: RepositoryNativeLineagePolicy;
};
export declare function readRepositoryNativePolicy(input: unknown): RepositoryNativePolicy | undefined;
export type ConfiguredTaskIssue<Observation = GitHubIssueObservation> = {
    state: "local_only" | "unavailable";
} | {
    state: "blocked";
    reason: "unsupported_issue_selector" | "provider_identity_changed";
} | {
    state: "observed";
    issue: Observation;
};
export declare function configuredTaskIssueNumber(policy: RepositoryNativePolicy, selector: ExternalTaskReference): number | undefined;
export declare function configuredIssueTaskId(policy: RepositoryNativePolicy, selector: ExternalTaskReference): string | undefined;
export declare function readConfiguredTaskIssue<Observation extends Pick<GitHubIssueObservation, "repository" | "visibility" | "number">>(policy: RepositoryNativePolicy | undefined, selector: ExternalTaskReference, readIssue: (repository: HostedRepository, number: number) => Promise<Observation>): Promise<ConfiguredTaskIssue<Observation>>;
