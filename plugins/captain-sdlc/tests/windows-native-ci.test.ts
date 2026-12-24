import assert from "node:assert/strict";
import test from "node:test";
import { verifyNativeWindowsCoverage } from "../scripts/windows-native-ci.mjs";

const required = [
  { file: "tests/identity.test.ts", name: "retains an active owner" },
  { file: "tests/storage.test.ts", name: "retains an active owner" },
];
const passed = required.map(item => ({ ...item, outcome: "passed" }));
const complete = { success: true, counts: { tests: 2, passed: 2, failed: 0, skipped: 0, todo: 0, cancelled: 0 } };

test("Windows hosted coverage requires positive results for each exact file and test", () => {
  assert.doesNotThrow(() => verifyNativeWindowsCoverage(required, passed, complete));
  assert.throws(() => verifyNativeWindowsCoverage(required, [passed[0]], complete), /tests\/storage\.test\.ts.*retains an active owner/);
  assert.throws(() => verifyNativeWindowsCoverage(required, [...passed, passed[1]], complete), /reported twice/);
});

test("Windows hosted coverage rejects skipped and todo cases", () => {
  for (const outcome of ["skipped", "todo"]) {
    assert.throws(() => verifyNativeWindowsCoverage(required, [passed[0], { ...passed[1], outcome }], complete), new RegExp(outcome));
  }
});

test("Windows hosted coverage rejects runner failures and incomplete summaries", () => {
  const failure = { file: "tests/setup.test.ts", name: "test process", outcome: "failed" };
  assert.throws(() => verifyNativeWindowsCoverage(required, [...passed, failure], complete), /test process.*failed/);
  assert.throws(() => verifyNativeWindowsCoverage(required, passed), /summary/);
  assert.throws(() => verifyNativeWindowsCoverage(required, passed, { ...complete, counts: { ...complete.counts, cancelled: 1 } }), /summary/);
});
