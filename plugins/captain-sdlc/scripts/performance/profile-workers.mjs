import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { selectTests } from "./profile-selection.mjs";

const [out, ...values] = process.argv.slice(2);
if (!out) throw new Error("Usage from plugin directory: node profile-workers.mjs <new-output-directory> [worker-count...]");
const workers = values.length ? values.map(Number) : [1, 4, 8, 12, 16];
if (workers.some(count => !Number.isSafeInteger(count) || count < 1) || new Set(workers).size !== workers.length) {
  throw new Error("Worker counts must be distinct positive integers");
}
const names = JSON.parse(await readFile(new URL("profile-workload.json", import.meta.url), "utf8"));
const files = (await readdir("tests")).filter(name => name.endsWith(".test.ts"));
const sources = await Promise.all(files.map(async name => {
  const file = "tests/" + name;
  return { file, source: await readFile(file, "utf8") };
}));
const selection = selectTests(names, sources);
if (out === "--list") {
  console.log(JSON.stringify({ names, ...selection }, null, 2));
  process.exit(0);
}
const output = path.resolve(out);
await mkdir(output);
await writeFile(path.join(output, "workload.json"), JSON.stringify({ workers, names, ...selection }, null, 2) + "\n");
const runner = fileURLToPath(new URL("profile-run.mjs", import.meta.url));
const env = { ...process.env, CAPTAIN_PROFILE_PROCESS: "0", CAPTAIN_PROFILE_TRACE: "0" };
const matrix = [];
for (const count of workers) {
  const destination = path.join(output, "workers-" + count);
  const args = [runner, destination, "--test-concurrency=" + count,
    "--test-name-pattern=" + selection.pattern, ...selection.files];
  const processRun = spawn(process.execPath, args, { env, stdio: "inherit", windowsHide: true });
  const [code] = await once(processRun, "close");
  assert.equal(code, 0, "Worker count " + count + " has an unsuccessful test exit");
  const report = JSON.parse(await readFile(path.join(destination, "report.json"), "utf8"));
  assert.deepEqual(report.cases.filter(result => result.outcome === "passed").map(result => result.name).sort(),
    [...names].sort(), "Worker count " + count + " must pass the same selected cases");
  assert.equal(report.totals.tests, names.length, "Unexpected test population at worker count " + count);
  matrix.push({
    workers: count, elapsedMs: report.metadata.elapsedMs, counts: report.totals,
    workerActivity: report.workerActivity, fileFloorMs: report.files[0]?.ms, resourceSummary: report.resourceSummary,
  });
  await writeFile(path.join(output, "matrix.json"), JSON.stringify(matrix, null, 2) + "\n");
}
