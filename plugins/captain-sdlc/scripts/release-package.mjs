import { limitMs } from "./windows-qualification-budget.mjs";
import { createHash } from "node:crypto";
import { readFile, readdir, realpath } from "node:fs/promises";
import path from "node:path";

export const pluginId = "captain-sdlc@personal";
const distributionEntries = new Set([".codex-plugin", ".mcp.json", "bin", "dist", "docs", "hooks", "opencode",
  "scripts", "skills", "templates", "package.json", "README.md", "PROTOCOL.md"]);
export const qualificationChecks = ["typecheck", "build", "test:package", "test:windows", "smoke", "smoke:merge"];
const versionPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const commitPattern = /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/;
const digestPattern = /^sha256:[a-f0-9]{64}$/;
export const sha256 = bytes => "sha256:" + createHash("sha256").update(bytes).digest("hex");
export const readJson = async file => JSON.parse((await readFile(file, "utf8")).replace(/^\uFEFF/, ""));
const pathKey = value => process.platform === "win32" ? path.resolve(value).replace(/^\\\\\?\\/, "").toLowerCase() : path.resolve(value);
export const samePath = (a, b) => typeof a === "string" && typeof b === "string" && pathKey(a) === pathKey(b);

async function packageFiles(root, relative = "", filter, signal) {
  signal?.throwIfAborted();
  const entries = await readdir(path.join(root, relative), { withFileTypes: true });
  const files = [];
  for (const entry of entries.sort((a, b) => a.name < b.name ? -1 : Number(a.name > b.name))) {
    if (!relative && filter && !filter.has(entry.name)) continue;
    const name = relative ? relative + "/" + entry.name : entry.name;
    if (entry.isDirectory()) files.push(...await packageFiles(root, name, undefined, signal));
    else if (entry.isFile()) files.push([name, sha256(await readFile(path.join(root, name), { signal }))]);
    else throw new Error("Captain package contains a linked or unsupported entry: " + name);
  }
  return files;
}

export async function packageIdentity(directory, developmentCheckout = false, signal) {
  signal?.throwIfAborted();
  const root = await realpath(directory);
  const files = await packageFiles(root, "", developmentCheckout ? distributionEntries : undefined, signal);
  signal?.throwIfAborted();
  const hashes = new Map(files);
  for (const name of ["package.json", ".codex-plugin/plugin.json", "dist/server.js", "hooks/hooks.json"]) {
    if (!hashes.has(name)) throw new Error("Incomplete Captain package. Missing " + name);
  }
  const manifest = await readJson(path.join(root, ".codex-plugin/plugin.json"));
  const pkg = await readJson(path.join(root, "package.json"));
  if (manifest.name !== "captain-sdlc" || pkg.name !== "@captain-sdlc/codex-plugin" ||
      !versionPattern.test(pkg.version) || manifest.version !== pkg.version) {
    throw new Error("Captain package version surfaces do not agree");
  }
  return { root, version: pkg.version, packageSha256: sha256(JSON.stringify(files)),
    serverSha256: hashes.get("dist/server.js"), hooksSha256: hashes.get("hooks/hooks.json") };
}

function matches(a, b) {
  return a.version === b.version && a.packageSha256 === b.packageSha256 &&
    a.serverSha256 === b.serverSha256 && a.hooksSha256 === b.hooksSha256;
}

function assertQualification(qualified) {
  if (qualified?.schemaVersion !== 1 || qualified.pluginId !== pluginId || !versionPattern.test(qualified.version) ||
      !commitPattern.test(qualified.sourceHead) || !digestPattern.test(qualified.qualificationEvidence) ||
      !["packageSha256", "serverSha256", "hooksSha256"].every(key => digestPattern.test(qualified[key]))) {
    throw new Error("Expected a Captain installed-package qualification receipt");
  }
}

export function assertReleaseBudget(evidence) {
  const [major,minor,patch] = String(evidence.version).split(".").map(Number);
  // Keep rollback evidence issued before the first budgeted release readable.
  if (major === 0 && (minor < 25 || minor === 25 && patch < 5)) return;
  const {counts, elapsedMs, workers, completedFiles} = evidence;
  const positive = n=>Number.isSafeInteger(n) && n>0;
  if (evidence.limitMs !== limitMs || !positive(elapsedMs) || elapsedMs >= limitMs ||
      !positive(workers) || workers>16 || !positive(completedFiles) || !digestPattern.test(evidence.reportSha256) ||
      ![evidence.outstanding,evidence.active,evidence.pending].every(xs=>Array.isArray(xs) && !xs.length) ||
      !positive(counts?.passed) || counts.cancelled !== 0 || counts.failed !== 0 ||
      counts.total !== counts.passed + counts.skipped + counts.todo)
    throw new Error("Windows qualification budget or coverage evidence is missing, incomplete or over the limit");
}

