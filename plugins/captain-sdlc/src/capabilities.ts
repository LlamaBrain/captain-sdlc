export const captainCapabilityVersion = 1;

type Phase = "tdd_red" | "implement" | "prove" | "hitl";
type Category = "inspection" | "bootstrap" | "implementation" | "recovery" | "coordination" | "bookkeeping" | "publication" | "operator";
export type Capability =
  | { category: Category; route: "read" | "signed-entry" }
  | { category: Category; route: "permit"; phases: readonly Phase[]; intentKey?: string; callerSession?: true }
  | { category: Category; route: "session"; identity: readonly string[] }
  | { category: Category; route: "operator" | "trusted-client" | "deferred"; recovery: string };

const allActive = ["tdd_red", "implement", "prove", "hitl"] as const;
const permit = (phases: Phase[], category: Category = "implementation"): Capability => ({ category, route: "permit", phases });
const session = (category: Category, identity: string[]): Capability => ({ category, route: "session", identity });

const capabilities: Record<string, Capability> = Object.create(null);
function register(definition: Capability, names: string[]) {
  for (const name of names) {
    if (capabilities[name]) throw new Error("Duplicate Captain operation " + name);
    capabilities[name] = Object.freeze(definition);
  }
}

register({ category: "inspection", route: "read" }, [
  "status", "user_authorization_status", "user_request_status", "merge_status", "doctor", "repository_audit",
  "intent_lookup", "merge_target_diagnose", "project_task_evidence", "read_task_evidence", "runtime_identity",
  "runtime_task_compatibility", "begin_diagnose", "branch_lease_diagnose", "failed_begin_lease_diagnose",
  "session_interruption_status", "merge_diagnose", "bookkeeping_status",
]);
register({ category: "bootstrap", route: "signed-entry" }, ["issue_intent", "begin_implementation", "resume_implementation"]);
register({ category: "recovery", route: "signed-entry" }, [
  "merge_prep", "merge_back", "merge_begin", "merge_finish", "recover_merge_lease",
]);
register({ category: "publication", route: "signed-entry" }, ["publish_draft"]);

register(permit(["tdd_red", "implement"]), ["prepare_documentation"]);
register(permit(["tdd_red"]), ["record_red"]);
register(permit(["implement"]), ["run_check", "prepare_merge", "abort_merge", "record_commit", "migrate_plan_state"]);
register(permit(["implement", "prove"]), ["commit"]);
register(permit(["prove"]), ["prove"]);
register(permit(["hitl"]), ["record_plan_review"]);
register({ category: "implementation", route: "permit", phases: allActive }, ["pause_implementation", "record_hitl_feedback"]);

register(session("inspection", ["project_root", "request_id"]), ["dispatch_status"]);
register(session("bootstrap", ["intent_id", "package_root"]), ["prepare_dependencies"]);
register(session("recovery", ["intent_id", "target_branch", "target_worktree", "resource_generation"]), ["cancel_failed_begin"]);
register(session("recovery", ["intent_id", "resource_generation"]), ["recover_interrupted_session"]);
register(session("recovery", ["intent_id", "merge_id"]), ["reconcile_merge_implementation"]);
register(session("bookkeeping", ["worktree", "task_id"]), ["finalize_bookkeeping"]);
register(permit(["implement", "prove"], "recovery"), ["verify_checkpoint", "adjudicate_compatibility"]);
register(permit(["implement"], "recovery"), ["reconcile_authorized_commit"]);
register({
  category: "coordination", route: "permit", phases: allActive, intentKey: "blocker_intent_id", callerSession: true,
}, ["link_blocker"]);

register({
  category: "operator", route: "operator",
  recovery: "Use the operator transport with the exact diagnosed lease generation and recorded repossession authorization.",
}, ["repossess_branch_lease", "repossess_failed_begin"]);
register({
  category: "operator", route: "operator",
  recovery: "Use the authorized operator transport with the exact approval and retained Git evidence.",
}, ["record_external_retirement", "supersede_merge_prep"]);
register({
  category: "operator", route: "trusted-client",
  recovery: "Use the trusted client adapter with the actual client owner and, for close, its bound private capability.",
}, ["bind_session_owner", "record_session_closed"]);
register({
  category: "publication", route: "deferred",
  recovery: "CAP-CORE-TOOLS2 tracks the evidence and publication paths. A preview is not execution authorization.",
}, [
  "archive_task_evidence", "stage_task_evidence", "publish_task_evidence", "publish_issue_progress",
  "link_task_project", "publish_task_issue",
]);

export const captainCapabilities = Object.freeze(capabilities);

export function captainCapability(toolName: string): Capability | undefined {
  const name = /^(?:mcp__|tools\.)?captain[-_]sdlc__captain_([a-z_]+)$/i.exec(toolName)?.[1].toLowerCase();
  return name === undefined ? undefined : captainCapabilities[name];
}
