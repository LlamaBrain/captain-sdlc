export type HostedRepository = {
    id: number;
    fullName: string;
};
export type HostedPullRequest = {
    number: number;
    merged: boolean;
    landed: string | null;
    source: {
        repository: HostedRepository | null;
        ref: string;
        head: string | null;
    };
    target: {
        repository: HostedRepository | null;
        ref: string;
    };
};
/** Implemented by the authenticated transport, never populated from user-supplied API payloads. */
export interface HostedProvider {
    readPullRequest(repository: HostedRepository, number: number): Promise<HostedPullRequest>;
    readBranchHead(repository: HostedRepository, ref: string): Promise<string | null>;
}
type HostedMergeIdentity = {
    method: 'squash';
    repository: HostedRepository;
    pullRequest: number;
    sourceHead: string;
};
export type HostedMergeReceipt = HostedMergeIdentity & {
    landed: string;
};
export type HostedMergeAttempt = HostedMergeIdentity & {
    nonce: string;
};
type HostedApprovedScope = {
    repository: HostedRepository;
    number: number;
    sourceRef: string;
    targetRef: string;
    approvedHead: string;
    approvedBase: string;
    sourceBase: string;
    approvedPaths: readonly string[];
};
/** Caller obtains the approved scope and method evidence from authenticated signed records. */
export type HostedSquashRequest = HostedApprovedScope & ({
    mergeReceipt: HostedMergeReceipt;
    mergeAttempt?: HostedMergeAttempt;
} | {
    mergeReceipt?: undefined;
    mergeAttempt: HostedMergeAttempt;
});
export type HostedSquashProof = Omit<HostedApprovedScope, 'approvedPaths'> & {
    kind: 'hosted-squash';
    landed: string;
    landedParent: string;
    targetHead: string;
    paths: string[];
    methodEvidence?: 'merge-body-correlation';
};
/**
 * Verify an authorized hosted squash against present local Git objects and trusted host reads.
 * request is bound by the caller to signed Prep/merge authority, including the receipt's method.
 * provider is the repository's authenticated adapter. It must retrieve the live PR and destination.
 * This verifier runs no merge/push/ref operation against the repository or remote.
 */
export declare function verifyHostedSquash(repo: string, request: HostedSquashRequest, provider: HostedProvider): Promise<HostedSquashProof>;
export {};
