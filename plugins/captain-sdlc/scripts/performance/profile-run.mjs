import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { launchMeasurement } from "./profile-process.mjs";
import { readReport, sealGitTrace } from "./profile-report.mjs";

const scripts = name => new URL(name, import.meta.url);
const [destination, ...selection] = process.argv.slice(2);
if (!destination || selection.length === 0) {
  throw new Error("Usage from plugin directory: node profile-run.mjs <new-output-directory> [node-test-options] <tests>");
}

const cwd = process.cwd();
const output = path.resolve(destination);
const traceEnabled = process.env.CAPTAIN_PROFILE_TRACE === "1";
const processEnabled = process.env.CAPTAIN_PROFILE_PROCESS !== "0";
const detailEnabled = processEnabled && process.env.CAPTAIN_PROFILE_DETAIL === "1";
const timeoutMs = Number(process.env.CAPTAIN_PROFILE_TIMEOUT_MS ?? 7_200_000);
if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647) {
  throw new Error("CAPTAIN_PROFILE_TIMEOUT_MS must be a positive supported timer duration");
}
await mkdir(output);
const trace = path.join(output, "git-trace2");
if (traceEnabled) await mkdir(trace);

function version(executable, ...args) {
  return execFileSync(executable, args, { cwd, encoding: "utf8", windowsHide: true }).trim();
}

async function fingerprintInputs() {
  const relevant = /^(?:src|tests|scripts|native)[/\\]|^package(?:-lock)?\.json$|^tsconfig/;
  const files = [...new Set(version("git", "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--")
    .split("\0").filter(name => relevant.test(name)))].sort();
  const digest = createHash("sha256");
  for (const name of files) {
    const bytes = await readFile(name).catch(error => {
      if (error.code === "ENOENT") return undefined;
      throw error;
    });
    digest.update(JSON.stringify([name, bytes?.length ?? null]));
    if (bytes) digest.update(bytes);
  }
  return { sha256: digest.digest("hex"), files: files.length };
}

const metadata = {
  revision: version("git", "rev-parse", "HEAD"),
  inputs: await fingerprintInputs(),
  trackedDifferences: version("git", "-c", "core.safecrlf=false", "diff", "--name-only", "HEAD", "--")
    .split(/\r?\n/).filter(Boolean).length,
  git: version("git", "--version"),
  gitLfs: version("git", "lfs", "version"),
  node: process.version, os: os.release(), platform: os.platform(), arch: os.arch(),
  processor: os.cpus()[0]?.model.trim(), logicalCpus: os.cpus().length,
  workersAvailable: os.availableParallelism(), ramBytes: os.totalmem(),
  scratchVolume: path.parse(os.tmpdir()).root, checkoutVolume: path.parse(cwd).root,
  selection, processEnabled, detailEnabled, traceEnabled, timeoutMs,
};
await writeFile(path.join(output, "run.json"), JSON.stringify(metadata, null, 2) + "\n");

const resourcesFile = path.join(output, "resources.ndjson");
let sampler;
let samplerDone;
if (process.platform === "win32" && process.env.CAPTAIN_PROFILE_RESOURCES !== "0") {
  const executable = path.join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const script = await readFile(scripts("sample-windows-resources.ps1"), "utf8");
  sampler = spawn(executable, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script],
    { cwd, env: { ...process.env, CAPTAIN_PROFILE_RESOURCES_FILE: resourcesFile },
      windowsHide: true, stdio: ["ignore", "ignore", "inherit"] });
  sampler.on("error", error => console.error("Could not sample Windows resources", error.code));
  samplerDone = new Promise(resolve => sampler.once("close", resolve));
}
const inheritedOptions = process.env.NODE_OPTIONS?.trim() || "";
const preload = fileURLToPath(scripts("profile-preload.cjs")).split(path.sep).join("/");
const nodeOptions = inheritedOptions + ' --require "' + preload + '"';
const env = { ...process.env };
if (processEnabled) Object.assign(env, { NODE_OPTIONS: nodeOptions.trim(),
  CAPTAIN_PROFILE_OUTPUT: output, CAPTAIN_PROFILE_ROOT: cwd });
if (traceEnabled) env.GIT_TRACE2_EVENT = trace;
const reporters = [
  "--test-reporter=tap", "--test-reporter-destination=" + path.join(output, "tests.tap"),
  "--test-reporter=" + scripts("test-timing-reporter.mjs").href,
  "--test-reporter-destination=" + path.join(output, "tests.ndjson"),
];
const args = ["--import", "tsx", "--test", ...reporters, ...selection];
const startedAt = new Date().toISOString();
const started = performance.now();
let exitCode;
let outcome;
let measurement;
const interrupt = () => measurement?.stop("SIGINT");
const terminate = () => measurement?.stop("SIGTERM");
process.on("SIGINT", interrupt);
process.on("SIGTERM", terminate);
try {
  measurement = launchMeasurement(process.execPath, args, timeoutMs, { cwd, env, stdio: "inherit" });
  outcome = await measurement.finished;
  exitCode = outcome.stopReason === "timeout" ? 124 :
    outcome.stopReason ? 128 + os.constants.signals[outcome.stopReason] :
    outcome.status ?? (outcome.signal ? 128 + (os.constants.signals[outcome.signal] ?? 0) : 1);
} finally {
  process.removeListener("SIGINT", interrupt);
  process.removeListener("SIGTERM", terminate);
  if (sampler?.pid && sampler.exitCode === null && sampler.signalCode === null) sampler.kill();
  await samplerDone;
}
const elapsedMs = performance.now() - started;
await writeFile(path.join(output, "run.json"),
  JSON.stringify({ ...metadata, startedAt, endedAt: new Date().toISOString(), elapsedMs, exitCode,
    stopReason: outcome?.stopReason, launchError: outcome?.launchError?.code }, null, 2) + "\n");
if (traceEnabled) await sealGitTrace(output);
const report = await readReport(output);
await writeFile(path.join(output, "report.json"), JSON.stringify(report, null, 2) + "\n");
console.log(JSON.stringify({
  elapsedMs, exitCode, totals: report.totals, gitLfs: report.gitLfs,
  topOperations: report.operations.slice(0, 10), samples: report.resources.length, output,
}, null, 2));
process.exitCode = exitCode;
