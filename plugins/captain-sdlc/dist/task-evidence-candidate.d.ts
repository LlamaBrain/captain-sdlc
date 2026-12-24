import type { TaskEvidenceCustodyDependencies } from "./task-evidence-custody.js";
type Publication = Parameters<TaskEvidenceCustodyDependencies["publish"]>[0];
export type TaskEvidenceCandidateInput = Pick<Publication, "manifest" | "artifacts"> & {
    stagingDirectory: string;
    /** Captain's retained authority store. The candidate must never contain this store. */
    authorityRoot: string;
    limits: {
        /** Maximum selected artifact count, excluding the canonical manifest. */
        maxFiles: number;
        maxBlobBytes: number;
        /** Maximum combined artifact and manifest bytes. */
        maxBytes: number;
    };
};
export type TaskEvidenceCandidate = {
    candidateDirectory: string;
    commit: string;
    manifest: {
        path: string;
        sha256: string;
        byteLength: number;
    };
};
/** Build or reuse a retained candidate in the directory physically bound by Captain's authority. */
export declare function prepareTaskEvidenceCandidate(input: TaskEvidenceCandidateInput): Promise<TaskEvidenceCandidate>;
export {};
