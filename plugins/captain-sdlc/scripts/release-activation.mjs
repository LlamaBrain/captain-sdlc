import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { readFile, realpath, stat, open, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as pause } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs, promisify } from "node:util";
import { authorityRoot, hookNames, readHookControl } from "./hook-control.mjs";
import { connectedActivation, inspectActivation, installQualified, packageIdentity, pluginId,
  qualifyPackage, prepareRollback, qualificationForDistribution, readJson, samePath } from "./release-package.mjs";

export { authorityRoot, connectedActivation, inspectActivation, installQualified, qualifyPackage };

const exec = promisify(execFile);
const versionPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const revisionPattern = /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/;

function codexProfile(codex, profile) {
  const env = { ...process.env, CODEX_HOME: profile };
  const json = async (...args) => {
    const { stdout } = await exec(codex, [...args, "--json"], { env, cwd: profile, windowsHide: true, timeout: 45_000 });
    return JSON.parse(stdout);
  };
  async function getInstalled() {
    const { installed } = await json("plugin", "list");
    const captain = installed.filter(plugin => plugin.name === "captain-sdlc");
    if (!captain.length) return undefined;
    if (captain.length !== 1 || !captain[0].enabled || captain[0].pluginId !== pluginId || !versionPattern.test(captain[0].version)) {
      throw new Error("Codex selected a disabled, different or ambiguous Captain registration");
    }
    return path.join(profile, "plugins/cache/personal/captain-sdlc", captain[0].version);
  }
  async function source() {
    const { marketplaces } = await json("plugin", "marketplace", "list");
    const selected = marketplaces.filter(item => item.name === "personal");
    if (selected.length !== 1 || !path.isAbsolute(selected[0].root)) {
      throw new Error("Register the qualified local personal marketplace in this profile first");
    }
    const marketplace = await realpath(selected[0].root);
    const manifest = await readJson(path.join(marketplace, ".agents/plugins/marketplace.json"));
    const captain = manifest.plugins.filter(plugin => plugin.name === "captain-sdlc");
    if (manifest.name !== "personal" || captain.length !== 1 || captain[0].source?.source !== "local" ||
        captain[0].source.path !== "./plugins/captain-sdlc") {
      throw new Error("The registered marketplace does not use the Captain release layout");
    }
    const expected = path.join(marketplace, "plugins/captain-sdlc");
    const actual = await realpath(expected);
    if (!samePath(actual, expected)) throw new Error("The marketplace package cannot be a redirected path");
    return actual;
  }
  async function install() {
    const result = await json("plugin", "add", pluginId);
    const expected = path.join(profile, "plugins/cache/personal/captain-sdlc", result.version ?? "");
    if (result.pluginId !== pluginId || !versionPattern.test(result.version) || !samePath(result.installedPath, expected)) {
      throw new Error("Codex returned an unexpected registration or installation path");
    }
  }
  return { env, getInstalled, source, install };
}

async function installLock(profile, operation) {
  const file = path.join(profile, "captain-release-activation.lock");
  const lease = await open(file, "wx").catch(error => {
    if (error.code === "EEXIST") throw new Error("Installation is locked. Check the PID in " + file +
      " and remove the lock only after confirming the prior command and Codex installer have stopped.");
    throw error;
  });
  try {
    await lease.writeFile(JSON.stringify({ pid: process.pid, at: new Date().toISOString() }) + "\n");
    return await operation();
  } finally {
    await lease.close();
    await unlink(file);
  }
}

