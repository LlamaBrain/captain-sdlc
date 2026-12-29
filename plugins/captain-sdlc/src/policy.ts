import { shellEffects, disposableFile, type ShellEffect } from "./operation-effects.js";
import path from "node:path";
import { captainCapability, clientOperation } from "./capabilities.js";
import { bindingError } from "./operation-bindings.js";
export type Permit = { sessionId: string; turnId?: string; worktreePath: string; phase: string; intentId?: string; frozenPlanPaths?: string[] };
export type MutationInput = {
  toolName: string; cwd: string; sessionId: string; permit: Permit | null;
  toolArgs?: Record<string, unknown>; command?: string; intentId?: string; dataRoot?: string; diagnosticsScript?: string; codexExecutable?: string;
};
type Decision = { allow: boolean; reason?: string; requiresPermit?: true; development?: Extract<ShellEffect,{kind:"develop"}> };
const editTool = /^(?:apply_patch|Edit|Write)$/i;
export type Operation = {kind:"client"|"governed-edit"|"captain"} | ShellEffect;

export function classifyOperation(input:MutationInput): Operation {
  const {toolName:name,toolArgs:args={},command=""}=input;
  if(captainCapability(name)) return {kind:"captain"};
  if(editTool.test(name)) {
    const files=patchTargets(command);
    if(files.length && files.every(file=>disposableFile(input.cwd,file,input.dataRoot))) return {kind:"client"};
    return {kind:"governed-edit"};
  }
  if(/^(?:exec_command|shell_command|Bash)$/i.test(name)) {
    if(isInstalledCommand(input) || repositoryDiagnosticsSelection(command,input.diagnosticsScript)) return {kind:"inspect"};
    const effects=shellEffects(command);
    return effects.find(x=>x.kind!=="inspect") ?? {kind:"inspect"};
  }
  return clientOperation(name,args);
}

