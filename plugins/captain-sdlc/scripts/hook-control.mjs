#!/usr/bin/env node
import { createHash } from "node:crypto";
import { mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";

export const hookNames = Object.freeze(["UserPromptSubmit", "PreToolUse", "Stop"]);

// Stop and SubagentStop share the existing Stop maintenance switch. These
// markers are observations only. Neither a turn stop nor a replay closes a
// session, grants a permit, or records successful task completion.
export async function recordCompletion(data, input) {
  const { hook_event_name: event, session_id: session, turn_id: turn, agent_id: agent } = input;
  if (event !== "Stop" && event !== "SubagentStop") return false;
  const keys = event === "Stop" ? [session, turn] : [session, turn, agent];
  if (!keys.every(key => typeof key === "string" && /^[a-z0-9_-]{1,256}$/i.test(key))) return false;
  const id = createHash("sha256").update(JSON.stringify(keys)).digest("hex");
  const directory = path.join(data, "completion-observations");
  await mkdir(directory, { recursive: true });
  // An empty exclusive marker is complete at creation even on a concurrent
  // replay or abrupt shutdown. Never persist transcripts or assistant text.
  try {
    const marker = await open(path.join(directory, event + "-" + id + ".seen"), "wx", 0o600);
    await marker.close();
    return true;
  } catch (error) {
    if (error.code === "EEXIST") return false;
    throw error;
  }
}

// A previously bound hook identity is required. A host completion is only
// evidence that this exact turn finished, never a request to run the gate.
export async function reconcileCompletion(data, expected, notification) {
  const { hook_event_name: event, session_id: parent, turn_id: turn, agent_id: agent } = expected;
  const params = notification?.params;
  if (notification?.method !== "turn/completed" || params?.turn?.status !== "completed" ||
      params.turn.id !== turn || params.threadId !== (event === "SubagentStop" ? agent : parent) ||
      !await hooksEnabled(data, "Stop")) return false;
  return recordCompletion(data, expected);
}

export function authorityRoot(env = process.env) {
  const roots = [env.CAPTAIN_PLUGIN_DATA, env.CODEX_PLUGIN_DATA, env.PLUGIN_DATA].filter(Boolean).map(value => path.resolve(value));
  if (roots.some(root => path.relative(roots[0], root) !== "")) {
    throw new Error("Conflicting Captain data directories. Align CAPTAIN_PLUGIN_DATA, CODEX_PLUGIN_DATA and PLUGIN_DATA with the authorized profile before changing state.");
  }
  return roots[0] ?? path.resolve(env.CODEX_HOME || path.join(os.homedir(), ".codex"), "plugins/data/captain-sdlc-personal");
}

function settings(record) {
  const valid = record && (record.updatedAt === undefined || (typeof record.updatedAt === "string" && Number.isFinite(Date.parse(record.updatedAt)))) &&
    Object.keys(record).every(key => ["schemaVersion", "updatedAt", record.schemaVersion === 1 ? "enabled" : "hooks"].includes(key));
  if (record === undefined || (valid && record.schemaVersion === 1 && typeof record.enabled === "boolean")) {
    return Object.fromEntries(hookNames.map(event => [event, record?.enabled !== false]));
  }
  if (valid && record.schemaVersion === 2 && Object.keys(record.hooks ?? {}).length === hookNames.length && hookNames.every(event => typeof record.hooks?.[event] === "boolean")) {
    return Object.fromEntries(hookNames.map(event => [event, record.hooks[event]]));
  }
  throw new Error("Invalid Captain hook-control.json. Inspect the control file and restore a valid configuration.");
}

export async function readHookControl(data) {
  const raw = await readFile(path.join(data, "hook-control.json"), "utf8").catch(error => {
    if (error.code !== "ENOENT") throw error;
  });
  let record;
  try { record = raw === undefined ? undefined : JSON.parse(raw); }
  catch { throw new Error("Invalid Captain hook-control.json. Restore the authorized configuration or use hook-control.mjs on to restore all hooks."); }
  const hooks = settings(record);
  return { enabled: Object.values(hooks).every(Boolean), hooks, updatedAt: record?.updatedAt };
}

export async function hooksEnabled(data, event) {
  if (!hookNames.includes(event)) throw new Error("Specify a Captain hook event");
  // Missing or damaged state is not authorization to bypass a hook.
  try { return (await readHookControl(data)).hooks[event]; }
  catch { return true; }
}

async function change(data, event, enabled) {
  await mkdir(data, { recursive: true });
  const file = path.join(data, "hook-control.json");
  const pending = file + ".pending";
  // Serialize read-modify-write. Readers see the previous complete record until rename.
  const handle = await open(pending, "wx").catch(error => {
    if (error.code !== "EEXIST") throw error;
    throw new Error("Concurrent hook control change. Inspect " + pending + " and only remove it after its writer has stopped.");
  });
  try {
    try {
      // Global restoration also works when the previous control file is damaged.
      // Keep a uniform state readable by retained rollback installations.
      const hooks = event ? (await readHookControl(data)).hooks : settings({ schemaVersion: 1, enabled });
      if (event) hooks[event] = enabled;
      const state = Object.values(hooks).every(value => value === enabled)
        ? { schemaVersion: 1, enabled } : { schemaVersion: 2, hooks };
      await handle.writeFile(JSON.stringify({ ...state, updatedAt: new Date().toISOString() }));
    } finally {
      await handle.close();
    }
    await rename(pending, file);
  } catch (error) {
    await unlink(pending).catch(() => {});
    throw error;
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [action, event, ...rest] = process.argv.slice(2);
  const cache = path.resolve(process.env.CODEX_HOME || path.join(os.homedir(), ".codex"), "plugins/cache/personal/captain-sdlc");
  const installed = path.dirname(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")) === cache;
  const dataRoot = authorityRoot();
  if (action !== "status" && !installed && !(process.env.PLUGIN_DATA || process.env.CAPTAIN_PLUGIN_DATA || process.env.CODEX_PLUGIN_DATA)) throw new Error("Select the authorized PLUGIN_DATA directory before changing hook state");
  if (action === "reconcile" && event === undefined) {
    // Consume only the selected turn/completed event. No transcript reads,
    // hook settings changes, permit issuance or completion-gate side effects.
    let raw = "";
    for await (const chunk of process.stdin) {
      raw += chunk;
      if (raw.length > 65536) throw new Error("Provide only the selected completion event");
    }
    const { expected, notification } = JSON.parse(raw);
    const recorded = await reconcileCompletion(dataRoot, expected, notification);
    process.stdout.write(JSON.stringify({ recorded }) + "\n");
  } else {
    if (!["on", "off", "status"].includes(action) || rest.length || (event !== undefined && !hookNames.includes(event))) {
      throw new Error("usage: hook-control.mjs <on|off|status> [UserPromptSubmit|PreToolUse|Stop] or reconcile with { expected, notification } on stdin");
    }
    if (action !== "status") await change(dataRoot, event, action === "on");
    const state = await readHookControl(dataRoot);
    if (event) state.selected = { event, enabled: state.hooks[event] };
    process.stdout.write(JSON.stringify(state) + "\n");
  }
}
