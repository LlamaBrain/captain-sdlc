import { execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";

const [runDirectory, tapSource = "tests.tap"] = process.argv.slice(2);
if (!runDirectory) throw new Error("Usage from plugin directory: node profile-metrics.mjs <profile-directory> [TAP-path]");
const output = path.resolve(runDirectory);
const { revision, node, exitCode, startedAt, endedAt, trackedDifferences } =
  JSON.parse(await readFile(path.join(output, "run.json"), "utf8"));
if (trackedDifferences) {
  console.error("Checkout has tracked differences. Verify the recorded input fingerprint before using this TAP as exact-revision evidence.");
}
const attemptId = "profile-" + randomUUID();
const context = {
  reference: { schemaVersion: 1, repository: "LlamaBrain/captain-sdlc", taskId: "CAP-005.1",
    runId: "performance-qualification", attemptId, revision, lane: "native-" + process.platform },
  evidenceId: attemptId + "-tap", producerVersion: node.replace(/^v/, ""), suite: "captain-plugin",
  exitCode, startedAt, endedAt,
};
const contextFile = path.join(output, "metrics-context.json");
await writeFile(contextFile, JSON.stringify(context, null, 2) + "\n", { flag: "wx" });
const file = path.resolve(output, tapSource);
const evidence = execFileSync(process.execPath,
  ["dist/metrics/cli.js", "import", "--format", "tap", "--context", contextFile, file],
  { windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
await writeFile(path.join(output, "tests.metrics.json"), evidence, { flag: "wx" });
