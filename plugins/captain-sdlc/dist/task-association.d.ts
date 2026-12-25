export type TaskScope = {
    repositoryId: number;
    taskId: string;
    targetRef: string;
};
export type IssueIdentity = {
    repositoryId: number;
    number: number;
    nodeId: string;
};
export type SignedTaskAssociation = {
    scope: TaskScope;
    issue: IssueIdentity;
    legacyKeys?: readonly string[];
};
export type TaskAssociationSelector = {
    kind: "issue";
    issue: IssueIdentity;
} | {
    kind: "legacy";
    key: string;
};
export type TaskAssociationInput = {
    mode: "local-only" | "repository-native";
    scope: TaskScope;
    signedAssociations: readonly SignedTaskAssociation[];
    selector?: TaskAssociationSelector;
};
type BlockReason = "repository_mismatch" | "target_mismatch" | "unassigned_legacy" | "conflicting_signed_link";
export type TaskAssociationResult = {
    status: "local_only";
} | {
    status: "unassociated";
} | {
    status: "blocked";
    reason: BlockReason;
} | {
    status: "associated";
    scope: TaskScope;
    issue: IssueIdentity;
};
/** Reconcile previously signature-verified bindings. A selector alone supplies no association authority. */
export declare function reconcileTaskAssociation(input: TaskAssociationInput): TaskAssociationResult;
export {};
