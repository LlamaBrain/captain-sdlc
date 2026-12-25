import type { HostedRepository } from "./hosted-squash.js";
import type { TaskEvidenceCustodyDependencies } from "./task-evidence-custody.js";
type Publication = Parameters<TaskEvidenceCustodyDependencies["publish"]>[0];
type PublicationManifest = Publication["manifest"];
type Visibility = Publication["destination"]["visibility"];
export declare const gitEvidenceManifestPath = ".captain/evidence-manifest.json";
export type TaskEvidenceGitApproval = {
    authorizationId: string;
    repository: HostedRepository;
    visibility?: Visibility;
    ref: string;
    commit: string;
    manifestSha256: string;
    maxBytes: number;
};
type ExactApproval = TaskEvidenceGitApproval & {
    visibility: Visibility;
};
type RefCreate = Pick<ExactApproval, "repository" | "visibility" | "ref" | "commit">;
type GitCommit = {
    commit: string;
    parents: readonly string[];
    entries: readonly {
        path: string;
        mode: string;
        bytes: Uint8Array;
    }[];
};
export interface TaskEvidenceGitTransport {
    getRepository(repository: HostedRepository): Promise<{
        repository: HostedRepository;
        visibility: Visibility;
    }>;
    readRef(repository: HostedRepository, ref: string): Promise<{
        repository: HostedRepository;
        ref: string;
        head: string | null;
    }>;
    /** Enumerate the complete tree and read regular blobs within the authorized size bound. */
    inspectCandidate(commit: string, maxBytes: number): Promise<GitCommit>;
    /** Atomically create only the exact absent ref. Refuse other identity or visibility and existing refs. */
    createRef(request: RefCreate): Promise<void>;
    /** Independently read the immutable commit and its complete tree from the bound repository. */
    readCommit(repository: HostedRepository, commit: string, maxBytes: number): Promise<GitCommit & {
        repository: HostedRepository;
    }>;
}
type Dependencies = {
    transport: TaskEvidenceGitTransport;
    /** Resolve the current signed authority for the exact normalized scope. */
    verifyAuthorization(approval: ExactApproval): Promise<boolean>;
};
export declare class GitEvidencePublicationError extends Error {
    readonly code: string;
    constructor(code: string);
}
export declare function gitEvidenceManifestBytes(manifest: PublicationManifest): Uint8Array;
export declare class TaskEvidenceGitPublication {
    private readonly dataRoot;
    private readonly dependencies;
    private readonly approval;
    constructor(dataRoot: string, approval: TaskEvidenceGitApproval, dependencies: Dependencies);
    readonly reader: TaskEvidenceCustodyDependencies["reader"];
    readonly publish: TaskEvidenceCustodyDependencies["publish"];
    private requireRepository;
    private requireManifest;
    private operationId;
    private readAttempt;
    private observeRepository;
    private requireRef;
    private readRemote;
    private reconcile;
}
export {};
