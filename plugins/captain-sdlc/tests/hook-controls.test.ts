import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { readAuthorized, writeAuthorized } from "../src/authority.js";

const root = path.resolve(import.meta.dirname, "..");
const all = { UserPromptSubmit: true, PreToolUse: true, Stop: true };

async function fixture(t) {
  const data = await mkdtemp(path.join(tmpdir(), "captain-hook-state-"));
  t.after(() => rm(data, { recursive: true, force: true }));
  const env = { ...process.env, PLUGIN_DATA: data, CAPTAIN_PLUGIN_DATA: data, CODEX_PLUGIN_DATA: data };
  const launcher = process.platform === "win32" && process.env.CAPTAIN_TEST_WINDOWS_LAUNCHER === "1"
    ? path.join(root, "bin", "captain-hook.exe") : process.execPath;
  const run = (file: string, args: string[], payload = {}) =>
    execFileSync(file === "hook-control.mjs" ? process.execPath : launcher, [path.join(root, "scripts", file), ...args], {
      cwd: root, env, input: JSON.stringify(payload), encoding: "utf8", windowsHide: true, stdio: "pipe",
    });
  const control = (...args: string[]) => JSON.parse(run("hook-control.mjs", args));
  const hook = (file: string, input = {}) => run(file, [], {
    cwd: root, session_id: "fresh", turn_id: "hello", ...input,
  });
  return { env, data, state: path.join(data, "hook-control.json"), control, hook };
}

test("independent maintenance preserves signed prompts, Stop and normal conversations", async t => {
  const { data, control, hook } = await fixture(t);
  const off = control("off", "PreToolUse");
  assert.equal(off.enabled, false);
  assert.deepEqual(off.hooks, { ...all, PreToolUse: false });
  const prompt = "What is this repository?";
  assert.match(hook("user-prompt.mjs", { prompt }), /CAPTAIN USER REQUEST SOURCE/);
  assert.equal(hook("completion-gate.mjs"), "");
  const edit = { tool_name: "apply_patch", tool_input: { patch: "*** Update File: src/policy.ts" } };
  assert.equal(hook("mutation-gate.mjs", edit), "");
  await writeAuthorized(data, "turns", "fresh-pending", { implementationRequired: true });
  const stop = () => hook("completion-gate.mjs", { turn_id: "pending" });
  assert.equal(JSON.parse(stop()).decision, "block");
  assert.deepEqual(control("off", "Stop").hooks, { ...all, PreToolUse: false, Stop: false });
  assert.equal(stop(), "");
  assert.deepEqual(control("on", "PreToolUse").hooks, { ...all, Stop: false });
  assert.equal(JSON.parse(hook("mutation-gate.mjs", edit)).hookSpecificOutput.permissionDecision, "deny");
  assert.deepEqual(control("on", "Stop").hooks, all);
  assert.equal(JSON.parse(stop()).decision, "block");
  assert.deepEqual(control("off", "UserPromptSubmit").hooks, { ...all, UserPromptSubmit: false });
  assert.equal(hook("user-prompt.mjs", { prompt, turn_id: "disabled" }), "");
  assert.equal(JSON.parse(stop()).decision, "block");
  assert.equal((await readAuthorized<any>(data, "turns", "fresh-pending")).implementationRequired, true);
});

test("legacy control and malformed selectors cannot silently toggle unrelated hooks", async t => {
  const { state, control } = await fixture(t);
  const legacy = JSON.stringify({ schemaVersion: 1, enabled: false });
  await writeFile(state, legacy);
  assert.deepEqual(control("status").hooks, { UserPromptSubmit: false, PreToolUse: false, Stop: false });
  assert.throws(() => control("off", "PreToolUses"));
  assert.throws(() => control("on", "Stop", "UserPromptSubmit"));
  assert.equal(await readFile(state, "utf8"), legacy);
  assert.deepEqual(control("on", "Stop").hooks, { UserPromptSubmit: false, PreToolUse: false, Stop: true });
  assert.deepEqual(control("status", "UserPromptSubmit").selected, { event: "UserPromptSubmit", enabled: false });
  assert.deepEqual(control("on").hooks, all);
  assert.equal(control("status").enabled, true);
});

test("damaged control cannot silence a gate or prevent explicit global restoration", async t => {
  const { state, control, hook } = await fixture(t);
  await writeFile(state, "{truncated");
  const edit = { tool_name: "apply_patch", tool_input: { patch: "*** Update File: src/policy.ts" } };
  assert.equal(JSON.parse(hook("mutation-gate.mjs", edit)).hookSpecificOutput.permissionDecision, "deny");
  assert.throws(() => control("off", "PreToolUse"));
  assert.equal(await readFile(state, "utf8"), "{truncated");
  assert.deepEqual(control("on").hooks, all);
  assert.equal(JSON.parse(await readFile(state, "utf8")).enabled, true);
  assert.equal(control("off").enabled, false);
  assert.equal(JSON.parse(await readFile(state, "utf8")).enabled, false);
});

