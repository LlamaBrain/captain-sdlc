import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { existsSync } from "node:fs";

function budgetHelpers() {
  const url = new URL("../scripts/windows-qualification-budget.mjs", import.meta.url);
  assert(existsSync(url), "Windows qualification must implement a bounded, exclusive runner");
  return import(url.href);
}

test("qualification warns at 25 minutes and ends at 30 with elapsed time and outstanding work", async t => {
  const { startQualificationBudget } = await budgetHelpers();
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1000 });
  const events: string[] = [];
  const budget = startQualificationBudget({
    now: Date.now,
    onWarning: () => events.push("outstanding"),
    onExpiry: () => events.push("expired"),
  });
  t.after(() => budget.close());
  t.mock.timers.tick(25 * 60_000 - 1);
  assert.deepEqual(events, []);
  t.mock.timers.tick(1);
  assert.deepEqual(events, ["outstanding"]);
  assert.equal(budget.expired(), false);
  t.mock.timers.tick(5 * 60_000);
  assert.equal(budget.expired(), true);
  assert.equal(budget.elapsed(), 1_800_000);
  assert.deepEqual(events, ["outstanding", "expired"]);
  t.mock.timers.tick(60_000);
  assert.deepEqual(events, ["outstanding", "expired"]);
});

test("partial Windows qualification reports identify active workers, pending files, tail and ten slowest", async () => {
  const { qualificationSnapshot } = await budgetHelpers();
  const active = [{ file: "busy.test.ts", startedAt: 2200 }], pending = ["queued.test.ts"];
  const completed = Array.from({ length: 12 }, (_, i) => ({ file: i + ".test.ts", durationMs: i + 1 }));
  const report = qualificationSnapshot({ active, pending, completed, estimatedRemainingMs: 1000 });
  assert.deepEqual(report.active, active);
  assert.deepEqual(report.pending, pending);
  assert.equal(report.slowest.length, 10);
  assert.deepEqual(report.slowest[0], completed[11]);
  assert.equal(report.estimatedRemainingMs, 1000);
  assert.equal(completed[0].durationMs, 1);
  const tail = qualificationSnapshot({
    active: [{ ...active[0], expectedMs: 1300 }], workers: 1, pending,
    pendingWeights: { "queued.test.ts": 50 },
  }, 2500);
  assert.equal(tail.estimatedRemainingMs, 1050);
  assert.deepEqual(tail.estimatedCriticalPath, ["busy.test.ts", "queued.test.ts"]);
});

test("only one package or qualification producer may own the machine slot at a time", async () => {
  const { acquireQualificationLock } = await budgetHelpers();
  const scope = randomUUID();
  const release = await acquireQualificationLock(scope);
  try {
    await assert.rejects(acquireQualificationLock(scope), /already running/);
  } finally {
    await release();
  }
  await (await acquireQualificationLock(scope))();
});

test("qualification includes signed prep and retry time without extending the ceiling", async t => {
  const { elapsedBeforeLaunch, startQualificationBudget } = await budgetHelpers();
  assert.equal(elapsedBeforeLaunch("11000", 12000, 5), 1000);
  assert.equal(elapsedBeforeLaunch("11999", 12000, 5), 5);
  assert.throws(() => elapsedBeforeLaunch("12001", 12000, 0), /timestamp/);
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  let expired = false;
  const clock = startQualificationBudget({ carriedMs: 1_799_975, now: Date.now,
    onWarning() {}, onExpiry() { expired = true; } });
  t.after(() => clock.close());
  t.mock.timers.tick(25);
  assert.equal(expired, true);
  assert.equal(clock.expired(), true);
});

test("release qualification requires an unfiltered complete package result", async () => {
  const { assertPackageCoverage } = await import("../scripts/windows-qualification-runner.mjs");
  const completed = [{ file: "two.test.ts" }, { file: "one.test.ts" }];
  const data = { completed, workers: 4, active: [], pending: [],
    counts: { total: 3, passed: 2, skipped: 1, failed: 0, cancelled: 0, todo: 0 } };
  const files = ["one.test.ts", "two.test.ts"];
  assertPackageCoverage(data, files);
  assert.throws(() => assertPackageCoverage(data, [...files, "lost.test.ts"]), /coverage/);
  assert.throws(() => assertPackageCoverage({ ...data, counts: { ...data.counts, failed: 1 } }, files), /coverage/);
  assert.throws(() => assertPackageCoverage({ ...data, pending: [files[0]] }, files), /coverage/);
});

