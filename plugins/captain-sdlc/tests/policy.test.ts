import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { mutationDecision } from "../src/policy.js";

test("denies mutation before a same-turn Captain permit", () => {
  assert.equal(mutationDecision({ toolName: "apply_patch", cwd: "C:/repo", sessionId: "s", permit: null, command: "*** Update File: C:/repo/x.ts" }).allow, false);
});

test("denies permit reuse from another turn and mutation outside owned worktree", () => {
  const repository = path.resolve("policy-boundary-fixture");
  const permit = { sessionId: "s", worktreePath: path.join(repository, ".captain-sdlc/worktrees/x"), phase: "implement" };
  const ownedPatch = `*** Update File: ${path.join(permit.worktreePath, "a.ts")}`;
  assert.equal(mutationDecision({ toolName: "apply_patch", cwd: permit.worktreePath, sessionId: "other", permit, command: ownedPatch }).allow, false);
  assert.equal(mutationDecision({ toolName: "apply_patch", cwd: permit.worktreePath, sessionId: "s", permit, command: `*** Update File: ${path.join(repository, "outside.ts")}` }).allow, false);
  assert.equal(mutationDecision({ toolName: "apply_patch", cwd: permit.worktreePath, sessionId: "s", permit, command: ownedPatch }).allow, true);
});

test("read-only tools remain available before Captain begins", () => {
  assert.equal(mutationDecision({ toolName: "view_image", cwd: "C:/repo", sessionId: "s", permit: null }).allow, true);
  assert.equal(mutationDecision({ toolName: "exec_command", cwd: "C:/repo", sessionId: "s", permit: null, command: "Get-Content -Raw 'C:\\repo\\SKILL.md'" }).allow, true);
});

test("DF-009 keeps native read and operator notification tools available with or without a permit", () => {
  const cwd = path.resolve("policy-boundary-fixture");
  for (const phase of [null, "tdd_red", "implement", "prove", "hitl"]) {
    const permit = phase ? { sessionId: "s", phase, worktreePath: cwd } : null;
    const allowed = (toolName: string) => mutationDecision({ toolName, cwd, sessionId: "s", permit }).allow;
    for (const name of ["get_goal", "clockcurr_time", "send_message_to_user_async", "list_agent_models", "collaborationlist_agents"]) {
      assert.equal(allowed(name), true, name);
    }
    for (const name of ["create_goal", "update_goal", "get_goal_extra", "get_goal\n",
      "mcp__other__get_goal", "mcp__other__send_message_to_user_async", "mcp__codex_tui__send_message_to_thread",
      "mcp__other__list_agent_models", "mcp__other__collaborationlist_agents", "collaborationinterrupt_agent",
      "collaborationspawn_agent", "collaborationsend_message", "list_agent_models_extra", "write_stdin"]) {
      assert.equal(allowed(name), false, name);
    }
  }
});

test("DF-009 admits bounded pre-Begin inspection and rejects compound or write-capable commands", () => {
  const input = { cwd: "C:/repo", sessionId: "fresh", permit: null };
  for (const toolName of ["Bash", "exec_command", "shell_command"]) {
    for (const command of [
      "git status --short --branch", "git --no-optional-locks status --short --branch",
      "git log -12 --oneline", "git log --oneline -n 5",
      "Get-Content README.md", "Get-Content -Path ./docs/intro.md -Raw",
      "Get-Content -LiteralPath 'docs/project notes.md' -TotalCount 20",
    ]) {
      assert.equal(mutationDecision({ ...input, toolName, command }).allow, true, command);
    }
    for (const command of [
      "git status --short --branch; git add .", "git status --branch\ngit commit",
      "git log --oneline --output=notes", "git log -1 --ext-diff", "git -c core.pager=other log",
      "Get-Content README.md > copy", "Get-Content -Path $(Set-Content x y)",
      "Get-Content -LiteralPath 'x' | Set-Content y", "Get-Content a -OutVariable changed",
    ]) {
      assert.equal(mutationDecision({ ...input, toolName, command }).allow, false, command);
    }
  }
  for (const toolName of ["mcp__codex_tui__list_threads", "mcp__codex_tui__read_thread",
    "mcp__captain_sdlc__captain_begin_diagnose", "mcp__captain_sdlc__captain_session_interruption_status"]) {
    assert.equal(mutationDecision({ ...input, toolName }).allow, true, toolName);
  }
  for (const toolName of ["mcp__codex_tui__send_message_to_thread", "mcp__other__read_thread",
    "mcp__codex_tui__read_thread_write", "mcp__other__captain_begin_diagnose", "apply_patch"]) {
    assert.equal(mutationDecision({ ...input, toolName }).allow, false, toolName);
  }
});

