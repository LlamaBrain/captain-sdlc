import { type Run } from "../lifecycle.js";
import { type Observation } from "./contract.js";
export interface CaptainObservationOptions {
    authorityRoot: string;
    intentId: string;
    repository: string;
}
/** Project one Captain run without refreshing status, migrating receipts or writing authority. */
export declare function readCaptainObservations(options: CaptainObservationOptions): Promise<Observation[]>;
/** Summarize a task from a Run already authenticated by LifecycleStore. */
export declare function projectAuthenticatedTaskMarker(run: Run, repository: string): Observation[];
