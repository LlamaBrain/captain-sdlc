import { execFile, spawn } from "node:child_process";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { packageIdentity } from "./release-package.mjs";

import { once } from "node:events";
import { availableParallelism } from "node:os";
import { performance } from "node:perf_hooks";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

const smokeChecks = ["test:windows", "smoke", "smoke:merge"];
const exec = promisify(execFile);

export function windowsQualificationEnvironment(environment, capacity) {
  return {
    ...environment,
    CAPTAIN_TEST_WORKERS: environment.CAPTAIN_TEST_WORKERS ?? String(Math.min(capacity, 16)),
    CAPTAIN_TEST_ORDER: environment.CAPTAIN_TEST_ORDER ?? "duration",
  };
}

export async function qualifyWindows(run) {
  for (const prerequisite of ["typecheck", "build"]) {
    const status = await run(prerequisite);
    if (status !== 0) return status;
  }
  // These commands use separate synthetic fixtures and publish separate evidence.
  const statuses = await Promise.all(["test:package", ...smokeChecks].map(run));
  return statuses.find(status => status !== 0) ?? 0;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const npm = process.env.npm_execpath;
  if (!npm) throw new Error("Run Windows qualification through npm run qualify:windows.");
  const env = process.platform === "win32"
    ? windowsQualificationEnvironment(process.env, availableParallelism()) : process.env;
  const retainedOutput = new Map();
  const receiptPath = process.env.CAPTAIN_QUALIFICATION_RECEIPT;
  async function git(...args) {
    return (await exec("git", args, { windowsHide: true })).stdout.trim();
  }
  async function cleanHead() {
    const status = await git("status", "--porcelain", "--", ".");
    if (status) throw new Error("A release qualification receipt requires a clean committed plugin directory");
    return git("rev-parse", "HEAD");
  }
  if (receiptPath && (!path.isAbsolute(receiptPath) || process.platform !== "win32")) {
    throw new Error("Use an absolute CAPTAIN_QUALIFICATION_RECEIPT path on Windows");
  }
  const sourceHead = receiptPath ? await cleanHead() : undefined;
  const checks = {};
  async function qualificationCheck(scope) {

    const started = performance.now();
    const args = [npm, "run", scope];
    let status = 1;
    if (smokeChecks.includes(scope)) {
      // Keep the TAP stream independent while the other checks run.
      let stdout, stderr;
      try {
        ({ stdout, stderr } = await exec(process.execPath, args, { env, windowsHide: true, maxBuffer: 16 * 1024 ** 2 }));
        status = 0;
      } catch (error) {
        ({ stdout, stderr } = error);
        stderr = stderr || String(error);
        if (typeof error.code === "number") status = error.code;
      }
      retainedOutput.set(scope, { stdout, stderr, duration: performance.now() - started, status });
      return status;
    }
    try {
      const child = spawn(process.execPath, args, { env, stdio: "inherit", windowsHide: true });
      const [exitCode] = await once(child, "close");
      status = exitCode ?? 1;
    } catch (error) {
      console.error(`${scope} qualification did not start`, error);
    }
    console.log(JSON.stringify({ qualification_stage: scope, duration_ms: performance.now() - started, exit_code: status }));
    return status;
  }
  process.exitCode = await qualifyWindows(async scope => {
    checks[scope] = await qualificationCheck(scope);
    return checks[scope];
  });
  if (receiptPath && process.exitCode === 0) {
    if (await cleanHead() !== sourceHead) throw new Error("Qualification source changed during the run");
    const { packageSha256, version } = await packageIdentity(process.cwd(), true);
    await writeFile(receiptPath, JSON.stringify({
      schemaVersion: 1, kind: "captain-windows-qualification", sourceHead,
      version, packageSha256, checks, completedAt: new Date().toISOString()
    }) + "\n", { flag: "wx" });
  }

  for (const scope of smokeChecks) {
    const output = retainedOutput.get(scope);
    if (!output) continue;
    if (output.stdout) process.stdout.write(output.stdout);
    if (output.stderr) process.stderr.write(`${output.stderr}\n`);
    console.log(JSON.stringify({ qualification_stage: scope, duration_ms: output.duration, exit_code: output.status }));
  }
}