export async function qualificationForDistribution(source, installed, evidenceBytes) {
  const evidence = JSON.parse(evidenceBytes.toString("utf8").replace(/^\uFEFF/, ""));
  if (evidence?.kind !== "captain-windows-qualification" || evidence.schemaVersion !== 1 ||
      !qualificationChecks.every(check => evidence.checks?.[check] === 0)) {
    throw new Error("Expected a passed Captain Windows qualification report");
  }
  assertReleaseBudget(evidence);
  const receipt = await qualifyPackage({ source, installed, sourceHead: evidence.sourceHead,
    qualificationEvidence: sha256(evidenceBytes) });
  if (evidence.packageSha256 !== receipt.packageSha256 || evidence.version !== receipt.version) {
    throw new Error("Staged package differs from the distribution covered by full qualification");
  }
  return receipt;
}

export async function prepareRollback({ profile, source, installed, sourceHead, evidenceBytes }) {
  if (!evidenceBytes.length) throw new Error("Retain the previous release qualification evidence before recording a rollback");
  const candidate = await qualifyPackage({ source, installed, sourceHead, qualificationEvidence: sha256(evidenceBytes) });
  const observed = await inspectActivation({ profile, installed, qualified: candidate });
  if (observed.state !== "reconnect-required") throw new Error("The rollback package must be the currently selected installation");
  return { ...candidate, rollbackOnly: { profile: observed.profile, priorPackagePath: observed.installed.root,
    capturedAt: observed.observedAt } };
}

export async function qualifyPackage({ source, installed, sourceHead, qualificationEvidence }) {
  const expected = await packageIdentity(source);
  const isolated = await packageIdentity(installed);
  if (samePath(expected.root, isolated.root) || !matches(expected, isolated)) {
    throw new Error("Isolated installed contents differ from the staged release package");
  }
  const { root, ...fingerprints } = expected;
  const receipt = { schemaVersion: 1, pluginId, sourceHead, qualificationEvidence,
    qualifiedAt: new Date().toISOString(), ...fingerprints };
  assertQualification(receipt);
  return receipt;
}

export async function inspectActivation({ profile, installed, qualified }) {
  assertQualification(qualified);
  if (!path.isAbsolute(profile)) throw new Error("Specify the designated Codex profile with an absolute path");
  const profileRoot = await realpath(profile);
  const isolatedProfile = qualified.isolatedVerification?.profile;
  const independentlyQualified = isolatedProfile && !samePath(isolatedProfile, profileRoot);
  const base = { schemaVersion: 1, profile: profileRoot, pluginId, qualified, observedAt: new Date().toISOString(),
    accepted: false, stages: { sourceIntegrated: null, protectedPromotion: null,
      isolatedQualification: !qualified.rollbackOnly && independentlyQualified ? qualified.qualificationEvidence : null,
      designatedProfileInstallation: null,
      connectedRuntime: null, operationalAcceptance: null } };
  if (!installed) return { ...base, state: "install-required" };
  const version = path.basename(installed);
  const expectedDirectory = version => path.join(profileRoot, "plugins/cache/personal/captain-sdlc", version);
  if (!versionPattern.test(version) || !samePath(installed, expectedDirectory(version))) {
    return { ...base, state: "unexpected-install-path", installed: { root: installed } };
  }
  let selected;
  let identity;
  try {
    selected = await realpath(installed);
    if (!samePath(selected, installed)) return { ...base, state: "unexpected-install-path", installed: { root: selected } };
    identity = await packageIdentity(selected);
  } catch (error) {
    return { ...base, state: "installed-content-mismatch", installed: { root: installed, version }, detail: error.message };
  }
  if (!samePath(selected, expectedDirectory(identity.version))) {
    return { ...base, state: "installed-content-mismatch", installed: identity };
  }
  if (identity.version !== qualified.version) return { ...base, state: "install-required", installed: identity };
  if (!matches(identity, qualified)) return { ...base, installed: identity, state: "installed-content-mismatch" };
  return { ...base, installed: identity, state: "reconnect-required",
    stages: { ...base.stages, designatedProfileInstallation: base.observedAt } };
}

function compareVersions(a, b) {
  const left = a.split(".").map(BigInt);
  const right = b.split(".").map(BigInt);
  const different = left.findIndex((part, index) => part !== right[index]);
  return different < 0 ? 0 : left[different] < right[different] ? -1 : 1;
}

export async function installQualified({ profile, source, qualified, getInstalled, install, rollback = false }) {
  assertQualification(qualified);
  if (qualified.rollbackOnly && (!rollback || !samePath(qualified.rollbackOnly.profile, await realpath(profile)))) {
    throw new Error("Legacy rollback is limited to the originally selected profile");
  }
  if (!matches(await packageIdentity(source), qualified)) throw new Error("Marketplace package differs from qualified evidence");
  const inspect = async () => inspectActivation({ profile, qualified, installed: await getInstalled() });
  const before = await inspect();
  if (["reconnect-required", "unexpected-install-path"].includes(before.state)) return before;
  if (before.state === "installed-content-mismatch" && before.installed?.version === qualified.version) {
    return { ...before, detail: "Selected cache is incomplete or changed. Use an authorized rollback or repair before retrying." };
  }
  const order = before.installed?.version ? compareVersions(before.installed.version, qualified.version) : undefined;
  if (rollback && (order === undefined || order <= 0)) {
    return { ...before, state: "rollback-unavailable", detail: "Select a previously qualified version older than the installed release." };
  }
  if (order > 0 && !rollback) return { ...before, state: "rollback-required" };
  await install();
  const after = await inspect();
  if (after.state !== "reconnect-required") throw new Error("Installation did not select the qualified contents: " + after.state);
  return { ...after, action: rollback ? "rolled-back" : "installed", previousVersion: before.installed?.version ?? null,
    marketplacePackage: path.resolve(source) };
}

