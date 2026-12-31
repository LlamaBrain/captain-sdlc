import type { HostedRepository } from "./hosted-squash.js";
export type DraftWriteInput = {
    repository: HostedRepository;
    sourceRef: string;
    targetRef: string;
    sourceHead: string;
    targetHead: string;
    expectedRemoteHead: string | null;
    effect: "push" | "create" | "edit" | "comment";
    pullNumber?: number;
};
export type DraftReadDeps = {
    git(args: string[]): Promise<string>;
    gh(args: string[]): Promise<string>;
    sleep?(ms: number): Promise<void>;
};
export type DraftBaseline = {
    binding: string;
    since: string;
    runs: number[];
    attempts?: Record<string, number>;
    existingPull?: number;
    tree: string;
    workflows: string[];
    marked: boolean;
};
export type DraftReadback = {
    sourceHead: string;
    targetHead: string;
    tree: string;
    draft: boolean | null;
    pullNumber?: number;
    url?: string;
    runIds: number[];
    verified: boolean;
};
export declare function draftEvents(text: string): {
    event: string;
    filters: Record<string, unknown>;
}[];
export declare function possibleDraftEvent(event: string, filters: Record<string, unknown>, ref: string, action?: string): boolean;
export declare function draftDefinitions(deps: DraftReadDeps, heads: Set<string>): Promise<{
    path: string;
    blob: string;
    text: string;
}[]>;
export declare function planDraftCommit(input: DraftWriteInput, deps: DraftReadDeps): Promise<"suppress" | "no-match">;
export declare function beforeDraftWrite(input: DraftWriteInput, deps: DraftReadDeps): Promise<DraftBaseline>;
export declare function afterDraftWrite(input: DraftWriteInput, deps: DraftReadDeps, baseline: DraftBaseline): Promise<DraftReadback>;