test("DF-009 activation probes bind the installed script, profile and trusted host", () => {
  const profile = path.resolve("operator").replaceAll("\\", "/");
  const workspace = path.resolve("trusted").replaceAll("\\", "/");
  const scripts = profile + "/plugins/cache/personal/captain-sdlc/0.24.3/scripts";
  const cli = scripts + "/release-activation.mjs";
  const host = profile + "/bin/codex.exe";
  const input = { cwd: workspace, sessionId: "fresh", permit: null, toolName: "shell_command",
    diagnosticsScript: scripts + "/repository-diagnostics.mjs", codexExecutable: host };
  const identity = `node "${cli}" identity`;
  const verify = `node "${cli}" verify --profile "${profile}" --codex "${host}" --workspace "${workspace}" --cli "${cli}" --qualification "${workspace}/qualification.json"`;
  for (const command of [identity, verify]) assert.equal(mutationDecision({ ...input, command }).allow, true);
  for (const command of [identity + " --output file", verify + " --output file", verify.replace(host, "unknown.exe"),
    verify.replace("verify", "install"), verify.replace("--cli", "--source"), verify + " --codex other",
    verify.replace("trusted", "other"), identity.replace("activation", "other"), identity + " && git add ."]) {
    assert.equal(mutationDecision({ ...input, command }).allow, false, command);
  }
});

test("fresh sessions can invoke only the installed diagnostics CLI with literal read arguments", () => {
  const cwd = path.resolve("fixture repo");
  const diagnosticsScript = path.resolve("installed plugin/scripts/repository-diagnostics.mjs").replaceAll("\\", "/");
  const checkout = cwd.replaceAll("\\", "/");
  const input = { toolName: "exec_command", cwd, sessionId: "fresh", permit: null, diagnosticsScript };
  const cli = `node "${diagnosticsScript}"`;
  for (const arguments_ of [
    `audit --checkout "${checkout}"`,
    `reconcile --checkout "${checkout}" --target-ref refs/heads/dev --hosted`,
    `reconcile --checkout "${checkout}" --inventory-root "${checkout}/archive"`,
    `lookup-intent --checkout "${checkout}" --query 'Synthetic task'`,
    `diagnose-target --checkout "${checkout}" --target-ref refs/heads/dev --source-ref refs/heads/task`,
  ]) assert.equal(mutationDecision({ ...input, command: `${cli} ${arguments_}` }).allow, true, arguments_);
  for (const command of [
    `node ./scripts/repository-diagnostics.mjs reconcile --checkout "${checkout}"`,
    `${cli} retire --checkout "${checkout}"`,
    `${cli} reconcile --checkout "${checkout}" --apply`,
    `${cli} reconcile --checkout "${checkout}" --checkout elsewhere`,
    `${cli} reconcile --checkout "${checkout}"; git add .`,
    `${cli} reconcile --checkout "${checkout}" > result.json`,
    `${cli} reconcile --checkout "$repo"`,
    `${cli} reconcile --checkout "${checkout}" --inventory-root`,
    `node --require fixture.js "${diagnosticsScript}" reconcile --checkout "${checkout}"`,
    "git push origin dev",
  ]) assert.equal(mutationDecision({ ...input, command }).allow, false, command);
});

test("fresh sessions can inspect historical evidence while lifecycle writes remain gated", () => {
  const input = { cwd: path.resolve("repo"), sessionId: "fresh", permit: null };
  for (const tool of ["repository_audit", "intent_lookup", "merge_target_diagnose", "project_task_evidence", "read_task_evidence"])
    assert.equal(mutationDecision({ ...input, toolName: `mcp__captain_sdlc__captain_${tool}` }).allow, true, tool);
  for (const tool of ["archive_task_evidence", "stage_task_evidence", "publish_task_evidence", "repossess_branch_lease", "commit", "retire_external_worktree"])
    assert.equal(mutationDecision({ ...input, toolName: `mcp__captain_sdlc__captain_${tool}` }).allow, false, tool);
});

