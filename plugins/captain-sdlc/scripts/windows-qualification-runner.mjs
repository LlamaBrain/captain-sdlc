import { spawn, execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { watch, linkSync, statSync, unlinkSync, closeSync, existsSync, globSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath } from "node:fs/promises";
import { availableParallelism } from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual, parseArgs, promisify } from "node:util";
import { windowsTestWorkers } from "./package-test-runner.mjs";
import { packageIdentity, qualificationChecks, sha256 } from "./release-package.mjs";
import { acquireQualificationLock, elapsedBeforeLaunch, limitMs, workLimitMs, qualificationSnapshot,
  startQualificationBudget, stopOwnedTree } from "./windows-qualification-budget.mjs";
import { loadRetry, retainFailure } from "./windows-qualification-recovery.mjs";

const exec = promisify(execFile);
const packageGate = "test:package";
const scratch = path.resolve("Temp/automation-scratch");

export function windowsQualificationEnvironment(environment, capacity) {
  return {
    ...environment,
    CAPTAIN_TEST_WORKERS: environment.CAPTAIN_TEST_WORKERS ?? String(windowsTestWorkers(capacity)),
    CAPTAIN_TEST_ORDER: environment.CAPTAIN_TEST_ORDER ?? "duration",
  };
}

export async function qualifyWindows(execute, previous, retain) {
  const run = scope => {
    if (previous?.checks[scope] !== 0) return execute(scope);
    retain(scope);
    return 0;
  };
  for (const prerequisite of ["typecheck", "build"]) {
    const status = await run(prerequisite);
    if (status !== 0) return status;
  }
  // Separate fixtures and log files. The feature gate owns its isolated workers. Merge smokes remain ordered.
  const statuses = await Promise.all(qualificationChecks.slice(2).map(run));
  return statuses.find(status => status !== 0) ?? 0;
}

// Signed feature proof owns build, package, feature smoke and typecheck.
// Progress creation is the barrier after the signed build. Keep the launcher
// and merge smoke off the critical path without compiling the package again.
export async function qualifySigned(execute, started) {
  let settled = false;
  const proof = execute("signed-proof").finally(() => { settled = true; });
  while (!settled && !started()) await new Promise(resolve => setTimeout(resolve, 200));
  if (!started()) return (await proof) || 1;
  const results = await Promise.all([proof, execute("test:windows"), execute("smoke:merge")]);
  return results.find(code => code !== 0) ?? 0;
}

export function assertPackageCoverage(progress, files) {
  const counts = progress?.counts;
  const actual = progress?.completed?.map(item => path.normalize(item.file)).sort();
  if (!files.length || !counts || counts.total < 1 || counts.failed !== 0 || counts.cancelled !== 0 ||
      counts.total !== counts.passed + counts.skipped + counts.todo ||
      progress.active?.length !== 0 || progress.pending?.length !== 0 ||
      !isDeepStrictEqual(actual, files.map(file => path.normalize(file)).sort())) {
    throw new Error("Incomplete package test coverage. Retain the TAP and inspect failed, filtered or missing files.");
  }
}

async function cleanHead(receiptPath, signal) {
  const git = async (...args) => (await exec("git", ["--no-optional-locks", ...args],
    { windowsHide: true, timeout: 30_000, signal })).stdout.trim();
  const checkout = await git("rev-parse", "--show-toplevel");
  const output = await realpath(path.dirname(receiptPath));
  const relative = path.relative(checkout, output);
  if (!path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(".." + path.sep))
    throw new Error("Retain release receipts outside the qualification checkout");
  if (await git("status", "--porcelain", "--", ".")) {
    throw new Error("A release qualification receipt requires a clean committed plugin directory");
  }
  return git("rev-parse", "HEAD");
}

