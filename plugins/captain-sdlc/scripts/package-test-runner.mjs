import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

function testConcurrency(workerOverride) {
  const workers = workerOverride === undefined ? 4 : Number(workerOverride);
  if ((workerOverride !== undefined && !/^\d+$/.test(workerOverride)) || !Number.isSafeInteger(workers) || workers < 1) {
    throw new Error("CAPTAIN_TEST_WORKERS must be a positive integer.");
  }
  return workers;
}

export function useDurationPriority({ platform, order, args, nodeArgs }) {
  return platform === "win32" && order === "duration" && args.length === 0 && nodeArgs.length === 0;
}

export function packageTestArguments(workerOverride) {
  return [
    "--import", "tsx", "--test", `--test-concurrency=${testConcurrency(workerOverride)}`,
    "--test-reporter=tap", "--test-reporter=tap",
    "--test-reporter-destination=stdout",
    "--test-reporter-destination=Temp/automation-scratch/package-test.tap",
    "tests/*.test.ts",
  ];
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const args = process.argv.slice(2);
  const workers = process.env.CAPTAIN_TEST_WORKERS;
  if (useDurationPriority({ platform: process.platform, order: process.env.CAPTAIN_TEST_ORDER, args, nodeArgs: process.execArgv })) {
    const { runWindowsPackageTests } = await import("./windows-package-test-order.mjs");
    process.exitCode = await runWindowsPackageTests(testConcurrency(workers));
  } else {
    const result = spawnSync(process.execPath, [...packageTestArguments(workers), ...args], { stdio: "inherit", windowsHide: true });
    if (result.error) throw result.error;
    process.exitCode = result.status ?? 1;
  }
}
