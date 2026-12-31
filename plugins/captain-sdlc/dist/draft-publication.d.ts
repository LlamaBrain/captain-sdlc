import type { DraftBaseline, DraftReadback, DraftWriteInput } from "./draft-actions.js";
import type { HostedRepository } from "./hosted-squash.js";
export type DraftPublicationScope = {
    intentId: string;
    commonGitDir: string;
    repository: HostedRepository;
    sourceRef: string;
    targetRef: string;
};
export type DraftPublicationText = {
    title: string;
    scope: string;
    acceptance: string[];
    nextAction: string;
};
export type DraftPublicationRequest = {
    scope: DraftPublicationScope;
    sourceHead: string;
    targetHead: string;
    expectedRemoteHead: string | null;
    mode: "solo" | "manual" | "local-only";
    publicText: DraftPublicationText;
    existingPullNumber?: number;
};
export type DraftPublicationEffect = "push" | "create" | "comment" | "bind";
export type DraftCheckpoint = {
    progress: "implementing" | "verification-failed" | "paused" | "resumed" | "verified" | "handoff";
    verifiedHead: string | null;
    blocker?: string;
};
export type DraftPublicationPull = {
    number: number;
    repository: HostedRepository;
    sourceRepository: HostedRepository | null;
    sourceRef: string;
    targetRef: string;
    sourceHead: string;
    targetHead: string;
    state: "open" | "closed";
    draft: boolean;
    correlation: string | null;
    body: string;
};
export type DraftPublicationComment = {
    id: number;
    correlation: string | null;
    body: string;
};
export interface DraftPublicationHost {
    readRef(repository: HostedRepository, ref: string): Promise<string | null>;
    listPulls(repository: HostedRepository, sourceRef: string, targetRef: string): Promise<{
        complete: boolean;
        pulls: DraftPublicationPull[];
    }>;
    /** Publish exactly this commit against the expected remote ref, including an absent ref selector. */
    pushRef(input: {
        repository: HostedRepository;
        ref: string;
        head: string;
        expectedHead: string | null;
    }): Promise<void>;
    createDraft(input: {
        repository: HostedRepository;
        sourceRef: string;
        targetRef: string;
        sourceHead: string;
        targetHead: string;
        title: string;
        body: string;
        correlation: string;
    }): Promise<DraftPublicationPull>;
    listComments(repository: HostedRepository, pullNumber: number): Promise<{
        complete: boolean;
        comments: DraftPublicationComment[];
    }>;
    appendComment(input: {
        repository: HostedRepository;
        pullNumber: number;
        body: string;
        correlation: string;
    }): Promise<DraftPublicationComment>;
}
export interface DraftPublicationDependencies {
    actions?: {
        before(input: DraftWriteInput): Promise<DraftBaseline>;
        after(input: DraftWriteInput, baseline: DraftBaseline): Promise<DraftReadback>;
    };
    host: DraftPublicationHost;
    /** Check the authoritative run/lease, owned source, current pins, and the substantive commit. */
    inspectLocal(request: Readonly<DraftPublicationRequest>): Promise<{
        owned: boolean;
        hasChanges: boolean;
        sourceHead: string;
        targetHead: string;
        containsExpectedRemoteHead: boolean;
    }>;
    verifySourcePublication?(request: Readonly<DraftPublicationRequest>): Promise<boolean>;
    /** Return current signed policy/authorization identity for the exact effect, or null. */
    authorize(request: Readonly<DraftPublicationRequest>, effect: DraftPublicationEffect, checkpoint?: Readonly<DraftCheckpoint>): Promise<string | null>;
}
type DraftPublicationState = "local-only" | "awaiting-first-commit" | "unpushed" | "offline" | "denied" | "uncertain" | "blocked" | "draft" | "ready";
export type DraftPublicationResult = {
    state: DraftPublicationState;
    localHead: string;
    targetHead: string;
    pullNumber?: number;
    publishedHead?: string;
    verifiedHead?: string;
    receipt?: string;
    reason?: string;
};
export type SignedDraftPublication = {
    schemaVersion: 1;
    scope: DraftPublicationScope;
    revision: number;
    previousDigest: string | null;
    pullNumber: number;
    publishedHead: string;
    targetHead: string;
    state: "draft" | "ready";
    authority: string;
    observedAt: string;
};
export type SignedDraftAttemptFinding = {
    scope: DraftPublicationScope;
    effect: Exclude<DraftPublicationEffect, "bind">;
    attemptId: string;
    sourceHead: string;
    targetHead: string;
    expectedRemoteHead: string | null;
    state: "pending" | "confirmed";
    pullNumber?: number;
    receipt?: string;
};
export declare function draftPublicationCorrelation(body: string): string | null;
/** Read existing publication authority without contacting the host or creating local state. */
export declare function readRepositoryDraftPublications(dataRoot: string, commonGitDir: string): Promise<SignedDraftPublication[]>;
/** Report durable write attempts even when the branch or matching pull request is inaccessible. */
export declare function readRepositoryDraftAttempts(dataRoot: string, commonGitDir: string): Promise<SignedDraftAttemptFinding[]>;
export declare class DraftPublicationService {
    private readonly dataRoot;
    private readonly dependencies;
    constructor(dataRoot: string, dependencies: DraftPublicationDependencies);
    status(input: DraftPublicationScope): Promise<SignedDraftPublication | undefined>;
    private result;
    private observe;
    private local;
    private approval;
    private checkRoute;
    private claim;
    private existingAttempt;
    private readback;
    private confirm;
    private verifyPull;
    private record;
    private pushId;
    private advanceBranch;
    publish(input: DraftPublicationRequest): Promise<DraftPublicationResult>;
    reconcile(input: DraftPublicationRequest): Promise<DraftPublicationResult | undefined>;
    private publishEffects;
    checkpoint(input: DraftPublicationRequest, checkpoint: DraftCheckpoint): Promise<DraftPublicationResult>;
}
export {};
