import { strict as assert } from "node:assert";
import test from "node:test";
import { existsSync } from "node:fs";

test("P0 signed ticket uses a single unfiltered release qualification when a receipt is requested", async () => {
  const module = new URL("../scripts/npm-test.mjs", import.meta.url);
  assert(existsSync(module));
  const { testRoute } = await import(module.href);
  const env = { CAPTAIN_QUALIFICATION_RECEIPT: "E:/candidate.json" };
  assert.equal(testRoute({}, "win32", []), "development");
  assert.equal(testRoute(env, "win32", []), "qualification");
  assert.throws(() => testRoute(env, "win32", ["--test-only"]));
  assert.throws(() => testRoute({ ...env, CAPTAIN_QUALIFICATION_PRODUCER: "nested" }, "win32", []));
  assert.throws(() => testRoute(env, "linux", []));
});
