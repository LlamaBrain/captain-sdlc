import { type GitHubRepositoryObservation } from "./github-host-transport.js";
import type { RepositoryHostedSnapshot } from "./repository-audit.js";
export declare function makeHostedContinuityObserver(read: (fullName: string) => Promise<GitHubRepositoryObservation>, now?: () => number): (fullName: string) => Promise<RepositoryHostedSnapshot>;
export declare function observeHostedContinuity(checkout: string, enabled: boolean): Promise<RepositoryHostedSnapshot>;