test("the signed operator can isolate PreToolUse without granting global suspension", async t => {
  const { hook } = await fixture(t);
  const script = path.join(root,"scripts","hook-control.mjs").replaceAll("\\","/");
  const off=(suffix:string)=>hook("mutation-gate.mjs",{tool_name:"exec_command",tool_input:{cmd:'node "' + script + '" off'+suffix}});
  assert.match(off(" PreToolUse"),/operator/i);
  hook("user-prompt.mjs",{prompt:"Disable Captain PreToolUse for maintenance."});
  assert.equal(off(" PreToolUse"),"");
  for(const suffix of [""," Stop"," UserPromptSubmit"," PreToolUse; git push"]) assert.match(off(suffix),/deny/);
});

test("the same explicit Codex authority controls each hook, CLI and activation", async t => {
  const { env, data, control, hook } = await fixture(t);
  const { authorityRoot } = await import("../scripts/release-activation.mjs");
  env.PLUGIN_DATA = "";
  env.CAPTAIN_PLUGIN_DATA = "";
  env.CODEX_PLUGIN_DATA = data;
  env.CODEX_HOME = path.join(data, "unused-profile");
  assert.equal(authorityRoot(env), data);
  assert.equal(control("off", "PreToolUse").hooks.PreToolUse, false);
  assert.equal(hook("mutation-gate.mjs", { tool_name: "exec_command", tool_input: { cmd: "git push" } }), "");
  assert.match(hook("user-prompt.mjs", { prompt: "What is the status?" }), /CAPTAIN USER REQUEST SOURCE/);
  await writeAuthorized(data, "turns", "fresh-pending", { implementationRequired: true });
  assert.equal(JSON.parse(hook("completion-gate.mjs", { turn_id: "pending" })).decision, "block");
  env.PLUGIN_DATA = path.join(data, "other");
  assert.throws(() => authorityRoot(env), /conflict/i);
  assert.throws(() => control("off"), /conflict/i);
  assert.throws(() => execFileSync(process.execPath, ["--import", "tsx", "src/server.ts"], { cwd: root, env,
    input: "", windowsHide: true, stdio: "pipe" }), /Conflicting Captain data directories/);
  assert.equal(hook("mutation-gate.mjs", { tool_name: "exec_command", tool_input: { cmd: "git status --short" } }), "");
  const denied = JSON.parse(hook("mutation-gate.mjs", { tool_name: "exec_command", tool_input: { cmd: "git push" } }));
  assert.equal(denied.hookSpecificOutput.permissionDecision, "deny");
  assert.match(denied.hookSpecificOutput.permissionDecisionReason, /conflict/i);
  assert.equal(JSON.parse(hook("completion-gate.mjs")).decision, "block");
  assert.match(hook("user-prompt.mjs", { prompt: "Implement an amendment" }), /conflict/i);
  env.PLUGIN_DATA = data;
  assert.deepEqual(control("status").hooks, { ...all, PreToolUse: false });
});

test("contradictory records cannot suppress enforcement or count as verified control", async t => {
  const { state, control, hook } = await fixture(t);
  for (const record of [
    { schemaVersion: 1, enabled: false, hooks: all },
    { schemaVersion: 2, enabled: true, hooks: { ...all, PreToolUse: false } },
    { schemaVersion: 2, hooks: { ...all, PreToolUse: false, Typo: true } },
    { schemaVersion: 1, enabled: false, updatedAt: 0 },
  ]) {
    await writeFile(state, JSON.stringify(record));
    assert.throws(() => control("status"), /Invalid Captain hook-control/);
    const denied = JSON.parse(hook("mutation-gate.mjs", { tool_name: "exec_command", tool_input: { cmd: "git push" } }));
    assert.equal(denied.hookSpecificOutput.permissionDecision, "deny");
  }
});

test("DF-057 registers child completion independently and keeps parent enforcement on replay", async t => {
  const { data, hook } = await fixture(t);
  const { hooks } = JSON.parse(await readFile(path.join(root, "hooks/hooks.json"), "utf8"));
  assert.equal(hooks.Stop.length, 1);
  assert.equal(hooks.SubagentStop?.length, 1, "the installed manifest must register child completion");
  for (const event of ["Stop", "SubagentStop"]) {
    const [entry] = hooks[event][0].hooks;
    assert.match(entry.command, /completion-gate\.mjs/);
    assert.match(entry.commandWindows, /completion-gate\.mjs/);
  }
  await writeAuthorized(data, "turns", "fresh-pending", { implementationRequired: true });
  const parent = { turn_id: "pending", hook_event_name: "Stop", last_assistant_message: "private result" };
  const child = { ...parent, hook_event_name: "SubagentStop", agent_id: "child", agent_type: "worker" };
  for (let replay = 0; replay < 2; replay++) {
    assert.equal(hook("completion-gate.mjs", child), "", "a child event must never block for the parent");
    assert.equal(JSON.parse(hook("completion-gate.mjs", parent)).decision, "block");
  }
  assert.equal((await readAuthorized<any>(data, "turns", "fresh-pending")).implementationRequired, true);
});

