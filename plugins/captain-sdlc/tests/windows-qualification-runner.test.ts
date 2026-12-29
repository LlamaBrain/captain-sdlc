import assert from "node:assert/strict";
import test from "node:test";
import { qualifyWindows, windowsQualificationEnvironment } from "../scripts/windows-qualification-runner.mjs";

test("Windows qualification defaults to the available worker capacity capped at sixteen", () => {
  assert.deepEqual(windowsQualificationEnvironment({}, 8), { CAPTAIN_TEST_WORKERS: "8", CAPTAIN_TEST_ORDER: "duration" });
  assert.deepEqual(windowsQualificationEnvironment({}, 32), { CAPTAIN_TEST_WORKERS: "16", CAPTAIN_TEST_ORDER: "duration" });
  const override = { CAPTAIN_TEST_WORKERS: "4", CAPTAIN_TEST_ORDER: "stock", PATH: "fixture" };
  assert.deepEqual(windowsQualificationEnvironment(override, 16), override);
});

test("Windows qualification starts tests and independent smokes after the build and awaits every result", async () => {
  const started: string[] = [];
  const running = new Map<string, (code: number) => void>();
  const allStarted = Promise.withResolvers<void>();
  let finished = false;
  const qualification = qualifyWindows(async scope => {
    started.push(scope);
    if (scope === "typecheck" || scope === "build") return 0;
    const result = new Promise<number>(resolve => running.set(scope, resolve));
    if (running.size === 4) allStarted.resolve();
    return result;
  }).then(status => { finished = true; return status; });
  await Promise.race([
    allStarted.promise,
    qualification.then(() => assert.fail("qualification completed before every smoke started")),
    new Promise((_, reject) => setImmediate(() => reject(new Error("smoke gates did not start independently")))),
  ]);
  assert.deepEqual(started, ["typecheck", "build", "test:package", "test:windows", "smoke", "smoke:merge"]);
  running.get("test:package")!(0);
  running.get("smoke")!(7);
  running.get("test:windows")!(0);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(finished, false);
  running.get("smoke:merge")!(0);
  assert.equal(await qualification, 7);
});

test("Windows qualification starts no dependent checks after a failed typecheck or build", async () => {
  for (const prerequisite of ["typecheck", "build"]) {
    const started: string[] = [];
    const status = await qualifyWindows(async scope => {
      started.push(scope);
      return scope === prerequisite ? 2 : 0;
    });
    assert.equal(status, 2);
    assert.deepEqual(started, prerequisite === "typecheck" ? ["typecheck"] : ["typecheck", "build"]);
  }
});

test("Windows order keeps the timed recovery file away from peak Git contention", async () => {
  const { measuredFiles, orderFiles, weight } = await import("../scripts/windows-package-test-order.mjs");
  const race = "failed-begin-cancellation-race.test.ts";
  for (const workers of [4, 8, 16]) {
    const ordered = orderFiles([...measuredFiles].reverse(), workers);
    assert.deepEqual([...ordered].sort(), measuredFiles);
    assert.equal(ordered[0], "lifecycle.test.ts");
    const tail = ordered.slice(ordered.indexOf(race) + 1);
    assert.ok(tail.length > 0);
    assert.ok(tail.every((file: string) => weight(file) <= 30_000));
    assert.ok(tail.reduce((sum: number, file: string) => sum + weight(file), 0) <= workers * 30_000);
    assert.equal(weight(race), 291574, "retain observed cost for progress reporting");
  }
});

test("Windows smoke workers share the package Git toolchain preparation", async () => {
  const { prepareWorkers } = await import("../scripts/package-test-runner.mjs");
  assert.equal(typeof prepareWorkers, "function");
});
