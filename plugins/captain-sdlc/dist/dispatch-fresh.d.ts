export type FreshPlan = {
    requestId: string;
    receiptId: string;
    scopeSha256: string;
    projectRoot: string;
    worktree: string;
    intentId: string;
    generation: string;
    role: "tester";
    action: "record_red";
    paths: string[];
    head: string;
};
type ProcessIdentity = {
    processId: number;
    processStart: string;
};
type Open = ProcessIdentity & {
    threadId: string;
    worktree: string;
};
type Delivered = Open & {
    turnId: string;
    marker: string;
};
type Fence = () => Promise<void>;
export type FreshConnection = {
    select(requestId: string): Promise<FreshPlan | undefined>;
    restricted(): Promise<boolean>;
    withExclusive<T>(id: string, action: (held: Fence) => Promise<T>): Promise<T>;
    reserveOnce(id: string, fence: Fence): Promise<"reserved" | "overlap" | "capacity">;
    observe(id: string): Promise<Open | Delivered | undefined | "unknown">;
    startOnce(id: string, args: {
        cwd: string;
        sandbox: "read-only";
        approvalPolicy: "never";
    }, fence: Fence): Promise<Open>;
    turnOnce(id: string, args: {
        threadId: string;
        input: [];
        toolOutput: {
            name: "captain_assignment";
            output: string;
            kind: "delegation";
        };
    }, fence: Fence): Promise<Delivered>;
    bindOnce(id: string, child: Delivered, fence: Fence): Promise<void>;
};
type Reader = {
    identity(): Promise<ProcessIdentity>;
    call(method: "thread/read" | "thread/turns/list" | "thread/items/list", args: Record<string, unknown>): Promise<any>;
};
export declare function reconcileFreshDelivery(client: Reader, id: string, open: Open, ownsExclusive: (id: string, thread: Readonly<Open>) => boolean): Promise<Delivered | "unknown">;
export declare function pendingFresh(data: string, requestId: string): Promise<{
    plan: FreshPlan;
    operationId: string;
} | undefined>;
export declare function checkFreshHead(plan: FreshPlan, commonGitDir: string): Promise<void>;
export declare function bindFresh(data: string, fresh: FreshConnection, plan: FreshPlan, parentSession: string, operationId: string, commonGitDir: string, guard: Fence): Promise<"reserved" | "capacity" | "overlap">;
export declare function boundFresh(data: string, fresh: FreshConnection, plan: FreshPlan, operationId: string, grant: Omit<FreshPlan, "worktree"> & {
    sessionId: string;
    turnId: string;
}, worktree: string): Promise<void>;
export {};
