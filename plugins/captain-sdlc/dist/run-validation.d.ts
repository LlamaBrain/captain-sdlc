import type { Run } from "./lifecycle.js";
export declare function executionHead(run: Run): string;
/** Structural version recognition only; authenticate the revision chain before trusting a run. */
export declare function isSupportedRunSchema(value: unknown): boolean;
export declare function assertRunRevisionTransition(previous: Run | undefined, current: Run): void;
/** Recognize older, authenticated documentation receipts for read-only ownership inventory. */
export declare function assertHistoricalOwnershipRunRevisionTransition(previous: Run | undefined, current: Run): void;
export declare function isPendingPlanReview(run: Run): boolean;
/** Only a fully authenticated, settled history may use a non-executable documentation format. */
export declare function assertOwnershipRunTail(run: Run): void;
