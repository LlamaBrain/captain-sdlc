export type ReferenceArtifact = {
    relative: string;
    sha256: string;
    bytes: number;
};
export type ReferenceProvenance = {
    sourceOid: string;
    targetOid: string;
    testedOid?: string;
    landedOid?: string;
    pullRequest?: number;
    disposition: string;
};
export type ReferenceArchiveRequest = {
    archiveRoot: string;
    projectKey: string;
    projectRoot: string;
    commonGitDir: string;
    sourceWorktree: string;
    controlRoots: readonly string[];
    feature: string;
    identity: string;
    provenance: ReferenceProvenance;
    artifacts: readonly ReferenceArtifact[];
};
export type ReferenceArchiveResult = {
    archivePath: string;
    manifestPath: string;
    manifestSha256: string;
    alreadyPublished: boolean;
};
/** Capture only explicit artifact metadata; publish later under the verified operation binding. */
export declare function captureReferenceArtifacts(sourceWorktree: string, selectedRelativeFiles: readonly string[], controlRoots?: readonly string[]): Promise<ReferenceArtifact[]>;
/**
 * Publish only caller-selected optional references. A verified manifest is the commit point.
 * No signed operation state is written here. The caller decides how a failure affects retirement.
 */
export declare function publishReferenceArchive(request: ReferenceArchiveRequest): Promise<ReferenceArchiveResult>;
