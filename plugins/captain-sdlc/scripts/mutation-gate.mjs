#!/usr/bin/env node
import { checkDevelopment, protectedPath } from "./development-boundary.mjs";
import { classifyOperation, mutationDecision, frozenPlanMutationReason, repositoryDiagnosticsSelection } from "../dist/policy.js";
import { git, withReadOnlyGit } from "../dist/workspace.js";
import { validPermit, permitDiagnostic, latestRun } from "./authoritative-state.mjs";
import { readAuthorizedReadOnly } from "../dist/authority.js";
import { readUserRequestSource } from "../dist/user-request-source.js";
import { repositoryState, repositoryUsesLowStrictness } from "./governed-repository.mjs";
import { authorityRoot, hooksEnabled } from "./hook-control.mjs";
import { lstat, realpath } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { captainCapability } from "../dist/capabilities.js";
import path from "node:path";
let raw = ""; for await (const chunk of process.stdin) raw += chunk;
const input = JSON.parse(raw || "{}");
let data, authorityError;
try { data = authorityRoot(); } catch (error) { authorityError = error; }
const origin = input.cwd || process.cwd();
const args = input.tool_input ?? {};
const cwd = typeof args.workdir === "string" ? path.resolve(origin,args.workdir) : origin;
const plugin = fileURLToPath(new URL("../",import.meta.url));
const auditedInput = /^(Edit|Write)$/i.test(input.tool_name || "") && typeof input.tool_input?.file_path === "string"
  ? `*** Update File: ${input.tool_input.file_path}`
  : input.tool_input?.command || input.tool_input?.cmd || input.tool_input?.patch || (input.tool_name==="apply_patch" ? args.input : "") || "";
if (data && !await hooksEnabled(data, "PreToolUse")) process.exit(0);
const diagnosticsScript = fileURLToPath(new URL("./repository-diagnostics.mjs", import.meta.url));
const toolName = input.tool_name || "";
const shell = /^(Bash|exec_command|shell_command)$/i.test(toolName);
if ((shell || /^(apply_patch|Edit|Write)$/i.test(toolName)) &&
    (["command","cmd","patch","input","file_path"].filter(key=>Object.hasOwn(args,key)).length!==1 ||
     typeof auditedInput!=="string" || (shell && !("cmd" in args || "command" in args)) ||
     (shell && args.shell && !["powershell","pwsh","bash","/bin/bash","/bin/sh"].includes(args.shell)))) {
  process.stdout.write(JSON.stringify({hookSpecificOutput:{hookEventName:"PreToolUse",permissionDecision:"deny",
    permissionDecisionReason:"Captain SDLC: ambiguous command or target. Supply one literal tool payload using the workspace shell."}}));
  process.exit(0);
}
if (authorityError) {
  // Ambiguous data cannot suspend a hook or supply mutation authority. Leave inspection reachable.
  const operation = classifyOperation({ toolName, cwd, command: auditedInput, toolArgs: args, permit: null, sessionId: input.session_id, diagnosticsScript });
  if (operation.kind !== "inspect" && captainCapability(toolName)?.route !== "read") {
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny",
      permissionDecisionReason: authorityError.message } }));
    process.exit(0);
  }
}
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
const maintenance = [""," PreToolUse"," UserPromptSubmit"," Stop"].find(suffix => auditedInput === 'node "' + control + '" off' + suffix);
if (shell && maintenance!==undefined) {
  // A maintenance instruction names the affected event. A later instruction
  // supersedes it. Never infer global control from a single-event request.
  const query = { projectRoot: origin, sessionId: input.session_id, turnId: input.turn_id };
  const receipt = data && await (async () => {
    const parent = await readUserRequestSource(data, query);
    if (!parent) return;
    let current = parent;
    for (let i=1;;i++) {
      const slot = await readAuthorizedReadOnly(data, "instruction-order", parent.id+"-"+i)
        .catch(error=>{ if(error.code!=="ENOENT") throw error; });
      if (!slot) return current;
      if (slot.parent!==parent.id || slot.instructionSequence!==i) return;
      current = await readUserRequestSource(data,{...query,sourceId:slot.id});
      if (current?.instructionSequence!==i) return;
    }
  })().catch(()=>undefined);
  const direction = receipt?.source==="UserPromptSubmit" &&
    /^(?:please )?(?:temporarily )?(?:disable|suspend|turn off) captain (enforcement|PreToolUse|Stop|UserPromptSubmit)(?: for (?:emergency recovery|maintenance))?\.?$/i.exec(receipt.originalText.trim());
  if (direction && direction[1].toLowerCase()===(maintenance.trim() || "enforcement").toLowerCase()) process.exit(0);
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny",
    permissionDecisionReason: "Captain SDLC: emergency suspension requires signed operator direction for Captain" + (maintenance || " enforcement") + " or direct operator control." } }));
  process.exit(0);
}
const diagnosticTool = /^(?:mcp__|tools\.)?captain[-_]sdlc__captain_(merge_target_diagnose|project_task_evidence|read_task_evidence)$/i.exec(toolName);
const selection = shell
  ? repositoryDiagnosticsSelection(auditedInput, diagnosticsScript) : diagnosticTool && {
    checkout: diagnosticTool[1].toLowerCase() === "merge_target_diagnose" ? input.tool_input?.target_worktree : input.tool_input?.checkout,
    inventoryRoots: [],
  };
