import type { Run } from "./lifecycle.js";
import { isPendingPlanReview } from "./run-validation.js";

export type TaskResource =
  | { state: "held" | "unknown"; operation: string | null; revision: number | null }
  | { state: "released"; operation: string; revision: number | null; matches_last_receipt: boolean };
type Next = {
  state: "ready" | "stopped" | "paused" | "resource_wait" | "human_decision" | "complete" | "unknown";
  owner: string | null; action: string | null; reason: string; evidence: string;
};

function nextStep(run: Run, resource?: TaskResource): Next {
  const owner = run.sessionId || null;
  const { phase, evidence } = run;
  const last = evidence.at(-1);
  const ref = "#/evidence/" + (evidence.length - 1);
  if (run.user_request?.status === "revoked") return { state: "stopped", owner: null, action: null,
    reason: "The user withdrew approval for this task.", evidence: "#/user_request/status" };
  if (run.status === "paused") {
    const pause = last?.kind === "pause" ? last : undefined;
    const blocker = Array.isArray(pause?.blockers) && pause.blockers.find(value => typeof value === "string" && value.trim());
    return { state: "paused", owner: null, action: null, reason: blocker || "Explicitly paused. Resume from the signed handoff.",
      evidence: pause ? ref : "#/status" };
  }
  if (isPendingPlanReview(run)) return { state: "human_decision", owner: "human", action: "review_plan",
    reason: "Human review is required before the implementation can close.", evidence: "#/phase" };
  if (phase === "complete" && run.status === "green") return { state: "complete", owner: null, action: null,
    reason: "Implementation proof is complete. Publication and integration are separate.", evidence: "#/status" };
  if (resource?.state === "unknown") return { state: "unknown", owner: null, action: null,
    reason: "Current worktree availability could not be verified.", evidence: "#/task_activity/resource" };
  if (run.preparedCommit || run.terminalCommit || run.commitOperation || run.mutationOperation) {
    const key = run.preparedCommit ? "preparedCommit" : run.terminalCommit ? "terminalCommit" :
      run.commitOperation ? "commitOperation" : "mutationOperation";
    return { state: "resource_wait", owner, action: null, evidence: "#/" + key,
      reason: "Reconcile the pending " + (key === "mutationOperation" ? run.mutationOperation!.kind : "commit") +
        " operation before starting another worktree operation." };
  }
  if (resource?.state === "held") return { state: "resource_wait", owner, action: null, evidence: "#/task_activity/resource",
    reason: "The " + resource.operation + " lease is held. Wait for verified release before starting another operation." };
  const decision = evidence.filter(item => item.scope === "release-intent" || item.kind === "compatibility_feedback").at(-1);
  const report = decision?.releaseIntent as { status?: string; head?: string; tree?: string } | undefined;
  if (decision && report?.status === "needs_human" && run.committedState &&
      report.head === run.committedState.head && report.tree === run.committedState.tree)
    return { state: "human_decision", owner: "human", action: "captain_adjudicate_compatibility",
      reason: "The current release compatibility report needs a human decision.", evidence: "#/evidence/" + evidence.lastIndexOf(decision) };
  if (run.user_request?.status === "stale") return { state: "human_decision", owner: "human", action: null,
    reason: "The requested scope or target differs from the recorded objective.", evidence: "#/user_request/status" };
  const ready = (action: string, reason: string, evidence = "#/phase"): Next => ({ state: "ready", owner, action, reason, evidence });
  if (phase === "tdd_red") {
    const roots = run.policy.dependencyPreparation?.npmPackageRoots ?? [];
    const missing = roots.find(root => !evidence.some(item => {
      const receipt = item.receipt as { package_root?: string; head?: string } | undefined;
      return item.kind === "dependency_preparation_verified" && receipt?.package_root === root && receipt.head === run.baseHead;
    }));
    if (missing) return ready("captain_prepare_dependencies", "Prepare dependencies for " + missing + " before Red.",
      "#/policy/dependencyPreparation/npmPackageRoots/" + roots.indexOf(missing));
    if (last?.kind === "tdd_infrastructure_failure" || last?.kind === "dependency_preparation_infrastructure_failure")
      return ready("repair_infrastructure", "Resolve the recorded infrastructure failure before retrying Red.", ref);
    return ready("captain_record_red", "The failing test has not been recorded.");
  }
  if (phase === "prove") return ready("captain_prove", "The signed candidate requires proof.");
  if (phase === "implement") {
    if ((last?.kind === "iteration" && last.exitCode !== 0) || run.status === "red")
      return ready("repair", "Review the failed check and repair the original criterion.", last ? ref : "#/status");
    if (last?.kind === "iteration" && last.exitCode === 0)
      return ready("continue_implementation", "Review the passing check and checkpoint authorized changes when ready.", ref);
    return ready("continue_implementation", "Continue the original scope and run its focused checks.");
  }
  return { state: "unknown", owner: null, action: null, reason: "No next operation is established.", evidence: "#/phase" };
}

// Only the tail of this signed ledger can open the current runnable interval.
// Older receipts, task creation and the time of a status read never start a clock.
export function taskActivity(run: Run, now = Date.now(), resource?: TaskResource) {
  const last = run.evidence.at(-1);
  const begin = !last && run.phase === "tdd_red" && run.status === "running";
  const kind = typeof last?.kind === "string" ? last.kind : last?.proofReceiptVersion === 1 ? "proof" : begin ? "begin" : "unknown";
  const evidence = last ? "#/evidence/" + (run.evidence.length - 1) : begin ? "#/startedAt" : null;
  const stamp = begin ? run.startedAt : last?.recordedAt;
  const time = typeof stamp === "string" ? Date.parse(stamp) : NaN;
  const recorded = Number.isFinite(time) && time <= now && new Date(time).toISOString() === stamp;
  const next = nextStep(run, resource);
  const boundary = ["tdd_red", "iteration", "checkpoint_verification", "dependency_preparation_verified"].includes(kind);
  const current = resource?.state === "released" ? resource.matches_last_receipt : !last?.producerGeneration;
  const requests = run.user_request?.receipts ?? [];
  const interrupted = requests.some(receipt => receipt.decision === "revoked") &&
    requests.some(receipt => receipt.decision !== "unclear" && !(Date.parse(receipt.recordedAt) < time));
  const wait = next.state !== "ready" && next.state !== "unknown"
    ? { state: "not_applicable", ms: null, reason: next.reason, evidence: next.evidence }
    : next.state === "ready" && boundary && recorded && current && !interrupted
      ? { state: "known", ms: now - time, reason: null, evidence: evidence + "/recordedAt" }
      : { state: "unknown", ms: null, reason: "No verified start for the current runnable interval.",
        evidence: interrupted ? "#/user_request/receipts" : current ? evidence : "#/task_activity/resource" };
  return { observed_at: wait.state === "known" ? new Date(now).toISOString() : null, resource: resource ?? null,
    last_operation: { kind, scope: typeof last?.scope === "string" ? last.scope : null,
      exit_code: typeof last?.exitCode === "number" ? last.exitCode : null, recorded_at: recorded ? stamp : null, evidence },
    next, runnable_wait: wait };
}
