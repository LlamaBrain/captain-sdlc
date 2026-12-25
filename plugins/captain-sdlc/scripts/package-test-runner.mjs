import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

export function packageTestArguments(workerOverride) {
  const workers = workerOverride === undefined ? 4 : Number(workerOverride);
  if ((workerOverride !== undefined && !/^\d+$/.test(workerOverride)) || !Number.isSafeInteger(workers) || workers < 1) {
    throw new Error("CAPTAIN_TEST_WORKERS must be a positive integer.");
  }
  return [
    "--import", "tsx", "--test", `--test-concurrency=${workers}`,
    "--test-reporter=tap", "--test-reporter=tap",
    "--test-reporter-destination=stdout",
    "--test-reporter-destination=Temp/automation-scratch/package-test.tap",
    "tests/*.test.ts",
  ];
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const args = packageTestArguments(process.env.CAPTAIN_TEST_WORKERS);
  const result = spawnSync(process.execPath, [...args, ...process.argv.slice(2)], { stdio: "inherit", windowsHide: true });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}
