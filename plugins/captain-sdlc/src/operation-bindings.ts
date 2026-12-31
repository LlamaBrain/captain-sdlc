// Keep this module free of runtime SDK dependencies. It also runs in the installed hook.
type Check = (value: unknown) => boolean;
type Binding = { required: Record<string, Check>; optional?: Record<string, Check>; recovery: string };
const text = (v: unknown): v is string => typeof v === "string" && !!v.trim();
const id: Check = v => text(v) && /^[A-Za-z0-9_-]+$/.test(v);
const digest: Check = v => text(v) && /^[a-f0-9]{64}$/i.test(v);
const oid: Check = v => text(v) && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(v);
const revision: Check = v => Number.isSafeInteger(v) && Number(v) >= 0;
const strings: Check = v => Array.isArray(v) && v.length > 0 && v.every(text);
const oneOf = (...values: string[]): Check => v => text(v) && values.includes(v);
const owner = { session_id: text, intent_id: id };
const exactObject = (required: Record<string, Check>, optional: Record<string, Check> = {}): Check => value => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const object = value as Record<string, unknown>;
  return Object.entries(required).every(([key, check]) => Object.hasOwn(object, key) && check(object[key])) &&
    Object.keys(object).every(key => Object.hasOwn(required,key) || (Object.hasOwn(optional,key) && optional[key](object[key])));
};
const positive: Check = value => Number.isSafeInteger(value) && Number(value) > 0;
const draftHead: Check = value => text(value) && /^[a-f0-9]{40}$/.test(value);
const nullableHead: Check = value => value === null || draftHead(value);
const bindings: Record<string, Binding> = {
  publish_draft: {
    required: { ...owner, source_head: draftHead, target_head: draftHead, expected_remote_head: nullableHead,
      target_ref: v => text(v) && /^refs\/heads\/[\w./-]+$/.test(v) && !v.includes(".."),
      repository: exactObject({ id: positive, full_name: v => text(v) && /^[\w.-]+\/[\w.-]+$/.test(v) }),
      public_text: exactObject({ title: text, scope: text, acceptance: strings, next_action: text }) },
    optional: { preview: v => typeof v === "boolean", existing_pull_number: positive,
      checkpoint: exactObject({ progress: oneOf("implementing","verification-failed","paused","resumed","verified","handoff"),
        verified_head: nullableHead }, { blocker: text }) },
    recovery: "Use the current task owner, exact source and target heads and approved public draft selection",
  },
  prepare_dependencies: {
    required: { ...owner, package_root: text },
    recovery: "Use the active Red owner and a package root in the captured dependencyPreparation policy",
  },
  link_blocker: {
    required: { session_id: text, blocked_intent_id: id, blocker_intent_id: id },
    recovery: "Use captain_doctor to select a paused parent and this session's active same-project blocker",
  },
  recover_interrupted_session: {
    required: { ...owner, expected_run_revision: revision, expected_session_lease_revision: revision,
      resource_generation: digest, summary: text, next_steps: strings },
    recovery: "Refresh captain_session_interruption_status for the stopped owner. Replacement sessions use signed resume",
  },
  cancel_failed_begin: {
    required: { ...owner, target_worktree: text, project_root: text, target_branch: text,
      expected_lease_revision: revision, resource_generation: digest, confirm_owner_stopped: v => v === true },
    recovery: "Refresh captain_begin_diagnose and confirm that all attempts have stopped before cancelling",
  },
  reconcile_merge_implementation: {
    required: { ...owner, merge_id: text },
    recovery: "Select the same-session implementation and signed candidate from captain_merge_status",
  },
  finalize_bookkeeping: {
    required: { task_id: text, worktree: text, session_id: text, disposition: oneOf("commit", "stash"), paths: strings, subject: text },
    optional: { finalization_id: id, expected_snapshot: v => !!v && typeof v === "object" && !Array.isArray(v) },
    recovery: "Use captain_bookkeeping_status for the exact opted-in paths and existing finalization ID",
  },
  verify_checkpoint: {
    required: { intent_id: id, expected_head: oid, scope: oneOf("ticket", "affected-regression", "feature-smoke") },
    optional: { ticket_filter: text },
    recovery: "Use the exact signed checkpoint HEAD and captured scope from captain_status",
  },
  reconcile_authorized_commit: {
    required: { intent_id: id, paths: strings, subject: text },
    optional: { final: v => v === true, breaking_description: text, task_outcome: oneOf("Implements", "Completes", "Needs-QA") },
    recovery: "Retrieve the discarded final commit request from captain_status and supply its exact paths and subject",
  },
  adjudicate_compatibility: {
    required: { intent_id: id, choice: oneOf("confirm-major","reject-major","revise"), actor: text, human_feedback: text,
      all_findings: v => typeof v === "boolean", report_digest: digest, finding_digest: digest, reviewed_revision: oid,
      compatibility_base: oid, source_request_id: digest, turn_id: text },
    recovery: "Obtain the operator's exact decision on the current report and bind its UserPromptSubmit receipt",
  },
};

export function bindingError(operation: string, args: Record<string, unknown>): string | undefined {
  if (!Object.hasOwn(bindings, operation)) return;
  const { required, optional, recovery } = bindings[operation];
  for (const [key, check] of Object.entries(required)) {
    if (!Object.hasOwn(args, key) || !check(args[key])) return "Missing or invalid " + key + ". " + recovery;
  }
  for (const key of Object.keys(args)) {
    if (!Object.hasOwn(required, key) && (!optional || !Object.hasOwn(optional, key) || !optional[key](args[key])))
      return "Unexpected or invalid argument " + key + ". " + recovery;
  }
}
