export type ShellEffect = {
    kind: "inspect";
} | {
    kind: "develop";
    command: string;
    args: string[];
} | {
    kind: "scratch";
    target: string;
} | {
    kind: "blocked";
    reason: string;
};
export declare function shellEffects(command: string): ShellEffect[];
export declare function disposableFile(cwd: string, target: string, data?: string): boolean;
