import { type WorktreeRegistration } from "./worktree-storage.js";
export type OrdinaryActivityGeneration = {
    revision: number;
    generation: string;
};
type MutationKind = "lifecycle" | "producer" | "compaction";
export declare function ordinaryStorageMutationId(registration: WorktreeRegistration): string;
/** The short fence serializes filesystem changes while the task retains its branch reservation. */
export declare function withOrdinaryStorageMutation<T>(dataRoot: string, registration: WorktreeRegistration, kind: MutationKind, run: (assertLease: () => Promise<void>, revision: number, stoppedCompaction: boolean) => Promise<T>): Promise<T>;
export declare function captureOrdinaryActivity(dataRoot: string, registration: WorktreeRegistration): Promise<{
    revision: number;
    generation: string;
} | undefined>;
export declare function finishExactOrdinaryActivity(dataRoot: string, registration: WorktreeRegistration, expected: OrdinaryActivityGeneration): Promise<void>;
/** This is a task reservation, never a claim about the short-lived helper process. */
export declare function readOrdinaryActivity(dataRoot: string, registration: WorktreeRegistration): Promise<"active" | "inactive" | "reserved">;
export declare function markOrdinaryActive(dataRoot: string, registration: WorktreeRegistration, pendingRetirement?: OrdinaryActivityGeneration): Promise<void>;
/** Recover only the exact previously authorized ordinary pruning operation. */
export declare function releaseStoppedOrdinaryTopicRetirement(dataRoot: string, registration: WorktreeRegistration, approval: string, validateApproval: () => Promise<void>): Promise<"idle" | "other" | "released">;
/** Serialize ref pruning with ordinary activity and with cleanup of the same checkout. */
export declare function withOrdinaryTopicRetirement<T>(dataRoot: string, registration: WorktreeRegistration, approval: string, validateApproval: () => Promise<void>, run: (assertLease: () => Promise<void>) => Promise<T>): Promise<T>;
/** Only explicit completion of the selected task can release its active reservation. */
export declare function finishOrdinaryActivity(dataRoot: string, registration: WorktreeRegistration): Promise<void>;
export {};
