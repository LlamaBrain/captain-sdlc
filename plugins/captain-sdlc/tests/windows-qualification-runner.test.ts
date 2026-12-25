import assert from "node:assert/strict";
import test from "node:test";
import { qualifyWindows } from "../scripts/windows-qualification-runner.mjs";

test("Windows qualification starts every independent smoke after the test gate and awaits every result", async () => {
  const started: string[] = [];
  const running = new Map<string, (code: number) => void>();
  const allStarted = Promise.withResolvers<void>();
  let finished = false;
  const qualification = qualifyWindows(async scope => {
    started.push(scope);
    if (scope === "typecheck" || scope === "test") return 0;
    const result = new Promise<number>(resolve => running.set(scope, resolve));
    if (running.size === 3) allStarted.resolve();
    return result;
  }).then(status => { finished = true; return status; });
  await Promise.race([
    allStarted.promise,
    qualification.then(() => assert.fail("qualification completed before every smoke started")),
    new Promise((_, reject) => setImmediate(() => reject(new Error("smoke gates did not start independently")))),
  ]);
  assert.deepEqual(started, ["typecheck", "test", "test:windows", "smoke", "smoke:merge"]);
  running.get("smoke")!(7);
  running.get("test:windows")!(0);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(finished, false);
  running.get("smoke:merge")!(0);
  assert.equal(await qualification, 7);
});

test("Windows qualification keeps the compile and package test prerequisites", async () => {
  for (const prerequisite of ["typecheck", "test"]) {
    const started: string[] = [];
    const status = await qualifyWindows(async scope => {
      started.push(scope);
      return scope === prerequisite ? 2 : 0;
    });
    assert.equal(status, 2);
    assert.deepEqual(started, prerequisite === "typecheck" ? ["typecheck"] : ["typecheck", "test"]);
  }
});
