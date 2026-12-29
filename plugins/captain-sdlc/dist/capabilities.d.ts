export declare const captainCapabilityVersion = 1;
type Phase = "tdd_red" | "implement" | "prove" | "hitl";
type Category = "inspection" | "bootstrap" | "implementation" | "recovery" | "coordination" | "bookkeeping" | "publication" | "operator";
export type Capability = {
    category: Category;
    route: "read" | "signed-entry";
} | {
    category: Category;
    route: "permit";
    phases: readonly Phase[];
    intentKey?: string;
    callerSession?: true;
} | {
    category: Category;
    route: "session";
    identity: readonly string[];
} | {
    category: Category;
    route: "operator" | "trusted-client" | "deferred";
    recovery: string;
};
export declare const captainCapabilities: Readonly<Record<string, Capability>>;
export declare function captainCapability(toolName: string): Capability | undefined;
export declare function clientOperation(name: string, args: Record<string, unknown>): {
    kind: "inspect" | "client";
} | {
    kind: "blocked";
    reason: string;
};
export {};
