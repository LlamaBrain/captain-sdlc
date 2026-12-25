import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { balanceFiles, readReport, sealGitTrace, summarize } from "./profile-report.mjs";
import { selectTests } from "./profile-selection.mjs";
import { launchMeasurement } from "./profile-process.mjs";

const localFile = name => fileURLToPath(new URL(name, import.meta.url));

test("measures child process wall time and preserves subprocess API behavior", async t => {
  const out = await mkdtemp(path.join(tmpdir(), "captain-profile-test-"));
  t.after(() => rm(out, { recursive: true, force: true }));
  const child = spawnSync(process.execPath, ["--require", localFile("profile-preload.cjs"), "--input-type=module", "-e", `
    import { execFile, execFileSync, spawnSync } from "node:child_process";
    import { promisify } from "node:util";
    import assert from "node:assert/strict";
    const args = ["-e", "console.log('synthetic-secret')"];
    for (const result of [
      (await promisify(execFile)(process.execPath, args)).stdout,
      execFileSync(process.execPath, args),
      spawnSync(process.execPath, args).stdout
    ]) assert.equal(String(result).trim(), "synthetic-secret");
    assert.throws(() => execFileSync("this-executable-does-not-exist"), { code: "ENOENT" });
    await assert.rejects(promisify(execFile)("this-executable-does-not-exist"), { code: "ENOENT" });
  `], { env: { ...process.env, CAPTAIN_PROFILE_OUTPUT: out }, encoding: "utf8", windowsHide: true });
  assert.equal(child.status, 0, child.stderr);
  const files = await readdir(out);
  assert.equal(files.length, 1);
  const raw = await readFile(path.join(out, files[0]), "utf8");
  assert.equal(raw.includes("synthetic-secret"), false);
  assert.equal(raw.includes("this-executable-does-not-exist"), false);
  const record = JSON.parse(raw);
  assert.equal(record.operations["process.node"].count, 3);
  assert.ok(record.operations["process.node"].ms > 0);
  assert.equal(record.operations["process.other"].count, 2);
});

test("uses execution events for independent file timings and keeps native skips", async t => {
  const out = await mkdtemp(path.join(tmpdir(), "captain-profile-test-"));
  t.after(() => rm(out, { recursive: true, force: true }));
  await writeFile(path.join(out, "a.test.mjs"),
    'import test from "node:test"; test("A", async () => { await new Promise(resolve => setTimeout(resolve, 100)); });');
  await writeFile(path.join(out, "b.test.mjs"),
    'import test from "node:test"; test("B", { skip: true }, () => {}); test("C", () => {});');
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const child = spawnSync(process.execPath,
    ["--test", "--test-concurrency=2", "--test-reporter", new URL("test-timing-reporter.mjs", import.meta.url).href,
      "a.test.mjs", "b.test.mjs"],
    { cwd: out, env, encoding: "utf8", windowsHide: true });
  assert.equal(child.status, 0, child.stderr);
  const events = child.stdout.trim().split(/\r?\n/).map(JSON.parse);
  const report = summarize({ events });
  assert.equal(report.files.length, 2);
  assert.deepEqual(report.cases.map(({ name, outcome }) => [name, outcome]).sort(), [
    ["A", "passed"], ["B", "skipped"], ["C", "passed"]
  ]);
  assert.ok(report.files.find(file => file.name === "a.test.mjs").ms >= 100);
  assert.equal(report.workerActivity.peak, 2);
});

test("schedule estimates contain each measured file once and report the serial-file floor", () => {
  const files = [{ name: "large", ms: 10 }, { name: "medium", ms: 6 },
    { name: "small-a", ms: 4 }, { name: "small-b", ms: 2 }];
  const result = balanceFiles(files, 2);
  assert.equal(result.serialFileFloorMs, 10);
  assert.equal(result.estimatedWallMs, 12);
  assert.deepEqual(result.buckets.map(bucket => bucket.files), [["large", "small-b"], ["medium", "small-a"]]);
  assert.throws(() => balanceFiles(files, 0), RangeError);
});

test("benchmark selection escapes case names and binds each case to exactly one file", () => {
  const selection = selectTests(["ordinary [.*]", "second"], [
    { file: "tests/a.test.ts", source: 'test("ordinary [.*]", () => {});' },
    { file: "tests/b.test.ts", source: "test('second', () => {});" },
    { file: "tests/ignored.test.ts", source: 'const unrelated = "second";' },
  ]);
  assert.deepEqual(selection.files, ["tests/a.test.ts", "tests/b.test.ts"]);
  assert.match("ordinary [.*]", new RegExp(selection.pattern));
  assert.doesNotMatch("ordinary ." , new RegExp(selection.pattern));
  assert.throws(() => selectTests(["second"], []), /exactly one/i);
});

test("measurement timeout terminates its own child and retains a distinct timeout outcome", async () => {
  const child = launchMeasurement(process.execPath, ["-e", "setInterval(() => {}, 1000)"], 150,
    { stdio: "ignore" });
  const outcome = await child.finished;
  assert.equal(outcome.stopReason, "timeout");
  assert.throws(() => process.kill(child.pid, 0), { code: "ESRCH" });
});

test("Git profiling discards raw arguments while retaining descendant times", async t => {
  const out = await mkdtemp(path.join(tmpdir(), "captain-profile-test-"));
  t.after(() => rm(out, { recursive: true, force: true }));
  const trace = path.join(out, "git-trace2");
  await mkdir(trace);
  const rows = [
    { event: "child_start", child_id: 0, sid: "1", argv: ["git-lfs", "protected-argument"] },
    { event: "child_exit", child_id: 0, sid: "1", t_rel: 0.1 },
  ];
  await writeFile(path.join(trace, "20261225T161626.000340Z-Hb54ad603-P000055b4"),
    rows.map(row => JSON.stringify(row)).join("\n") + "\n");
  await sealGitTrace(out);
  assert.deepEqual(await readdir(out), ["git-summary.json"]);
  assert.equal((await readFile(path.join(out, "git-summary.json"), "utf8")).includes("protected-argument"), false);
  assert.deepEqual((await readReport(out)).gitLfs, [{ name: "git.trace2.git-lfs", count: 1, ms: 100 }]);
});

test("shared reports omit absolute input paths and redact path-bearing case labels", () => {
  const report = summarize({
    metadata: { platform: "win32", selection: ["C:\\private\\absolute.test.ts"], arbitraryPath: "E:\\private" },
    events: [{
      type: "test:complete", at: 5, file: "C:\\private\\absolute.test.ts",
      name: "opens C:\\private\\project\\source.ts", line: 12, column: 1, nesting: 0, ms: 1, passed: true,
    }],
  });
  assert.equal(JSON.stringify(report).includes("private"), false);
  assert.equal(report.cases.length, 1);
  assert.equal(report.cases[0].outcome, "passed");
});
