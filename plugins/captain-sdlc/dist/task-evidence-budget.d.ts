type BudgetRequest = {
    task: string;
    selection: string;
    bytes: number;
    limit: number;
};
type Reservation = Omit<BudgetRequest, "limit"> & {
    schemaVersion: 1;
    ordinal: number;
};
type BudgetStatus = {
    state: "reserved";
    selection: string;
    retainedBytes: number;
} | {
    state: "blocked";
    reason: "task-byte-budget" | "task-reservation-limit";
    retainedBytes: number;
};
export declare function taskEvidenceReservations(root: string, task: string): Promise<Reservation[]>;
/** Allocate a bounded signed slot before staging, including after a lost receipt. */
export declare function reserveTaskEvidenceBytes(root: string, request: BudgetRequest): Promise<BudgetStatus>;
export {};
