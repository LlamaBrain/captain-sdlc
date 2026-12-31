#!/usr/bin/env node
import { mutationDecision, frozenPlanMutationReason, repositoryDiagnosticsSelection } from "../dist/policy.js";
import { git, withReadOnlyGit } from "../dist/workspace.js";
import { validPermit, permitDiagnostic, latestRun } from "./authoritative-state.mjs";
import { readUserRequestSource } from "../dist/user-request-source.js";
import { repositoryIsGoverned, repositoryUsesLowStrictness } from "./governed-repository.mjs";
import { hooksEnabled } from "./hook-control.mjs";
import { lstat, realpath } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { captainCapability } from "../dist/capabilities.js";
import path from "node:path";
let raw = ""; for await (const chunk of process.stdin) raw += chunk;
const input = JSON.parse(raw || "{}"), data = process.env.PLUGIN_DATA || process.env.CAPTAIN_PLUGIN_DATA;
const cwd = input.cwd || process.cwd();
const auditedInput = /^(Edit|Write)$/i.test(input.tool_name || "") && typeof input.tool_input?.file_path === "string"
  ? `*** Update File: ${input.tool_input.file_path}`
  : input.tool_input?.command || input.tool_input?.cmd || input.tool_input?.patch || "";
if (data && !await hooksEnabled(data)) process.exit(0);
const diagnosticsScript = fileURLToPath(new URL("./repository-diagnostics.mjs", import.meta.url));
const toolName = input.tool_name || "";
const shell = /^(Bash|exec_command|shell_command)$/i.test(toolName);
if ((toolName === "mcp__codex_tui__send_message_to_thread" && typeof input.tool_input?.prompt === "string" &&
      input.tool_input.prompt.startsWith("[Captain ")) ||
    (shell && typeof auditedInput === "string" && auditedInput.startsWith('node "') &&
      auditedInput.includes("/captain-supervisor/scripts/supervisor.mjs"))) {
  const result = await import("../skills/captain-supervisor/scripts/transport.mjs")
    .then(module => module.supervisorDecision(data,input))
    .catch(() => ({allow:false,reason:"Captain SDLC: missing or stale supervisor scope. Refresh or use operator relay."}));
  if (!result.allow) process.stdout.write(JSON.stringify({hookSpecificOutput:{
    hookEventName:"PreToolUse",permissionDecision:"deny",permissionDecisionReason:result.reason,
  }}));
  process.exit(0);
}
const capability = captainCapability(toolName);
const operation = capability && toolName.split("__").at(-1).toLowerCase();
const control = fileURLToPath(new URL("./hook-control.mjs", import.meta.url)).replaceAll("\\", "/");
if (shell && auditedInput === 'node "' + control + '" off') {
  const receipt = data && await readUserRequestSource(data, {
    projectRoot: cwd, sessionId: input.session_id, turnId: input.turn_id,
  }).catch(() => undefined);
  if (receipt && /^temporarily disable captain enforcement for emergency recovery\.?$/i.test(receipt.originalText.trim()))
    process.exit(0);
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny",
    permissionDecisionReason: "Captain SDLC: emergency suspension requires this session's signed operator request 'Temporarily disable Captain enforcement for emergency recovery.' or direct operator control." } }));
  process.exit(0);
}
const diagnosticTool = /^(?:mcp__|tools\.)?captain[-_]sdlc__captain_(merge_target_diagnose|project_task_evidence|read_task_evidence)$/i.exec(toolName);
const selection = shell
  ? repositoryDiagnosticsSelection(auditedInput, diagnosticsScript) : diagnosticTool && {
    checkout: diagnosticTool[1].toLowerCase() === "merge_target_diagnose" ? input.tool_input?.target_worktree : input.tool_input?.checkout,
    inventoryRoots: [],
  };
const request = { toolName, toolArgs: input.tool_input, cwd, sessionId: input.session_id || "", command: auditedInput,
  intentId: input.tool_input?.intent_id || input.tool_input?.resume_intent_id,
  diagnosticsScript, codexExecutable: process.env.CAPTAIN_CODEX_EXECUTABLE };
