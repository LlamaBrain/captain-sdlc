import assert from "node:assert/strict";
import test from "node:test";
import { packageTestArguments } from "../scripts/package-test-runner.mjs";

test("non-Windows package runs retain four workers, discovery and TAP evidence", () => {
  assert.deepEqual(packageTestArguments(undefined, "linux"), [
    "--import", "tsx", "--test", "--test-concurrency=4",
    "--test-reporter=tap", "--test-reporter=tap",
    "--test-reporter-destination=stdout",
    "--test-reporter-destination=Temp/automation-scratch/package-test.tap",
    "tests/*.test.ts",
  ]);
});

test("Windows package runs choose bounded concurrency even without release environment overrides", () => {
  for (const [capacity, expected] of [[1, 1], [12, 12], [32, 16]]) {
    assert.equal(packageTestArguments(undefined, "win32", capacity)[3], `--test-concurrency=${expected}`);
  }
  assert.equal(packageTestArguments("2", "win32", 12)[3], "--test-concurrency=2");
});

test("package test runner accepts a positive integer worker override", () => {
  for (const workers of ["1", "4", "8", "12", "16"]) {
    assert.equal(packageTestArguments(workers, "win32", 16)[3], `--test-concurrency=${workers}`);
  }
  assert.equal(packageTestArguments("100", "win32", 8)[3], "--test-concurrency=8");
  for (const invalid of ["", "0", "-1", "1.5", "4 workers", "9007199254740992"]) {
    assert.throws(() => packageTestArguments(invalid), /CAPTAIN_TEST_WORKERS must be a positive integer/);
  }
});
