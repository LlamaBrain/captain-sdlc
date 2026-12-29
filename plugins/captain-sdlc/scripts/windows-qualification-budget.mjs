import { execFile } from "node:child_process";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";

export const warningMs = 25 * 60_000;
export const limitMs = 30 * 60_000;
const graceMs = 3_000;
const reapMs = 5_000;
// The runner owns teardown and the final evidence write inside the wall clock.
export const workLimitMs = limitMs - graceMs - reapMs - 2_000;

// Includes setup and, on an explicit retry, time already spent on the same candidate.
// Use a monotonic clock after sampling the caller's wall-clock start exactly once.
export function elapsedBeforeLaunch(value, epoch = Date.now(), uptime = performance.now()) {
  if (value === undefined) return uptime;
  const start = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(start) || start > epoch)
    throw new Error("CAPTAIN_QUALIFICATION_STARTED_MS must be an epoch millisecond timestamp in the past");
  return Math.max(uptime, epoch - start);
}

export function startQualificationBudget({ now = () => performance.now(), carriedMs = 0, onWarning, onExpiry }) {
  const start = now();
  const elapsed = () => Math.ceil(carriedMs + now() - start);
  const warning = setTimeout(onWarning, Math.max(0, warningMs - elapsed()));
  const expiry = setTimeout(onExpiry, Math.max(0, workLimitMs - elapsed()));
  return {
    elapsed,
    workExpired: () => elapsed() >= workLimitMs,
    expired: () => elapsed() >= limitMs,
    close() { clearTimeout(warning); clearTimeout(expiry); },
  };
}

// A local process-lifetime slot shared by independent Windows worktrees.
// No mutable lock file in a checkout, no daemon and no PID-reuse cleanup.
export async function acquireQualificationLock(scope = "windows") {
  const name = "captain-qualification-" + scope;
  const address = process.platform === "win32" ? "\\\\.\\pipe\\" + name :
    process.platform === "linux" ? "\0" + name : path.join(tmpdir(), name);
  const server = createServer(socket => socket.destroy());
  await new Promise((resolve, reject) => {
    server.once("error", error => reject(error.code === "EADDRINUSE"
      ? new Error("A Captain package test or qualification is already running. Wait for its result.") : error));
    server.listen(address, resolve);
  });
  return () => new Promise(resolve => server.close(resolve));
}

export function qualificationSnapshot(progress = {}, epoch = Date.now()) {
  const { workers, counts, estimatedRemainingMs, pending = [], completed = [], active = [] } = progress;
  const activeElapsedMs = active.map(worker => Math.max(0, epoch - worker.startedAt));
  // Estimate the longest pending chain with the same assignment order as the
  // scheduler. This is advisory, never a reason to extend the deadline.
  const lanes = Array.from({ length: workers ?? 0 }, (_, i) => ({
    ms: Math.max(0, (active[i]?.expectedMs ?? 0) - (activeElapsedMs[i] ?? 0)),
    files: active[i] ? [active[i].file] : [],
  }));
  for (const file of pending) {
    if (!lanes.length) break;
    const lane = lanes.reduce((a, b) => a.ms <= b.ms ? a : b);
    lane.ms += progress.pendingWeights?.[file] ?? 0;
    lane.files.push(file);
  }
  // An active file past its estimate has no defensible time remaining.
  // Name it explicitly, including while there is work queued on other lanes.
  const overdueFiles = active.flatMap(({ file, expectedMs }, index) =>
    activeElapsedMs[index] >= expectedMs ? [{ file, overrunMs: activeElapsedMs[index] - expectedMs }] : []);
  const tail = lanes.sort((a, b) => b.ms - a.ms)[0];
  return {
    workers, counts, pending, active, activeElapsedMs,
    overdueFiles,
    estimatedRemainingMs: overdueFiles.length ? null : tail?.ms ?? estimatedRemainingMs,
    estimatedCriticalPath: tail?.files ?? [],
    completedFiles: completed.length,
    slowest: [...completed].sort((a, b) => b.durationMs - a.durationMs).slice(0, 10),
  };
}

// The package worker also receives a cooperative AbortSignal via its .cancel
// file. npm and the Windows command shim each own descendants. Reap only the
// process tree we spawned, and only while its root is still running.
export function stopOwnedTree(child, cooperative) {
  const alive = () => child.pid && child.exitCode === null && child.signalCode === null;
  function stop(force) {
    if (!alive()) return;
    if (process.platform === "win32") {
      execFile(path.join(process.env.SystemRoot, "System32/taskkill.exe"),
        ["/T", "/PID", String(child.pid), ...(force ? ["/F"] : [])],
        { windowsHide: true, timeout: reapMs }, error => {
          if (force && error && alive()) {
            console.error("Could not reap the entire qualification tree", child.pid, error.message);
            child.kill();
          }
        });
    } else {
      try { process.kill(-child.pid, force ? "SIGKILL" : "SIGTERM"); }
      catch (error) { if (error.code !== "ESRCH") console.error(error.message); }
    }
  }
  if (!cooperative) stop(false);
  const fallback = setTimeout(() => stop(true), graceMs);
  child.once("close", () => clearTimeout(fallback));
}
