import { createHash } from "node:crypto";
import path from "node:path";
import type { Run } from "./lifecycle.js";

const digest = (value: string) => createHash("sha256").update(value).digest("hex");
export function executionHead(run: Run): string { return run.continuityState?.head ?? run.accountedCommit?.head ?? run.committedState?.head ?? run.baseHead; }
/** Structural version recognition only; authenticate the revision chain before trusting a run. */
export function isSupportedRunSchema(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const run = value as Run;
  return run.schemaVersion === 1 ? run.documentationScope === undefined
    : run.schemaVersion === 2 && run.documentationScope?.schemaVersion === 1;
}

export function assertRunRevisionTransition(previous: Run | undefined, current: Run): void {
  assertRevisionTransition(previous, current, false);
}

/** Recognize older, authenticated documentation receipts for read-only ownership inventory. */
export function assertHistoricalOwnershipRunRevisionTransition(previous: Run | undefined, current: Run): void {
  assertRevisionTransition(previous, current, true);
}

export function isPendingPlanReview(run: Run): boolean {
  if (run.phase === "hitl") return true;
  const lastReview = run.evidence.filter(item => item.kind === "plan_review").at(-1);
  return run.phase === "complete" && run.status === "green" && Boolean(run.policy.hitlChecks?.length) && lastReview?.decision !== "accept";
}

/** Only a fully authenticated, settled history may use a non-executable documentation format. */
export function assertOwnershipRunTail(run: Run): void {
  if (isSupportedRunSchema(run)) return;
  if (run.phase !== "complete" || run.status !== "green" ||
      run.preparedCommit || run.commitOperation || run.mutationOperation ||
      isPendingPlanReview(run)) {
    throw new Error("Unsupported active run schema in ownership inventory");
  }
}

function assertRevisionTransition(previous: Run | undefined, current: Run, ownershipOnly: boolean): void {
  if (!previous) {
    if (current.schemaVersion !== 1 || current.documentationScope || current.accountedCommit) throw new Error("initial signed run must use ordinary schema before documentation classification or commit accounting");
    return;
  }
  const scope = current.documentationScope;
  const scopeVersion = (scope as { schemaVersion: number } | undefined)?.schemaVersion;
  const hydration = scope && "verifiedUnityHydration" in scope ? scope.verifiedUnityHydration : undefined;
  const historicalHydration = ownershipOnly && scopeVersion === 2 &&
    typeof hydration === "object" && hydration !== null && "schemaVersion" in hydration && hydration.schemaVersion === 1;
  const recognizedScope = scopeVersion === 1 && (!ownershipOnly || hydration === undefined) || historicalHydration;
  const documentationMigration = previous.schemaVersion === 1 && current.schemaVersion === 2
    && previous.phase === "tdd_red" && current.phase === "implement"
    && previous.status === "running" && current.status === "running"
    && !previous.documentationScope && scope !== undefined && recognizedScope
    && scope.expectedHead === executionHead(previous)
    && scope.policySha256 === digest(JSON.stringify(previous.policy))
    && scope.sessionId === previous.sessionId && scope.turnId === previous.turnId
    && current.sessionId === previous.sessionId && current.turnId === previous.turnId
    && current.activationToken === previous.activationToken
    && current.sessionLeaseId === previous.sessionLeaseId && current.sessionLeaseToken === previous.sessionLeaseToken
    && current.evidence.length === previous.evidence.length + 1
    && JSON.stringify(current.evidence.slice(0, -1)) === JSON.stringify(previous.evidence)
    && JSON.stringify(current.evidence.at(-1)) === JSON.stringify({ kind: "documentation_scope", ...scope });
  // Version 2 fences older runtimes: their immutable-schema guard rejects this
  // transition before they can commit without understanding documentation scope.
  if (![1, 2].includes(current.schemaVersion) || (current.schemaVersion === 2) !== Boolean(scope)
    || (ownershipOnly && current.schemaVersion === 2 && !recognizedScope)
    || (previous.schemaVersion !== current.schemaVersion && !documentationMigration))
    throw new Error("signed run documentation schema transition is invalid");
  const stable = (run: Run) => ({ runId: run.runId, operationToken: run.operationToken, intentId: run.intentId,
    taskId: run.taskId, objective: run.objective, projectRoot: path.resolve(run.projectRoot), worktreePath: path.resolve(run.worktreePath),
    baseHead: run.baseHead, branch: run.branch, targetBranch: run.targetBranch, commonGitDir: path.resolve(run.commonGitDir),
    gitDir: path.resolve(run.gitDir), profile: run.profile, visualRequired: run.visualRequired, startedAt: run.startedAt, policy: run.policy });
  if (JSON.stringify(stable(previous)) !== JSON.stringify(stable(current))) throw new Error("signed run immutable binding changed across revisions");
  if (previous.documentationScope !== undefined && JSON.stringify(previous.documentationScope) !== JSON.stringify(current.documentationScope)) throw new Error("signed run immutable documentation scope changed across revisions");
  if (previous.taskTicket !== undefined && JSON.stringify(previous.taskTicket) !== JSON.stringify(current.taskTicket)) throw new Error("signed run immutable task ticket binding changed across revisions");
  if (current.accountedCommit && (current.phase !== "implement" || current.status === "green"))
    throw new Error("an accounted dirty commit cannot replace a clean proof snapshot");
  if (current.accountedCommit && JSON.stringify(current.accountedCommit) !== JSON.stringify(previous.accountedCommit)) {
    const pending = previous.preparedCommit, receipt = current.terminalCommit;
    if (!pending || current.accountedCommit.head !== pending.candidate || current.accountedCommit.tree !== pending.tree
        || receipt?.candidate !== pending.candidate || !receipt.dirtyRecovery || receipt.commit.clean
        || receipt.commit.commitCount !== current.accountedCommit.commitCount
        || JSON.stringify(previous.committedState) !== JSON.stringify(current.committedState))
      throw new Error("signed dirty commit accounting changed outside its prepared transaction");
  }
}
