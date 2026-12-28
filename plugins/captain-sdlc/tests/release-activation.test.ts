import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

async function fixture(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), "captain-activation-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const profile = path.join(root, "profile");
  const authority = path.join(profile, "plugins/data/captain-sdlc-personal");
  const previous = path.join(profile, "plugins/cache/personal/captain-sdlc/0.23.1");
  const candidate = path.join(profile, "plugins/cache/personal/captain-sdlc/0.24.0");
  const source = path.join(root, "package");
  const config = path.join(profile, "config.toml");
  for (const base of [previous, candidate, source]) {
    const version = base === previous ? "0.23.1" : "0.24.0";
    await mkdir(path.join(base, ".codex-plugin"), { recursive: true });
    await mkdir(path.join(base, "dist"));
    await mkdir(path.join(base, "hooks"));
    await writeFile(path.join(base, "package.json"), JSON.stringify({ name: "@captain-sdlc/codex-plugin", version }));
    await writeFile(path.join(base, ".codex-plugin/plugin.json"), JSON.stringify({ name: "captain-sdlc", version }));
    await writeFile(path.join(base, "dist/server.js"), "server " + version);
    await writeFile(path.join(base, "hooks/hooks.json"), "{}");
  }
  await mkdir(authority, { recursive: true });
  await writeFile(path.join(authority, "signed-task"), "original signed task");
  await writeFile(path.join(authority, "lease"), "original lease");
  await writeFile(config, "# user configuration");
  await writeFile(path.join(profile, "auth.json"), "{\"credential\":\"local-fixture\"}");
  const api = await import(pathToFileURL(path.resolve("scripts/release-activation.mjs")).href);
  const evidence = { sourceHead: "a".repeat(40), qualificationEvidence: "sha256:" + "b".repeat(64) };
  const qualified = await api.qualifyPackage({ source, installed: candidate, ...evidence });
  qualified.isolatedVerification = { profile: path.join(root, "isolated-qualification") };
  return { api, profile, authority, previous, candidate, config, source, qualified, evidence };
}

test("isolated qualification leaves installed and running acceptance independent", async t => {
  const f = await fixture(t);
  const stale = await f.api.inspectActivation({
    profile: f.profile, installed: f.previous, qualified: f.qualified
  });
  assert.equal(stale.state, "install-required");
  assert.equal(stale.accepted, false);
  const current = await f.api.inspectActivation({
    profile: f.profile, installed: f.candidate, qualified: f.qualified
  });
  assert.equal(current.state, "reconnect-required");
  assert.equal(current.accepted, false);
  await writeFile(path.join(f.candidate, "dist/server.js"), "changed");
  const mixed = await f.api.inspectActivation({
    profile: f.profile, installed: f.candidate, qualified: f.qualified
  });
  assert.equal(mixed.state, "installed-content-mismatch");
  const corrupt = await f.api.installQualified({ ...f, getInstalled: async () => f.candidate,
    install: async () => { throw new Error("A selected cache must never be overwritten"); } });
  assert.equal(corrupt.state, "installed-content-mismatch");
});

test("upgrade retry preserves configuration, a signed task and its lease", async t => {
  const f = await fixture(t);
  let selected = f.previous, attempts = 0;
  const getInstalled = async () => selected;
  const install = async () => {
    if (++attempts === 1) throw new Error("interrupted copy");
    selected = f.candidate;
  };
  const args = { ...f, getInstalled, install };
  await assert.rejects(f.api.installQualified(args), /interrupted copy/);
  assert.equal((await f.api.installQualified(args)).state, "reconnect-required");
  await f.api.installQualified(args);
  assert.equal(attempts, 2);
  assert.equal(await readFile(f.config, "utf8"), "# user configuration");
  assert.equal(await readFile(path.join(f.profile, "auth.json"), "utf8"), '{"credential":"local-fixture"}');
  assert.equal(await readFile(path.join(f.authority, "signed-task"), "utf8"), "original signed task");
  assert.equal(await readFile(path.join(f.authority, "lease"), "utf8"), "original lease");
  const priorSource = path.join(path.dirname(f.source), "prior-package");
  await cp(f.previous, priorSource, { recursive: true });
  const prior = await f.api.qualifyPackage({ source: priorSource, installed: f.previous, ...f.evidence });
  assert.equal((await f.api.installQualified({
    ...args,
    source: priorSource,
    qualified: prior,
    install: async () => { selected = f.previous; }
  })).state, "rollback-required");
  assert.equal((await f.api.installQualified({
    ...args,
    source: priorSource,
    qualified: prior,
    install: async () => { selected = f.previous; },
    rollback: true
  })).state, "reconnect-required");
});

