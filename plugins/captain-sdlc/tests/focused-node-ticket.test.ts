import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import path from "node:path";
import { LifecycleStore } from "../src/lifecycle.js";

const command = "npm --prefix plugins/captain-sdlc test";
const filter = "node:sample.test.ts:exact assertion 1.0";
const source = `import test from "node:test";
import assert from "node:assert/strict";
import {actual} from "./actual.ts";
if (Object.keys(process.env).some(key => /^(?:CAPTAIN_PLUGIN_DATA|CODEX_PLUGIN_DATA|PLUGIN_DATA|CAPTAIN_QUALIFICATION_RECEIPT)$/i.test(key))) throw Error("inherited authority");
test("exact assertion 1.0", () => assert.equal(actual, true));
test("exact assertion 1x0", () => assert.fail());`

async function fixture(t: TestContext, ticket = command) {
  await mkdir("Temp/automation-scratch", {recursive:true});
  const root = await mkdtemp(path.resolve("Temp/automation-scratch/focused-"));
  t.after(() => rm(root, {recursive: true, force: true}));
  const worktreePath = path.join(root, ".captain-sdlc", "worktrees", "focus");
  const dir = path.join(worktreePath, "plugins/captain-sdlc/tests");
  await mkdir(dir, {recursive: true});
  const binding = {branch: "captain/focus", commonGitDir: path.join(root, ".git"), gitDir: path.join(root, ".git/worktrees/focus")};
  const state = {...binding, head: "a".repeat(40), branchHead: "a".repeat(40), tree: "c".repeat(40), status: "", topLevel: worktreePath};
  const launches: string[] = [];
  const store = new LifecycleStore(path.join(root, "data"), async cmd => {
    launches.push(cmd);
    return {exitCode: 1, stdout: "ok 1 - exact assertion 1.0\nnot ok 2 - unrelated\n# fail 1", stderr: ""};
  }, async () => state);
  const policy = {profile: "feature" as const, visualRequired: false, commands: {ticket, "feature-smoke": "smoke", "affected-regression": "regression", build: "build"}, redGate: {expectedExitCodes: [1], outputPattern: "fail [1-9][0-9]*"}};
  await store.markIntent({intentId:"focus", sessionId:"session", turnId:"turn", projectRoot:root, prompt:"verify focused tests"});
  await store.begin({intentId:"focus", objective:"verify focused tests", projectRoot:root, worktreePath, baseHead:state.head, ...binding, policy});
  const spec = (body: string) => writeFile(path.join(dir, "sample.test.ts"), body);
  const result = (value: boolean) => writeFile(path.join(dir, "actual.ts"), "export const actual = "+value);
  return {store, spec, result, launches, red: (name = filter) => store.recordRed("focus", undefined, name)};
}

test("feature Node ticket requires an exact assertion failure then a pass in the unchanged test", async t => {
  const {store, spec, result, red} = await fixture(t);
  await spec(source);
  await result(false);
  const saved = process.env.CODEX_PLUGIN_DATA;
  process.env.CODEX_PLUGIN_DATA = "must not be inherited";
  t.after(() => { if (saved === undefined) delete process.env.CODEX_PLUGIN_DATA; else process.env.CODEX_PLUGIN_DATA = saved; });
  const run = await red();
  assert.equal(run.taskTicket?.filter, filter);
  assert.equal(run.policy.commands.ticket, command);
  await assert.rejects(store.prove("focus"), /focused.*green/i);
  await assert.rejects(store.runCheck("focus", "ticket", filter+"x"), /bound|immutable/i);
  await spec(source.replace("actual, true", "actual, false"));
  await assert.rejects(store.runCheck("focus", "ticket"), /changed|immutable/i);
  await spec(source);
  await result(true);
  const green = await store.runCheck("focus", "ticket");
  assert.equal(green.evidence.at(-1)?.ticketFilter, filter);
  assert.equal(green.evidence.at(-1)?.exitCode, 0);
  assert.match(String(green.evidence.at(-1)?.outputSha256), /^[a-f0-9]{64}$/);
});

test("feature Node ticket refuses infrastructure, skipped, duplicate and missing assertions", async t => {
  const {spec, red, result} = await fixture(t);
  await spec(source);
  await assert.rejects(red(), /infrastructure/);
  await result(false);
  await assert.rejects(red(filter+"x"), /infrastructure/);
  await spec(source.replace("test(", "test.skip("));
  await assert.rejects(red(), /infrastructure/);
  await spec(source.replace("1x0", "1.0"));
  await assert.rejects(red(), /infrastructure/);
  await spec(source.replace("() => assert.equal(actual, true)", "{timeout: 5}, () => new Promise(() => setTimeout(() => {}, 100))"));
  await assert.rejects(red(), /infrastructure/);
  await assert.rejects(red(filter+";exit"), /selector/);
  await assert.rejects(red("node:../sample.test.ts:title"), /selector/);
  const invalid = await fixture(t, command+" && echo ok");
  await assert.rejects(invalid.red(), /trusted/);
});

const packageTicket = "npm --prefix plugins/captain-sdlc run test:package";
test("DF-040 missing selector cannot claim an unrelated failure", async t => {
  for (const ticket of [command, packageTicket]) {
    const {store, spec, result, red, launches} = await fixture(t, ticket);
    await spec(source);
    await result(true);
    // The simulated broad ticket exits 1 with a passing target and an unrelated failure.
    await assert.rejects(store.recordRed("focus"), /ticket_filter.*node:.*test\.ts/i);
    assert.equal(launches.length, 0);
    assert.equal((await store.status("focus")).phase, "tdd_red");
    await assert.rejects(red(), /selected tests passed/i);
    assert.equal((await store.status("focus")).phase, "tdd_red");
    await result(false);
    const failed = await red();
    assert.equal(failed.phase, "implement");
    assert.equal(failed.taskTicket?.filter, filter);
    assert.equal(failed.taskTicket?.policyCommandSha256, createHash("sha256").update(ticket).digest("hex"));
    await result(true);
    const passed = await store.runCheck("focus", "ticket");
    assert.equal(passed.evidence.at(-1)?.exitCode, 0);
    assert.equal(passed.evidence.at(-1)?.ticketFilter, filter);
    assert.deepEqual(launches, []);
  }
});
