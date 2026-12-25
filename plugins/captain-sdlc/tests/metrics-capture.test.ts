import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { captureMetrics } from "../src/metrics/capture.js";

async function checkout(t: TestContext) {
  const directory = await mkdtemp(path.join(tmpdir(), "captain-capture-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const cwd = await mkdtemp(path.join(directory, "repo-"));
  const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", windowsHide: true }).trim();
  git("init", "--quiet");
  git("config", "core.autocrlf", "false");
  await writeFile(path.join(cwd, "hello.txt"), "hello\n");
  await writeFile(path.join(cwd, ".gitignore"), "/ignored-capture/\n");
  git("add", "hello.txt", ".gitignore");
  git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false",
    "-c", `core.hooksPath=${path.join(directory, "no-hooks")}`, "commit", "--quiet", "-m", "fixture");
  const outputDirectory = path.join(directory, "capture");
  const options = {
    reference: {
      schemaVersion: 1 as const, repository: "example/fixture", taskId: "task", runId: "run", attemptId: "attempt",
      revision: git("rev-parse", "HEAD"),
    },
    id: "sample", evidenceId: "fixture-command", cwd, outputDirectory,
    activity: "verification" as const, reason: "test", executable: process.execPath,
    args: ["-e", "process.exit(7)", "private-command-argument"],
  };
  return { directory, cwd, outputDirectory, options };
}

test("captures one immutable open and terminal record and preserves the command exit code", async (t) => {
  const { options, outputDirectory } = await checkout(t);
  const args = ["-e", "setTimeout(() => process.exit(7), 30)", "private-command-argument"];
  assert.equal(await captureMetrics({ ...options, args, retry: true, dependsOn: ["prior-check"] }), 7);
  const files = await readdir(outputDirectory);
  assert.equal(files.length, 2);
  const startedPath = path.join(outputDirectory, files.find((name) => name.endsWith(".started.json"))!);
  const completedPath = path.join(outputDirectory, files.find((name) => name.endsWith(".completed.json"))!);
  const startText = await readFile(startedPath, "utf8");
  const endText = await readFile(completedPath, "utf8");
  const started = JSON.parse(startText);
  const completed = JSON.parse(endText);
  assert.equal(started.outcome, "open");
  assert.equal(started.end, undefined);
  assert.equal(completed.outcome, "failed");
  assert.equal(completed.id, started.id);
  assert.ok(Date.parse(completed.timestamp) >= Date.parse(started.timestamp));
  assert.equal(completed.reference.revision, options.reference.revision);
  assert.equal(completed.retry, true);
  assert.deepEqual(completed.dependsOn, ["prior-check"]);
  assert.ok(completed.elapsedMs >= 30);
  assert.ok(Date.parse(completed.end) >= Date.parse(started.timestamp));
  assert.doesNotMatch(startText + endText, /private-command-argument|setTimeout/);

  assert.equal(await captureMetrics({ ...options, args: ["-e", "process.exit(0)"] }), 0);
  assert.deepEqual(await readdir(outputDirectory), files);
  assert.equal(await readFile(startedPath, "utf8"), startText);
  assert.equal(await readFile(completedPath, "utf8"), endText);
});

test("missing revisions or dirty source suppress capture while keeping the command outcome", async (t) => {
  const { cwd, options, outputDirectory } = await checkout(t);
  assert.equal(await captureMetrics({ ...options, reference: { ...options.reference, revision: "a".repeat(40) } }), 7);
  await writeFile(path.join(cwd, "untracked.ts"), "new source\n");
  assert.equal(await captureMetrics(options), 7);
  await assert.rejects(readdir(outputDirectory), { code: "ENOENT" });
});

test("an unusable metrics destination preserves the child status", async (t) => {
  const { directory, options } = await checkout(t);
  const outputDirectory = path.join(directory, "ordinary-file");
  await writeFile(outputDirectory, "fixture");
  assert.equal(await captureMetrics({ ...options, outputDirectory }), 7);
  assert.equal(await readFile(outputDirectory, "utf8"), "fixture");
});

test("writes inside a checkout require ignored output files", async (t) => {
  const { cwd, options } = await checkout(t);
  assert.equal(await captureMetrics({ ...options, outputDirectory: "unignored-capture" }), 7);
  await assert.rejects(readdir(path.join(cwd, "unignored-capture")), { code: "ENOENT" });
  assert.equal(await captureMetrics({ ...options, outputDirectory: "ignored-capture" }), 7);
  assert.equal((await readdir(path.join(cwd, "ignored-capture"))).length, 2);
});

test("changes to source during the command leave the observation open", async (t) => {
  const { options, outputDirectory } = await checkout(t);
  const args = ["-e", "require('node:fs').writeFileSync('hello.txt', 'changed'); process.exit(9)"];
  assert.equal(await captureMetrics({ ...options, args }), 9);
  const filenames = await readdir(outputDirectory);
  assert.equal(filenames.length, 1);
  assert.match(filenames[0], /\.started\.json$/);
});

test("a missing executable keeps a failed terminal record and the conventional launch status", async (t) => {
  const { directory, options, outputDirectory } = await checkout(t);
  const executable = path.join(directory, "absent-executable");
  assert.equal(await captureMetrics({ ...options, executable }), 127);
  const filenames = await readdir(outputDirectory);
  const terminal = filenames.find((filename) => filename.endsWith(".completed.json"));
  assert.ok(terminal);
  const result = JSON.parse(await readFile(path.join(outputDirectory, terminal), "utf8"));
  assert.equal(result.outcome, "failed");
  assert.doesNotMatch(JSON.stringify(result), /absent-executable/);
});

