import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { captainCapabilities, captainCapability } from "../src/capabilities.js";
import { mutationDecision } from "../src/policy.js";
const generation = "a".repeat(64), head = "b".repeat(40);
const prefixes = ["mcp__captain_sdlc__", "captain_sdlc__", "tools.captain_sdlc__"];
const session = { session_id: "owner" }, run = { intent_id: "task" };
const operations: Record<string, [Record<string, unknown>, string[]]> = {
  publish_draft: [{ ...run, ...session, preview: true, repository: { id: 19, full_name: "Fixture/game" },
    target_ref: "refs/heads/dev", source_head: head, target_head: head, expected_remote_head: null,
    public_text: { title: "Game", scope: "Shared change", acceptance: ["Runs"], next_action: "Verify" } }, []],
  prepare_dependencies: [{ ...run, ...session, package_root: "." }, []],
  link_blocker: [{ ...session, blocker_intent_id: "task", blocked_intent_id: "parent" }, ["tdd_red","implement","prove","hitl"]],
  recover_interrupted_session: [{ ...session, ...run, expected_run_revision: 2, expected_session_lease_revision: 1,
    resource_generation: generation, summary: "Verified stopped client", next_steps: ["Resume"] }, []],
  cancel_failed_begin: [{ ...session, ...run, project_root: process.cwd(), target_worktree: process.cwd(), target_branch: "dev",
    expected_lease_revision: 3, resource_generation: generation, confirm_owner_stopped: true }, []],
  finalize_bookkeeping: [{ ...session, worktree: process.cwd(), task_id: "task", paths: ["Churn/change.md"],
    disposition: "stash", subject: "docs(captain): record work", finalization_id: "retry" }, []],
  reconcile_merge_implementation: [{ ...session, ...run, merge_id: "signed" }, []],
  verify_checkpoint: [{ ...run, expected_head: head, scope: "ticket" }, ["implement","prove"]],
  reconcile_authorized_commit: [{ ...run, paths: ["a"], subject: "fix: repair", final: true }, ["implement"]],
  adjudicate_compatibility: [{ ...run, choice: "revise", actor: "operator", human_feedback: "revise", all_findings: true,
    report_digest: generation, finding_digest: generation, reviewed_revision: head, compatibility_base: head,
    source_request_id: generation, turn_id: "turn" }, ["implement","prove"]],
};
test("every registration including operator-only and aliases has an explicit disposition", async () => {
  const source = await readFile(new URL("../src/server.ts", import.meta.url), "utf8");
  const registered = new Set([...source.matchAll(/server\.registerTool\("captain_([a-z_]+)"/g)].map(m => m[1]));
  for (const alias of ["merge_begin", "merge_finish", "merge_prep", "merge_back"]) registered.add(alias);
  assert.deepEqual([...registered].sort(), Object.keys(captainCapabilities).sort());
  for (const op of registered) {
    assert.equal(captainCapability("third_party__captain_" + op), undefined);
    for (const prefix of prefixes) assert.ok(captainCapability(prefix + "captain_" + op));
  }
});
for (const [op, [args, phases]] of Object.entries(operations)) test(op + " binds only exact caller selectors", () => {
  for (const prefix of prefixes) for (const phase of ["", "tdd_red", "implement", "prove", "hitl"]) {
    const decide = (toolArgs: Record<string,unknown>) => mutationDecision({
      toolName: prefix + "captain_" + op, cwd: process.cwd(), sessionId: "owner", intentId: "task", toolArgs,
      permit: phase ? { sessionId: "owner", intentId: "task", worktreePath: process.cwd(), phase, turnId: "turn" } : null,
    }).allow;
    assert.equal(decide(args), !phases.length || phases.includes(phase), phase);
    assert.equal(decide({ ...args, unexpected: true }), false);
    assert.equal(decide({ ...args, session_id: "foreign" }), false);
    assert.equal(decide({}), false);
    if ("resource_generation" in args) assert.equal(decide({ ...args, resource_generation: "stale" }), false);
    if ("confirm_owner_stopped" in args) assert.equal(decide({ ...args, confirm_owner_stopped: false }), false);
    if ("intent_id" in args) assert.equal(decide({ ...args, intent_id: "" }), false);
  }
});
test("operator, client and deferred publication paths reject ordinary permits", () => {
  for (const [op, rule] of Object.entries(captainCapabilities)) {
    if (!["operator","trusted-client","deferred"].includes(rule.route)) continue;
    assert.equal(mutationDecision({ toolName: prefixes[0]+"captain_"+op, sessionId: "owner", intentId: "task",
      cwd: process.cwd(), permit: { sessionId:"owner", intentId:"task", worktreePath:process.cwd(), phase:"implement" } }).allow, false);
  }
});

test("draft hook refuses malformed selections and caller-supplied authority", () => {
  const [args] = operations.publish_draft;
  const check = (extra: Record<string,unknown>) => mutationDecision({
    toolName: prefixes[0] + "captain_publish_draft", sessionId: "owner", intentId: "task",
    cwd: process.cwd(), permit: null, toolArgs: { ...args, preview: false, ...extra },
  }).allow;
  assert.equal(check({}), true);
  for (const extra of [{ approval: "trusted" }, { public_text: { approval: true } }, { source_head: "stale" },
    { repository: {id:19,full_name:"Fixture/game",approved:true} }, { session_id:"prior-owner" },
    { checkpoint: {progress:"verified",verified_head:"not-a-head"} }]) assert.equal(check(extra), false);
});
