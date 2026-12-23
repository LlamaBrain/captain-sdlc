import path from "node:path";
import { run } from "node:test";

const nativeTests = {
  "tests/git-lfs-stage.test.ts": [
    "Windows native symlink target preserves the bytes returned by readlink",
    "ordinary symlink staging records the link without following it",
    "an LFS-filtered symlink is refused without changing the index",
  ],
  "tests/git-lfs-fastforward.test.ts": [
    "Windows fast-forward creates nested directories with native inherited ACLs",
    "Windows refuses a changed staged directory ACL before publication",
    "Windows refuses a changed staged file ACL before publication",
    "Windows fast-forward preserves a custom ACL or refuses before publication",
    "Windows fast-forward uses destination-parent ACL for a newly added asset or refuses",
    "CAP-001 LFS stopped owner can recover its signed native index lock",
    "CAP-001 LFS stopped owner preserves a foreign byte-identical index lock",
  ],
  "tests/crash-session-continuity.test.ts": [
    "real OS client identity distinguishes a live process from that exact process after exit",
    "OS capture rejects MCP host identity and malformed client ownership",
  ],
  "tests/hooks.test.ts": ["mutation hook rejects an existing target symlink and a junction ancestor"],
};

function resultKey({ file, name }) {
  return `${file}\0${name}`;
}

export function verifyNativeWindowsCoverage(required, outcomes, summary) {
  const expected = new Map(required.map(item => [resultKey(item), item]));
  const passed = new Set();
  for (const item of outcomes) {
    const key = resultKey(item);
    if (item.outcome !== "passed") throw new Error(`${item.file} – ${item.name} ${item.outcome}`);
    if (!expected.has(key)) throw new Error(`Unexpected Windows case ${item.file} – ${item.name}`);
    if (passed.has(key)) throw new Error(`${item.file} – ${item.name} was reported twice`);
    passed.add(key);
  }
  for (const [key, item] of expected) {
    if (!passed.has(key)) throw new Error(`Missing Windows case ${item.file} – ${item.name}`);
  }
  const counts = summary?.counts;
  if (!summary?.success || counts?.tests !== required.length || counts?.passed !== required.length ||
      counts.failed || counts.skipped || counts.todo || counts.cancelled) {
    throw new Error("The Windows test summary does not account for every required case exactly once.");
  }
}

if (import.meta.main) {
  if (process.platform !== "win32") throw new Error("This qualification requires a native Windows runner.");
  const root = path.resolve(import.meta.dirname, "..");
  const required = Object.entries(nativeTests).flatMap(([file, names]) => names.map(name => ({ file, name })));
  const options = {
    files: Object.keys(nativeTests).map(file => path.join(root, file)),
    testNamePatterns: required.map(({ name }) => new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`)),
    execArgv: ["--import", "tsx"],
    concurrency: 4,
  };
  const outcomes = [];
  let summary;
  for await (const { type, data } of run(options)) {
    if (type === "test:summary" && !data.file) summary = data;
    if (type !== "test:pass" && type !== "test:fail") continue;
    if (type === "test:pass" && data.details?.type !== "test") continue;
    const file = data.file ? path.relative(root, data.file).split(path.sep).join("/") : "test runner";
    let outcome = "passed";
    if (type === "test:fail") {
      outcome = "failed";
      if (data.details?.error) console.error(data.details.error);
    } else if (data.skip) outcome = "skipped";
    else if (data.todo) outcome = "todo";
    outcomes.push({ file, name: data.name, outcome });
    console.log(`${outcome}: ${file} – ${data.name}`);
  }
  verifyNativeWindowsCoverage(required, outcomes, summary);
}