test("qualification retry accepts only an unchanged signed failure once", async t => {
  const { mkdtemp, mkdir, writeFile, realpath, rm } = await import("node:fs/promises");
  const path = await import("node:path");
  const { tmpdir } = await import("node:os");
  const { retainFailure, loadRetry } = await import("../scripts/windows-qualification-recovery.mjs");
  const { putAuthorizedOnceExact } = await import("../dist/authority.js");
  const home = await mkdtemp(path.join(tmpdir(), "cap-q-"));
  const saved = process.env.CODEX_HOME;
  t.after(async () => {
    if (saved === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = saved;
    await rm(home, { recursive: true, force: true });
  });
  process.env.CODEX_HOME = await realpath(home);
  const root = path.join(home, "plugins/data/captain-sdlc-personal");
  await mkdir(root, { recursive: true });
  await putAuthorizedOnceExact(root, "fixture", "init", { test: true });
  const file = path.join(home, "report.json");
  const identity = { sourceHead: "a".repeat(40), packageSha256: "sha256:" + "f".repeat(64) };
  const { qualifyWindows } = await import("../scripts/windows-qualification-runner.mjs");
  const { sha256 } = await import("../scripts/release-package.mjs");
  const { spawnSync } = await import("node:child_process");
  const checks = {}, stages = {}, runs: string[] = [];
  let fail = true;
  async function run(scope: string) {
    runs.push(scope);
    const status = scope === "smoke"
      ? spawnSync(process.execPath, ["-e", fail ? "process.exit(7)" : "process.exit(0)"], { windowsHide: true }).status
      : 0;
    const log = path.join(home, randomUUID());
    const output = scope + " exit " + status;
    await writeFile(log, output);
    stages[scope] = { status, log, logSha256: sha256(output) };
    return checks[scope] = status;
  }
  assert.equal(await qualifyWindows(run), 7);
  const report = { id: randomUUID(), state: "failed", identity, elapsedMs: 6543, checks, stages };
  assert.equal(await retainFailure(report), true);
  await writeFile(file, JSON.stringify({ ...report, elapsedMs: 2 }));
  await assert.rejects(loadRetry(file, identity, randomUUID()), /authenticated/);
  await writeFile(file, JSON.stringify(report));
  await assert.rejects(loadRetry(file, { ...identity, sourceHead: "b".repeat(40) }, randomUUID()), /authenticated/);
  const retained = stages["test:package"].log;
  await writeFile(retained, "changed");
  await assert.rejects(loadRetry(file, identity, randomUUID()), /log/);
  await writeFile(retained, "test:package exit 0");
  const authorized = await loadRetry(file, identity, randomUUID());
  assert.deepEqual(authorized, report);
  fail = false;
  assert.equal(await qualifyWindows(run, authorized, () => {}), 0);
  assert.deepEqual(runs, ["typecheck", "build", "test:package", "test:windows", "smoke", "smoke:merge", "smoke"]);
  await assert.rejects(loadRetry(file, identity, randomUUID()));
});

test("qualification retries only the failed smoke and retains every passed gate", async () => {
  const { qualifyWindows } = await import("../scripts/windows-qualification-runner.mjs");
  const prior = {
    id: "previous", checks: { typecheck: 0, build: 0, "test:package": 0, "test:windows": 0, smoke: 0, "smoke:merge": 1 },
  };
  const retried: string[] = [];
  const retained: string[] = [];
  const result = await qualifyWindows(
    async scope => { retried.push(scope); return 0; },
    prior, scope => retained.push(scope),
  );
  assert.equal(result, 0);
  assert.deepEqual(retried, ["smoke:merge"]);
  assert.deepEqual(retained, ["typecheck", "build", "test:package", "test:windows", "smoke"]);
});


test("a release cannot claim a passed Windows budget without complete timing and coverage", async () => {
  const { assertReleaseBudget } = await import("../scripts/release-package.mjs");
  const { limitMs } = await budgetHelpers();
  const ok = { version:"0.25.5", elapsedMs:limitMs-1, limitMs, workers:4, completedFiles:3,
    counts:{total:4,passed:3,skipped:1,cancelled:0,failed:0,todo:0}, outstanding:[], active:[], pending:[],
    reportSha256:"sha256:"+"a".repeat(64) };
  assert.doesNotThrow(()=>assertReleaseBudget(ok));
  for(const change of [{elapsedMs:limitMs},{limitMs:limitMs+1},{elapsedMs:undefined},{outstanding:["smoke"]},
    {version:"0.26.0",counts:{...ok.counts,failed:1}}, {version:"1.0.0",workers:0},{reportSha256:null}])
    assert.throws(()=>assertReleaseBudget({...ok,...change}),/budget/);
  assert.doesNotThrow(()=>assertReleaseBudget({version:"0.25.4"}));
});

test("qualification keeps an overrun visible instead of predicting zero remaining", async () => {
  const { qualificationSnapshot } = await budgetHelpers();
  const active = [{ file: "late.test.ts", startedAt: 100, expectedMs: 400 }];
  const report = qualificationSnapshot({ workers: 2, active, pending: ["next.test.ts"],
    pendingWeights: { "next.test.ts": 20 } }, 800);
  assert.equal(report.estimatedRemainingMs, null);
  assert.deepEqual(report.overdueFiles, [{ file: "late.test.ts", overrunMs: 300 }]);
  assert.equal(qualificationSnapshot({ workers: 1, active }, 500).estimatedRemainingMs, null);
  assert.equal(qualificationSnapshot({ workers: 1, active: [] }, 500).estimatedRemainingMs, 0);
});

test("reserve shutdown inside the hard qualification deadline", async t => {
  const { startQualificationBudget } = await budgetHelpers();
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1000 });
  const stops: number[] = [];
  const budget = startQualificationBudget({
    carriedMs: 1_789_999, now: Date.now, onWarning() {},
    onExpiry: () => stops.push(budget.elapsed()),
  });
  t.after(() => budget.close());
  t.mock.timers.tick(1);
  assert.deepEqual(stops, [1_790_000]);
  assert.equal(budget.workExpired(), true);
  assert.equal(budget.expired(), false);
  t.mock.timers.tick(3309);
  assert.equal(budget.elapsed(), 1_793_309);
  assert.equal(budget.expired(), false);
  t.mock.timers.tick(6691);
  assert.equal(budget.expired(), true);
  assert.equal(stops.length, 1);
});