test("authorization lookup is read-only before and during a governed run", () => {
  for (const toolName of ["mcp__captain-sdlc__captain_user_authorization_status", "mcp__captain_sdlc__captain_user_authorization_status", "tools.captain-sdlc__captain_user_authorization_status"]) {
    for (const permit of [null, { sessionId: "s", worktreePath: "C:/repo", phase: "tdd_red" }]) {
      assert.equal(mutationDecision({ toolName, cwd: "C:/repo", sessionId: "s", permit }).allow, true, toolName);
    }
  }
  assert.equal(mutationDecision({ toolName: "mcp__captain-sdlc__captain_user_authorization_status_write", cwd: "C:/repo", sessionId: "s", permit: null }).allow, false);
});

test("standalone Merge Prep and Back use audited entry paths without reopening implementation", () => {
  for (const namespace of ["mcp__captain-sdlc__", "mcp__captain_sdlc__", "tools.captain-sdlc__", "captain-sdlc__"]) {
    for (const operation of ["merge_prep", "merge_back", "merge_begin", "merge_finish"]) {
      const toolName = `${namespace}captain_${operation}`;
      for (const permit of [null, { sessionId: "s", worktreePath: "C:/repo/owned", phase: "complete", intentId: "completed-task" }]) {
        assert.equal(mutationDecision({ toolName, cwd: "C:/repo/owned", sessionId: "s", permit }).allow, true, toolName);
      }
    }
  }
  assert.equal(mutationDecision({ toolName: "mcp__captain-sdlc__captain_merge_back_force", cwd: "C:/repo/owned", sessionId: "s", permit: null }).allow, false);
  for (const operation of ["merge_begin_force", "merge_finish_force"]) {
    assert.equal(mutationDecision({ toolName: `mcp__captain_sdlc__captain_${operation}`, cwd: "C:/repo/owned", sessionId: "s", permit: null }).allow, false);
  }
});

test("standalone merge status is read-only without an implementation permit", () => {
  for (const toolName of ["mcp__captain-sdlc__captain_merge_status", "mcp__captain_sdlc__captain_merge_status", "tools.captain-sdlc__captain_merge_status"]) {
    for (const permit of [null, { sessionId: "s", worktreePath: "C:/repo/owned", phase: "complete", intentId: "completed-task" }]) {
      assert.equal(mutationDecision({ toolName, cwd: "C:/repo/owned", sessionId: "s", permit }).allow, true, toolName);
    }
  }
  assert.equal(mutationDecision({ toolName: "mcp__captain-sdlc__captain_merge_status_write", cwd: "C:/repo/owned", sessionId: "s", permit: null }).allow, false);
});

test("exact merge lease recovery enters its server checks without reopening implementation", () => {
  for (const namespace of ["mcp__captain-sdlc__", "mcp__captain_sdlc__", "tools.captain-sdlc__", "captain-sdlc__"]) {
    const toolName = `${namespace}captain_recover_merge_lease`;
    for (const permit of [null, { sessionId: "s", worktreePath: "C:/repo/owned", phase: "complete", intentId: "completed-task" }]) {
      assert.equal(mutationDecision({ toolName, cwd: "C:/repo/owned", sessionId: "s", permit }).allow, true, toolName);
    }
    for (const suffix of ["_force", "_write"]) {
      assert.equal(mutationDecision({ toolName: `${toolName}${suffix}`, cwd: "C:/repo/owned", sessionId: "s", permit: null }).allow, false);
    }
  }
  assert.equal(mutationDecision({ toolName: "mcp__unknown__captain_recover_merge_lease", cwd: "C:/repo/owned", sessionId: "s", permit: null }).allow, false);
  assert.equal(mutationDecision({ toolName: "mcp__captain-sdlc__captain_abort_merge", cwd: "C:/repo/owned", sessionId: "s", permit: null }).allow, false);
});

test("denies direct or nested Git metadata mutation paths", () => {
  const worktreePath = "C:/repo/.captain-sdlc/worktrees/x", permit = { sessionId: "s", worktreePath, phase: "implement" };
  for (const target of [`${worktreePath}/.git`, `${worktreePath}/.git/config`, `${worktreePath}/src/.git/hooks/x`]) assert.equal(mutationDecision({ toolName: "apply_patch", cwd: worktreePath, sessionId: "s", permit, command: `*** Update File: ${target}` }).allow, false, target);
});

