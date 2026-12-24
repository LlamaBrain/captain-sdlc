import type { ChildProcessByStdio } from "node:child_process";
import type { Readable, Writable } from "node:stream";
export interface ExactTopicRef {
    ref: string;
    expectedHead: string;
}
export type TopicRefLocation = "local" | "remote";
export interface TopicRefAuthority {
    integrationVerified: boolean;
    allowed: boolean;
    detail?: string;
}
/** Recheck signed integration, policy, leases and dependent refs at the given exact binding. */
export type AuthorizeTopicRefRetirement = (location: TopicRefLocation, selection: Readonly<ExactTopicRef>) => Promise<TopicRefAuthority>;
/** Both Git capabilities must be bound to the same retained checkout and safe configuration. */
export interface TopicRefGit {
    run(args: string[]): Promise<string>;
    start(args: string[]): ChildProcessByStdio<Writable, Readable, Readable | null>;
}
export interface ExactRemoteDeletion {
    lease: `--force-with-lease=${string}`;
    refspec: `:${string}`;
}
/** Binds both actions to the same authenticated, approved remote. */
export interface TopicRefRemote {
    readHead(ref: string): Promise<string | null>;
    /** Run git push with the explicit lease and deletion refspec, through the bound host. */
    deleteWithLease(command: ExactRemoteDeletion): Promise<void>;
}
export type TopicRefBlocker = "protected-ref" | "integration-unverified" | "authority-blocked" | "authority-unavailable" | "checked-out" | "symbolic-ref" | "head-changed" | "ref-unverified" | "deletion-refused" | "deletion-unverified";
export type TopicRefRetirementResult = ({
    state: "retired" | "already-absent";
} | {
    state: "blocked";
    reason: TopicRefBlocker;
    observedHead?: string;
    detail?: string;
}) & ExactTopicRef & {
    location: TopicRefLocation;
};
export declare function retireLocalTopicRef(selection: ExactTopicRef, authorize: AuthorizeTopicRefRetirement, git: TopicRefGit): Promise<TopicRefRetirementResult>;
export declare function retireRemoteTopicRef(selection: ExactTopicRef, authorize: AuthorizeTopicRefRetirement, remote: TopicRefRemote): Promise<TopicRefRetirementResult>;
