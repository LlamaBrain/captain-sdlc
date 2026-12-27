import type { Run } from "./lifecycle.js";
export type DependencyPreparationPolicy = {
    npmPackageRoots: string[];
};
export type DependencyReceipt = {
    status: "verified";
    package_root: string;
    head: string;
    manifest_sha256: string;
    lockfile_sha256: string;
    cache: "offline" | "prefer-offline" | "existing";
};
type PreparationInput = Omit<DependencyReceipt, "status" | "cache"> & {
    directory: string;
};
export declare function npmPackageRoot(value: unknown): string;
export declare function dependencyPreparationInput(run: Run, selection: string): Promise<PreparationInput>;
export declare function matchesDependencyInput(receipt: DependencyReceipt, input: PreparationInput): boolean;
export declare function verifyPreparedDependencies(input: PreparationInput): Promise<void>;
export declare function prepareLockedDependencies(run: Run, input: PreparationInput): Promise<DependencyReceipt>;
export {};