const request = { toolName, dataRoot:data, origin, toolArgs: input.tool_input, cwd, sessionId: input.session_id || "", command: auditedInput,
  intentId: input.tool_input?.intent_id || input.tool_input?.resume_intent_id,
  diagnosticsScript, codexExecutable: process.env.CAPTAIN_CODEX_EXECUTABLE };
let decision = mutationDecision({ ...request, permit: null });
if (decision.development) {
  decision = await checkDevelopment(decision.development,request,plugin);
}
const edit = /^(apply_patch|Edit|Write)$/i.test(toolName);
const editTargets = edit ? [...String(auditedInput).matchAll(/^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+)$/gm)]
  .map(m=>path.resolve(cwd,m[1].trim())) : [];
const protectedEdit=editTargets.some(file=>protectedPath(file,data,plugin)) &&
  (editTargets.some(file=>protectedPath(file,data)) || await repositoryState(plugin)!=="governed");
if (protectedEdit) decision={allow:false,reason:"Captain SDLC: Git metadata, signed evidence and installed runtime files require their dedicated operation."};
if (decision.allow && capability?.route === "session") {
  const roots = ["project_root", "worktree", "target_worktree"].flatMap(key =>
    typeof input.tool_input?.[key] === "string" ? [input.tool_input[key]] : []);
  if (["captain_prepare_dependencies", "captain_recover_interrupted_session", "captain_reconcile_merge_implementation"].includes(operation)) {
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

let permit = null, localFallback = false;
if (decision.requiresPermit) {
  try {
    const validated = await validPermit(data, input.session_id, input.turn_id);
    if (operation !== "captain_pause_implementation") {
      const { assertInstructionEligible } = await import("../dist/instruction-queue.js");
      const { projectRoot, sessionId, turnId, intentId } = validated.run;
      await assertInstructionEligible(data, { projectRoot, sessionId, turnId, intentId });
    }
    permit = validated.permit;
  } catch (error) {
    localFallback = error.code === 'permit_missing';
    decision.reason = error.code === 'instruction_revoked' ? 'Captain SDLC: '+error.message : permitDiagnostic(error);
  }
  if (permit) decision = mutationDecision({ ...request, permit });
}
// LOW may defer ordinary edits in a standalone checkout. A linked worktree
// still requires its signed owner, even when it shares a LOW branch policy.
if (localFallback && edit && !capability && !protectedEdit && !permit && editTargets.length) {
  const state = await repositoryState(origin);
  if (state === "local" || (state === "governed" && await repositoryUsesLowStrictness(origin))) {
    const reason = await withReadOnlyGit(async()=>{
      const [top, gitDir, commonDir] = (await git(["rev-parse","--path-format=absolute",
        "--show-toplevel","--git-dir","--git-common-dir"],origin)).split(/\r?\n/);
      const root = await realpath(top);
      const boundary = "Use the authenticated owner for linked worktrees and protected paths.";
      if (path.relative(root,top) || path.relative(gitDir,commonDir) || path.relative(gitDir,path.join(root,".git")) ||
          /(?:^|[\\/])\.captain-sdlc[\\/]worktrees(?:[\\/]|$)/i.test(root)) return boundary;
      if (state === "governed") {
        const policy = JSON.parse(await git(["show","HEAD:.captain-sdlc/codex-policy.json"],root));
        const paths = policy.approvedPlanPaths ?? [];
        if (!Array.isArray(paths) || paths.some(value=>typeof value!=="string" || !value)) return boundary;
        const frozen = frozenPlanMutationReason({...request,permit:{worktreePath:root,frozenPlanPaths:paths}});
        if (frozen) return frozen;
      }
      const stat = file=>lstat(file).catch(e=>{if(e.code!=="ENOENT")throw e;});
      for (const target of editTargets) {
        const rel = path.relative(root,target);
        if (!rel || rel.startsWith("..") || path.isAbsolute(rel) || /(?:^|[\\/])\.captain-sdlc(?:[\\/]|$)/i.test(rel)
            || /[:*?]/.test(rel)) return boundary;
        const info = await stat(target);
        if (info && (!info.isFile() || info.nlink !== 1 || path.relative(target,await realpath(target)))) return boundary;
        for (let dir=path.dirname(target);path.relative(root,dir);dir=path.dirname(dir)) {
          if (path.dirname(dir)===dir || (await stat(dir))?.isSymbolicLink() || await stat(path.join(dir,".git"))) return boundary;
        }
      }
    }).catch(()=>"Cannot verify the local worktree or its committed policy. Inspect Git ownership and Captain policy.");
    if (!reason) process.exit(0);
    decision.reason = "Captain SDLC: " + reason;
  }
}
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
  const targets = editTargets;
  const owned = path.resolve(permit.worktreePath), physicalOwned = path.resolve(await realpath(owned));
  const insideOrSame = candidate => { const relative = path.relative(owned, path.resolve(candidate)); return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative)); };
  for (const target of targets) for (let cursor = target; insideOrSame(cursor); cursor = path.dirname(cursor)) { try { const info = await lstat(cursor); const physical = path.resolve(await realpath(cursor)), relative = path.relative(physicalOwned, physical); if (info.isSymbolicLink() || info.isFile() && info.nlink>1 || relative.startsWith(`..${path.sep}`) || relative === ".." || path.isAbsolute(relative)) throw new Error("reparse"); } catch (error) { if (error?.code !== "ENOENT") { decision.allow = false; decision.reason = "Captain SDLC: mutation target crosses a reparse point or physical worktree boundary."; break; } } if (path.resolve(cursor).toLowerCase() === owned.toLowerCase()) break; }
}
if (!decision.allow) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: decision.reason } }));
