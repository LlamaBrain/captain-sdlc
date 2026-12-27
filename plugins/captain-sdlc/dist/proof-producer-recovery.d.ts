type Host = {
    machine: string;
    boot: string;
    producer: "live" | "stopped" | "unknown";
};
type Probe = (pid: number) => Promise<Host>;
declare function inspect(root: string, intent: string): Promise<{
    operation: {
        schemaVersion: number;
        intentId: string;
        runId: string;
        leaseId: string;
        revision: number;
        generation: string;
        operation: string;
        pid: number;
        host: string;
    };
    run: import("./lifecycle.js").Run;
    payload: {
        [key: string]: unknown;
        intentId: string;
        leaseToken: string;
    };
    state: "held" | "released";
    finish: (() => Promise<void>) | undefined;
}>;
type Observation = Awaited<ReturnType<typeof inspect>>["operation"] & {
    runRevision: number;
    head: string;
    tree: string;
    machine: string;
    boot: string;
};
type Interruption = Observation & {
    outcome: "interrupted";
    subsequentBoot: string;
    partialReport?: string;
};
export declare function observeProofProducer(root: string, intent: string, probe?: Probe): Promise<Observation>;
export declare function recoverProofProducer(root: string, intent: string, generation: string, probe?: Probe): Promise<Interruption>;
export declare function reconcileProofWorktree(root: string, worktree: string): Promise<Interruption | {
    outcome: "restart_required";
    instruction: string;
    schemaVersion: number;
    intentId: string;
    runId: string;
    leaseId: string;
    revision: number;
    generation: string;
    operation: string;
    pid: number;
    host: string;
    runRevision: number;
    head: string;
    tree: string;
    machine: string;
    boot: string;
}>;
export {};
