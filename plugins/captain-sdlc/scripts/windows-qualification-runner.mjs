import { spawn } from "node:child_process";
import { once } from "node:events";
import { performance } from "node:perf_hooks";
import { pathToFileURL } from "node:url";

export async function qualifyWindows(run) {
  for (const prerequisite of ["typecheck", "test"]) {
    const status = await run(prerequisite);
    if (status !== 0) return status;
  }
  // These commands use separate synthetic fixtures and publish separate evidence.
  const statuses = await Promise.all(["test:windows", "smoke", "smoke:merge"].map(run));
  return statuses.find(status => status !== 0) ?? 0;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const npm = process.env.npm_execpath;
  if (!npm) throw new Error("Run Windows qualification through npm run qualify:windows.");
  process.exitCode = await qualifyWindows(async scope => {
    const started = performance.now();
    let status = 1;
    try {
      const child = spawn(process.execPath, [npm, "run", scope], { stdio: "inherit", windowsHide: true });
      const [exitCode] = await once(child, "close");
      status = exitCode ?? 1;
    } catch (error) {
      console.error(`${scope} qualification did not start`, error);
    }
    console.log(JSON.stringify({ qualification_stage: scope, duration_ms: performance.now() - started, exit_code: status }));
    return status;
  });
}
