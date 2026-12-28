import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

// The signed ticket invokes npm test. An explicit Windows release receipt
// upgrades that same invocation to the complete local qualification. Children
// use test:package and cannot enter this route recursively.
export function testRoute(env, platform, args) {
  if (!env.CAPTAIN_QUALIFICATION_RECEIPT) return "development";
  if (platform !== "win32" || args.length || env.CAPTAIN_QUALIFICATION_PRODUCER)
    throw new Error("A Windows qualification ticket cannot be nested or filtered");
  return "qualification";
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const args = process.argv.slice(2);
  if (testRoute(process.env, process.platform, args) === "qualification") {
    const { runWindowsQualification } = await import("./windows-qualification-runner.mjs");
    const retry = process.env.CAPTAIN_QUALIFICATION_RETRY;
    process.exitCode = await runWindowsQualification(retry ? ["--retry", retry] : []);
  } else {
    const run = argv => {
      const r = spawnSync(process.execPath, argv, { stdio: "inherit", windowsHide: true });
      if (r.error) throw r.error;
      return r.status ?? 1;
    };
    process.exitCode = run([process.env.npm_execpath, "run", "build"]) ||
      run(["scripts/package-test-runner.mjs", ...args]);
  }
}
