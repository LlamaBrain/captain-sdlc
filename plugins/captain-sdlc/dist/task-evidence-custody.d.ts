import { type TaskEvidenceCustodyReference, type TaskEvidenceCustodySelection, type TaskEvidenceManifest, type TaskEvidenceReader } from "./task-evidence.js";
type Destination = Omit<TaskEvidenceCustodySelection, "selectedPaths">;
type SelectedArtifact = {
    path: string;
    sha256: string;
    bytes: number;
};
type PublicationManifest = {
    schemaVersion: 1;
    artifacts: readonly SelectedArtifact[];
};
type PublicationLocator = Pick<Destination, "repository" | "commit"> & {
    correlation: string;
};
type AuthorizedScope = {
    operationId: string;
    scopeSha256: string;
    manifest: TaskEvidenceManifest;
    selection: TaskEvidenceCustodySelection;
};
export interface TaskEvidenceCustodyDependencies {
    maxPublishBytes: number;
    /** Verify the exact signed source and current operator authority locally. */
    authorize(scope: AuthorizedScope): Promise<{
        id: string;
        scopeSha256: string;
    } | undefined>;
    /** Read an original from the caller's configured retained staging. */
    readOriginal(path: string, manifest: TaskEvidenceManifest): Promise<Uint8Array>;
    reader: TaskEvidenceReader & {
        /** Confirm reachability and read the publication manifest from the exact immutable destination. */
        readPublication(locator: PublicationLocator): Promise<PublicationLocator & {
            manifest: PublicationManifest;
        }>;
    };
    /** Dispatch one exact write, conditional on the currently authorized repository visibility. */
    publish(request: {
        destination: Destination;
        correlation: string;
        manifest: PublicationManifest;
        artifacts: readonly {
            path: string;
            bytes: Uint8Array;
        }[];
    }): Promise<void>;
}
type Request = {
    manifest: TaskEvidenceManifest;
} & ({
    mode: "local-only" | "reconcile";
    selection?: TaskEvidenceCustodySelection;
} | {
    mode: "offline" | "online";
    selection: TaskEvidenceCustodySelection;
});
export type TaskEvidenceCustodyStatus = {
    state: "local-only" | "pending" | "blocked";
    retainOriginal: true;
    reason?: string;
    previousReceipt?: string;
    reference?: never;
} | {
    state: "verified";
    reference: TaskEvidenceCustodyReference;
    receipt: string;
    reason?: never;
    retainOriginal?: never;
    previousReceipt?: never;
};
export declare class TaskEvidenceCustodyService {
    private readonly dataRoot;
    private readonly dependencies;
    constructor(dataRoot: string, dependencies: TaskEvidenceCustodyDependencies);
    /** Persist and verify custody. Local file retirement remains a separate CAP-001 operation. */
    run(request: Request): Promise<TaskEvidenceCustodyStatus>;
    private runCustody;
    private readOriginals;
    private observeDestination;
    private reconcile;
}
export {};
