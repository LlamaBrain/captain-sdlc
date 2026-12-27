import type { ExternalTaskReference } from "./lifecycle.js";
import { type RepositoryNativePolicy } from "./repository-native-policy.js";
import { type RepositoryNativeLineageAuthority, type RepositoryNativeLineageResult } from "./repository-native-lineage.js";
type LineageBindingPolicy = RepositoryNativePolicy & {
    lineage?: Pick<RepositoryNativeLineageAuthority, "manifestSha256" | "approvedPlan">;
};
export type RepositoryNativeLineageBindingInput = {
    projectRoot: string;
    baseHead: string;
    policy?: LineageBindingPolicy;
    selector: ExternalTaskReference;
    expectedTaskId?: string;
};
type LineageSelection = Extract<RepositoryNativeLineageResult, {
    status: "mapped" | "associated";
}>;
export type RepositoryNativeLineageBindingResult = Exclude<RepositoryNativeLineageResult, LineageSelection> | {
    status: "not_applicable";
} | {
    status: "blocked";
    reason: "invalid_base_commit" | "invalid_repository_policy";
} | (Omit<LineageSelection, "status"> & {
    status: "mapped";
    legacySelector: ExternalTaskReference;
    selector: ExternalTaskReference;
    expectedIssueNodeId: string;
});
/** Translate an approved legacy mapping into a GitHub selector without contacting the provider or granting execution authority. */
export declare function resolveRepositoryNativeLineageBinding(input: RepositoryNativeLineageBindingInput): Promise<RepositoryNativeLineageBindingResult>;
export {};
