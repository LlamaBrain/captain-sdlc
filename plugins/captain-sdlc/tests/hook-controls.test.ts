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
  const env = { ...process.env, PLUGIN_DATA: data, CAPTAIN_PLUGIN_DATA: data };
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
  return { data, state: path.join(data, "hook-control.json"), control, hook };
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