async function withAppServer(executable, env, cwd, operation) {
  const child = spawn(executable, ["app-server"], { env, cwd, windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
  const exit = once(child, "close").catch(() => undefined);
  const reader = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const pending = new Map();
  const events = [];
  let nextId = 0;
  let failure;
  function fail(error) {
    failure = error;
    for (const request of pending.values()) request.reject(error);
  }
  child.on("error", fail);
  child.stdin.on("error", fail);
  child.once("exit", () => fail(new Error("Codex app-server stopped during verification")));
  const send = message => child.stdin.write(JSON.stringify(message) + "\n");
  reader.on("line", line => {
    try {
      const message = JSON.parse(line);
      if (message.id != null && message.method) {
        send({ id: message.id, error: { code: -32601, message: "Activation verifier cannot approve interactive requests" } });
      } else if (message.id != null) {
        const request = pending.get(message.id);
        if (message.error) request?.reject(new Error(request.method + ": " + message.error.message));
        else request?.resolve(message.result);
      } else if (["hook/started", "hook/completed", "turn/completed", "item/completed"].includes(message.method)) {
        events.push(message);
      }
    } catch (error) { fail(error); }
  });
  const request = (method, params) => new Promise((resolve, reject) => {
    if (failure) { reject(failure); return; }
    const id = ++nextId;
    const finish = (callback, result) => {
      clearTimeout(timer);
      pending.delete(id);
      callback(result);
    };
    const timer = setTimeout(() => finish(reject, new Error("Codex did not answer " + method)), 30_000);
    pending.set(id, { method, resolve: result => finish(resolve, result), reject: error => finish(reject, error) });
    send({ id, method, params });
  });
  try { return await operation({ request, send, events }); }
  finally {
    child.stdin.end();
    const timeout = new AbortController();
    await Promise.race([exit, pause(2000, null, { signal: timeout.signal }).catch(() => {})]);
    timeout.abort();
    if (child.exitCode === null && child.signalCode === null) child.kill();
    reader.close();
  }
}

export function activationHookRuns(events, threadId, turnId, serverName) {
  const belongs = row => row.params?.threadId === threadId && row.params?.turnId === turnId;
  const completed = events.some(row => row.method === "turn/completed" && row.params?.threadId === threadId &&
    row.params.turn?.id === turnId && row.params.turn.status === "completed");
  if (!completed) return [];
  const calls = events.filter(row => row.method === "item/completed" && belongs(row))
    .map(row => row.params.item).filter(item => item.type === "mcpToolCall" && item.server === serverName &&
      item.tool === "captain_runtime_identity" && item.status === "completed");
  return events.filter(row => row.method === "hook/completed" && belongs(row)).map(row => row.params.run)
    .filter(run => run.source === "plugin" &&
      (run.eventName !== "preToolUse" || calls.some(call => run.id.endsWith(":" + call.id))) &&
      events.some(row => row.method === "hook/started" && belongs(row) && row.params.run?.id === run.id))
    .map(run => ({ pluginId, event: run.eventName, runId: run.id, turnId, sourcePath: run.sourcePath,
      completed: run.status === "completed" }));
}

export function hookAvailability(hooks, hookPath, control) {
  const status = {};
  for (const name of hookNames) {
    const event = name[0].toLowerCase() + name.slice(1);
    const matches = hooks.filter(hook => hook.pluginId === pluginId && hook.eventName === event);
    const hook = matches[0];
    if (!hook) status[event] = "missing";
    else if (matches.length !== 1) status[event] = "ambiguous";
    else if (!samePath(hook.sourcePath, hookPath)) status[event] = "wrong-source";
    else if (hook.trustStatus !== "trusted") status[event] = "untrusted";
    else if (!hook.enabled) status[event] = "disabled";
    else if (!control.hooks[name]) status[event] = "suspended";
    else status[event] = "enabled";
  }
  return status;
}

async function captureConnected({ executable, profile, env, workspace, installed, cli }) {
  const authority = path.join(profile, "plugins/data/captain-sdlc-personal");
  if (!samePath(authorityRoot(env), authority)) {
    throw new Error("Inherited Captain authority overrides do not match the designated Codex profile");
  }
  return withAppServer(executable, env, workspace, async ({ request, send, events }) => {
    const info = await request("initialize", { clientInfo: { name: "captain-release-activation", version: "1" },
      capabilities: { experimentalApi: true } });
    if (!samePath(info.codexHome, profile)) throw new Error("Codex opened a different profile");
    send({ method: "initialized" });
    const { thread } = await request("thread/start", { cwd: workspace, ephemeral: true, sandbox: "read-only", approvalPolicy: "never" });
    if (!thread?.id || thread.turns?.length || thread.parentThreadId || thread.forkedFromId) {
      throw new Error("Codex did not start a fresh verification thread");
    }
    const { data } = await request("mcpServerStatus/list", { threadId: thread.id, serverName: "captain-sdlc" });
    const servers = data.filter(server => server.name === "captain-sdlc");
    const server = servers.length === 1 ? servers[0] : undefined;
    const connected = { threadId: thread.id, codexVersion: thread.cliVersion, fresh: true };
    if (server?.runtimeStatus !== "connected" || server.pluginId !== pluginId ||
        server.serverInfo?.version !== installed.version || !server.tools?.captain_runtime_identity) {
      return { ...connected, observedAt: new Date().toISOString(), mcp: {
        pluginId: server?.pluginId, version: server?.serverInfo?.version, connected: false } };
    }
    const tool = await request("mcpServer/tool/call", { threadId: thread.id, server: server.name,
      environmentId: server.environmentId, tool: "captain_runtime_identity", arguments: { include_local_paths: true } });
    if (tool.isError || !tool.structuredContent) throw new Error("Connected Captain could not attest its runtime");
    connected.mcp = { ...tool.structuredContent, pluginId: server.pluginId, connected: true };
    try {
      const { stdout } = await exec(process.execPath, [cli, "identity"], {
        cwd: workspace, env, windowsHide: true, timeout: 15_000
      });
      connected.cli = JSON.parse(stdout);
    } catch {
      return { ...connected, observedAt: new Date().toISOString() };
    }
    const hookPath = path.join(installed.root, "hooks/hooks.json");
    const inspectHooks = async () => {
      let control;
      try { control = await readHookControl(authority); }
      catch { return { status: Object.fromEntries(hookNames.map(name => [name[0].toLowerCase() + name.slice(1), "invalid-control"])) }; }
      const { data: scopes } = await request("hooks/list", { threadId: thread.id });
      const status = hookAvailability(scopes.flatMap(scope => scope.hooks ?? []), hookPath, control);
      return { status, updatedAt: control.updatedAt };
    };
    const before = await inspectHooks();
    connected.hookStatus = before.status;
    const states = Object.values(before.status);
    // A suspended event must never get credit for a no-op hook invocation.
    // Avoid starting any turn with an unexpected or untrusted hook registration.
    if (!states.includes("enabled") || states.some(state => !["enabled", "disabled", "suspended"].includes(state))) {
      return { ...connected, observedAt: new Date().toISOString(), hooks: [] };
    }
    const prompt = "This is a read-only Captain release verification. Call the connected Captain runtime identity tool once, then finish.";
    const { turn } = await request("turn/start", { threadId: thread.id, input: [{ type: "text", text: prompt, text_elements: [] }] });
    connected.turnId = turn.id;
    const terminal = row => row.method === "turn/completed" && row.params?.threadId === thread.id && row.params.turn?.id === turn.id;
    const deadline = Date.now() + 90_000;
    while (Date.now() < deadline && !events.some(terminal)) await pause(200);
    const unchanged = JSON.stringify(before) === JSON.stringify(await inspectHooks());
    connected.hooks = unchanged ? activationHookRuns(events, thread.id, turn.id, server.name) : [];
    if (!unchanged) for (const event of Object.keys(connected.hookStatus)) connected.hookStatus[event] = "changed";
    return { ...connected, observedAt: new Date().toISOString() };
  });
}

const promotionJobs = ["plugin (ubuntu-latest)", "plugin (windows-latest)", "plugin (windows-latest, shard 2/2)"];

export function promotionCheckSuites(checks) {
  const suites = new Map();
  for (const check of checks) {
    const suiteId = check.check_suite?.id;
    const runId = /^https:\/\/github\.com\/LlamaBrain\/captain-sdlc\/actions\/runs\/(\d+)\/job\/\d+$/i.exec(check.details_url)?.[1];
    if (!suiteId || !runId || check.app?.slug !== "github-actions" || !promotionJobs.includes(check.name)) continue;
    const key = suiteId + ":" + runId;
    const suite = suites.get(key) ?? { suiteId, runId, jobs: new Map() };
    const previous = suite.jobs.get(check.name);
    if (!previous || check.id > previous.id) suite.jobs.set(check.name, check);
    suites.set(key, suite);
  }
  return [...suites.values()].filter(suite => promotionJobs.every(name => {
    const job = suite.jobs.get(name);
    return job?.status === "completed" && job.conclusion === "success";
  })).map(({ suiteId, runId }) => ({ suiteId, runId }));
}

async function publishedStages(repository, qualified, sourceIntegration, pullNumber) {
  const candidate = qualified.sourceHead;
  if (!repository || !revisionPattern.test(sourceIntegration)) return {};
  const git = async (...args) => (await exec("git", args, { cwd: repository, timeout: 30_000, windowsHide: true })).stdout.trim();
  const origin = await git("remote", "get-url", "origin");
  if (!/^(?:https:\/\/github\.com\/|git@github\.com:)llamabrain\/captain-sdlc(?:\.git)?$/i.test(origin)) {
    throw new Error("Operational acceptance must verify the LlamaBrain/captain-sdlc release refs");
  }
  const refs = Object.fromEntries((await git("ls-remote", "--heads", "origin", "refs/heads/dev", "refs/heads/main"))
    .split(/\r?\n/).filter(Boolean).map(line => line.split(/\s+/).reverse()));
  async function includes(head) {
    if (!head) return false;
    try { await git("merge-base", "--is-ancestor", sourceIntegration, head); return true; }
    catch (error) { if (error.code === 1) return false; throw error; }
  }
  const sourceIntegrated = await includes(refs["refs/heads/dev"]);
  if (!sourceIntegrated) return {};
  async function sameProduct(revision, compared) {
    try {
      await git("diff", "--quiet", "--no-ext-diff", revision, compared, "--", "plugins/captain-sdlc",
        ":(exclude)plugins/captain-sdlc/CHANGELOG.md");
      return true;
    } catch (error) { if (error.code === 1) return false; throw error; }
  }
  if (!await sameProduct(sourceIntegration, candidate)) return {};
  const stages = { sourceIntegration };
  const production = refs["refs/heads/main"];
  if (!production || !/^[1-9]\d*$/.test(pullNumber) || !await sameProduct(candidate, production)) return stages;
  const api = async endpoint => JSON.parse((await exec("gh", ["api", endpoint], {
    cwd: repository, timeout: 30_000, windowsHide: true
  })).stdout);
  const base = "repos/LlamaBrain/captain-sdlc";
  const results = await Promise.allSettled([
    api(base + "/branches/main"), api(base + "/rules/branches/main"), api(base + "/pulls/" + pullNumber),
    api(base + "/actions/workflows/captain-plugin.yml/runs?branch=main&event=push&head_sha=" + production)
  ]);
  if (results.some(result => result.status === "rejected")) {
    return { ...stages, promotionPendingReason: "Could not verify production metadata through the authenticated GitHub CLI" };
  }
  const [branch, rules, pull, workflow] = results.map(result => result.value);
  const enforcedPromotion = ["pull_request", "required_status_checks"].every(type => rules.some(rule => rule.type === type));
  if (!(branch.protected && enforcedPromotion && branch.commit?.sha === production && pull.merged === true &&
        pull.base?.ref === "main" && pull.merge_commit_sha === production &&
        workflow.workflow_runs.some(run => run.head_sha === production && run.conclusion === "success"))) return stages;
  const rulesetChecks = rules.filter(rule => rule.type === "required_status_checks")
    .flatMap(rule => rule.parameters.required_status_checks);
  const approvalRules = rules.filter(rule => rule.type === "pull_request").map(rule => rule.parameters);
  const approvalCount = Math.max(0, ...approvalRules.map(rule => rule.required_approving_review_count));
  const requiresCurrentApproval = approvalRules.some(rule => rule.dismiss_stale_reviews_on_push || rule.require_last_push_approval);
  if (!revisionPattern.test(pull.head?.sha)) return stages;
  const [checksResult, reviewResult] = await Promise.allSettled([
    api(base + "/commits/" + pull.head.sha + "/check-runs?filter=latest&per_page=100"),
    api(base + "/pulls/" + pullNumber + "/reviews?per_page=100")
  ]);
  if (checksResult.status !== "fulfilled" || reviewResult.status !== "fulfilled") {
    return { ...stages, promotionPendingReason: "Could not verify the promotion PR's existing checks and approvals" };
  }
  const headChecks = checksResult.value.check_runs.filter(check => check.head_sha === pull.head.sha);
  const successful = headChecks.filter(check => check.status === "completed" && check.conclusion === "success");
  const suites = promotionCheckSuites(headChecks);
  const promotions = await Promise.allSettled(suites.map(async suite => {
    const run = await api(base + "/actions/runs/" + suite.runId);
    return run.check_suite_id === suite.suiteId && run.head_sha === pull.head.sha &&
      run.path === ".github/workflows/captain-plugin.yml" && run.event === "pull_request" && run.conclusion === "success" &&
      (!run.pull_requests.length || run.pull_requests.some(associated => associated.number === Number(pullNumber)));
  }));
  const jobsPassed = promotions.some(result => result.status === "fulfilled" && result.value);
  const requirementsPassed = rulesetChecks.every(rule => successful.some(check => check.name === rule.context &&
    (rule.integration_id == null || rule.integration_id < 0 || check.app?.id === rule.integration_id)));
  const reviewers = new Map();
  for (const review of reviewResult.value) {
    if (review.user?.type !== "User" || review.user.id === pull.user?.id ||
        !["OWNER", "MEMBER", "COLLABORATOR"].includes(review.author_association) ||
        !["APPROVED", "CHANGES_REQUESTED", "DISMISSED"].includes(review.state)) continue;
    reviewers.set(review.user.id, review);
  }
  const approvals = [...reviewers.values()].filter(review => review.state === "APPROVED" &&
    (!requiresCurrentApproval || review.commit_id === pull.head.sha));
  if (jobsPassed && requirementsPassed && approvals.length >= approvalCount) {
    stages.productionPromotion = production;
    stages.productionPull = Number(pullNumber);
  }
  return stages;
}

const required = (values, key) => {
  if (!values[key] || !path.isAbsolute(values[key])) throw new Error("Provide an absolute --" + key + " path");
  return values[key];
};

async function main(command, values) {
  if (command === "identity") {
    return { ...await packageIdentity(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")),
      authorityRoot: authorityRoot(), pid: process.pid };
  }
  if (!["qualify", "prepare-rollback", "inspect", "install", "rollback", "verify"].includes(command)) {
    throw new Error("Use identity, qualify, prepare-rollback, inspect, install, rollback or verify. See docs/release-activation.md.");
  }
  const profile = await realpath(required(values, "profile"));
  if (!(await stat(path.join(profile, "config.toml"))).isFile()) throw new Error("The designated profile has no Codex config.toml");
  const executable = await realpath(required(values, "codex"));
  const { env, getInstalled, source, install } = codexProfile(executable, profile);
  if (command === "prepare-rollback") {
    const installed = await getInstalled();
    if (!installed) throw new Error("The designated profile has no prior installed Captain package");
    return prepareRollback({ profile, installed, source: required(values, "source"), sourceHead: values["source-head"],
      evidenceBytes: await readFile(required(values, "evidence")) });
  }
  if (command === "qualify") {
    const installed = await getInstalled();
    if (!installed) throw new Error("Install Captain in the disposable qualification profile first");
    const qualified = await qualificationForDistribution(required(values, "source"), installed,
      await readFile(required(values, "evidence")));
    const receipt = await inspectActivation({ profile, installed, qualified });
    if (receipt.state !== "reconnect-required") throw new Error("Disposable installation: " + receipt.state);
    const connected = await captureConnected({ executable, profile, env, installed: receipt.installed,
      workspace: await realpath(required(values, "workspace")), cli: required(values, "cli") });
    const isolated = connectedActivation({ receipt, connected });
    if (isolated.state !== "connected-verified") throw new Error("Disposable runtime: " + isolated.detail);
    return { ...qualified, isolatedVerification: { ...isolated.connection, profile, at: isolated.stages.connectedRuntime } };
  }
  const qualified = await readJson(required(values, "qualification"));
  if (qualified.rollbackOnly) {
    if (!["inspect", "rollback"].includes(command) || !samePath(qualified.rollbackOnly.profile, profile)) {
      throw new Error("This legacy rollback receipt is limited to restoring the designated profile");
    }
  } else if (!qualified.isolatedVerification?.threadId || !qualified.isolatedVerification?.turnId ||
      !qualified.isolatedVerification?.at || !path.isAbsolute(qualified.isolatedVerification?.profile ?? "")) {
    throw new Error("Expected the receipt of a freshly verified disposable installation");
  }
  if (command === "install" || command === "rollback") {
    if (samePath(qualified.isolatedVerification?.profile, profile)) {
      throw new Error("Qualify the release in a separate disposable Codex profile before designating this one");
    }
    return installLock(profile, async () => installQualified({
      profile, source: await source(), qualified, getInstalled, rollback: command === "rollback",
      install: async () => {
        if (!values["profile-quiescent"]) {
          throw new Error("Codex removes the prior package cache. Pause or finish affected sessions and use --profile-quiescent to confirm.");
        }
        await install();
      }
    }));
  }
  const receipt = await inspectActivation({ profile, installed: await getInstalled(), qualified });
  async function observedPublication() {
    return publishedStages(values["release-repo"], qualified, values["source-integration"], values["production-pr"]);
  }
  if (command === "inspect") {
    const inspected = connectedActivation({ receipt, ...await observedPublication() });
    if (!values["connected-identity"]) return inspected;
    const live = await readJson(required(values, "connected-identity"));
    const exact = ["packageSha256", "serverSha256", "hooksSha256"];
    const authority = path.join(profile, "plugins/data/captain-sdlc-personal");
    const mismatch = receipt.installed?.version !== live.version ||
      (live.root && !samePath(live.root, receipt.installed?.root)) ||
      (live.authorityRoot && !samePath(live.authorityRoot, authority)) ||
      exact.some(key => live[key] && live[key] !== receipt.installed?.[key]);
    return { ...inspected, liveConnection: { version: live.version, root: live.root, pid: live.pid,
      state: mismatch ? "stale-or-mixed" : exact.every(key => live[key]) ? "observed" : "version-observed" } };
  }
  if (receipt.state !== "reconnect-required") return connectedActivation({ receipt, ...await observedPublication() });
  const connected = await captureConnected({ executable, profile, env, installed: receipt.installed,
    workspace: await realpath(required(values, "workspace")), cli: required(values, "cli") });
  const observed = await inspectActivation({ profile, installed: await getInstalled(), qualified });
  if (observed.state !== "reconnect-required") return observed;
  return connectedActivation({ receipt, connected, ...await observedPublication() });
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const [command, ...args] = process.argv.slice(2);
    const options = Object.fromEntries(["profile", "codex", "source", "source-head", "evidence",
      "qualification", "workspace", "release-repo", "source-integration", "production-pr", "cli", "connected-identity", "output"].map(name => [name, { type: "string" }]));
    options["profile-quiescent"] = { type: "boolean" };
    const { values } = parseArgs({ args, options });
    const result = await main(command, values);
    const body = JSON.stringify(result) + "\n";
    if (values.output) await writeFile(required(values, "output"), body, { flag: "wx" });
    process.stdout.write(body);
    if (process.argv[2] === "verify" && !result.accepted) process.exitCode = 2;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
