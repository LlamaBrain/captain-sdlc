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

test("delayed publication cannot leave a passing qualification receipt", async t => {
  const { publishReceipt } = await import("../scripts/windows-qualification-runner.mjs");
  const { mkdtemp, readFile, readdir, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const path = await import("node:path");
  const root = await mkdtemp(path.join(tmpdir(), "captain-publication-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const destination = path.join(root, "receipt.json");
  let checks = 0;
  assert.equal(publishReceipt(destination, {}, () => false), false);
  assert.equal(publishReceipt(destination, {}, () => ++checks === 1), false);
  assert.deepEqual(await readdir(root), []);
  assert.equal(publishReceipt(destination, { id: 1 }, () => true), true);
  assert.throws(() => publishReceipt(destination, { id: 2 }, () => true), /EEXIST/);
  assert.equal(JSON.parse(await readFile(destination, "utf8")).id, 1);
  assert.deepEqual(await readdir(root), ["receipt.json"]);
});

test("expired qualification cancels package identity before hashing", async () => {
  const { packageIdentity } = await import("../scripts/release-package.mjs");
  await assert.rejects(packageIdentity(process.cwd(), true, AbortSignal.abort()), { name: "AbortError" });
});

test("precharged retries cannot admit a worker in the shutdown reserve", async t => {
  const { startQualificationBudget } = await import("../scripts/windows-qualification-budget.mjs");
  const clock = startQualificationBudget({ carriedMs: 1_799_975, now: () => 0, onWarning() {}, onExpiry() {} });
  t.after(() => clock.close());
  assert.equal(clock.workExpired(), true);
  assert.equal(clock.expired(), false);
});

function performanceFailure(id: string, sourceHead: string, progress: unknown) {
  return { schemaVersion:1, kind:"captain-windows-performance", id, state:"failed",
    identity:{sourceHead}, stages:{"signed-proof":{status:1}}, progress };
}

test("DF-057 replays a missed provisional failure once and reconciles only a matching final report", async t => {
  const { observeQualification } = await import("../scripts/windows-qualification-runner.mjs");
  assert.equal(typeof observeQualification, "function", "missing owner diagnosis during drain");
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const directory = await mkdtemp(join(tmpdir(), "captain-qualification-observe-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const attempt = "7d8b0936-6091-475d-9de9-a98255690909";
  const binding = { attempt, producer: attempt, candidate: "a".repeat(40), owner: "intent-" + attempt };
  const diagnostics: unknown[] = [];
  const open = () => observeQualification(directory, binding, (event: unknown, receive: () => boolean) => { if (receive()) diagnostics.push(event); });
  const first = { file:"tests/b-fast.test.ts", passed:false, observedAt:123, message:"private text" };
  const progress = { ...binding, snapshotAt:135, completed:[first], active:[{file:"tests/a-slow.test.ts"}] };
  const report = performanceFailure(attempt, binding.candidate, progress);
  const owner = open();
  for (const changed of [{candidate:"b".repeat(40)}, {producer:"other"}, {attempt:"old"}, {owner:"another"}]) {
    owner.observe({ ...progress, ...changed });
  }
  owner.observe({ ...progress, completed:[{...first, passed:true}] });
  owner.observe({ ...progress, completed:[{...first, file:"../private.test.ts"}] });
  owner.observe({ ...progress, completed:[{...first, cancelled:true}] });
  assert.deepEqual(diagnostics, []);
  // No live delivery. Recover from the durable progress snapshot after restart.
  const restored = open();
  restored.observe(progress);
  restored.observe(progress);
  open().observe({ ...progress, completed:[first, {...first, file:"tests/c.test.ts"}] });
  assert.deepEqual(diagnostics, [{ ...binding, kind:"provisional", action:"diagnose-read-only",
    evidence:"progress.json#/completed/0", file:first.file, observedAt:123 }]);
  assert.equal(restored.reconcile({...report, id:"other"}), false);
  assert.equal(restored.reconcile({...report, identity:{sourceHead:"b".repeat(40)}}), false);
  assert.equal(restored.reconcile(report), true);
  assert.equal(open().reconcile(report), false);
  open().observe(progress);
  assert.equal(diagnostics.length, 1);
});

test("DF-057 reattaches after a missed snapshot and never wakes for a cancelled or finalized attempt", async t => {
  const { observeQualification } = await import("../scripts/windows-qualification-runner.mjs");
  const { mkdtemp, writeFile, readFile, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const attempt = "17275bdc-e3ad-433a-85d6-3526472d3a79";
  const binding = { attempt, producer:attempt, candidate:"b".repeat(40), owner:"intent-" + attempt };
  for (const state of ["draining", "cancelled", "failed", "passed"]) {
    const directory = await mkdtemp(join(tmpdir(), "captain-qualification-restore-"));
    t.after(() => rm(directory, {recursive:true, force:true}));
    const progress = { ...binding, snapshotAt:200, completed:[{ file:"tests/test-one.test.ts",
      observedAt:100, passed:state === "passed" }] };
    const report = performanceFailure(attempt, binding.candidate, progress);
    await writeFile(join(directory, "progress.json"), JSON.stringify(progress));
    if (state === "cancelled") await writeFile(join(directory, "progress.json.cancel"), "cancel");
    if (state === "failed") await writeFile(join(directory, "report.json"), JSON.stringify(report));
    const events: unknown[] = [];
    const open = () => observeQualification(directory, binding, (event: unknown, receive: () => boolean) => { if (receive()) events.push(event); });
    open().follow()();
    open().follow()();
    assert.equal(events.length, state === "draining" ? 1 : 0);
    if (state === "draining") {
      await writeFile(join(directory, "report.json"), JSON.stringify(report));
      open().follow()();
      const final = JSON.parse(await readFile(join(directory, "diagnosis-result.json"), "utf8"));
      assert.equal(final.state, "failed");
      assert.equal(open().reconcile(report), false);
    }
  }
});

test("DF-057 retries lost delivery and reconciles a lost acknowledgement without a second diagnosis", async t => {
  const { observeQualification } = await import("../scripts/windows-qualification-runner.mjs");
  const { mkdtemp, readFile, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const directory = await mkdtemp(join(tmpdir(), "captain-missed-diagnosis-"));
  t.after(() => rm(directory, {recursive:true, force:true}));
  const attempt = "3bd9564f-f5fa-4ce3-8435-7f92668a40ea";
  const binding = { attempt, producer:attempt, candidate:"e".repeat(40), owner:"intent-" + attempt };
  const failed = {file:"tests/first.test.ts", passed:false, observedAt:100};
  const progress = { ...binding, snapshotAt:120, completed:[failed], counts:{failed:1} };
  let deliveries = 0, receipts = 0;
  const open = () => observeQualification(directory, binding, (_notice: unknown, receive: () => boolean) => {
    if (++deliveries === 1) throw Error("before delivery");
    if (receive()) receipts++;
    assert.equal(receive(), false);
    throw Error("after delivery");
  });
  assert.throws(() => open().observe(progress), /before delivery/);
  await assert.rejects(readFile(join(directory, "diagnosis.json")), {code:"ENOENT"});
  assert.throws(() => open().observe(progress), /after delivery/);
  assert.equal(open().observe(progress), false);
  assert.equal(deliveries, 2);
  assert.equal(receipts, 1);
  const report = performanceFailure(attempt, binding.candidate, progress);
  assert.equal(open().reconcile({...report, stages:{}}), false);
  assert.equal(open().reconcile({...report, progress:{...progress, completed:[]}}), false);
  assert.equal(open().reconcile({...report, progress:{...progress, completed:[{ ...failed, file:"tests/different.test.ts" }]}}), false);
  assert.equal(open().reconcile(report), true);
  const settlement = JSON.parse(await readFile(join(directory, "diagnosis-result.json"), "utf8"));
  assert.equal(settlement.authority, "performance-report-only");
  assert.equal(settlement.file, failed.file);
});
