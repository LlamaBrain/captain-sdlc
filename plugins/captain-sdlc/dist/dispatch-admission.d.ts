import { type UserRequestReceipt } from "./user-request.js";
type Source = {
    projectRoot: string;
    sourceId: string;
    sessionId: string;
    turnId: string;
    supplementId?: string;
};
type Request = Source & {
    activeIntentId: string;
    runId: string;
};
type Selection = Source & {
    intentId: string;
    activeIntentId?: string;
    runId?: string;
};
type Part = {
    id: string;
    paths: string[];
};
type Job = Part & {
    operationId: string;
    intentId: string;
    generation: string;
};
export type AdmissionView = {
    activeIntentId: string;
    activeRunId: string;
    generation: string;
    disposition: "add" | "correct" | "redirect" | "stop" | "human";
    freeSlots: number;
    remaining: number;
    claims: {
        owner: string;
        paths: string[];
    }[];
    parts: Part[];
};
export type AdmissionHost = {
    inspect(receipt: Readonly<UserRequestReceipt>): Promise<AdmissionView>;
    lookup(id: string): Promise<"absent" | "started" | "unknown">;
    reserveOnce(job: Readonly<Job>, fence: () => Promise<void>): Promise<"started" | "capacity" | "overlap">;
};
export type DispatchHost = AdmissionHost & {
    resolve(request: Readonly<Request & {
        prompt: string;
    }>): Promise<string | undefined>;
    onError(error: unknown): void;
    subscribe?(wake: () => void): () => void;
};
export declare function readCurrentDispatchPrompt(data: string, key: Source): Promise<string | undefined>;
export declare function captureDispatchRequest(data: string, request: Request): Promise<string | undefined>;
type Outcome = {
    operationId: string;
    state: "started" | "uncertain" | "capacity" | "budget" | "overlap";
    owner?: string;
};
export declare function admitIndependentWork(data: string, key: Selection, host: AdmissionHost): Promise<{
    state: string;
    parts: Outcome[];
}>;
export declare function observeDispatchRequests(data: string, host: DispatchHost): Promise<{
    close: () => Promise<void>;
}>;
export {};
