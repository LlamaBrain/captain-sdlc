import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readdir, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { availableParallelism } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { useDurationPriority } from "../scripts/package-test-runner.mjs";

const scratch = path.resolve(import.meta.dirname, "../Temp/automation-scratch");
const runner = fileURLToPath(new URL("../scripts/package-test-runner.mjs", import.meta.url));
const evidence = "Temp/automation-scratch/package-test.tap";
const windows = { skip: process.platform !== "win32" };

async function fixture(t: TestContext) {
  await mkdir(scratch, { recursive: true });
  const canonicalScratch = await realpath(scratch);
  const directory = await mkdtemp(path.join(canonicalScratch, "duration-runner-fixture-"));
  t.after(async () => {
    const canonical = await realpath(directory);
    assert.equal(path.dirname(canonical), canonicalScratch);
    assert.match(path.basename(canonical), /^duration-runner-fixture-/);
    await rm(canonical, { recursive: true, force: true });
  });
  await mkdir(path.join(directory, "tests/nested"), { recursive: true });
  await mkdir(path.join(directory, path.dirname(evidence)), { recursive: true });
  const put = (file: string, content: string) => writeFile(path.join(directory, file), content);
  return { directory, put };
}

function invoke(directory: string, order = "duration", workers = "1", preload?: string) {
  const env: NodeJS.ProcessEnv = { ...process.env, CAPTAIN_TEST_WORKERS: workers, CAPTAIN_TEST_ORDER: order,
    // Synthetic one-to-three-file packages belong to this fixture, not a
    // separate full-suite producer, even under a direct node --test invocation.
    CAPTAIN_QUALIFICATION_PRODUCER: process.env.CAPTAIN_QUALIFICATION_PRODUCER ?? "fixture",
    CAPTAIN_TEST_PROGRESS: path.join(directory, "Temp/automation-scratch/progress.json") };
  delete env.NODE_TEST_CONTEXT;
  if (preload) env.NODE_OPTIONS = [env.NODE_OPTIONS, "--import=" + pathToFileURL(preload).href].filter(Boolean).join(" ");
  const result = spawnSync(process.execPath, [runner], {
    cwd: directory, env, windowsHide: true, encoding: "utf8", timeout: 20_000,
  });
  if (result.error) throw result.error;
  return result;
}

const sample = (name: string, expression = "undefined") =>
  `import test from 'node:test';\ntest(${JSON.stringify(name)}, async () => { ${expression}; });\n`;

async function packageProgress(directory: string) {
  const raw = await readFile(path.join(directory, "Temp/automation-scratch/progress.json"), "utf8")
    .catch(error => { if (error.code !== "ENOENT") throw error; });
  assert.ok(raw, "missing file-level qualification progress");
  return JSON.parse(raw);
}

test("duration priority defaults on for complete Windows runs and retains CLI behavior for explicit overrides", () => {
  const plain = { platform: "win32", order: "duration", args: [], nodeArgs: [] };
  assert.equal(useDurationPriority(plain), true);
  assert.equal(useDurationPriority({ ...plain, order: undefined }), true);
  assert.equal(useDurationPriority({ ...plain, order: "stock" }), false);
  assert.equal(useDurationPriority({ ...plain, platform: "linux" }), false);
  assert.equal(useDurationPriority({ ...plain, args: ["--test-name-pattern=plain"] }), false);
  assert.equal(useDurationPriority({ ...plain, nodeArgs: ["--inspect"] }), false);
});

