import { type UserRequestSourceReceipt } from "./user-request-source.js";
type Query = {
    projectRoot: string;
    sessionId: string;
    turnId: string;
};
type Entry = Query & {
    sourceId: string;
    intentId: string;
    after: string;
    recordedAt: string;
    instructionSequence: number;
};
type Issued = Query & {
    sourceRequestId: string;
    intentId: string;
    consumed?: boolean;
    resumeOf?: string;
    taskId?: string;
    targetBranch?: string;
};
/** Resolve the preceding request even before Begin has acquired a session lease. */
export declare function previousInstruction(data: string, source: UserRequestSourceReceipt, projectRoot: string): Promise<Issued | undefined>;
/** Queue a dependency only. The immutable intent carries the scope and ownership. */
export declare function queueInstruction(data: string, entry: Entry): Promise<Entry>;
export declare function assertInstructionEligible(data: string, query: Query & {
    sourceId?: string;
    intentId: string;
}): Promise<void>;
/** Stop and reconnect deliver ready work. Only normal Begin may acquire ownership. */
export declare function nextInstruction(data: string, query: Query): Promise<Entry | undefined>;
export {};