test("fresh registered MCP, CLI and completed hooks are required for acceptance", async t => {
  const f = await fixture(t);
  const receipt = await f.api.inspectActivation({ profile: f.profile, installed: f.candidate, qualified: f.qualified });
  const identity = { ...receipt.installed, authorityRoot: f.authority, loadedAt: new Date().toISOString() };
  const hooks = ["userPromptSubmit", "preToolUse", "stop"].map((event, index) => ({
    event, runId: String(index), turnId: "fresh-turn", completed: true,
    pluginId: "captain-sdlc@personal", sourcePath: path.join(f.candidate, "hooks/hooks.json")
  }));
  const connected = {
    threadId: "fresh-thread", turnId: "fresh-turn", fresh: true, observedAt: new Date().toISOString(),
    mcp: { ...identity, connected: true, pluginId: "captain-sdlc@personal" }, cli: identity, hooks,
  };
  const args = { receipt, connected, sourceIntegration: "c".repeat(40), productionPromotion: "d".repeat(40), productionPull: 32 };
  assert.equal(f.api.connectedActivation(args).accepted, true);
  for (const event of ["userPromptSubmit", "preToolUse", "stop"]) {
    const hookStatus = Object.fromEntries(hooks.map(h => [h.event, h.event === event ? "disabled" : "enabled"]));
    const partial = f.api.connectedActivation({ ...args, connected: {
      ...connected, hooks: hooks.filter(h => h.event !== event), hookStatus
    } });
    assert.equal(partial.accepted, false);
    assert.equal(partial.state, "connected-partial");
    assert.equal(partial.stages.connectedRuntime, connected.observedAt);
    assert.equal(partial.stages.operationalAcceptance, null);
    assert.equal(partial.hookStatus[event], "disabled");
    assert.equal(partial.connection.hookRuns.length, 2);
    assert.equal(f.api.connectedActivation({ ...args, connected: { ...connected, hookStatus } }).accepted, false);
  }
  const sameProfile = await f.api.inspectActivation({ profile: f.profile, installed: f.candidate,
    qualified: { ...f.qualified, isolatedVerification: { profile: f.profile } } });
  assert.equal(sameProfile.stages.isolatedQualification, null);
  assert.equal(f.api.connectedActivation({ ...args, receipt: sameProfile }).accepted, false);
  assert.equal(f.api.connectedActivation({ ...args, productionPromotion: undefined }).accepted, false);
  assert.equal(f.api.connectedActivation({ ...args, connected: {
    ...connected, mcp: { ...connected.mcp, version: "0.23.1" }
  }}).state, "reconnect-required");
  assert.equal(f.api.connectedActivation({ ...args, connected: {
    ...connected, mcp: { ...connected.mcp, loadedAt: "1970-01-01T00:00:00.000Z" }
  }}).state, "reconnect-required");
  assert.equal(f.api.connectedActivation({ ...args, connected: {
    ...connected, cli: { ...connected.cli, root: f.previous }
  }}).accepted, false);
  assert.equal(f.api.connectedActivation({ ...args, connected: {
    ...connected, hooks: hooks.map(hook => ({ ...hook, sourcePath: path.join(f.previous, "hooks/hooks.json") }))
  }}).accepted, false);
  assert.equal(f.api.connectedActivation({ ...args, connected: {
    ...connected, fresh: false
  }}).accepted, false);
});

test("activation distinguishes disabled dispatch, local maintenance and missing trust", async t => {
  const { api, candidate } = await fixture(t);
  const sourcePath = path.join(candidate, "hooks/hooks.json");
  const hooks = ["userPromptSubmit", "preToolUse", "stop"].map(eventName => ({
    eventName, enabled: true, pluginId: "captain-sdlc@personal", trustStatus: "trusted", sourcePath
  }));
  const control = { hooks: { UserPromptSubmit: true, PreToolUse: false, Stop: true } };
  assert.deepEqual(api.hookAvailability(hooks, sourcePath, control), {
    userPromptSubmit: "enabled", preToolUse: "suspended", stop: "enabled",
  });
  control.hooks.PreToolUse = true;
  hooks[1].enabled = false;
  hooks[0].trustStatus = "untrusted";
  hooks[2].sourcePath = path.join(candidate, "other", "hooks.json");
  assert.deepEqual(api.hookAvailability(hooks, sourcePath, control), {
    userPromptSubmit: "untrusted", preToolUse: "disabled", stop: "wrong-source",
  });
  assert.equal(api.hookAvailability([], sourcePath, control).preToolUse, "missing");
  assert.equal(api.hookAvailability([...hooks, hooks[1]], sourcePath, control).preToolUse, "ambiguous");
});

