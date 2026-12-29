import type { GateResult, Run, TaskTicket } from "./lifecycle.js";
export declare function isCaptainPackageTicket(command: string | undefined): boolean;
export declare function focusedNodeTicket(run: Run, filter: string): Promise<{
    command: string;
    binding: TaskTicket;
    execute: () => Promise<GateResult>;
}>;
export declare function requireFocusedGreen(run: Run): Promise<void>;
