import { appendFileSync, lstatSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { impactReceipt, launcherTest, planPackageTests, testFiles, validateDocs } from "./qualification-impact.mjs";
export { planPackageTests };
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

function testConcurrency(workerOverride) {
  const workers = workerOverride === undefined ? 4 : Number(workerOverride);
  if ((workerOverride !== undefined && !/^\d+$/.test(workerOverride)) || !Number.isSafeInteger(workers) || workers < 1) {
    throw new Error("CAPTAIN_TEST_WORKERS must be a positive integer.");
  }
  return workers;
}

export function useDurationPriority({ platform, order, args, nodeArgs }) {
  return platform === "win32" && order === "duration" && args.length === 0 && nodeArgs.length === 0;
}

export function packageTestArguments(workerOverride, files, impact = false) {
  return [
    "--import", "tsx", "--test", `--test-concurrency=${testConcurrency(workerOverride)}`,
    "--test-reporter=tap", "--test-reporter=tap",
    "--test-reporter-destination=stdout",
    "--test-reporter-destination=Temp/automation-scratch/package-test.tap",
    ...(files || impact ? [
      "--test-reporter=" + new URL("./qualification-impact.mjs", import.meta.url).href,
      "--test-reporter-destination=Temp/automation-scratch/qualification-cases.ndjson",
    ] : []),
    ...(files === undefined ? ["tests/*.test.ts"] : testFiles(files)),
  ];
}

async function run(args) {
  const workers = process.env.CAPTAIN_TEST_WORKERS;
  const root = process.cwd();
  let files, plan;
  if (args[0] === "--impact") {
    const [, base, ...flags] = args;
    if (flags.some(flag => !["--full", "--prepare"].includes(flag))) throw new Error("Unknown impact option.");
    plan = await planPackageTests({ root, base, full: flags.includes("--full") });
    const record = JSON.stringify({ ...plan, checks: ["links", "examples", "formatting"].filter(() => plan.docs.length || plan.removedDocs.length),
      acceptance: "All selected cases must pass. An empty selection is inconclusive." });
    mkdirSync("Temp/automation-scratch", { recursive: true });
    appendFileSync("Temp/automation-scratch/qualification-impact.ndjson", record + "\n");
    console.log(record);
    if (plan.mode === "inconclusive") throw new Error(plan.reason);
    if (plan.docs.length || plan.removedDocs.length) await validateDocs(root, plan.docs, plan.removedDocs);
    if (plan.mode === "docs") return 0;
    if (plan.outstanding.length && (process.platform !== "win32" ||
        JSON.parse(readFileSync("package.json", "utf8")).scripts?.["test:windows"] !== "node --test " + launcherTest ||
        !lstatSync(launcherTest, { throwIfNoEntry: false })?.isFile() || realpathSync(launcherTest) !== path.resolve(launcherTest))) {
      throw new Error("Unresolved test:windows obligation. Require Windows and the declared launcher test.");
    }
    if (flags.includes("--prepare")) {
      const build = process.platform === "win32"
        ? spawnSync(process.env.ComSpec ?? "cmd.exe", ["/d", "/s", "/c", "npm run build"], { stdio: "inherit", windowsHide: true })
        : spawnSync("npm", ["run", "build"], { stdio: "inherit" });
      if (build.error) throw build.error;
      if (build.status !== 0) return build.status ?? 1;
    }
    if (plan.mode === "selected") files = testFiles(plan.files);
  } else if (args.length) files = testFiles(args);
  if (files) mkdirSync("Temp/automation-scratch", { recursive: true });
  if (files) for (const file of files) {
    if (!lstatSync(file, { throwIfNoEntry: false })?.isFile() || realpathSync(file) !== path.resolve(file)) {
      throw new Error("Missing or unsafe selected test file: " + file);
    }
  }
  if (useDurationPriority({ platform: process.platform, order: process.env.CAPTAIN_TEST_ORDER, args, nodeArgs: process.execArgv })) {
    const { runWindowsPackageTests } = await import("./windows-package-test-order.mjs");
    return runWindowsPackageTests(testConcurrency(workers));
  }
  const nodeArgs = packageTestArguments(workers, files, !!plan);
  if (plan?.outstanding.length) nodeArgs.push(launcherTest);
  const result = spawnSync(process.execPath, nodeArgs, { stdio: "inherit", windowsHide: true });
  if (result.error) throw result.error;
  if (args.length && (result.status === 0 || result.status === 1)) {
    const cases = readFileSync("Temp/automation-scratch/qualification-cases.ndjson", "utf8")
      .split("\n").filter(Boolean).map(line => JSON.parse(line));
    if (plan) console.log("CAPTAIN_IMPACT=" + JSON.stringify(await impactReceipt(plan, cases)));
    if (result.status !== 0) return result.status;
    const passed = new Set(cases.filter(item => item.ok).map(item => item.file));
    const required = files ?? [...plan.changedTests, ...(plan.outstanding.length ? [launcherTest] : [])];
    for (const file of required) if (!passed.has(file)) {
      throw new Error("Inconclusive selection: no passing cases in " + file);
    }
    // Node can count an empty file as a passing file-level subtest.
    const tap = readFileSync("Temp/automation-scratch/package-test.tap", "utf8");
    const entries = new Set([...tap.matchAll(/^ok \d+ - (.+)$/gm)].map(m => m[1].trim().replace(/\\+/g, "/")));
    if (!/^# pass [1-9]\d*$/m.test(tap) || files?.some(file => entries.has(file))) {
      throw new Error("Inconclusive selection: no passing cases or empty test entry.");
    }
  }
  return result.status ?? 1;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try { process.exitCode = await run(process.argv.slice(2)); }
  catch (error) { console.error(error.message); process.exitCode = process.argv.length > 2 ? 2 : 1; }
}