const expectedHooks = ["userPromptSubmit", "preToolUse", "stop"];

export function connectedActivation({ receipt, connected, sourceIntegration, productionPromotion, productionPull, promotionPendingReason }) {
  const { installed, qualified, profile } = receipt;
  const authorityRoot = path.join(profile, "plugins/data/captain-sdlc-personal");
  const stages = {
    sourceIntegrated: commitPattern.test(sourceIntegration) ? sourceIntegration : null,
    protectedPromotion: commitPattern.test(productionPromotion) && Number.isSafeInteger(productionPull)
      ? { head: productionPromotion, pull: productionPull } : null,
    isolatedQualification: receipt.stages.isolatedQualification,
    designatedProfileInstallation: receipt.stages.designatedProfileInstallation,
    connectedRuntime: null,
    operationalAcceptance: null,
  };
  if (receipt.state !== "reconnect-required") return { ...receipt, stages };
  if (qualified.rollbackOnly) return { ...receipt, stages, state: "rollback-connection-unverified",
    detail: "This receipt can restore the previously selected package. Verify the restored legacy connection separately." };
  const observedRuntime = observed => observed ? { version: observed.version, root: observed.root, pid: observed.pid } : null;
  const pending = (state, detail) => ({ ...receipt, state, detail, stages,
    ...(connected ? { observedRuntime: { mcp: observedRuntime(connected.mcp), cli: observedRuntime(connected.cli) } } : {}) });
  if (!connected?.fresh || !connected.threadId ||
      !Number.isFinite(Date.parse(connected.observedAt)) || Date.parse(connected.observedAt) < Date.parse(receipt.observedAt)) {
    return pending("reconnect-required", "Start a fresh Codex connection after verifying the installation");
  }
  const sameRuntime = observed => observed && matches(observed, installed) &&
    samePath(observed.root, installed.root) && samePath(observed.authorityRoot, authorityRoot);
  if (!connected.mcp?.connected || connected.mcp.pluginId !== pluginId || !sameRuntime(connected.mcp) ||
      !Number.isFinite(Date.parse(connected.mcp.loadedAt)) || Date.parse(connected.mcp.loadedAt) < Date.parse(receipt.observedAt)) {
    return pending("reconnect-required", "Connected MCP identity, registration or authority differs from the qualified installation");
  }
  if (!sameRuntime(connected.cli)) return pending("mixed-runtime", "The CLI resolves a different Captain package or authority");
  stages.connectedRuntime = connected.observedAt;
  const hookStatus = {};
  const hookRuns = [];
  for (const event of expectedHooks) {
    const availability = connected.hookStatus ? connected.hookStatus[event] : "enabled";
    if (availability !== "enabled") {
      hookStatus[event] = availability ?? "missing";
      continue;
    }
    const run = connected.turnId && connected.hooks?.find(hook => hook.event === event &&
      hook.turnId === connected.turnId && hook.completed && hook.runId && hook.pluginId === pluginId &&
      samePath(hook.sourcePath, path.join(installed.root, "hooks/hooks.json")));
    hookStatus[event] = run ? "verified" : "unverified";
    if (run) hookRuns.push({ event, runId: run.runId });
  }
  const connection = { threadId: connected.threadId, turnId: connected.turnId, codexVersion: connected.codexVersion,
    mcpPid: connected.mcp.pid, mcpLoadedAt: connected.mcp.loadedAt, hookRuns };
  if (hookRuns.length !== expectedHooks.length) {
    const incomplete = expectedHooks.filter(event => hookStatus[event] !== "verified");
    const reasons = incomplete.map(event => event + " (" + hookStatus[event] + ")").join(", ");
    const detail = "Review Captain hook-control status and Codex /hooks, then verify again. Outstanding events: " + reasons;
    const state = hookRuns.length ? "connected-partial" : "hook-verification-required";
    return { ...pending(state, detail), connection, hookStatus, accepted: false };
  }
  const accepted = Boolean(stages.sourceIntegrated && stages.protectedPromotion && stages.isolatedQualification);
  if (accepted) stages.operationalAcceptance = connected.observedAt;
  return { ...receipt, state: accepted ? "operationally-accepted" : "connected-verified", accepted, stages,
    ...(promotionPendingReason ? { promotionPendingReason } : {}),
    connection, hookStatus };
}