test("duration runner launches a measured file first and retains both identical TAP outputs", windows, async t => {
  const { directory, put } = await fixture(t);
  const body = (name: string) => `import { appendFile } from 'node:fs/promises';
    import test from 'node:test';
    import { label } from './test-support.js';
    test(label(${JSON.stringify(name)}), async () => appendFile('execution.txt', ${JSON.stringify(name + "\n")}));`;
  await put("tests/test-support.ts", "export const label = (name: string) => name;\n");
  await put("tests/aa-plain.test.ts", body("alphabetical"));
  await put("tests/git-lfs-fastforward-recovery-checkpoints.test.ts", body("prioritized"));
  await put("tests/zz-unmeasured.test.ts", body("unmeasured"));
  await put("tests/nested/ignored.test.ts", "throw new Error('nested file must not be discovered');\n");
  await put("tests/ignore.test.mjs", "throw new Error('non-TS file must not be discovered');\n");
  const result = invoke(directory);
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.equal(await readFile(path.join(directory, "execution.txt"), "utf8"), "prioritized\nalphabetical\nunmeasured\n");
  assert.equal(result.stdout, await readFile(path.join(directory, evidence), "utf8"));
  assert.match(result.stdout, /^TAP version 13\n/);
  assert.match(result.stdout, /^# pass 3$/m);
  const progress = await packageProgress(directory);
  assert.equal(progress.workers, 1);
  assert.equal(progress.counts.total, 3);
  assert.equal(progress.counts.passed, 3);
  assert.equal(progress.completed.length, 3);
  assert.equal(path.basename(progress.completed[0].file), "git-lfs-fastforward-recovery-checkpoints.test.ts");
  assert(progress.completed.every((f: any) => Number.isFinite(f.durationMs) && f.durationMs > 0));
  assert.deepEqual(progress.active, []);
  assert.deepEqual(progress.pending, []);
  assert.equal(progress.estimatedRemainingMs, 0);
});

test("stock CLI retains alphabetical start order and the same complete glob", async t => {
  const { directory, put } = await fixture(t);
  await put("tests/aa-plain.test.ts", sample("alphabetical"));
  await put("tests/git-lfs-fastforward-recovery-checkpoints.test.ts", sample("priority"));
  const result = invoke(directory, "stock");
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert(result.stdout.indexOf("# Subtest: alphabetical") < result.stdout.indexOf("# Subtest: priority"));
  assert.match(result.stdout, /^# tests 2$/m);
  assert.equal(result.stdout, await readFile(path.join(directory, evidence), "utf8"));
});

async function liveProgress(t: TestContext, fault?: "transient" | "persistent") {
  const { directory, put } = await fixture(t);
  // A fast worker must publish before the first worker exits. Avoid timing
  // assumptions by waiting for the actual signal from the telemetry writer.
  await put("tests/a.test.ts", `import test from "node:test";
    import { readFile } from "node:fs/promises";
    import { setTimeout } from "node:timers/promises";
    test("first file", { timeout: 10000 }, async t => {
      if (process.env.CAPTAIN_TEST_PROGRESS || process.env.CAPTAIN_QUALIFICATION_RECEIPT)
        throw Error("workers inherited an output destination");
      while (!t.signal.aborted) {
        const state = JSON.parse(await readFile("Temp/automation-scratch/progress.json", "utf8"));
        if (state.completed.some(item => item.file.endsWith("b.test.ts"))) {
          if (!state.active.some(item => item.file.endsWith("a.test.ts") && item.startedAt > 0 &&
              item.expectedMs > 0 && item.startedAt <= state.snapshotAt))
            throw Error("missing active file");
          return;
        }
        await setTimeout(20, undefined, { signal: t.signal });
      }
    });`);
  await put("tests/b.test.ts", sample("second file"));
  if (fault) {
    // Hold back exactly the completion snapshot which releases the waiting
    // worker. Model a Windows reader opened without FILE_SHARE_DELETE.
    await put("reader.mjs", `import fs from "node:fs";
      import { syncBuiltinESMExports } from "node:module";
      const progress = process.env.CAPTAIN_TEST_PROGRESS;
      if (progress) {
        const rename = fs.renameSync;
        let blocked = false;
        fs.renameSync = (src, dest) => {
          if (dest === progress &&
              (!blocked || ${fault === "persistent"}) &&
              JSON.parse(fs.readFileSync(src, "utf8")).completed.some(item => item.file.endsWith("b.test.ts"))) {
            blocked = true;
            fs.appendFileSync("blocked.log", "busy\\n");
            throw Object.assign(new Error("fixture progress rename blocked"), { code: "EPERM" });
          }
          return rename(src, dest);
        };
        syncBuiltinESMExports();
      }`);
  }
  const result = invoke(directory, "duration", "2", fault && path.join(directory, "reader.mjs"));
  if (fault) {
    const attempts = (await readFile(path.join(directory, "blocked.log"), "utf8")).trim().split("\n").length;
    if (fault === "persistent") {
      assert.equal(result.status, 1, result.stderr + result.stdout);
      assert.match(result.stderr, /fixture progress rename blocked/);
      assert.ok(attempts > 1 && attempts <= 8, "publication retries must be bounded");
      const progress = await packageProgress(directory);
      assert.equal(progress.completed.length, 0);
      assert.equal(progress.counts.passed, 0);
      return;
    }
    assert.equal(attempts, 1);
  }
  assert.equal(result.status, 0, result.stderr + result.stdout);
  const progress = await packageProgress(directory);
  assert.equal(progress.workers, 2);
  assert.deepEqual(progress.completed.map((f: { file: string }) => path.basename(f.file)), ["b.test.ts", "a.test.ts"]);
  assert.equal(progress.totalFiles, 2);
  assert.equal(progress.counts.passed, 2);
  assert.equal(result.stdout, await readFile(path.join(directory, evidence), "utf8"));
}

const twoWorkers = { skip: windows.skip || availableParallelism() < 2 };
test("live progress follows worker completion even when the first file holds back TAP", twoWorkers, t => liveProgress(t));
test("live progress survives a transient Windows reader lock before releasing the first worker",
  twoWorkers, t => liveProgress(t, "transient"));
test("live progress stops workers on a persistent Windows reader lock and reports the original error",
  twoWorkers, t => liveProgress(t, "persistent"));

test("test failures and cancelled async tests produce a failed run and completed identical TAP", windows, async t => {
  const { directory, put } = await fixture(t);
  await put("tests/a-fail.test.ts", sample("expected failure", "throw new Error('synthetic failure')"));
  await put("tests/b-cancel.test.ts", `import test from 'node:test';
    test('expected cancellation', { timeout: 50 }, async t => {
      const keepAlive = setInterval(() => {}, 10_000);
      try {
        await new Promise(resolve => t.signal.addEventListener('abort', resolve, { once: true }));
      } finally {
        clearInterval(keepAlive);
      }
    });`);
  await put("tests/c-pass.test.ts", sample("subsequent pass"));
  const result = invoke(directory);
  assert.equal(result.status, 1, result.stderr + result.stdout);
  assert.match(result.stdout, /^# fail 1$/m);
  assert.match(result.stdout, /^# cancelled 1$/m);
  assert.match(result.stdout, /^# pass 1$/m);
  assert.equal(result.stdout, await readFile(path.join(directory, evidence), "utf8"));
  const progress = await packageProgress(directory);
  assert.equal(progress.counts.failed, 1);
  assert.equal(progress.counts.cancelled, 1);
  assert.equal(progress.counts.passed, 1);
});

test("qualification cancellation never grants a green result", windows, async t => {
  const { directory, put } = await fixture(t);
  await put("tests/a.test.ts", sample("must not start", "throw new Error('unexpected launch')"));
  await put("Temp/automation-scratch/progress.json.cancel", "budget expired");
  const result = invoke(directory);
  assert.notEqual(result.status, 0);
  assert.doesNotMatch(result.stdout, /unexpected launch/);
  assert.match(result.stderr, /cancelled/i);
});

test("empty Git and LFS fixture setup is reused with independent writable state", windows, async t => {
  const { directory } = await fixture(t);
  const { emptyRepository } = await import("./fixtures/empty-repository.js");
  const { git } = await import("./fixtures/git-lfs-fastforward.js");
  let initializations = 0;
  const make = emptyRepository(async (cwd: string, ...args: string[]) => {
    if (args[0] === "init") initializations++;
    return git(cwd, ...args);
  }, { lfs: true });
  const first = path.join(directory, "repo-a"), second = path.join(directory, "repo-b");
  await Promise.all([make(first), make(second)]);
  assert.equal(initializations, 1);
  await git(first, "config", "user.name", "First Only");
  await writeFile(path.join(first, "file"), "one");
  await git(first, "add", "file");
  await git(first, "commit", "-m", "first only");
  assert.equal(await git(second, "config", "user.name"), "Captain Test");
  assert.match(await git(second, "config", "filter.lfs.clean"), /git-lfs/);
  await assert.rejects(readFile(path.join(second, ".git", "index")), { code: "ENOENT" });
  assert.equal(await git(second, "for-each-ref"), "");
  assert.equal(await git(second, "status", "--porcelain"), "");
});

test("an empty discovery and a TAP destination error produce a failed runner exit", windows, async t => {
  const { directory, put } = await fixture(t);
  const empty = invoke(directory);
  assert.equal(empty.status, 1, empty.stderr + empty.stdout);
  assert.match(empty.stderr, /No tests matched tests\/\*\.test\.ts/);
  await put("tests/test-one.test.ts", sample("one"));
  await mkdir(path.join(directory, evidence));
  const badDestination = invoke(directory);
  assert.equal(badDestination.status, 1, badDestination.stderr + badDestination.stdout);
  assert.match(badDestination.stderr, /EISDIR|EPERM|EACCES/);
});

test("duration priority reflects the measured Windows 16-worker file costs", async () => {
  const { weight } = await import("../scripts/windows-package-test-order.mjs");
  const longest = weight("tests/lifecycle.test.ts");
  const previous = weight("tests/git-lfs-fastforward-recovery-checkpoints.test.ts");
  assert.ok(longest > previous);
  assert.ok(previous > weight("tests/unmeasured.test.ts"));
  assert.ok(weight("tests/unmeasured.test.ts") > 0);
});

test("Windows timing evidence covers every current package test", async () => {
  const schedule = await import("../scripts/windows-package-test-order.mjs");
  const files = (await readdir(path.join(import.meta.dirname))).filter(f => f.endsWith(".test.ts")).sort();
  assert.deepEqual(schedule.measuredFiles, files, "update the measured schedule when the test inventory changes");
  for (const name of files) assert.ok(schedule.weight(name) > 0 && Number.isFinite(schedule.weight(name)));
  assert.equal(schedule.weight("instruction-veto.test.ts"), 11808);
  assert.equal(schedule.weight("signed-windows-proof.test.ts"), 749);
});

test("DF-057 publishes the fast file verdict before ordered TAP and preserves the final result", twoWorkers, async t => {
  const { directory, put } = await fixture(t);
  await put("tests/a-slow.test.ts", `import test from "node:test";
    import { readFile, writeFile } from "node:fs/promises";
    import { setTimeout } from "node:timers/promises";
    test("slow passing file", { timeout: 10000 }, async t => {
      while (!t.signal.aborted) {
        const state = JSON.parse(await readFile("Temp/automation-scratch/progress.json", "utf8"));
        if (state.completed.some(item => item.file.endsWith("b-fast.test.ts"))) {
          await writeFile("early.json", JSON.stringify(state));
          return;
        }
        await setTimeout(20, undefined, { signal: t.signal });
      }
    });`);
  await put("tests/b-fast.test.ts", sample("fast failure", "throw Error('sensitive fixture text')"));
  const result = invoke(directory, "duration", "2");
  assert.equal(result.status, 1, result.stderr + result.stdout);
  const early = JSON.parse(await readFile(path.join(directory, "early.json"), "utf8"));
  const final = await packageProgress(directory);
  assert.equal(early.active.length, 1);
  assert.equal(path.basename(early.active[0].file), "a-slow.test.ts");
  assert.equal(early.counts.failed, 0, "the ordered summary is still pending");
  assert.equal(final.counts.failed, 1);
  assert.equal(final.counts.passed, 1);
  assert.equal(result.stdout, await readFile(path.join(directory, evidence), "utf8"));
  assert.equal(early.completed[0].passed, false, "missing fast file failure during drain");
  assert.ok(Number.isSafeInteger(early.completed[0].observedAt));
  assert.ok(early.completed[0].observedAt <= early.snapshotAt);
  assert.deepEqual(final.completed[0], early.completed[0]);
  assert.equal(final.completed[1].passed, true);
  assert.doesNotMatch(JSON.stringify(early), /sensitive fixture text/);
});

test("DF-057 wakes the existing observer once before the slow file releases, then reconciles", twoWorkers, async t => {
  const { observeQualification } = await import("../scripts/windows-qualification-runner.mjs");
  const { directory, put } = await fixture(t);
  const current = path.join(directory, "Temp/automation-scratch");
  const attempt = "00000001-0002-0003-0004-000000000005";
  const binding = { attempt, producer:attempt, candidate:"f".repeat(40), owner:"intent-" + attempt };
  const messages: any[] = [];
  const observer = observeQualification(current, binding, (notice: unknown, receive: () => boolean) => { if (receive()) messages.push(notice); });
  await put("tests/a.test.ts", `import test from "node:test";
    import { existsSync } from "node:fs";
    import { setTimeout } from "node:timers/promises";
    test("drain", {timeout:10000}, async t => {
      if (process.env.CAPTAIN_QUALIFICATION_OBSERVATION) throw Error("inherited observation binding");
      while (!existsSync("Temp/automation-scratch/diagnosis.json"))
        await setTimeout(20, undefined, {signal:t.signal});
    });`);
  await put("tests/b.test.ts", sample("early", "throw Error('private test name')"));
  const env = { ...process.env, CAPTAIN_QUALIFICATION_OBSERVATION:JSON.stringify(binding),
    CAPTAIN_TEST_WORKERS:"2", CAPTAIN_TEST_ORDER:"duration", CAPTAIN_QUALIFICATION_PRODUCER:attempt,
    CAPTAIN_TEST_PROGRESS:path.join(current, "progress.json") };
  delete env.NODE_TEST_CONTEXT;
  const close = observer.follow();
  try {
    const { spawn } = await import("node:child_process");
    const { once } = await import("node:events");
    const child = spawn(process.execPath, [runner], {cwd:directory, env, windowsHide:true,
      timeout:20000, stdio:"ignore"});
    assert.equal((await once(child, "close"))[0], 1);
  } finally { close(); }
  const releasedAt = Date.now();
  const progress = await packageProgress(directory);
  assert.equal(progress.counts.failed, 1);
  assert.equal(progress.counts.passed, 1);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].file, "tests/b.test.ts");
  const diagnostic = JSON.parse(await readFile(path.join(current, "diagnosis.json"), "utf8"));
  assert.equal(diagnostic.draining, true);
  assert.equal(diagnostic.orderedFailureVisible, false);
  assert.ok(diagnostic.startedAt >= messages[0].observedAt);
  assert.ok(diagnostic.startedAt <= progress.completed[1].observedAt);
  assert.doesNotMatch(JSON.stringify(diagnostic), /private test name/);
  const report = { schemaVersion:1, kind:"captain-windows-performance", id:attempt, state:"failed",
    identity:{sourceHead:binding.candidate}, stages:{"signed-proof":{status:1}}, progress };
  assert.equal(observer.reconcile(report), true);
  assert.equal(observer.reconcile(report), false);
  t.diagnostic(JSON.stringify({ observedAt:messages[0].observedAt, diagnosisStarted:diagnostic.startedAt, releasedAt }));
});
