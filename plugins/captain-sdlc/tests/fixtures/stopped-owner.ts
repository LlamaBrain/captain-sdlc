import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import type { TestContext } from "node:test";
import { promisify } from "node:util";

const exec = promisify(execFile);

export async function stoppedOwnerPid(t: TestContext) {
  if (process.platform !== "win32") {
    const result = await exec(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { windowsHide: true });
    return Number(result.stdout);
  }
  // A retained native handle prevents Windows recycling this exited PID during Git-heavy setup.
  const script = [
    "$ErrorActionPreference = 'Stop'", "$owner = $null", "try {",
    "$start = New-Object System.Diagnostics.ProcessStartInfo",
    "$start.FileName = $env:CAPTAIN_TEST_NODE",
    "$start.Arguments = '-e \"process.exit(0)\"'",
    "$start.UseShellExecute = $false", "$start.CreateNoWindow = $true",
    "$owner = [System.Diagnostics.Process]::Start($start)", "$handle = $owner.Handle",
    "$owner.WaitForExit()", "[Console]::Out.WriteLine($owner.Id)", "[Console]::Out.Flush()",
    "[Console]::In.ReadLine() | Out-Null", "} finally { if ($null -ne $owner) { $owner.Dispose() } }",
  ].join("; ");
  const keeper = spawn("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script], { windowsHide: true, env: { ...process.env, CAPTAIN_TEST_NODE: process.execPath }, stdio: ["pipe", "pipe", "pipe"] });
  const closed = once(keeper, "close");
  t.after(async () => {
    const timeout = setTimeout(() => { keeper.kill(); }, 10_000);
    try { if (!keeper.stdin.destroyed) keeper.stdin.end("\n"); await closed; }
    finally { clearTimeout(timeout); }
  });
  let output = "", errors = "";
  keeper.stderr.on("data", value => { errors += value; });
  return await new Promise<number>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("stopped-process handle keeper readiness timed out: " + errors)), 30_000);
    const fail = (error: Error) => { clearTimeout(timeout); reject(error); };
    keeper.stdout.on("data", value => {
      output += value;
      const match = /^([0-9]+)\r?\n/.exec(output);
      if (match) { clearTimeout(timeout); resolve(Number(match[1])); }
    });
    keeper.once("error", fail);
    keeper.once("close", () => fail(new Error("stopped-process handle keeper exited before readiness: " + errors)));
  });
}