let decision = mutationDecision({ ...request, permit: null });
if (decision.allow && capability?.route === "session") {
  const roots = ["project_root", "worktree", "target_worktree"].flatMap(key =>
    typeof input.tool_input?.[key] === "string" ? [input.tool_input[key]] : []);
  if (["captain_prepare_dependencies", "captain_publish_draft", "captain_recover_interrupted_session", "captain_reconcile_merge_implementation"].includes(operation)) {
    const run = await latestRun(data, input.tool_input.intent_id).catch(() => null);
    if (!run || run.sessionId !== input.session_id ||
        (operation === "captain_prepare_dependencies" && (run.phase !== "tdd_red" || run.status !== "running"))) {
      decision.allow = false;
      decision.reason = "Captain SDLC: refresh captain_status for the exact signed owner and phase. Use signed resume for a replacement session.";
    } else roots.push(run.worktreePath);
  }
  if (roots.length) {
    const commonDirectory = async cwd => realpath(await git(
      ["--no-optional-locks", "rev-parse", "--path-format=absolute", "--git-common-dir"], cwd,
    ));
    const sameRepository = await (async () => {
      const current = await commonDirectory(input.cwd || process.cwd());
      for (const root of roots) {
        if (!path.isAbsolute(root) || path.relative(current, await commonDirectory(root)) !== "") return false;
      }
      return true;
    })().catch(() => false);
    if (!sameRepository) {
      decision.allow = false;
      decision.reason = "Captain SDLC: scoped recovery requires the current authorized Git repository. Use the operator transport for a verified external repository.";
    }
  }
}
if (decision.allow && !selection) process.exit(0);

let permit = null;
if (!decision.allow && !['session', 'operator', 'trusted-client', 'deferred'].includes(capability?.route)) {
  try {
    ({ permit } = await validPermit(data, input.session_id, input.turn_id));
  } catch (error) {
    decision.reason = permitDiagnostic(error);
  }
  if (permit) decision = mutationDecision({ ...request, permit });
}
const frozenReason = frozenPlanMutationReason({ ...request, permit });
if (!capability && !frozenReason && (await repositoryUsesLowStrictness(cwd) || !await repositoryIsGoverned(cwd))) process.exit(0);
if (selection) {
  const sameRepository = await withReadOnlyGit(async () => {
    if (typeof selection.checkout !== "string" || !path.isAbsolute(selection.checkout)) return false;
    const locate = async (checkout, selector) => realpath(await git(["--no-optional-locks", "rev-parse", "--path-format=absolute", selector], checkout));
    const [current, requested, root] = await Promise.all([locate(cwd, "--git-common-dir"),
      locate(selection.checkout, "--git-common-dir"), locate(cwd, "--show-toplevel")]);
    if (path.relative(current, requested) !== "") return false;
    for (const directory of selection.inventoryRoots) {
      const relative = path.relative(root, await realpath(directory));
      if (relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative)) return false;
    }
    return true;
  }).catch(() => false);
  if (!sameRepository) {
    decision.allow = false;
    decision.reason = "Captain SDLC: repository discovery requires the current authorized repository. Use an authorized operator transport for external recovery roots.";
  }
}
if (decision.allow && permit && /(?:^|\.)(?:apply_patch|Edit|Write)$/i.test(input.tool_name || "")) {
  const targets = [...String(auditedInput).matchAll(/^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+)$/gm)].map(m => path.resolve(input.cwd || process.cwd(), m[1].trim()));
  const owned = path.resolve(permit.worktreePath), physicalOwned = path.resolve(await realpath(owned));
  const insideOrSame = candidate => { const relative = path.relative(owned, path.resolve(candidate)); return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative)); };
  for (const target of targets) for (let cursor = target; insideOrSame(cursor); cursor = path.dirname(cursor)) { try { const info = await lstat(cursor); const physical = path.resolve(await realpath(cursor)), relative = path.relative(physicalOwned, physical); if (info.isSymbolicLink() || relative.startsWith(`..${path.sep}`) || relative === ".." || path.isAbsolute(relative)) throw new Error("reparse"); } catch (error) { if (error?.code !== "ENOENT") { decision.allow = false; decision.reason = "Captain SDLC: mutation target crosses a reparse point or physical worktree boundary."; break; } } if (path.resolve(cursor).toLowerCase() === owned.toLowerCase()) break; }
}
if (!decision.allow) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: decision.reason } }));
