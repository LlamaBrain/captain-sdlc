import path from "node:path";
export type Permit = { sessionId: string; turnId?: string; worktreePath: string; phase: string; intentId?: string; frozenPlanPaths?: string[] };
export type MutationInput = {
  toolName: string; cwd: string; sessionId: string; permit: Permit | null;
  command?: string; intentId?: string; diagnosticsScript?: string; codexExecutable?: string;
};
// Codex reports these built-ins by their PreToolUse names. Keep the full name
// so an MCP tool with the same suffix cannot inherit the exemption.
const sessionInspection = new Set(["get_goal", "clockcurr_time", "list_agent_models", "collaborationlist_agents"]);
const readTools = /^(?:view_image|update_plan|request_user_input(?:_async)?|list_mcp_resources|list_mcp_resource_templates|read_mcp_resource|mcp__codex_tui__(?:list_threads|read_thread))$/i;
const captainReads = /^(?:mcp__|tools\.)?captain[-_]sdlc__captain_(?:status|user_authorization_status|user_request_status|merge_status|doctor|repository_audit|intent_lookup|merge_target_diagnose|project_task_evidence|read_task_evidence|runtime_identity|runtime_task_compatibility|begin_diagnose|branch_lease_diagnose|failed_begin_lease_diagnose|session_interruption_status|merge_diagnose|bookkeeping_status)$/i;
const entryTools = /^(?:mcp__|tools\.)?captain[-_]sdlc__captain_(issue_intent|begin_implementation|resume_implementation|merge_prep|merge_back|merge_begin|merge_finish|recover_merge_lease|publish_draft)$/i;
const governedTools = /^(?:mcp__|tools\.)?captain[-_]sdlc__captain_(prepare_documentation|record_red|run_check|prepare_merge|abort_merge|commit|record_commit|prove|migrate_plan_state|record_plan_review|record_hitl_feedback|pause_implementation)$/i;
export function mutationDecision(input: MutationInput): { allow: boolean; reason?: string } {
  const frozenReason = frozenPlanMutationReason(input); if (frozenReason) return deny(frozenReason);
  if (input.toolName === "send_message_to_user_async") return { allow: true };
  if (sessionInspection.has(input.toolName) || readTools.test(input.toolName) || captainReads.test(input.toolName)) return { allow: true };
  if (entryTools.test(input.toolName)) return { allow: true };
  if (/^(Bash|exec_command|shell_command)$/i.test(input.toolName)) {
    const command = input.command ?? "";
    if (isStrictReadShell(command) || isInstalledCommand(input) ||
        repositoryDiagnosticsSelection(command, input.diagnosticsScript)) return { allow: true };
  }
  if (!input.permit) return deny("mutation denied until captain_begin_implementation consumes this session's implementation intent");
  if (input.permit.sessionId !== input.sessionId) return deny("implementation permit belongs to another Codex session");
  const governed = governedTools.exec(input.toolName);
  if (governed) { if (!input.intentId || input.intentId !== input.permit.intentId) return deny("governed tool intent does not match the active permit"); const operation = governed[1].toLowerCase(), expected: Record<string, string> = { prepare_documentation: "tdd_red", record_red: "tdd_red", run_check: "implement", prepare_merge: "implement", abort_merge: "implement", commit: "implement", record_commit: "implement", prove: "prove", migrate_plan_state: "implement", record_plan_review: "hitl" }; if (operation === "pause_implementation" || operation === "record_hitl_feedback") return ["tdd_red", "implement", "prove", "hitl"].includes(input.permit.phase) ? { allow: true } : deny(`${operation} is closed during ${input.permit.phase}`); if (operation === "prepare_documentation" && input.permit.phase === "implement") return { allow: true }; if (operation === "commit" && input.permit.phase === "prove") return { allow: true }; return input.permit.phase === expected[operation] ? { allow: true } : deny(`${governed[1]} is closed during ${input.permit.phase}`); }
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
  if (script === scripts + "/hook-control.mjs") return action === "status" && args.length === 0;
  const cli = scripts + "/release-activation.mjs";
  if (script !== cli) return false;
  if (action === "identity") return args.length === 0;
  // Connected verification starts an executable and a CLI. Neither can be
  // selected by an untrusted command, and --output would write a receipt.
  if (action !== "verify" || args.length !== 10 || !input.codexExecutable || !path.isAbsolute(input.codexExecutable)) return false;
  const flags = new Map<string, string>();
  for (let i = 0; i < args.length; i += 2) flags.set(args[i], args[i + 1]);
  const profile = flags.get("--profile");
  if (!profile || !path.isAbsolute(profile) || !cli.startsWith(profile + "/plugins/cache/personal/captain-sdlc/")) return false;
  return flags.get("--codex") === input.codexExecutable.replaceAll("\\", "/") &&
    flags.get("--cli") === cli && flags.get("--workspace") === path.resolve(input.cwd).replaceAll("\\", "/") &&
    path.isAbsolute(flags.get("--qualification") ?? "");
}

function isStrictReadShell(command: string): boolean {
  if (!cleanSingleLine(command)) return false;
  const value = command.trim();
  if (/^rg(?:\.exe)?\s/i.test(value)) {
    const args = value.replace(/["']/g, "");
    return !/(?:^|\s)(?:--pre|--config-path|-[a-z]*z)/i.test(args) && !process.env.RIPGREP_CONFIG_PATH;
  }
  if (/^Get-Content\s/i.test(value)) {
    return /^Get-Content\s+(?:-Raw\s+)?(?:-(?:LiteralPath|Path)\s+)?(?:'[^'*\r\n?]+'|"[^"*\r\n?]+"|[a-z0-9_./\\:][a-z0-9_./\\:-]*)(?:\s+(?:-Raw|-(?:TotalCount|Tail)\s+[1-9]\d{0,5}))?$/i.test(value);
  }
  const git = /^git\s+(?:--no-optional-locks\s+)?(.+)$/.exec(value)?.[1];
  if (!git) return false;
  return /^status(?:\s+(?:--short|--porcelain|--branch|-sb|-s|-b)){0,2}$/.test(git) ||
    /^log\s+(?:(?:-n\s*|-)[1-9]\d{0,2}\s+--oneline|--oneline\s+(?:-n\s*|-)[1-9]\d{0,2})$/.test(git) ||
    /^rev-parse\s+(?:HEAD|--show-toplevel)$/.test(git) ||
    /^ls-tree\s+(?:-r\s+)?(?:HEAD|[0-9a-fA-F]{40,64})$/.test(git);
}
