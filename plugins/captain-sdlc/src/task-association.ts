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

export type TaskAssociationSelector =
  | { kind: "issue"; issue: IssueIdentity }
  | { kind: "legacy"; key: string };

export type TaskAssociationInput = {
  mode: "local-only" | "repository-native";
  scope: TaskScope;
  signedAssociations: readonly SignedTaskAssociation[];
  selector?: TaskAssociationSelector;
};

type BlockReason = "repository_mismatch" | "target_mismatch" | "unassigned_legacy" | "conflicting_signed_link";

export type TaskAssociationResult =
  | { status: "local_only" }
  | { status: "unassociated" }
  | { status: "blocked"; reason: BlockReason }
  | { status: "associated"; scope: TaskScope; issue: IssueIdentity };

function sameTarget(left: TaskScope, right: TaskScope): boolean {
  return left.repositoryId === right.repositoryId && left.targetRef === right.targetRef;
}

function sameScope(left: TaskScope, right: TaskScope): boolean {
  return sameTarget(left, right) && left.taskId === right.taskId;
}

function sameIssue(left: IssueIdentity, right: IssueIdentity): boolean {
  return left.repositoryId === right.repositoryId && left.number === right.number && left.nodeId === right.nodeId;
}

function sharesIssueIdentity(left: IssueIdentity, right: IssueIdentity): boolean {
  return left.nodeId === right.nodeId || (left.repositoryId === right.repositoryId && left.number === right.number);
}

function blocked(reason: BlockReason): TaskAssociationResult {
  return { status: "blocked", reason };
}

function outsideScope(scope: TaskScope, associations: readonly SignedTaskAssociation[]): TaskAssociationResult {
  if (associations.some(association => sameTarget(association.scope, scope))) {
    return blocked("conflicting_signed_link");
  }
  if (associations.some(association => association.scope.repositoryId === scope.repositoryId)) {
    return blocked("target_mismatch");
  }
  return blocked("repository_mismatch");
}

/** Reconcile previously signature-verified bindings. A selector alone supplies no association authority. */
export function reconcileTaskAssociation(input: TaskAssociationInput): TaskAssociationResult {
  if (input.mode !== "repository-native") return { status: "local_only" };

  const { scope, signedAssociations, selector } = input;
  const selectedIssue = selector?.kind === "issue" ? selector.issue : undefined;
  if (selectedIssue && selectedIssue.repositoryId !== scope.repositoryId) return blocked("repository_mismatch");

  const own = signedAssociations.filter(association => sameScope(association.scope, scope));
  const issue = own[0]?.issue;
  if (issue) {
    if (own.some(association => association.issue.repositoryId !== scope.repositoryId)) return blocked("repository_mismatch");
    if (own.some(association => !sameIssue(association.issue, issue))) return blocked("conflicting_signed_link");
    if (selectedIssue && !sameIssue(selectedIssue, issue)) return blocked("conflicting_signed_link");
  }

  if (selector?.kind === "legacy") {
    const matches = signedAssociations.filter(association => association.legacyKeys?.includes(selector.key));
    const withinTarget = matches.filter(association => sameTarget(association.scope, scope));
    if (withinTarget.some(association => !sameScope(association.scope, scope))) return blocked("conflicting_signed_link");
    if (withinTarget.length === 0) {
      return matches.length > 0 ? outsideScope(scope, matches) : blocked("unassigned_legacy");
    }
  }

  const queriedIssue = issue ?? selectedIssue;
  if (queriedIssue) {
    const competing = signedAssociations.filter(association =>
      !sameScope(association.scope, scope) && sharesIssueIdentity(association.issue, queriedIssue));
    if (competing.length > 0) return outsideScope(scope, competing);
  }

  if (issue) {
    return { status: "associated", scope: { repositoryId: scope.repositoryId, taskId: scope.taskId, targetRef: scope.targetRef },
      issue: { repositoryId: issue.repositoryId, number: issue.number, nodeId: issue.nodeId } };
  }
  const otherScopes = signedAssociations.filter(association => association.scope.taskId === scope.taskId);
  if (otherScopes.length > 0) return outsideScope(scope, otherScopes);
  return { status: "unassociated" };
}