test("fresh hook events bind to the actual successful MCP tool call and nested terminal turn", async t => {
  const { api } = await fixture(t);
  const threadId = "thread";
  const turnId = "turn";
  const run = { id: "pre-tool-use:slot:hook:call-1", source: "plugin", eventName: "preToolUse",
    status: "completed", sourcePath: "hooks.json" };
  const events = [
    { method: "hook/started", params: { threadId, turnId, run } },
    { method: "hook/completed", params: { threadId, turnId, run } },
    { method: "item/completed", params: { threadId, turnId, item: {
      type: "mcpToolCall", id: "call-1", server: "captain-sdlc", tool: "captain_runtime_identity", status: "completed"
    } } },
    { method: "turn/completed", params: { threadId, turn: { id: turnId, status: "completed" } } }
  ];
  assert.equal(api.activationHookRuns(events, threadId, turnId, "captain-sdlc").length, 1);
  assert.deepEqual(api.activationHookRuns(events.slice(1), threadId, turnId, "captain-sdlc"), []);
  assert.deepEqual(api.activationHookRuns(events, threadId, "previous-turn", "captain-sdlc"), []);
  assert.deepEqual(api.activationHookRuns(events, threadId, turnId, "other-server"), []);
});

test("a qualification report must cover the exact staged package and every captured Windows stage", async t => {
  const f = await fixture(t);
  const { qualificationForDistribution, qualificationChecks } = await import(
    pathToFileURL(path.resolve("scripts/release-package.mjs")).href
  );
  const report = { ...f.qualified, kind: "captain-windows-qualification",
    checks: Object.fromEntries(qualificationChecks.map(check => [check, 0])) };
  const bytes = (value: object) => Buffer.from(JSON.stringify(value));
  await assert.rejects(qualificationForDistribution(f.source, f.candidate, bytes({ ...report, checks: {} })),
    /passed Captain Windows qualification/);
  await assert.rejects(qualificationForDistribution(f.source, f.candidate,
    bytes({ ...report, packageSha256: "sha256:" + "0".repeat(64) })), /differs from the distribution/);
  const qualified = await qualificationForDistribution(f.source, f.candidate, bytes(report));
  assert.equal(qualified.packageSha256, f.qualified.packageSha256);
});

test("a legacy rollback capture is specific to the designated profile and cannot attest activation", async t => {
  const f = await fixture(t);
  const { prepareRollback } = await import(pathToFileURL(path.resolve("scripts/release-package.mjs")).href);
  const previousSource = path.join(path.dirname(f.source), "previous-package");
  await cp(f.previous, previousSource, { recursive: true });
  const prior = await prepareRollback({ profile: f.profile, installed: f.previous, source: previousSource,
    sourceHead: f.evidence.sourceHead, evidenceBytes: Buffer.from("historical qualification output") });
  let selected = f.candidate;
  const args = { ...f, qualified: prior, source: previousSource, getInstalled: async () => selected,
    install: async () => { selected = f.previous; } };
  await assert.rejects(f.api.installQualified(args), /limited to the originally selected profile/);
  const restored = await f.api.installQualified({ ...args, rollback: true });
  assert.equal(restored.action, "rolled-back");
  assert.equal(restored.installed.version, "0.23.1");
  const verification = f.api.connectedActivation({ receipt: restored });
  assert.equal(verification.state, "rollback-connection-unverified");
  assert.equal(verification.stages.isolatedQualification, null);
  assert.equal(verification.accepted, false);
});

test("promotion checks come from one successful main PR workflow suite", async t => {
  const { api } = await fixture(t);
  const linux = "plugin (ubuntu-latest)";
  const first = "plugin (windows-latest)";
  const second = "plugin (windows-latest, shard 2/2)";
  const check = (name: string, suite: number, run: number, id: number, conclusion = "success") => ({
    name, id, conclusion, status: "completed", app: { slug: "github-actions" }, check_suite: { id: suite },
    details_url: "https://github.com/LlamaBrain/captain-sdlc/actions/runs/" + run + "/job/" + id
  });
  const unrelatedLinux = check(linux, 1, 11, 1);
  const promotion = [check(first, 2, 22, 2), check(second, 2, 22, 3)];
  assert.deepEqual(api.promotionCheckSuites([unrelatedLinux, ...promotion]), []);
  assert.deepEqual(api.promotionCheckSuites([unrelatedLinux, ...promotion, check(linux, 2, 22, 4)]),
    [{ suiteId: 2, runId: "22" }]);
  assert.deepEqual(api.promotionCheckSuites([...promotion, check(linux, 2, 22, 4), check(linux, 2, 22, 5, "failure")]), []);
});
