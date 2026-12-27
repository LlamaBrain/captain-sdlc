import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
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

function invoke(directory: string, order = "duration") {
  const env: NodeJS.ProcessEnv = { ...process.env, CAPTAIN_TEST_WORKERS: "1", CAPTAIN_TEST_ORDER: order };
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, [runner], {
    cwd: directory, env, windowsHide: true, encoding: "utf8", timeout: 20_000,
  });
  if (result.error) throw result.error;
  return result;
}

const sample = (name: string, expression = "undefined") =>
  `import test from 'node:test';\ntest(${JSON.stringify(name)}, async () => { ${expression}; });\n`;

test("duration priority is opt-in and retains CLI behavior for selector and Node flags", () => {
  const plain = { platform: "win32", order: "duration", args: [], nodeArgs: [] };
  assert.equal(useDurationPriority(plain), true);
  assert.equal(useDurationPriority({ ...plain, order: undefined }), false);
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
});

test("default CLI retains alphabetical start order and the same complete glob", async t => {
  const { directory, put } = await fixture(t);
  await put("tests/aa-plain.test.ts", sample("alphabetical"));
  await put("tests/git-lfs-fastforward-recovery-checkpoints.test.ts", sample("priority"));
  const result = invoke(directory, "");
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert(result.stdout.indexOf("# Subtest: alphabetical") < result.stdout.indexOf("# Subtest: priority"));
  assert.match(result.stdout, /^# tests 2$/m);
  assert.equal(result.stdout, await readFile(path.join(directory, evidence), "utf8"));
});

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
