import { spawnSync } from "node:child_process";
import { mkdirSync, lstatSync, realpathSync, readFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { windowsTestWorkers } from "./package-test-runner.mjs";

function signedPackage(env, platform, args) {
  const progress = env.CAPTAIN_SIGNED_WINDOWS_PROGRESS;
  const root = fileURLToPath(new URL("../", import.meta.url));
  const directory = path.dirname(progress);
  const scratch = path.join(root, "Temp/automation-scratch");
  const workers = env.CAPTAIN_TEST_WORKERS;
  if (platform !== "win32" || args.length || env.NODE_OPTIONS || env.CAPTAIN_QUALIFICATION_RECEIPT ||
      env.CAPTAIN_QUALIFICATION_RETRY || env.CAPTAIN_TEST_PROGRESS || env.CAPTAIN_TEST_ORDER !== "duration" ||
      !/^[1-9]\d*$/.test(workers) || Number(workers) > windowsTestWorkers(availableParallelism()) ||
      !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(env.CAPTAIN_QUALIFICATION_PRODUCER) ||
      !/^[0-9a-f]{64}$/.test(env.CAPTAIN_SIGNED_WINDOWS_BUILD) ||
      path.relative(root, process.cwd()) || !path.isAbsolute(progress) || path.basename(progress) !== "progress.json" ||
      path.relative(scratch, path.dirname(directory)) || !/^qualification-[a-zA-Z0-9-]+$/.test(path.basename(directory)) ||
      path.relative(directory, realpathSync.native(directory)) || !lstatSync(directory).isDirectory() ||
      lstatSync(progress, { throwIfNoEntry: false }) ||
      JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")).name !== "@captain-sdlc/codex-plugin")
    throw new Error("Signed package testing requires a verified feature build, bounded Windows producer and fresh qualification directory");
}

// Standalone npm test builds first. The explicit test:package event follows
// the separate build gate. Both ticket forms retain signed Windows validation.
export function testRoute(env, platform, args) {
  if (env.CAPTAIN_SIGNED_WINDOWS_PROGRESS !== undefined) {
    signedPackage(env, platform, args);
    return "signed-package";
  }
  if (!env.CAPTAIN_QUALIFICATION_RECEIPT) return "development";
  if (platform !== "win32" || args.length || env.CAPTAIN_QUALIFICATION_PRODUCER)
    throw new Error("A Windows qualification ticket cannot be nested or filtered");
  return "qualification";
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const args = process.argv.slice(2);
  const prebuilt = process.env.npm_lifecycle_event === "test:package";
  if (prebuilt) {
    if (args.shift() !== "--prebuilt" || process.env.CAPTAIN_QUALIFICATION_RECEIPT)
      throw new Error("The prebuilt package gate cannot launch a nested release qualification");
    mkdirSync("Temp/automation-scratch", { recursive: true });
  }
  const route = testRoute(process.env, process.platform, args);
  if (route === "qualification") {
    const { runWindowsQualification } = await import("./windows-qualification-runner.mjs");
    const retry = process.env.CAPTAIN_QUALIFICATION_RETRY;
    process.exitCode = await runWindowsQualification(retry ? ["--retry", retry] : []);
  } else {
    const env = { ...process.env };
    if (route === "signed-package") {
      if (process.execArgv.length) throw new Error("A signed Windows ticket must run unfiltered");
      env.CAPTAIN_TEST_PROGRESS = env.CAPTAIN_SIGNED_WINDOWS_PROGRESS;
      delete env.CAPTAIN_SIGNED_WINDOWS_PROGRESS;
      delete env.CAPTAIN_SIGNED_WINDOWS_BUILD;
    }
    const run = argv => {
      const r = spawnSync(process.execPath, argv, { env, stdio: "inherit", windowsHide: true });
      if (r.error) throw r.error;
      return r.status ?? 1;
    };
    const build = !prebuilt && route === "development" ? run([process.env.npm_execpath, "run", "build"]) : 0;
    process.exitCode = build || run(["scripts/package-test-runner.mjs", ...args]);
  }
}
