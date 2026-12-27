import path from "node:path";
import { captainCapability } from "./capabilities.js";
export type Permit = { sessionId: string; turnId?: string; worktreePath: string; phase: string; intentId?: string; frozenPlanPaths?: string[] };
export type MutationInput = {
  toolName: string; cwd: string; sessionId: string; permit: Permit | null; command?: string; intentId?: string;
  toolArgs?: Record<string, unknown>; diagnosticsScript?: string;
};
const readTools = /^(?:view_image|update_plan|request_user_input(?:_async)?|list_mcp_resources|list_mcp_resource_templates|read_mcp_resource|mcp__codex_tui__(?:list_threads|read_thread))$/i;
const shellTool = /^(?:Bash|exec_command|shell_command)$/i;

function installedEmergencyEnable(input: MutationInput): boolean {
  if (!input.diagnosticsScript || !path.isAbsolute(input.diagnosticsScript) || !shellTool.test(input.toolName)) return false;
  const script = path.join(path.dirname(input.diagnosticsScript), "hook-control.mjs").replaceAll("\\", "/");
  const command = (input.command ?? "").trim();
  if (!cleanSingleLine(command)) return false;
  return ["on", "status"].some(action => [
    `node "${script}" ${action}`, `node '${script}' ${action}`,
  ].includes(command));
}

export function mutationDecision(input: MutationInput): { allow: boolean; reason?: string } {
  const frozenReason = frozenPlanMutationReason(input); if (frozenReason) return deny(frozenReason);
  if (readTools.test(input.toolName)) return { allow: true };
  const capability = captainCapability(input.toolName);
  if (capability?.route === "read" || capability?.route === "signed-entry") return { allow: true };
  if (capability?.route === "trusted-client" || capability?.route === "operator" || capability?.route === "deferred") {
    return deny(capability.recovery);
  }
  const args = input.toolArgs ?? {};
  if (capability?.route === "session") {
    if (!input.sessionId || args.session_id !== input.sessionId) return deny("supply the current authenticated Codex session_id for this scoped operation");
    if (capability.identity.some(key => typeof args[key] !== "string" || !args[key])) {
      return deny("supply the exact signed recovery or bootstrap selectors returned by Captain");
    }
    return { allow: true };
  }
  if (installedEmergencyEnable(input) || (shellTool.test(input.toolName) && isStrictReadShell(input.command ?? ""))) {
    return { allow: true };
  }
  if (!capability && !shellTool.test(input.toolName) && !/^(?:apply_patch|Edit|Write)$/i.test(input.toolName)) {
    return deny(`tool ${input.toolName} is not an audited Captain mutation path`);
  }
  if (!input.permit) return deny("mutation denied until captain_begin_implementation consumes this session's implementation intent");
  if (input.permit.sessionId !== input.sessionId) return deny("implementation permit belongs to another Codex session");
  if (capability?.route === "permit") {
    const intent = capability.intentKey ? args[capability.intentKey] : input.intentId;
    if (!intent || intent !== input.permit.intentId) return deny("governed tool intent does not match the active permit");
    if (capability.callerSession && (args.session_id !== input.sessionId
      || typeof args.blocked_intent_id !== "string" || !args.blocked_intent_id || args.blocked_intent_id === intent)) {
      return deny("supply a distinct paused parent, the active blocker, and the owning caller session");
    }
    return capability.phases.some(phase => phase === input.permit?.phase)
      ? { allow: true } : deny(`${input.toolName.split("__").at(-1)} is closed during ${input.permit.phase}`);
  }
  const owned = path.resolve(input.permit.worktreePath);
  if (/^(apply_patch|Edit|Write)$/i.test(input.toolName)) {
    const targets = patchTargets(input.command ?? "").map(target => path.resolve(input.cwd, target)); if (targets.length === 0) return deny("mutation target could not be proven");
    if (targets.some(target => !inside(owned, target))) return deny(`mutation target escapes owned worktree ${owned}`);
    if (targets.some(target => path.relative(owned, path.resolve(target)).replaceAll("\\", "/").split("/").some(segment => segment.toLowerCase() === ".git"))) return deny("Git metadata cannot be mutated through repository editing tools");
    if (input.permit.phase === "tdd_red" && targets.some(target => !isTestPath(path.relative(owned, path.resolve(target))))) return deny("before the red gate, only test/spec files may change");
    if (input.permit.phase !== "tdd_red" && input.permit.phase !== "implement") return deny(`mutations are closed during ${input.permit.phase}`);
    return { allow: true };
  }
  if (/^(Bash|exec_command)$/i.test(input.toolName) && input.permit.phase === "implement") {
    const cwd = path.resolve(input.cwd); if (!inside(owned, cwd) && cwd !== owned) return deny(`shell cwd escapes owned worktree ${owned}`);
    if (/^git\s+add\s+--\s+(?:[A-Za-z0-9._/-]+\s*)+$/i.test((input.command ?? "").trim())) return { allow: true };
  }
  return deny(`tool ${input.toolName} is not an audited Captain mutation path`);
}
const deny = (reason: string) => ({ allow: false, reason: `Captain SDLC: ${reason}.` });
export function frozenPlanMutationReason(input: MutationInput): string | undefined {
  if (!input.permit?.frozenPlanPaths?.length || !/^(apply_patch|Edit|Write)$/i.test(input.toolName)) return undefined;
  const normalize = (value: string) => process.platform === "win32" ? value.toLowerCase() : value;
  const frozen = new Set(input.permit.frozenPlanPaths.map(target => normalize(path.resolve(input.permit!.worktreePath, target))));
  if (patchTargets(input.command ?? "").some(target => frozen.has(normalize(path.resolve(input.cwd, target)))))
    return "frozen approved plan cannot be edited; record progress separately and offer new requirements as human-reviewed follow-ups";
  return undefined;
}
const inside = (root: string, target: string) => { const relative = path.relative(root, path.resolve(target)); return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative); };
const isTestPath = (relative: string) => /(^|\/)(tests?|specs?|test-support)(\/|$)|\.(test|spec)\.[^/]+$/i.test(relative.replaceAll("\\", "/"));
function patchTargets(command: string): string[] { return [...command.matchAll(/^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+)$/gm)].map(match => match[1].trim()); }
function cleanSingleLine(command: string) { return command.trim() !== "" && !/[\r\n;&|><`$()%!]/.test(command); }
function isStrictReadShell(command: string): boolean { if (!cleanSingleLine(command)) return false; const value = command.trim(); if (/^rg(?:\.exe)?\b/i.test(value)) return !/(?:^|\s)(?:--pre|--pre-glob|--config-path|-z)(?:\s|=|$)/i.test(value) && !process.env.RIPGREP_CONFIG_PATH; return /^(Get-Content\s+(?:(?:-Raw|-LiteralPath)\s+){0,2}(?:'[^'*?]+'|"[^"*?]+"|[A-Za-z]:\\[^\s*?]+)|git\s+status(?:\s+--(?:short|porcelain))?|git\s+rev-parse\s+(?:HEAD|--show-toplevel)|git\s+ls-tree\s+(?:-r\s+)?(?:HEAD|[0-9a-f]{40,64}))$/i.test(value); }
