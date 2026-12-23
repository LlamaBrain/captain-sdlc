import { assertWorktreeBinding } from "./workspace.js";
import { type WorktreeRegistration } from "./worktree-storage.js";
export type CleanupCandidate = {
    registration: WorktreeRegistration;
    head: string;
    evidencePaths?: string[];
    outputRoots?: string[];
    retentionReason?: string;
    externalApproval?: CleanupApproval;
};
export type WorktreeCleanupResult = {
    removed_worktrees: string[];
    retained_worktrees: Array<{
        worktree: string;
        reason: string;
    }>;
    evidence_root?: string;
    removed_heads?: Record<string, string>;
};
export type EvidenceFile = {
    relative: string;
    sha256: string;
    bytes: number;
};
export type CleanupApproval = {
    target: Awaited<ReturnType<typeof assertWorktreeBinding>>;
    evidence: EvidenceFile[];
};
export type WorktreeCleanupCompletion = {
    schema_version: 1;
    cleanup_id: string;
    plan_sha256: string;
    worktree: string;
    head: string;
};
export declare const dirtyRetirementSourceReason = "Source worktree must be clean before retirement. Local changes were detected.";
/** A removal receipt is useful only while its retained report bytes still authenticate. */
export declare function readWorktreeCleanupCompletion(dataRoot: string, registration: WorktreeRegistration, head: string, externalApproval?: CleanupApproval): Promise<WorktreeCleanupCompletion | undefined>;
export declare function externalRetirementBucket(commonGitDir: string): string;
export declare function readExternalCleanupDisposition(dataRoot: string, registration: WorktreeRegistration, head: string, target: CleanupApproval["target"], evidencePaths: string[]): Promise<{
    cleanup: WorktreeCleanupCompletion;
    evidence: EvidenceFile[];
} | undefined>;
/** Authenticate an unfinished cleanup without acquiring its leases or writing a receipt. */
export declare function readWorktreeCleanupRecovery(dataRoot: string, registration: WorktreeRegistration, head: string, target: Awaited<ReturnType<typeof assertWorktreeBinding>>): Promise<{
    id: string;
    sourceMissing: boolean;
} | undefined>;
export declare function retainedWorktreeHead(dataRoot: string, registration: WorktreeRegistration): Promise<string | undefined>;
export declare function captureWorktreeCleanupEvidence(root: string, requested: string[]): Promise<EvidenceFile[]>;
/** Only exact, newly registered checkouts are eligible. Retention is explicit; integration remains successful. */
type CheckIntegratedCandidate = (candidate: CleanupCandidate, target: Awaited<ReturnType<typeof assertWorktreeBinding>>) => Promise<void>;
export declare function cleanupRegisteredWorktrees(dataRoot: string, targetWorktree: string, candidates: CleanupCandidate[], assertAuthority?: () => Promise<void>, checkIntegration?: CheckIntegratedCandidate): Promise<WorktreeCleanupResult>;
export {};