function childEnvironment(id, workers) {
  const env = process.platform === "win32" ? windowsQualificationEnvironment(process.env, workers) : { ...process.env };
  for (const key of ["CAPTAIN_QUALIFICATION_STARTED_MS", "CAPTAIN_QUALIFICATION_RECEIPT", "CAPTAIN_QUALIFICATION_RETRY", "CAPTAIN_TEST_PROGRESS"])
    delete env[key];
  env.CAPTAIN_QUALIFICATION_PRODUCER = id;
  if (process.platform === "win32") {
    // npm prepends its local bin paths again for each run. Keep Node reachable
    // in nested cmd.exe even when the host's PATH is near its length limit.
    const key = Object.keys(env).find(k => k.toLowerCase() === "path") ?? "PATH";
    const inherited = (env[key] ?? "").split(";").filter(p => p && !/[/\\]node_modules[/\\]\.bin$/i.test(p));
    env[key] = [...new Set([path.dirname(process.execPath), ...inherited])].join(";");
  }
  return env;
}

function readProgress(file) {
  try { return JSON.parse(readFileSync(file, "utf8")); }
  catch { return undefined; } // Never accepted for a complete Windows package gate.
}

const save = (file, value) => writeFileSync(file, JSON.stringify(value, null, 2) + "\n", { flag: "wx" });

// Write outside the public name. A colliding destination is never overwritten.
export function publishReceipt(destination, receipt, withinBudget) {
  const staged = destination + "." + randomUUID() + ".tmp";
  save(staged, receipt);
  try {
    if (!withinBudget()) return false;
    linkSync(staged, destination);
    if (withinBudget()) return true;
    const original = statSync(staged, { bigint: true }), published = statSync(destination, { bigint: true });
    if (original.dev === published.dev && original.ino === published.ino) unlinkSync(destination);
    return false;
  } finally {
    unlinkSync(staged);
  }
}

// Telemetry stays outside the proof path. Only the owner of this exact
// qualification may receive a notice; a snapshot cannot nominate a recipient.
export function observeQualification(directory, { attempt, producer, candidate, owner }, notify) {
  const binding = { attempt, producer, candidate, owner };
  const matches = source => source && Object.keys(binding).every(key => source[key] === binding[key]);
  const progressFile = path.join(directory, "progress.json");
  const reportFile = path.join(directory, "report.json");
  const diagnosis = path.join(directory, "diagnosis.json");
  const settlement = path.join(directory, "diagnosis-result.json");
  const once = (file, record) => {
    try { return publishReceipt(file, record, () => true); }
    catch (error) { if (error.code === "EEXIST") return false; throw error; }
  };

  const pending = path.join(directory, "provisional.json");
  function firstFailure(progress) {
    if (!matches(progress) || !Array.isArray(progress.completed) || !Number.isSafeInteger(progress.snapshotAt)) return;
    const index = progress.completed.findIndex(entry => entry?.passed === false && !entry.cancelled &&
      Number.isSafeInteger(entry.observedAt) && entry.observedAt > 0 && entry.observedAt <= progress.snapshotAt &&
      typeof entry.file === "string" && /^tests[\\/][a-z0-9_-]+\.test\.ts$/i.test(entry.file));
    if (index < 0) return;
    const { file, observedAt } = progress.completed[index];
    return { ...binding, kind:"provisional", action:"diagnose-read-only",
      evidence:"progress.json#/completed/" + index, file:file.replaceAll("\\", "/"), observedAt };
  }

  const stopped = () => existsSync(progressFile + ".cancel") || existsSync(reportFile) || existsSync(diagnosis);
  function observe(progress, current = () => progress) {
    if (stopped()) return false;
    const notice = firstFailure(progress);
    if (!notice) return false;
    if (!once(pending, notice) && !isDeepStrictEqual(readProgress(pending), notice)) return false;

    // Recovery may redeliver a pending notice. The existing parent reads the
    // current progress, never test output or a path supplied by the worker.
    // A lost acknowledgement after the atomic receipt cannot repeat the effect.
    const receive = () => {
      if (stopped()) return false;
      const startedAt = Date.now();
      const live = current();
      if (!isDeepStrictEqual(firstFailure(live), notice)) return false;
      const draining = Array.isArray(live.active) && live.active.length > 0;
      const orderedFailureVisible = live.counts?.failed > 0;
      if (stopped()) return false;
      return once(diagnosis, { ...notice, startedAt, draining, orderedFailureVisible });
    };
    notify(notice, receive);
    return existsSync(diagnosis);
  }

  function reconcile(report) {
    const notice = firstFailure(report?.progress);
    const receipt = readProgress(diagnosis);
    const stage = report?.stages?.["signed-proof"];
    if (!notice || report.kind !== "captain-windows-performance" || report.schemaVersion !== 1 ||
        report.id !== attempt || report.identity?.sourceHead !== candidate ||
        !Number.isSafeInteger(stage?.status) || stage.status === 0 ||
        !["failed", "invalidated", "interrupted", "performance-failure"].includes(report.state) ||
        !isDeepStrictEqual(readProgress(pending), notice) || !Number.isSafeInteger(receipt?.startedAt) ||
        !Object.keys(notice).every(key => receipt[key] === notice[key])) return false;
    // Failure reports settle this observation only. They are never signed
    // qualification receipts, release decisions or permission to start a retry.
    return once(settlement, { ...binding, file:notice.file, state:report.state,
      authority:"performance-report-only", reconciledAt:Date.now(), evidence:"report.json" });
  }

  // Re-read durable state on attach and after missed or coalesced notifications.
  // Diagnostic I/O errors have no authority to abort a worker or grant proof.
  function follow() {
    let warned = false, closed = false;
    function refresh() {
      if (closed) return;
      try {
        if (existsSync(reportFile)) reconcile(readProgress(reportFile));
        else if (!stopped()) observe(readProgress(progressFile), () => readProgress(progressFile));
      } catch {
        if (!warned) console.error("Qualification diagnosis unavailable. Inspect the retained progress.");
        warned = true;
      }
    }
    let watcher;
    try {
      watcher = watch(directory, { persistent:false }, (_, file) => {
        if (!file || file === "progress.json" || file === "report.json") refresh();
      });
      watcher.on("error", () => watcher.close());
    } catch { /* Bounded reconciliation below still observes the same files. */ }
    const recovery = setInterval(refresh, 1000).unref();
    refresh();
    return () => {
      watcher?.close();
      clearInterval(recovery);
      refresh();
      closed = true;
    };
  }
  return { observe, reconcile, follow };
}

