import type { HostedRepository } from "./hosted-squash.js";
export type DraftDisposition = "suppress" | "no-match" | "local-only" | "integration";
export declare function draftCommitMessage(subject: string, disposition: DraftDisposition): string;
export type ChildSelection = {
    task: string;
    owner: string;
    repository: HostedRepository;
    ref: string;
    parent: string;
    tree: string;
    base: string;
    purpose: "suppress" | "integration";
};
export interface DraftChildHost {
    inspect(): Promise<ChildSelection & {
        local: string;
        remote: string;
        authorization: string | null;
        eligible: boolean;
    }>;
    sign(message: string): Promise<string>;
    verify(head: string): Promise<{
        head: string;
        tree: string;
        parents: string[];
        signed: boolean;
        message: string;
    }>;
}
export declare function prepareDraftChild(data: string, selection: ChildSelection, host: DraftChildHost): Promise<{
    head: string;
    claim: string;
    requiresVerification: true;
    task: string;
    owner: string;
    repository: HostedRepository;
    ref: string;
    parent: string;
    tree: string;
    base: string;
    purpose: "suppress" | "integration";
}>;
