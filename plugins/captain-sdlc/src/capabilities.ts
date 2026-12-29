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

const clientOperations = new Set([
  "get_goal","clockcurr_time","list_agent_models","collaborationlist_agents","view_image","update_plan",
  "request_user_input","request_user_input_async","send_message_to_user_async","list_mcp_resources",
  "list_mcp_resource_templates","read_mcp_resource","mcp__codex_tui__list_threads","mcp__codex_tui__read_thread",
  "mcp__codex_tui__get_worktree_creation_status","mcp__codex_tui__list_archived_threads","mcp__codex_tui__wait_threads","mcp__codex_tui__list_worktrees",
]);
const githubReads = new Set([
  "compare_commits", "fetch", "fetch_blob", "fetch_commit",
  "fetch_commit_workflow_runs", "fetch_file", "fetch_issue", "fetch_issue_comments",
  "fetch_pr", "fetch_pr_comments", "fetch_pr_file_patch", "fetch_pr_patch",
  "fetch_workflow_job_logs", "fetch_workflow_job_steps", "fetch_workflow_run_artifacts", "fetch_workflow_run_jobs",
  "get_commit", "get_commit_combined_status", "get_contents", "get_issue",
  "get_issue_comment_reactions", "get_pr_diff", "get_pr_files", "get_pr_info",
  "get_pr_reactions", "get_pr_review_comment_reactions", "get_profile", "get_pull_request",
  "get_repo", "get_repo_collaborator_permission", "get_repository", "get_user_login",
  "get_users_recent_prs_in_repo", "list_branches", "list_commits", "list_installations",
  "list_installed_accounts", "list_issues", "list_pr_changed_filenames", "list_pull_request_review_threads",
  "list_pull_request_reviews", "list_pull_requests", "list_recent_issues", "list_repositories",
  "list_repositories_by_affiliation", "list_repositories_by_installation", "list_user_org_memberships", "list_user_orgs",
  "list_workflows", "search", "search_branches", "search_code",
  "search_commits", "search_installed_repositories_streaming", "search_installed_repositories_v2", "search_issues",
  "search_prs", "search_repositories",
]);

export function clientOperation(name: string, args: Record<string, unknown>):
  {kind:"inspect"|"client"} | {kind:"blocked";reason:string} {
  // Client permissions still apply. Captain neither grants communication nor
  // rewrites operator messages into signed task intake.
  if(clientOperations.has(name)) return {kind:"client"};
  if(name==="mcp__codex_tui__send_message_to_thread" && typeof args.threadId==="string" && args.threadId &&
    typeof args.prompt==="string" && args.prompt.trim() && !args.prompt.startsWith("[Captain ")) return {kind:"client"};
  if(["collaborationsend_message","collaborationfollowup_task"].includes(name) && typeof args.target==="string" &&
    typeof args.message==="string") return {kind:"client"};
  if(name==="collaborationspawn_agent" && typeof args.task_name==="string" && typeof args.message==="string") return {kind:"client"};
  if(name==="collaborationwait_agent" || name==="yield_time" || (name==="write_stdin" && !args.chars && Number.isInteger(args.session_id))) return {kind:"client"};
  if(name==="create_goal" && typeof args.objective==="string" || name==="update_goal" && typeof args.status==="string") return {kind:"client"};
  const github=/^mcp__codex_apps__github_{1,2}([a-z][a-z_]+)$/.exec(name);
  if(github && githubReads.has(github[1])) return {kind:"inspect"};
  if(github) return {kind:"blocked",reason:"Hosted repository mutation requires the authorized publication or integration route"};
  // Tools without a repository effect stay with the client. Never infer trust
  // from a suffix, delegate Captain lookalikes or authorize arbitrary file APIs.
  if(/^(?:web__run|image_gen__imagegen|clock__curr_time|clock__sleep)$/.test(name)) return {kind:"client"};
  return {kind:"blocked",reason:"Unclassified tool or invalid arguments. Use a supported client operation or an authenticated Captain entry point"};
}
