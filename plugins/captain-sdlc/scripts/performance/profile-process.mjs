import { spawn, spawnSync } from "node:child_process";
import path from "node:path";

export function launchMeasurement(executable, args, timeoutMs, options) {
  const windows = process.platform === "win32";
  const child = spawn(executable, args, { ...options, detached: !windows, windowsHide: true });
  let stopReason;
  let launchError;
  let closed = false;
  const timer = setTimeout(() => stop("timeout"), timeoutMs);
  timer.unref();
  child.once("error", error => { launchError = error; });
  const finished = new Promise(resolve => child.once("close", (status, signal) => {
    closed = true;
    clearTimeout(timer);
    resolve({ status, signal, launchError, stopReason });
  }));

  function stop(reason) {
    if (closed || stopReason || child.exitCode !== null || child.signalCode !== null || child.pid === undefined) {
      return finished;
    }
    stopReason = reason;
    if (windows) {
      const systemRoot = process.env.SystemRoot;
      const result = systemRoot && spawnSync(path.join(systemRoot, "System32", "taskkill.exe"),
        ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true, timeout: 5000 });
      if (result?.status !== 0) child.kill();
    } else {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch (error) {
        if (error.code !== "ESRCH") child.kill("SIGKILL");
      }
    }
    return finished;
  }
  return { pid: child.pid, stop, finished };
}
