import { strict as assert } from "node:assert";
import test from "node:test";
import { existsSync } from "node:fs";

test("P0 signed ticket uses a single unfiltered release qualification when a receipt is requested", async () => {
  const module = new URL("../scripts/npm-test.mjs", import.meta.url);
  assert(existsSync(module));
  const { testRoute } = await import(module.href);
  const env = { CAPTAIN_QUALIFICATION_RECEIPT: "E:/candidate.json" };
  assert.equal(testRoute({}, "win32", []), "development");
  assert.equal(testRoute(env, "win32", []), "qualification");
  assert.throws(() => testRoute(env, "win32", ["--test-only"]));
  assert.throws(() => testRoute({ ...env, CAPTAIN_QUALIFICATION_PRODUCER: "nested" }, "win32", []));
  assert.throws(() => testRoute(env, "linux", []));
});

import { randomUUID } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { LifecycleStore } from "../src/lifecycle.js";
import { gateRunner } from "../src/workspace.js";

test("signed Windows ticket is complete, bounded and restricted to one fresh qualification directory", async t => {
  const { testRoute } = await import(new URL("../scripts/npm-test.mjs", import.meta.url).href);
  const scratch = path.resolve("Temp/automation-scratch");
  await mkdir(scratch, { recursive: true });
  const dir = await mkdtemp(path.join(scratch, "qualification-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const progress = path.join(dir, "progress.json");
  const env = { CAPTAIN_SIGNED_WINDOWS_PROGRESS: progress, CAPTAIN_SIGNED_WINDOWS_BUILD: "a".repeat(64),
    CAPTAIN_QUALIFICATION_PRODUCER: randomUUID(), CAPTAIN_TEST_WORKERS: "1", CAPTAIN_TEST_ORDER: "duration" };
  assert.equal(testRoute(env, "win32", []), "signed-package");
  assert.equal(testRoute({ CAPTAIN_QUALIFICATION_PRODUCER: env.CAPTAIN_QUALIFICATION_PRODUCER }, "win32", []), "development");
  assert.throws(() => testRoute(env, "linux", []));
  assert.throws(() => testRoute(env, "win32", ["--test-only"]));
  for (const override of [
    { CAPTAIN_QUALIFICATION_PRODUCER: "" }, { CAPTAIN_SIGNED_WINDOWS_BUILD: undefined }, { CAPTAIN_TEST_WORKERS: "17" },
    { CAPTAIN_TEST_ORDER: "stock" }, { CAPTAIN_TEST_PROGRESS: progress }, { NODE_OPTIONS: "--test-only" },
    { CAPTAIN_QUALIFICATION_RECEIPT: "another.json" }, { CAPTAIN_QUALIFICATION_RETRY: "another.json" },
    { CAPTAIN_SIGNED_WINDOWS_PROGRESS: "progress.json" }, { CAPTAIN_SIGNED_WINDOWS_PROGRESS: path.join(tmpdir(), "progress.json") },
  ]) assert.throws(() => testRoute({ ...env, ...override }, "win32", []));
  await writeFile(progress, "prior evidence");
  assert.throws(() => testRoute(env, "win32", []));
});

for (const ticketTask of ["test", "run test:package"]) test("signed Windows proof passes the verified build only to " + ticketTask,
  { skip: process.platform !== "win32" }, async t => {
  const scratchParent = path.resolve("Temp/automation-scratch");
  await mkdir(scratchParent, {recursive:true});
  const root = await mkdtemp(path.join(scratchParent, "s-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const worktreePath = path.join(root, ".captain-sdlc/worktrees/one"), data = path.join(root, "authority");
  const pkg = path.join(worktreePath, "plugins/captain-sdlc");
  const prefix = "npm --prefix plugins/captain-sdlc ";
  const commands = { build: prefix + "run build", ticket: prefix + ticketTask, "feature-smoke": prefix + "run smoke",
    "affected-regression": prefix + "run typecheck" };
  const artifactPaths = { build: "plugins/captain-sdlc/dist", smoke: "plugins/captain-sdlc/.captain-proof/smoke.json" };
  const policy = { profile: "feature" as const, visualRequired: false, commands, artifactPaths,
    redGate: { expectedExitCodes: [1], outputPattern: "fail 1" } };
  const binding = { branch: "captain/one", commonGitDir: path.join(root, ".git"), gitDir: path.join(root, ".git/worktrees/one") };
  const state = { ...binding, topLevel: worktreePath, head: "a".repeat(40), branchHead: "a".repeat(40), tree: "c".repeat(40),
    manifest: "e".repeat(64), status: "" };
  const gates: unknown[] = [];
  const store = new LifecycleStore(data, async (command, cwd, ticket) => {
    gates.push(ticket);
    if (command === commands.ticket) {
      assert.ok(ticket);
      const result = await gateRunner(command,cwd,ticket);
      assert.equal(result.exitCode,0,result.stderr+result.stdout);
      return result;
    }
    return { exitCode: 0, stdout: "", stderr: "" };
  }, async () => ({ ...state }));
  await mkdir(path.join(pkg, "dist"), { recursive: true });
  await mkdir(path.join(pkg, ".captain-proof"));
  const manifest = JSON.parse(await readFile(new URL("../package.json",import.meta.url),"utf8"));
  await writeFile(path.join(pkg,"package.json"),JSON.stringify({name:manifest.name,type:"module",scripts:{
    test:manifest.scripts.test, pretest:manifest.scripts.pretest, "test:package":manifest.scripts["test:package"],
    build:"node -e \"process.exit(11)\""
  }}));
  const scripts = path.join(pkg, "scripts");
  await mkdir(scripts);
  await copyFile(new URL("../scripts/npm-test.mjs",import.meta.url),path.join(scripts,"npm-test.mjs"));
  // Run the real npm dispatcher. Only the leaf is replaced to avoid a nested suite.
  await writeFile(path.join(scripts,"package-test-runner.mjs"),`
    import {writeFileSync} from "node:fs";
    import {pathToFileURL} from "node:url";
    export const windowsTestWorkers = () => 1;
    if (pathToFileURL(process.argv[1]).href === import.meta.url) {
      if (process.argv.length !== 2 || process.env.CAPTAIN_SIGNED_WINDOWS_PROGRESS ||
          process.env.CAPTAIN_SIGNED_WINDOWS_BUILD) process.exit(12);
      writeFileSync(process.env.CAPTAIN_TEST_PROGRESS,process.env.CAPTAIN_QUALIFICATION_PRODUCER,{flag:"wx"});
    }
  `);
  await mkdir(path.join(pkg,"tests"));
  await writeFile(path.join(pkg,"tests/t.test.ts"),`
    import test from "node:test";
    import assert from "node:assert/strict";
    import {existsSync} from "node:fs";
    test("fixture is ready",()=>assert.ok(existsSync("ready")));
  `);
  await writeFile(path.join(pkg, "dist/server.js"), "fixture");
  await writeFile(path.join(worktreePath, artifactPaths.smoke), "{}");
  const scratch = path.join(pkg, "Temp/automation-scratch/qualification-fixture");
  await mkdir(scratch, { recursive: true });
  const progress = path.join(scratch, "progress.json"), producerId = randomUUID();
  const previous = { ...process.env };
  t.after(() => { process.env = previous; });
  process.env.CAPTAIN_TEST_WORKERS = "1";
  process.env.CAPTAIN_TEST_ORDER = "duration";
  process.env.CAPTAIN_SIGNED_WINDOWS_PROGRESS = progress;
  process.env.CAPTAIN_QUALIFICATION_PRODUCER = producerId;
  process.env.CODEX_PLUGIN_DATA = "must not be inherited";
  await writeFile(path.join(root,"probe.cjs"),"if(process.env.CODEX_PLUGIN_DATA || process.env.CAPTAIN_SIGNED_WINDOWS_PROGRESS) process.exit(9);");
  const child = await gateRunner("node probe.cjs", root);
  assert.equal(child.exitCode, 0);
  const intentId = "one";
  await store.markIntent({ intentId, sessionId: "worker", turnId: "start", projectRoot: root, prompt: "Implement the fixture" });
  await store.begin({ intentId, objective: "fixture", projectRoot: root, worktreePath, baseHead: state.head, ...binding, policy });
  await store.recordRed(intentId,undefined,"node:t.test.ts:fixture is ready");
  await writeFile(path.join(pkg,"ready"),"yes");
  await store.runCheck(intentId,"ticket");
  assert.deepEqual(gates,[]);
  state.head = state.branchHead = "b".repeat(40);
  state.tree = "d".repeat(40);
  await store.recordCommit(intentId, { head: state.head, tree: state.tree, commitCount: 1, clean: true,
    subject: "fix(fixture): prove candidate (v1.0.1)", versionChanged: true, changelogChanged: true,
    preparedMergesValid: true, phaseCommitsValid: true }, true);
  await store.prove(intentId);
  const proof = (await store.readRuntimeCompatibleRun(intentId)).evidence.filter(row => row.proofReceiptVersion === 1);
  assert.deepEqual(proof.map(row => row.scope), ["build", "ticket", "feature-smoke", "affected-regression"]);
  assert.deepEqual(gates, [undefined, { progress, producerId, buildSha256: (proof[0].artifact as any).sha256 }, undefined, undefined]);
  assert.equal(await readFile(progress, "utf8"), producerId);
  for (const row of proof) {
    const timing = row.timing as any;
    assert.equal(timing.producerId, producerId);
    assert.ok(Date.parse(timing.startedAt) <= Date.parse(timing.endedAt));
    assert.ok(Number.isSafeInteger(timing.durationMs) && timing.durationMs >= 0);
  }
});