test("audited merge preparation is allowed only for an owned implementation permit", () => {
  const toolName = "mcp__captain-sdlc__captain_prepare_merge", worktreePath = "C:/repo/.captain-sdlc/worktrees/x";
  assert.equal(mutationDecision({ toolName, cwd: worktreePath, sessionId: "s", permit: null }).allow, false);
  assert.equal(mutationDecision({ toolName, cwd: worktreePath, sessionId: "s", intentId: "i", permit: { sessionId: "s", worktreePath, phase: "tdd_red", intentId: "i" } }).allow, false);
  assert.equal(mutationDecision({ toolName, cwd: worktreePath, sessionId: "s", intentId: "other", permit: { sessionId: "s", worktreePath, phase: "implement", intentId: "i" } }).allow, false);
  assert.equal(mutationDecision({ toolName, cwd: worktreePath, sessionId: "s", intentId: "i", permit: { sessionId: "s", worktreePath, phase: "implement", intentId: "i" } }).allow, true);
});

test("governed MCP mutations cannot target a different signed run", () => {
  const worktreePath = "C:/repo/.captain-sdlc/worktrees/x", permit = { sessionId: "s", worktreePath, phase: "implement", intentId: "owned" };
  for (const toolName of ["mcp__captain-sdlc__captain_record_red", "mcp__captain-sdlc__captain_run_check", "mcp__captain-sdlc__captain_prepare_merge", "mcp__captain-sdlc__captain_abort_merge", "mcp__captain-sdlc__captain_commit", "mcp__captain-sdlc__captain_record_commit", "mcp__captain-sdlc__captain_prove"]) {
    assert.equal(mutationDecision({ toolName, cwd: worktreePath, sessionId: "s", intentId: "other", permit }).allow, false, toolName);
  }
});

test("final commit recovery can enter during prove while other commit requests remain server-gated", () => {
  const worktreePath = "C:/repo/.captain-sdlc/worktrees/x", permit = { sessionId: "s", worktreePath, phase: "prove", intentId: "owned" };
  assert.equal(mutationDecision({ toolName: "mcp__captain-sdlc__captain_commit", cwd: worktreePath, sessionId: "s", intentId: "owned", permit }).allow, true);
  assert.equal(mutationDecision({ toolName: "mcp__captain-sdlc__captain_commit", cwd: worktreePath, sessionId: "s", intentId: "other", permit }).allow, false);
  assert.equal(mutationDecision({ toolName: "mcp__captain-sdlc__captain_prepare_merge", cwd: worktreePath, sessionId: "s", intentId: "owned", permit }).allow, false);
});

test("denies production edits before red, unknown tools, and multiline shell bypasses", () => {
  const permit = { sessionId: "s", worktreePath: "C:/repo/.captain-sdlc/worktrees/x", phase: "tdd_red" };
  assert.equal(mutationDecision({ toolName: "apply_patch", cwd: permit.worktreePath, sessionId: "s", permit, command: "*** Update File: C:/repo/.captain-sdlc/worktrees/x/src/a.ts" }).allow, false);
  assert.equal(mutationDecision({ toolName: "apply_patch", cwd: permit.worktreePath, sessionId: "s", permit, command: "*** Add File: C:/repo/.captain-sdlc/worktrees/x/tests/a.test.ts" }).allow, true);
  assert.equal(mutationDecision({ toolName: "mcp__unknown__write_file", cwd: permit.worktreePath, sessionId: "s", permit }).allow, false);
  assert.equal(mutationDecision({ toolName: "Bash", cwd: permit.worktreePath, sessionId: "s", permit: null, command: "git status\necho bad>x" }).allow, false);
});

test("durable user request lookup is exactly read-only under normalized Captain tool names", () => {
  const permits = [null, { sessionId: "s", worktreePath: "C:/repo", phase: "tdd_red" },
    { sessionId: "other", worktreePath: "C:/repo", phase: "complete" }];
  for (const namespace of ["mcp__captain-sdlc__", "mcp__captain_sdlc__", "tools.captain-sdlc__", "tools.captain_sdlc__", "captain-sdlc__", "captain_sdlc__"]) {
    const toolName = namespace + "captain_user_request_status";
    for (const permit of permits) assert.equal(
      mutationDecision({ toolName, cwd: "C:/repo", sessionId: "s", permit }).allow, true, toolName);
    for (const suffix of ["_write", "_force", "_record"]) assert.equal(
      mutationDecision({ toolName: toolName + suffix, cwd: "C:/repo", sessionId: "s", permit: null }).allow, false);
  }
  for (const toolName of ["mcp__unknown__captain_user_request_status", "captain_user_request_status",
    "mcp__captain-sdlc__captain_record_user_request", "mcp__captain-sdlc__captain_user_request"]) {
    assert.equal(mutationDecision({ toolName, cwd: "C:/repo", sessionId: "s", permit: null }).allow, false, toolName);
  }
});
