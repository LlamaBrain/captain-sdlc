import { prepareWorkers } from "./package-test-runner.mjs";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rename, writeFile } from "node:fs/promises";
import { availableParallelism } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

// Keep the signed smoke gate between package and typecheck. Only its independent
// disposable repositories overlap. Launch the longest measured producers first.
const jobs = [
  ["failed_begin", "failed-begin-mcp-smoke"],
  ["bookkeeping", "bookkeeping-mcp-smoke"],
  ["storage", "storage-mcp-smoke"],
  ["lfs", "lfs-mcp-smoke"],
  ["orphan_lease", "orphan-lease-mcp-smoke"],
  ["main", "mcp-smoke"],
];
const root = path.resolve(import.meta.dirname, "..");
const json = async file => JSON.parse(await readFile(file, "utf8"));
const digest = async () => createHash("sha256").update(await readFile(path.join(root, "dist/server.js"))).digest("hex");

export function assemble(parts, expected) {
  for (const [key] of jobs) {
    const item = parts[key];
    if (item?.status !== "green" || item.server_sha256 !== expected.server_sha256 ||
        ((["main", "storage", "lfs"].includes(key) || item.plugin_version !== undefined) &&
         item.plugin_version !== expected.plugin_version)) throw new Error("Missing or mismatched smoke evidence for " + key);
  }
  const {main, bookkeeping, orphan_lease, failed_begin, storage, lfs} = parts;
  if (main.smoke !== "mcp-objective-consent" || lfs.smoke !== "mcp-lfs" || !storage.mcp || !storage.ordinary)
    throw new Error("Unexpected feature smoke receipt type");
  return {...main, bookkeeping, orphan_lease, failed_begin, storage, lfs};
}

async function run() {
  if (process.platform === "win32") prepareWorkers();
  const expected = {plugin_version: (await json(path.join(root, "package.json"))).version, server_sha256: await digest()};
  const output = path.join(root, ".captain-proof");
  await mkdir(output, { recursive:true });
  if (path.relative(await realpath(output), output)) throw new Error("Unexpected smoke output directory");
  const stage = await mkdtemp(path.join(output, "feature-"));
  const queue = jobs.slice(), parts = {}, failures = [];
  async function worker() {
    while (queue.length && !failures.length) {
      const [key, script] = queue.shift();
      const dir = path.join(stage, key), start = Date.now();
      try {
        await mkdir(dir);
        await new Promise((resolve, reject) => {
          const child = spawn(process.execPath, [path.join(root, "scripts", script + ".mjs"), root, dir],
            {cwd:root, windowsHide:true, stdio:["ignore", "inherit", "inherit"]});
          child.once("error", reject);
          child.once("close", (code, signal) => code === 0 ? resolve() :
            reject(new Error(script + " failed with " + (signal ?? code))));
        });
        const separate = key === "storage" || key === "lfs";
        const value = await json(path.join(dir, separate ? script + ".json" : "smoke.json"));
        parts[key] = separate || key === "main" ? value : value[key];
      } catch (error) {
        failures.push(error);
      } finally {
        console.log(JSON.stringify({smoke:key, start, elapsedMs:Date.now()-start}));
      }
    }
  }
  await Promise.all(Array.from({length:Math.min(4, availableParallelism())}, worker));
  if (failures.length) throw new AggregateError(failures, "Feature smoke failed. Retained evidence in " + stage);
  const combined = assemble(parts, expected);
  if (await digest() !== expected.server_sha256 ||
      (await json(path.join(root, "package.json"))).version !== expected.plugin_version)
    throw new Error("Package changed during feature smoke");
  // The combined signed artifact is the last file published. No leaf can
  // truncate it or borrow a previous invocation's receipt.
  await writeFile(path.join(stage, "smoke.json"), JSON.stringify(combined,null,2)+"\n", {flag:"wx"});
  for (const key of ["storage", "lfs"]) {
    const name = key + "-mcp-smoke.json";
    await rename(path.join(stage, key, name), path.join(output, name));
  }
  await rename(path.join(stage, "smoke.json"), path.join(output, "smoke.json"));
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) await run();
