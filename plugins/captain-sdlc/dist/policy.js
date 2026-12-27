import path from "node:path";
import { captainCapability } from "./capabilities.js";
import { bindingError } from "./operation-bindings.js";
// Codex reports these built-ins by their PreToolUse names. Keep the full name
// so an MCP tool with the same suffix cannot inherit the exemption.
const sessionInspection = new Set(["get_goal", "clockcurr_time", "list_agent_models", "collaborationlist_agents"]);
const readTools = /^(?:view_image|update_plan|request_user_input(?:_async)?|list_mcp_resources|list_mcp_resource_templates|read_mcp_resource|mcp__codex_tui__(?:list_threads|read_thread))$/i;
export function mutationDecision(input) {
    const frozenReason = frozenPlanMutationReason(input);
    if (frozenReason)
        return deny(frozenReason);
    if (input.toolName === "send_message_to_user_async")
        return { allow: true };
    if (sessionInspection.has(input.toolName) || readTools.test(input.toolName))
        return { allow: true };
    const capability = captainCapability(input.toolName);
    if (capability?.route === "read" || capability?.route === "signed-entry")
        return { allow: true };
    if (capability?.route === "trusted-client" || capability?.route === "operator" || capability?.route === "deferred") {
        return deny(capability.recovery);
    }
    const args = input.toolArgs ?? {};
    const operation = capability ? input.toolName.split("__").at(-1).toLowerCase().slice("captain_".length) : "";
    const error = bindingError(operation, args);
    if (error)
        return deny(error);
    if (capability?.route === "session") {
        if (!input.sessionId || args.session_id !== input.sessionId)
            return deny("supply the current authenticated Codex session_id for this scoped operation");
        if (capability.identity.some(key => typeof args[key] !== "string" || !args[key])) {
            return deny("supply the exact signed recovery or bootstrap selectors returned by Captain");
        }
        return { allow: true };
    }
    if (/^(Bash|exec_command|shell_command)$/i.test(input.toolName)) {
        const command = input.command ?? "";
        if (isStrictReadShell(command) || isInstalledCommand(input) ||
            repositoryDiagnosticsSelection(command, input.diagnosticsScript))
            return { allow: true };
    }
    if (!input.permit)
        return deny("mutation denied until captain_begin_implementation consumes this session's implementation intent");
    if (input.permit.sessionId !== input.sessionId)
        return deny("implementation permit belongs to another Codex session");
    if (capability?.route === "permit") {
        const intent = capability.intentKey ? args[capability.intentKey] : args.intent_id ?? input.intentId;
        if (operation === "adjudicate_compatibility" && args.turn_id !== input.permit.turnId)
            return deny("Supply the current signed human feedback turn for this report");
        if (!intent || intent !== input.permit.intentId)
            return deny("governed tool intent does not match the active permit");
        if (capability.callerSession && (args.session_id !== input.sessionId
            || typeof args.blocked_intent_id !== "string" || !args.blocked_intent_id || args.blocked_intent_id === intent)) {
            return deny("supply a distinct paused parent, the active blocker, and the owning caller session");
        }
        return capability.phases.some(phase => phase === input.permit?.phase)
            ? { allow: true } : deny(`${input.toolName.split("__").at(-1)} is closed during ${input.permit.phase}`);
    }
    const owned = path.resolve(input.permit.worktreePath);
    if (/^(apply_patch|Edit|Write)$/i.test(input.toolName)) {
        const targets = patchTargets(input.command ?? "").map(target => path.resolve(input.cwd, target));
        if (targets.length === 0)
            return deny("mutation target could not be proven");
        if (targets.some(target => !inside(owned, target)))
            return deny(`mutation target escapes owned worktree ${owned}`);
        if (targets.some(target => path.relative(owned, path.resolve(target)).replaceAll("\\", "/").split("/").some(segment => segment.toLowerCase() === ".git")))
            return deny("Git metadata cannot be mutated through repository editing tools");
        if (input.permit.phase === "tdd_red" && targets.some(target => !isTestPath(path.relative(owned, path.resolve(target)))))
            return deny("before the red gate, only test/spec files may change");
        if (input.permit.phase !== "tdd_red" && input.permit.phase !== "implement")
            return deny(`mutations are closed during ${input.permit.phase}`);
        return { allow: true };
    }
    if (/^(Bash|exec_command)$/i.test(input.toolName) && input.permit.phase === "implement") {
        const cwd = path.resolve(input.cwd);
        if (!inside(owned, cwd) && cwd !== owned)
            return deny(`shell cwd escapes owned worktree ${owned}`);
        if (/^git\s+add\s+--\s+(?:[A-Za-z0-9._/-]+\s*)+$/i.test((input.command ?? "").trim()))
            return { allow: true };
    }
    return deny(`tool ${input.toolName} is not an audited Captain mutation path`);
}
const deny = (reason) => ({ allow: false, reason: `Captain SDLC: ${reason}.` });
export function frozenPlanMutationReason(input) {
    if (!input.permit?.frozenPlanPaths?.length || !/^(apply_patch|Edit|Write)$/i.test(input.toolName))
        return undefined;
    const normalize = (value) => process.platform === "win32" ? value.toLowerCase() : value;
    const frozen = new Set(input.permit.frozenPlanPaths.map(target => normalize(path.resolve(input.permit.worktreePath, target))));
    if (patchTargets(input.command ?? "").some(target => frozen.has(normalize(path.resolve(input.cwd, target)))))
        return "frozen approved plan cannot be edited; record progress separately and offer new requirements as human-reviewed follow-ups";
    return undefined;
}
const inside = (root, target) => { const relative = path.relative(root, path.resolve(target)); return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative); };
const isTestPath = (relative) => /(^|\/)(tests?|specs?|test-support)(\/|$)|\.(test|spec)\.[^/]+$/i.test(relative.replaceAll("\\", "/"));
function patchTargets(command) { return [...command.matchAll(/^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+)$/gm)].map(match => match[1].trim()); }
function cleanSingleLine(command) { return command.trim() !== "" && !/[\r\n;&|><`$()%!]/.test(command); }
const checkout = { checkout: { type: "string" } };
const target = { "target-ref": { type: "string" }, "session-id": { type: "string" } };
const reconcile = { ...checkout, ...target, hosted: { type: "boolean" }, "inventory-root": { type: "string", multiple: true } };
export const repositoryDiagnosticOptions = {
    audit: reconcile,
    reconcile,
    "diagnose-target": { ...checkout, ...target, "source-ref": { type: "string", multiple: true } },
    "lookup-intent": { ...checkout, query: { type: "string" } },
};
function literalArguments(command) {
    if (!cleanSingleLine(command) || /[\u0000-\u0008\u000b-\u001f]/.test(command))
        return;
    // Admit whole literal tokens only. Never normalize dot segments in a caller-supplied executable path.
    const token = /(?:"[^"'\\]*"|'[^"'\\]*'|[a-z0-9_./:-]+)(?=[ \t]|$)/iy;
    const args = [];
    const line = command.trim();
    for (let index = 0; index < line.length;) {
        token.lastIndex = index;
        const match = token.exec(line);
        if (!match)
            return;
        args.push(match[0].replace(/^["']|["']$/g, ""));
        index = token.lastIndex;
        while (line[index] === " " || line[index] === "\t")
            index++;
    }
    return args;
}
export function repositoryDiagnosticsSelection(command, installedScript) {
    if (!installedScript)
        return;
    const [node, script, subcommand, ...flags] = literalArguments(command) ?? [];
    const expected = process.platform === "win32" ? installedScript.replaceAll("\\", "/").toLowerCase() : installedScript;
    if (!/^node(?:\.exe)?$/.test(node ?? "") || !script ||
        (process.platform === "win32" ? script.toLowerCase() : script) !== expected ||
        !subcommand || !Object.hasOwn(repositoryDiagnosticOptions, subcommand))
        return;
    const options = repositoryDiagnosticOptions[subcommand];
    const seen = new Set();
    let checkoutPath;
    const inventoryRoots = [];
    for (let index = 0; index < flags.length; index++) {
        const flag = flags[index], name = flag.slice(2);
        if (!flag.startsWith("--") || !Object.hasOwn(options, name))
            return;
        const option = options[name];
        if (seen.has(name) && !option.multiple)
            return;
        seen.add(name);
        if (option.type === "string") {
            const value = flags[++index];
            if (!value || value.startsWith("-"))
                return;
            if ((name === "checkout" || name === "inventory-root") && !path.isAbsolute(value))
                return;
            if (name === "checkout")
                checkoutPath = value;
            if (name === "inventory-root")
                inventoryRoots.push(value);
        }
    }
    if (checkoutPath && (subcommand !== "lookup-intent" || seen.has("query")) &&
        (subcommand !== "diagnose-target" || seen.has("target-ref")))
        return { checkout: checkoutPath, inventoryRoots };
}
function isInstalledCommand(input) {
    if (!input.diagnosticsScript)
        return false;
    const [node, script, action, ...args] = literalArguments(input.command ?? "") ?? [];
    if (!/^node(?:\.exe)?$/.test(node ?? ""))
        return false;
    const scripts = path.dirname(input.diagnosticsScript).replaceAll("\\", "/");
    if (script === scripts + "/hook-control.mjs")
        return (action === "status" || action === "on") && args.length === 0;
    const cli = scripts + "/release-activation.mjs";
    if (script !== cli)
        return false;
    if (action === "identity")
        return args.length === 0;
    // Connected verification starts an executable and a CLI. Neither can be
    // selected by an untrusted command, and --output would write a receipt.
    if (action !== "verify" || args.length !== 10 || !input.codexExecutable || !path.isAbsolute(input.codexExecutable))
        return false;
    const flags = new Map();
    for (let i = 0; i < args.length; i += 2)
        flags.set(args[i], args[i + 1]);
    const profile = flags.get("--profile");
    if (!profile || !path.isAbsolute(profile) || !cli.startsWith(profile + "/plugins/cache/personal/captain-sdlc/"))
        return false;
    return flags.get("--codex") === input.codexExecutable.replaceAll("\\", "/") &&
        flags.get("--cli") === cli && flags.get("--workspace") === path.resolve(input.cwd).replaceAll("\\", "/") &&
        path.isAbsolute(flags.get("--qualification") ?? "");
}
function isStrictReadShell(command) {
    if (!cleanSingleLine(command))
        return false;
    const value = command.trim();
    if (/^rg(?:\.exe)?\s/i.test(value)) {
        const args = value.replace(/["']/g, "");
        return !/(?:^|\s)(?:--pre|--config-path|-[a-z]*z)/i.test(args) && !process.env.RIPGREP_CONFIG_PATH;
    }
    if (/^Get-Content\s/i.test(value)) {
        return /^Get-Content\s+(?:-Raw\s+)?(?:-(?:LiteralPath|Path)\s+)?(?:'[^'*\r\n?]+'|"[^"*\r\n?]+"|[a-z0-9_./\\:][a-z0-9_./\\:-]*)(?:\s+(?:-Raw|-(?:TotalCount|Tail)\s+[1-9]\d{0,5}))?$/i.test(value);
    }
    const git = /^git\s+(?:--no-optional-locks\s+)?(.+)$/.exec(value)?.[1];
    if (!git)
        return false;
    return /^status(?:\s+(?:--short|--porcelain|--branch|-sb|-s|-b)){0,2}$/.test(git) ||
        /^log\s+(?:(?:-n\s*|-)[1-9]\d{0,2}\s+--oneline|--oneline\s+(?:-n\s*|-)[1-9]\d{0,2})$/.test(git) ||
        /^rev-parse\s+(?:HEAD|--show-toplevel)$/.test(git) ||
        /^ls-tree\s+(?:-r\s+)?(?:HEAD|[0-9a-fA-F]{40,64})$/.test(git);
}