export async function runWindowsQualification(args = process.argv.slice(2)) {
  const began = performance.now();
  const setupMs = elapsedBeforeLaunch(process.env.CAPTAIN_QUALIFICATION_STARTED_MS);
  const { values: { retry, "signed-intent": signed } } = parseArgs({ args, options: { retry: { type: "string" }, "signed-intent": {type:"string"} } });
  const npm = process.env.npm_execpath;
  if (!npm) throw new Error("Run Windows qualification through npm run qualify:windows.");
  const id = randomUUID();
  const capacity = availableParallelism();
  const env = childEnvironment(id, capacity);
  const receiptPath = process.env.CAPTAIN_QUALIFICATION_RECEIPT;
  if (receiptPath && (!path.isAbsolute(receiptPath) || process.platform !== "win32" || existsSync(receiptPath))) {
    throw new Error("Use an unused absolute CAPTAIN_QUALIFICATION_RECEIPT path on Windows");
  }
  if (signed !== undefined && (!receiptPath || retry || !/^intent-[a-f0-9-]{36}$/.test(signed)))
    throw new Error("Use --signed-intent for one existing signed feature task. Retry a failed independent gate separately.");
  if (retry !== undefined && (!receiptPath || !path.isAbsolute(retry))) {
    throw new Error("Use --retry with an absolute report path and CAPTAIN_QUALIFICATION_RECEIPT");
  }
  if (process.platform === "win32" && (env.CAPTAIN_TEST_ORDER !== "duration" ||
      !/^[1-9]\d*$/.test(env.CAPTAIN_TEST_WORKERS) || Number(env.CAPTAIN_TEST_WORKERS) > windowsTestWorkers(capacity) ||
      /--test(?:-|\s|$)/.test(env.NODE_OPTIONS ?? "") || process.execArgv.length)) {
    throw new Error("Windows qualification requires the complete duration-ordered suite with bounded worker capacity");
  }
  const release = await acquireQualificationLock();
  let released = false;
  try {
    await mkdir(scratch, { recursive: true });
    const directory = await mkdtemp(path.join(scratch, "qualification-"));
    const reportFile = path.join(directory, "report.json");
    const progressFile = path.join(directory, "progress.json");
    const files = globSync("tests/*.test.ts");
    const controller = new AbortController();
    const { signal } = controller;
    let head, tree, identity, previous, closeObserver, observation;
    const identityOf = async () => ({
      ...await packageIdentity(process.cwd(), true, signal),
      sourceHead: head, node: process.version, npm: sha256(await readFile(npm, { signal })),
      platform: process.platform, arch: process.arch,
      lock: sha256(await readFile("package-lock.json", { signal })), files: sha256(JSON.stringify([...files].sort())),
    });
    const checks = {};
    const stages = {};
    const running = new Map();
    let halted;
    const progress = () => previous?.checks[packageGate] === 0 ? previous.progress : readProgress(progressFile);
    const timing = () => ({
      elapsedMs: budget.elapsed(), limitMs, workLimitMs, stages,
      priorRunsMs: previous?.elapsedMs ?? 0,
      // CAP-PERF-TEST PR #30 local Windows baselines, 19:02 and 20:12.
      baselineDeltaMs: [1_142_000, 1_212_000].map(ms => budget.elapsed() - ms),
      outstanding: qualificationChecks.filter(scope => checks[scope] !== 0),
      activeStages: Array.from(running, ([scope, item]) =>
        ({ scope, pid: item.child.pid, elapsedMs: Math.ceil(performance.now() - item.started) })),
      ...qualificationSnapshot(progress()),
    });
    function diagnostic(reason) {
      const partial = { id, reason, ...timing() };
      console.error(JSON.stringify(partial));
      try { save(path.join(directory, reason + ".json"), partial); }
      catch (error) { console.error("Could not retain diagnostic:", error.message); }
    }
    function stop(reason) {
      if (halted) return;
      halted = reason;
      controller.abort();
      try { diagnostic(reason); }
      finally {
        for (const [scope, { child }] of running) {
          if (scope === packageGate || scope === "signed-proof") {
            try { save(progressFile + ".cancel", { reason }); }
            catch (error) { console.error(error.message); }
          }
          stopOwnedTree(child, scope === packageGate || scope === "signed-proof");
        }
      }
    }
    const startBudget = () => startQualificationBudget({
      carriedMs: setupMs + (previous?.elapsedMs ?? 0) + performance.now() - began,
      onWarning: () => diagnostic("qualification-warning"),
      onExpiry: () => stop("performance-failure"),
    });
    let budget = startBudget();
    // Synchronous checks also cover overdue timers while the event loop is busy.
    function mayWork() {
      if (budget.workExpired()) stop("performance-failure");
      return !halted;
    }
    const interrupt = () => stop("interrupted");
    process.on("SIGINT", interrupt);
    process.on("SIGTERM", interrupt);
    async function run(scope) {
      if (!mayWork()) return 1;
      const started = performance.now();
      const log = path.join(directory, scope.replace(":", "-") + ".log");
      let descriptor, logSha256, status = 1;
      try {
        descriptor = openSync(log, "wx");
        const joined = scope === "signed-proof";
        const args = joined ? [path.join(import.meta.dirname, "signed-windows-proof.mjs"),signed,head,tree] : [npm,"run",scope];
        if (!mayWork()) return 1;
        const child = spawn(process.execPath, args, {
          env: joined ? { ...env, CAPTAIN_SIGNED_WINDOWS_PROGRESS:progressFile,
            CAPTAIN_QUALIFICATION_OBSERVATION:observation } :
            scope === packageGate ? { ...env, CAPTAIN_TEST_PROGRESS:progressFile } : env,
          windowsHide: true, detached: process.platform !== "win32",
          stdio: ["ignore", descriptor, descriptor],
        });
        running.set(scope, { child, started });
        const [code] = await once(child, "close");
        if (code === 0 && mayWork()) {
          const bytes = await readFile(log, { signal });
          logSha256 = sha256(bytes);
          if (joined) {
            assertPackageCoverage(progress(), files);
            const raw = bytes.toString("utf8");
            const proof = JSON.parse(raw.trim().split(/\\r?\\n/).at(-1));
            if (proof.producerId !== id || proof.intentId !== signed) throw new Error("Unexpected signed proof producer");
            for (const key of ["build","test:package","smoke","typecheck"]) {
              const gate = proof.gates[key];
              if (gate.head !== head || gate.tree !== tree || gate.exitCode !== 0 || gate.timing.producerId !== id)
                throw new Error("Signed gate mismatch for "+key);
              stages[key] = {durationMs:gate.timing.durationMs, status:gate.exitCode, log, logSha256, signedIntent:signed,
                revision:proof.revision, commandSha256:gate.commandSha256};
              checks[key] = gate.exitCode;
            }
          }
          if (scope === "build" && receiptPath) identity = await identityOf();
          if (scope === packageGate && process.platform === "win32") assertPackageCoverage(progress(), files);
        }
        status = code ?? 1;
      } catch (error) {
        console.error(scope, error.message);
      } finally {
        if (descriptor !== undefined) closeSync(descriptor);
        running.delete(scope);
      }
      if (!mayWork()) status = 1;
      stages[scope] = { durationMs: Math.ceil(performance.now() - started), status, log, logSha256 };
      console.log(JSON.stringify({ qualification_stage: scope, duration_ms: stages[scope].durationMs, exit_code: status, log }));
      if (scope === "signed-proof") return status;
      return checks[scope] = status;
    }
    try {
      console.log(JSON.stringify({ qualificationReport: reportFile, workers: env.CAPTAIN_TEST_WORKERS, limitMs }));
      try {
        if (receiptPath && mayWork()) head = await cleanHead(receiptPath, signal);
        if (signed && mayWork()) tree = (await exec("git", ["rev-parse","HEAD^{tree}"], { windowsHide: true, signal })).stdout.trim();
        if ((retry || signed) && mayWork()) identity = await identityOf();
        if (retry && mayWork()) {
          previous = await loadRetry(retry, identity, id);
          budget.close();
          budget = startBudget(); // Recompute from began, including authenticated prior time.
          if (previous.checks[packageGate] === 0) assertPackageCoverage(previous.progress, files);
        }
      } catch (error) {
        if (!halted) throw error;
      }
      if (signed && head && !halted) {
        const binding = { attempt:id, producer:id, candidate:head, owner:signed };
        observation = JSON.stringify(binding);
        closeObserver = observeQualification(directory, binding, (notice, receive) => {
          if (receive()) console.log(JSON.stringify(notice));
        }).follow();
      }
      const result = !mayWork() ? 1 : signed ? await qualifySigned(run, () => existsSync(progressFile)) : await qualifyWindows(run, previous, scope => {
        stages[scope] = { ...previous.stages[scope], retainedFrom: previous.id };
        checks[scope] = 0;
      });
      if (receiptPath && mayWork() && checks.build === 0) {
        try {
          if (await cleanHead(receiptPath, signal) !== head || !mayWork() || !isDeepStrictEqual(await identityOf(), identity))
            throw new Error("Qualification source or package changed during the run");
        } catch (error) {
          console.error(error.message);
          stop("invalidated");
        }
      }
      // All producers and identity checks have settled. Charge slot teardown
      // before recording the final elapsed time and publishing any receipt.
      await release();
      released = true;
      mayWork();
      const report = {
        schemaVersion: 1, kind: "captain-windows-performance", id, identity, checks,
        state: halted ?? (result ? "failed" : "passed"), previousReport: retry, progress: progress(), ...timing(),
      };
      save(reportFile, report);
      closeObserver?.();
      closeObserver = undefined;
      if (report.state === "failed" && identity && checks.build === 0 && await retainFailure(report)) {
        console.log("Retry failed gates only with npm run qualify:windows -- --retry", reportFile);
      }
      console.log(JSON.stringify({ reportFile, state: report.state, ...timing() }));
      mayWork();
      if (halted || result) return result || 1;
      if (receiptPath) {
        const receipt = {
          schemaVersion: 1, kind: "captain-windows-qualification", sourceHead: head,
          version: identity.version, packageSha256: identity.packageSha256,
          checks, completedAt: new Date().toISOString(), reportFile, reportSha256: sha256(readFileSync(reportFile)),
          ...timing(),
        };
        if (!mayWork()) return 1;
        if (!publishReceipt(receiptPath, receipt, () => !budget.expired())) stop("performance-failure");
      }
      return halted ? 1 : 0;
    } finally {
      closeObserver?.();
      budget.close();
      process.off("SIGINT", interrupt);
      process.off("SIGTERM", interrupt);
    }
  } finally {
    if (!released) await release();
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  process.exitCode = await runWindowsQualification();
}
