import { spawnSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { availableParallelism } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { acquireQualificationLock } from "./windows-qualification-budget.mjs";

export function windowsTestWorkers(capacity) {
  return Math.max(1, Math.min(16, capacity));
}

function testConcurrency(workerOverride, platform = process.platform, capacity = availableParallelism()) {
  const workers = workerOverride === undefined
    ? (platform === "win32" ? windowsTestWorkers(capacity) : 4)
    : Number(workerOverride);
  if ((workerOverride !== undefined && !/^\d+$/.test(workerOverride)) || !Number.isSafeInteger(workers) || workers < 1) {
    throw new Error("CAPTAIN_TEST_WORKERS must be a positive integer.");
  }
  return platform === "win32" ? Math.min(workers, windowsTestWorkers(capacity)) : workers;
}

export function useDurationPriority({ platform, order, args, nodeArgs }) {
  return platform === "win32" && (order ?? "duration") === "duration" && args.length === 0 && nodeArgs.length === 0;
}

export function packageTestArguments(workerOverride, platform, capacity) {
  return [
    "--import", "tsx", "--test", `--test-concurrency=${testConcurrency(workerOverride, platform, capacity)}`,
    "--test-reporter=tap", "--test-reporter=tap",
    "--test-reporter-destination=stdout",
    "--test-reporter-destination=Temp/automation-scratch/package-test.tap",
    "tests/*.test.ts",
  ];
}

// Git for Windows' cmd launchers start an extra process for each invocation.
// Prefer the matching native binaries only for the stock installation. Keep
// custom toolchains and shims intact, and never change the caller's PATH.
function nativeGit(dirs) {
  if (!process.env.ProgramFiles || process.env.GIT_EXEC_PATH) return;
  const root = path.join(process.env.ProgramFiles, "Git");
  const cmd = path.join(root, "cmd"), native = path.join(root, "mingw64", "bin");
  try {
    for (const [tool, flag] of [["git.exe", "--version"], ["git-lfs.exe", "version"]]) {
      const first = dirs.find(dir => existsSync(path.join(dir, tool)));
      if (!first || path.relative(cmd, first)) return;
      const versions = [cmd, native].map(dir => {
        const file = path.join(dir, tool);
        if (path.relative(realpathSync.native(file), file)) return;
        const result = spawnSync(file, [flag], { encoding: "utf8", windowsHide: true, timeout: 5000 });
        if (result.status === 0) return result.stdout.trim();
      });
      if (!versions[0] || versions[0] !== versions[1]) return;
    }
    return native;
  } catch { return; }
}

// Nested npm scripts can exceed cmd.exe's PATH limit. Keep the actual Node
// executable first and drop nonexistent entries, not installed tools.
export function prepareWorkers() {
  const dirs = (process.env.PATH ?? "").split(path.delimiter).filter(dir => dir && existsSync(dir));
  const git = nativeGit(dirs);
  process.env.PATH = [...new Set([path.dirname(process.execPath), ...(git ? [git] : []), ...dirs])].join(path.delimiter);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const args = process.argv.slice(2);
  const workers = process.env.CAPTAIN_TEST_WORKERS;
  const progress = process.env.CAPTAIN_TEST_PROGRESS;
  delete process.env.CAPTAIN_TEST_PROGRESS;
  delete process.env.CAPTAIN_QUALIFICATION_RECEIPT;
  const windows = process.platform === "win32";
  const release = windows && !process.env.CAPTAIN_QUALIFICATION_PRODUCER
    ? await acquireQualificationLock() : undefined;
  try {
    if (release) process.env.CAPTAIN_QUALIFICATION_PRODUCER = String(process.pid);
    if (windows) prepareWorkers();
    if (useDurationPriority({ platform: process.platform, order: process.env.CAPTAIN_TEST_ORDER, args, nodeArgs: process.execArgv })) {
      const { runWindowsPackageTests } = await import("./windows-package-test-order.mjs");
      process.exitCode = await runWindowsPackageTests(testConcurrency(workers), progress);
    } else {
      const options = packageTestArguments(workers);
      const pattern = options.pop();
      const result = spawnSync(process.execPath, [...options, ...args, pattern], { stdio: "inherit", windowsHide: true });
      if (result.error) throw result.error;
      process.exitCode = result.status ?? 1;
    }
  } finally {
    await release?.();
  }
}
