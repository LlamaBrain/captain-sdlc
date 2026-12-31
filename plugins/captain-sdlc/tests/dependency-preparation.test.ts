import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { createHash } from "node:crypto";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { captainCapability } from "../src/capabilities.js";
import { LifecycleStore } from "../src/lifecycle.js";
import { mutationDecision } from "../src/policy.js";
import * as server from "../src/server.js";
import { gateRunner, git } from "../src/workspace.js";
import { recordUserRequestSource } from "../src/user-request-source.js";

async function freshTask(t: TestContext) {
  const root = await mkdtemp(path.join(tmpdir(), "captain-dependency-prep-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const project = path.join(root, "project");
  const data = path.join(root, "authority");
  const packageRoot = "fixture";
  const vendor = "vendor/locked-fixture";
  const json = (value: unknown) => JSON.stringify(value, null, 2) + "\n";
  const dependency = { "locked-fixture": "file:" + vendor };
  const lock = json({
    name: "fresh-task",
    version: "1.0.0",
    lockfileVersion: 3,
    requires: true,
    packages: {
      "": { name: "fresh-task", version: "1.0.0", dependencies: dependency },
      "node_modules/locked-fixture": { resolved: vendor, link: true },
      [vendor]: { name: "locked-fixture", version: "1.2.3", hasInstallScript: true },
    },
  });

  await mkdir(path.join(project, ".captain-sdlc"), { recursive: true });
  await mkdir(path.join(project, packageRoot, vendor), { recursive: true });
  await writeFile(path.join(project, ".gitignore"), [
    "/.captain-sdlc/worktrees/",
    "/fixture/node_modules/",
    "",
  ].join("\n"));
  await writeFile(path.join(project, ".captain-sdlc/codex-policy.json"), json({
    profile: "feature",
    visualRequired: false,
    commands: {
      ticket: "npm --prefix fixture test",
      build: "npm --prefix fixture test",
      "feature-smoke": "npm --prefix fixture test",
      "affected-regression": "npm --prefix fixture test",
    },
    redGate: { expectedExitCodes: [1], outputPattern: "fail [1-9][0-9]*" },
    dependencyPreparation: { npmPackageRoots: [packageRoot] },
  }));
  await writeFile(path.join(project, packageRoot, "package.json"), json({
    name: "fresh-task",
    version: "1.0.0",
    dependencies: dependency,
    scripts: { test: "node --test behavior.test.cjs" },
  }));
  await writeFile(path.join(project, packageRoot, "package-lock.json"), lock);
  await writeFile(path.join(project, packageRoot, vendor, "package.json"), json({
    name: "locked-fixture",
    version: "1.2.3",
    scripts: { postinstall: "node install.cjs" },
  }));
  await writeFile(path.join(project, packageRoot, vendor, "install.cjs"),
    "require('node:fs').writeFileSync('install-script-ran', 'unexpected');\n");
  await writeFile(path.join(project, packageRoot, "behavior.test.cjs"), [
    "const assert = require('node:assert/strict');",
    "const test = require('node:test');",
    "const dependency = require('locked-fixture/package.json');",
    "test('pending behavior after the locked dependency resolves', () => {",
    "  assert.equal(dependency.version, '1.2.3');",
    "  assert.equal(false, true, 'fixture feature is intentionally missing');",
    "});",
    "",
  ].join("\n"));

  await git(["init", "-b", "dev"], project);
  await git(["add", "."], project);
  await git(["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid",
    "commit", "-m", "Fresh dependency fixture"], project);
  await assert.rejects(access(data), { code: "ENOENT" });
  const store = new LifecycleStore(data, async (command, cwd) => {
    const result = await gateRunner(command, cwd);
    t.diagnostic(`fixture ticket exit ${result.exitCode}: ${(result.stdout + result.stderr).trim().slice(0, 3000)}`);
    return result;
  });
  const issued = await server.captainIssueIntent(store, {
    session_id: "owner", turn_id: "first", project_root: project,
    prompt: "Start the dependency preparation fixture", action: "start",
  });
  const run = await server.captainBegin(store, {
    intent_id: issued.intent_id, project_root: project, objective: "Exercise dependency preparation",
  });
  const base = path.join(run.worktreePath, packageRoot);
  await assert.rejects(access(path.join(base, "node_modules")), { code: "ENOENT" });
  return { store, run, data, base, packageRoot, vendor, lock };
}

type PreparationReceipt = {
  status: "verified";
  lockfile_sha256: string;
};

type PrepareDependencies = (
  store: LifecycleStore,
  args: { intent_id: string; session_id: string; package_root: string },
) => Promise<PreparationReceipt>;

test("a fresh owned worktree can prepare locked dependencies and retry Red at the same HEAD", async t => {
  const { store, run, base, packageRoot, vendor, lock } = await freshTask(t);
  const prepare = (server as typeof server & {
    captainPrepareDependencies?: PrepareDependencies;
  }).captainPrepareDependencies;
  assert.ok(prepare, "Captain must expose scoped pre-Red dependency preparation");
  const request = { intent_id: run.intentId, session_id: "owner", package_root: packageRoot };
  const lockfile = path.join(base, "package-lock.json");
  const lockDigest = createHash("sha256").update(lock).digest("hex");

  await assert.rejects(() => prepare(store, { ...request, session_id: "other-session" }), /owner|session/i);
  await assert.rejects(() => prepare(store, { ...request, package_root: ".." }), /path|scope|package/i);
  await assert.rejects(() => store.recordRed(run.intentId), /dependencies|infrastructure/i);
  assert.equal((await store.status(run.intentId)).phase, "tdd_red");
  await assert.rejects(access(path.join(base, "node_modules")), { code: "ENOENT" });

  await writeFile(lockfile, lock + "\n");
  await assert.rejects(() => prepare(store, request), /lockfile|committed|changed/i);
  await assert.rejects(access(path.join(base, "node_modules")), { code: "ENOENT" });
  await writeFile(lockfile, lock);

  for (const name of ["npm-shrinkwrap.json", ".npmrc"]) {
    const override = path.join(base, name);
    await writeFile(override, name === ".npmrc" ? "omit=dev" : lock);
    await assert.rejects(() => prepare(store, request), /override|shrinkwrap|npmrc/i);
    await rm(override);
  }
  const receipt = await prepare(store, request);
  assert.equal(receipt.status, "verified");
  assert.equal(receipt.lockfile_sha256, lockDigest);
  assert.equal(await readFile(lockfile, "utf8"), lock);
  assert.equal(await git(["status", "--porcelain"], run.worktreePath), "");
  assert.equal(await git(["rev-parse", "HEAD"], run.worktreePath), run.baseHead);
  await access(path.join(base, "node_modules", "locked-fixture", "package.json"));
  await assert.rejects(access(path.join(base, vendor, "install-script-ran")), { code: "ENOENT" });
  assert.deepEqual(await prepare(store, request), receipt);

  const testFile = path.join(base, "behavior.test.cjs");
  const original = await readFile(testFile, "utf8");
  await writeFile(testFile, "require('not-installed-in-this-fixture');");
  await assert.rejects(() => store.recordRed(run.intentId), /infrastructure/);
  assert.equal((await store.status(run.intentId)).phase, "tdd_red");
  await writeFile(testFile, original);
  const red = await store.recordRed(run.intentId);
  assert.equal(red.phase, "implement");
  assert.equal(await git(["rev-parse", "HEAD"], run.worktreePath), run.baseHead);
});

test("only the scoped dependency preparation entry may cross the pre-Red shell boundary", () => {
  const input = { cwd: process.cwd(), sessionId: "owner", permit: null, intentId: "fixture" };
  const decision = mutationDecision({
    ...input,
    toolName: "mcp__captain_sdlc__captain_prepare_dependencies",
    toolArgs: { session_id: "owner", intent_id: "fixture", package_root: "." },
  });
  assert.equal(decision.allow, true);
  for (const command of ["npm ci", "npm install --global arbitrary"]) {
    assert.equal(mutationDecision({ ...input, toolName: "Bash", command }).allow, false);
  }
  assert.equal(mutationDecision({ ...input, toolName: "mcp__captain_sdlc__captain_commit" }).allow, false);
});

test("the installed enable-only emergency action stays reachable without a task permit", () => {
  const diagnosticsScript = path.resolve("plugin", "scripts", "repository-diagnostics.mjs");
  const control = path.resolve("plugin", "scripts", "hook-control.mjs").replaceAll("\\", "/");
  const input = {
    cwd: process.cwd(), sessionId: "operator", permit: null, toolName: "Bash", diagnosticsScript,
  };
  assert.equal(mutationDecision({ ...input, command: `node "${control}" on` }).allow, true);
  assert.equal(mutationDecision({ ...input, command: `node "${control}" off` }).allow, false);
  assert.equal(mutationDecision({ ...input, command: 'node "elsewhere/scripts/hook-control.mjs" on' }).allow, false);
});

test("the blocker link requires the active blocker's exact worktree permit", () => {
  const input = {
    cwd: process.cwd(),
    sessionId: "owner",
    toolName: "mcp__captain_sdlc__captain_link_blocker",
    intentId: "blocker",
    toolArgs: { session_id: "owner", blocked_intent_id: "parent", blocker_intent_id: "blocker" },
  };
  const activePermit = {
    sessionId: "owner", worktreePath: process.cwd(), phase: "implement", intentId: "blocker",
  };
  assert.equal(mutationDecision({ ...input, permit: null }).allow, false);
  assert.equal(mutationDecision({ ...input, permit: { ...activePermit, intentId: "other" } }).allow, false);
  assert.equal(mutationDecision({ ...input, permit: activePermit }).allow, true);
});

test("installed hook and MCP enforce prepare and blocker-link boundaries", async t => {
  const { store, run, data, base, packageRoot } = await freshTask(t);
  const plugin = fileURLToPath(new URL("../", import.meta.url));
  const env = { ...process.env, CAPTAIN_PLUGIN_DATA: data, PLUGIN_DATA: data };
  const hook = (name: string, args: Record<string, unknown>, sessionId: string, turnId: string, cwd = run.worktreePath) => {
    const output = spawnSync(process.execPath, [path.join(plugin, "scripts", "mutation-gate.mjs")], {
      input: JSON.stringify({
        cwd, session_id: sessionId, turn_id: turnId,
        tool_name: name, tool_input: args,
      }),
      encoding: "utf8", windowsHide: true, env,
    });
    assert.equal(output.status, 0, output.stderr);
    return output.stdout.trim() ? JSON.parse(output.stdout).hookSpecificOutput.permissionDecision : "allow";
  };
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [path.join(plugin, "dist", "server.js")],
    env: Object.fromEntries(Object.entries(env).filter((pair): pair is [string, string] => typeof pair[1] === "string")),
    cwd: plugin, stderr: "pipe", windowsHide: true,
  });
  const client = new Client({ name: "capability-fixture", version: "1" });
  t.after(() => client.close());
  await client.connect(transport);
  const tools = await client.listTools();
  for (const tool of tools.tools) {
    for (const prefix of ["mcp__captain_sdlc__", "tools.captain_sdlc__", "captain_sdlc__"]) {
      assert.ok(captainCapability(prefix + tool.name), tool.name + " must have an explicit disposition");
    }
  }
  const query = { project_root: run.projectRoot, session_id: "owner", request_id: "a".repeat(64) };
  for (const prefix of ["mcp__captain_sdlc__", "tools.captain_sdlc__", "captain_sdlc__"]) {
    const name = prefix + "captain_dispatch_status";
    assert.equal(hook(name, query, "owner", "no-permit"), "allow");
    assert.equal(hook(name, query, "foreign", "no-permit"), "deny");
    for (const invalid of [
      { ...query, project_root: plugin }, { ...query, extra: true },
      { ...query, request_id: undefined }, { ...query, request_id: "short" },
      { ...query, request_id: "A".repeat(64) },
    ]) assert.equal(hook(name, invalid, "owner", "no-permit"), "deny");
  }
  const request = { intent_id: run.intentId, session_id: "owner", package_root: packageRoot };
  assert.equal(hook("mcp__captain_sdlc__captain_prepare_dependencies", request, "foreign", "no-permit"), "deny");
  assert.equal(hook("mcp__lookalike__captain_prepare_dependencies", request, "owner", "no-permit"), "deny");
  assert.equal(hook("mcp__captain_sdlc__captain_prepare_dependencies", request, "owner", "no-permit"), "allow");
  assert.equal(hook("mcp__captain_sdlc__captain_prepare_dependencies", request, "owner", "no-permit", plugin), "deny");
  const control = path.join(plugin, "scripts/hook-control.mjs").replaceAll("\\", "/");
  const emergency = { cmd: 'node "' + control + '" off' };
  assert.equal(hook("exec_command", emergency, "owner", "first"), "deny");
  await recordUserRequestSource(data, { source: "UserPromptSubmit", projectRoot:run.worktreePath,
    sessionId:"owner", turnId:"recover", prompt:"Temporarily disable Captain enforcement for emergency recovery." });
  assert.equal(hook("exec_command", emergency, "owner", "recover"), "allow");
  assert.equal(hook("exec_command", emergency, "foreign", "recover"), "deny");
  assert.equal(hook("exec_command", {cmd: emergency.cmd + " && echo extra"}, "owner", "recover"), "deny");
  assert.equal(hook("exec_command", {cmd: 'node "' + control + '" on'}, "owner", "no-permit"), "allow");
  const foreign = await client.callTool({ name: "captain_prepare_dependencies", arguments: { ...request, session_id: "foreign" } });
  assert.equal(foreign.isError, true);
  await assert.rejects(access(path.join(base, "node_modules")), { code: "ENOENT" });
  const prepared = await client.callTool({ name: "captain_prepare_dependencies", arguments: request });
  assert.notEqual(prepared.isError, true, JSON.stringify(prepared.content));
  await access(path.join(base, "node_modules", "locked-fixture", "package.json"));

  const parentIntent = await server.captainIssueIntent(store, {
    session_id: "parent", turn_id: "parent-start", project_root: run.projectRoot,
    prompt: "Start the separate blocked fixture", action: "start",
  });
  const parent = await server.captainBegin(store, {
    intent_id: parentIntent.intent_id, project_root: run.projectRoot, objective: "Retain the parent task",
  });
  await store.pause(parent.intentId, { summary: "Waiting on dependency preparation", nextSteps: ["Resume after the blocker"] });
  const original = (await store.handoffs()).filter(item => item.intentId === parent.intentId);
  const link = { blocked_intent_id: parent.intentId, blocker_intent_id: run.intentId, session_id: "owner" };
  assert.equal(hook("mcp__captain_sdlc__captain_link_blocker", link, "owner", "no-permit"), "deny");
  assert.equal(hook("mcp__captain_sdlc__captain_link_blocker", { ...link, blocker_intent_id: parent.intentId }, "owner", "first"), "deny");
  assert.equal(hook("mcp__captain_sdlc__captain_link_blocker", link, "owner", "first"), "allow");
  const shared = await client.callTool({ name: "captain_link_blocker", arguments: link });
  const replayed = await client.callTool({ name: "captain_link_blocker", arguments: link });
  assert.notEqual(shared.isError, true, JSON.stringify(shared.content));
  assert.deepEqual(replayed.content, shared.content);
  assert.deepEqual((await store.handoffs()).filter(item => item.intentId === parent.intentId), original);
});