test("DF-057 replays missed host completion without conflating agents or granting authority", async t => {
  const { data } = await fixture(t);
  const { recordCompletion } = await import("../scripts/hook-control.mjs");
  assert.equal(typeof recordCompletion, "function", "missing deduplicated completion observation");
  const parent = { hook_event_name:"Stop", session_id:"s", turn_id:"t", last_assistant_message:"private" };
  const child = { ...parent, hook_event_name:"SubagentStop", agent_id:"worker", agent_type:"default" };
  assert.equal(await recordCompletion(data, {...parent, hook_event_name:"SessionEnd"}), false);
  assert.equal(await recordCompletion(data, {...child, agent_id:""}), false);
  assert.equal(await recordCompletion(data, child), true);
  assert.equal(await recordCompletion(data, {...child, last_assistant_message:"changed"}), false);
  assert.equal(await recordCompletion(data, {...child, agent_id:"other"}), true);
  assert.equal(await recordCompletion(data, parent), true);
  assert.equal(await recordCompletion(data, parent), false);
  assert.equal(await recordCompletion(data, {...parent, turn_id:"next"}), true);
  for (const bucket of ["turns","permits"]) {
    await assert.rejects(readAuthorized(data, bucket, "s-t"), {code:"ENOENT"});
  }
});

test("DF-057 recovers a missed completion only for the matching host thread and turn", async t => {
  const { data, control, hook } = await fixture(t);
  const { reconcileCompletion } = await import("../scripts/hook-control.mjs");
  const event = { method:"turn/completed", params:{ threadId:"worker",
    turn:{ id:"child-turn", status:"completed" } } };
  const child = { hook_event_name:"SubagentStop", session_id:"parent", turn_id:"child-turn", agent_id:"worker" };
  assert.equal(await reconcileCompletion(data, child, { ...event, method:"turn/started" }), false);
  assert.equal(await reconcileCompletion(data, { ...child, agent_id:"other" }, event), false);
  assert.equal(await reconcileCompletion(data, { ...child, turn_id:"old" }, event), false);
  assert.equal(await reconcileCompletion(data, child, { ...event, params:{ ...event.params,
    turn:{ ...event.params.turn, status:"interrupted" } } }), false);
  control("off", "Stop");
  assert.equal(await reconcileCompletion(data, child, event), false);
  control("on", "Stop");
  const outcomes = await Promise.all([reconcileCompletion(data, child, event), reconcileCompletion(data, child, event)]);
  assert.equal(outcomes.filter(Boolean).length, 1);
  assert.equal(hook("completion-gate.mjs", child), "");
  const parent = { hook_event_name:"Stop", session_id:"parent", turn_id:"parent-turn" };
  assert.equal(hook("completion-gate.mjs", parent), "");
  assert.equal(await reconcileCompletion(data, parent, { method:event.method, params:{
    threadId:"parent", turn:{ id:"parent-turn", status:"completed" } } }), false);
  const { readdir } = await import("node:fs/promises");
  const markers = await readdir(path.join(data, "completion-observations"));
  assert.equal(markers.length, 2);
  assert.ok(markers.every(name => /^(?:Stop|SubagentStop)-[0-9a-f]{64}\.seen$/.test(name)));
});

test("DF-057 accepts a missed turn on the public hook CLI and deduplicates a later child notification", async t => {
  const { data, hook, env } = await fixture(t);
  const expected = {hook_event_name:"SubagentStop", session_id:"supervisor", turn_id:"worker-turn", agent_id:"worker"};
  const replay = (threadId:string) => JSON.parse(execFileSync(process.execPath,
    [path.join(root, "scripts/hook-control.mjs"), "reconcile"], {
      cwd:root, env, windowsHide:true, encoding:"utf8",
      input:JSON.stringify({expected, notification:{method:"turn/completed", params:{
        threadId, turn:{id:expected.turn_id, status:"completed"} } }}),
    }));
  assert.deepEqual(replay("another"), {recorded:false});
  assert.deepEqual(replay("worker"), {recorded:true});
  assert.deepEqual(replay("worker"), {recorded:false});
  assert.equal(hook("completion-gate.mjs", expected), "");
  const { readdir } = await import("node:fs/promises");
  assert.equal((await readdir(path.join(data, "completion-observations"))).length, 1);
});