export function mutationDecision(input:MutationInput): Decision {
  const frozenReason=frozenPlanMutationReason(input); if(frozenReason)return deny(frozenReason);
  const op=classifyOperation(input);
  if(op.kind==="blocked")return deny(op.reason);
  if(op.kind==="client" || op.kind==="inspect")return {allow:true};
  if(op.kind==="scratch")return disposableFile(input.cwd,op.target,input.dataRoot) ? {allow:true} :
    deny("Output targets protected or unverified storage. Use a disposable file outside the checkout or the governed edit tool");
  if(op.kind==="develop")return {allow:true,development:op};
  const capability = captainCapability(input.toolName);
  if (capability?.route === "read" || capability?.route === "signed-entry") return { allow: true };
  if (capability?.route === "trusted-client" || capability?.route === "operator" || capability?.route === "deferred") {
    return deny(capability.recovery);
  }
  const args = input.toolArgs ?? {};
  const operation = capability ? input.toolName.split("__").at(-1)!.toLowerCase().slice("captain_".length) : "";
  const error = bindingError(operation, args);
  if (error) return deny(error);
  if (capability?.route === "session") {
    if (!input.sessionId || args.session_id !== input.sessionId) return deny("supply the current authenticated Codex session_id for this scoped operation");
    if (capability.identity.some(key => typeof args[key] !== "string" || !args[key])) {
      return deny("supply the exact signed recovery or bootstrap selectors returned by Captain");
    }
    return { allow: true };
  }
  if (!input.permit) return { ...deny("Use captain_begin_implementation or resume the owned task before changing protected state"), requiresPermit:true };
  if (input.permit.sessionId !== input.sessionId) return deny("implementation permit belongs to another Codex session");
  if (capability?.route === "permit") {
    const intent = capability.intentKey ? args[capability.intentKey] : args.intent_id ?? input.intentId;
    if (operation === "adjudicate_compatibility" && args.turn_id !== input.permit.turnId)
      return deny("Supply the current signed human feedback turn for this report");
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

const checkout = { checkout: { type: "string" } } as const;
const target = { "target-ref": { type: "string" }, "session-id": { type: "string" } } as const;
const reconcile = { ...checkout, ...target, hosted: { type: "boolean" }, "inventory-root": { type: "string", multiple: true } } as const;
export const repositoryDiagnosticOptions = {
  audit: reconcile,
  reconcile,
  "diagnose-target": { ...checkout, ...target, "source-ref": { type: "string", multiple: true } },
  "lookup-intent": { ...checkout, query: { type: "string" } },
} as const;

function literalArguments(command: string) {
  if (!cleanSingleLine(command) || /[\u0000-\u0008\u000b-\u001f]/.test(command)) return;
  // Admit whole literal tokens only. Never normalize dot segments in a caller-supplied executable path.
  const token = /(?:"[^"'\\]*"|'[^"'\\]*'|[a-z0-9_./:-]+)(?=[ \t]|$)/iy;
  const args: string[] = [];
  const line = command.trim();
  for (let index = 0; index < line.length;) {
    token.lastIndex = index;
    const match = token.exec(line);
    if (!match) return;
    args.push(match[0].replace(/^["']|["']$/g, ""));
    index = token.lastIndex;
    while (line[index] === " " || line[index] === "\t") index++;
  }
  return args;
}

export function repositoryDiagnosticsSelection(command: string, installedScript?: string) {
  if (!installedScript) return;
  const [node, script, subcommand, ...flags] = literalArguments(command) ?? [];
  const expected = process.platform === "win32" ? installedScript.replaceAll("\\", "/").toLowerCase() : installedScript;
  if (!/^node(?:\.exe)?$/.test(node ?? "") || !script ||
      (process.platform === "win32" ? script.toLowerCase() : script) !== expected ||
      !subcommand || !Object.hasOwn(repositoryDiagnosticOptions, subcommand)) return;
  const options: Record<string, { type: string; multiple?: boolean }> =
    repositoryDiagnosticOptions[subcommand as keyof typeof repositoryDiagnosticOptions];
  const seen = new Set<string>();
  let checkoutPath: string | undefined;
  const inventoryRoots: string[] = [];
  for (let index = 0; index < flags.length; index++) {
    const flag = flags[index], name = flag.slice(2);
    if (!flag.startsWith("--") || !Object.hasOwn(options, name)) return;
    const option = options[name];
    if (seen.has(name) && !option.multiple) return;
    seen.add(name);
    if (option.type === "string") {
      const value = flags[++index];
      if (!value || value.startsWith("-")) return;
      if ((name === "checkout" || name === "inventory-root") && !path.isAbsolute(value)) return;
      if (name === "checkout") checkoutPath = value;
      if (name === "inventory-root") inventoryRoots.push(value);
    }
  }
  if (checkoutPath && (subcommand !== "lookup-intent" || seen.has("query")) &&
      (subcommand !== "diagnose-target" || seen.has("target-ref"))) return { checkout: checkoutPath, inventoryRoots };
}

function isInstalledCommand(input: MutationInput): boolean {
  if (!input.diagnosticsScript) return false;
  const [node, script, action, ...args] = literalArguments(input.command ?? "") ?? [];
  if (!/^node(?:\.exe)?$/.test(node ?? "")) return false;
  const scripts = path.dirname(input.diagnosticsScript).replaceAll("\\", "/");
  if (script === scripts + "/hook-control.mjs") return (action === "status" || action === "on") && (!args.length || args.length===1 && ["UserPromptSubmit","PreToolUse","Stop"].includes(args[0]));
  const cli = scripts + "/release-activation.mjs";
  if (script !== cli) return false;
  if (action === "identity") return args.length === 0;
  // Connected verification starts an executable and a CLI. Neither can be
  // selected by an untrusted command, and --output would write a receipt.
  if (!["inspect","verify"].includes(action) || args.length !== (action==="inspect"?6:10) || !input.codexExecutable || !path.isAbsolute(input.codexExecutable)) return false;
  const flags = new Map<string, string>();
  for (let i = 0; i < args.length; i += 2) flags.set(args[i], args[i + 1]);
  const profile = flags.get("--profile");
  if (!profile || !path.isAbsolute(profile) || !cli.startsWith(profile + "/plugins/cache/personal/captain-sdlc/")) return false;
  return flags.get("--codex") === input.codexExecutable.replaceAll("\\", "/") &&
    (action==="inspect" || flags.get("--cli") === cli && flags.get("--workspace") === path.resolve(input.cwd).replaceAll("\\", "/")) &&
    path.isAbsolute(flags.get("--qualification") ?? "");
}
