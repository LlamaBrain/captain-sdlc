import { once } from "node:events";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { formatLfsPointer } from "../src/lfs.js";

test("fixed LFS retirement filter command quotes its two trusted paths and rejects Git expansions", async () => {
  const { retirementLfsFilterCommand } = await import("../src/workspace.js");
  const executable = process.platform === "win32" ? "C:\\Program Files\\node.exe" : "/Program Files/node";
  const script = process.platform === "win32" ? "C:\\Captain's plugin\\clean.mjs" : "/Captain's plugin/clean.mjs";
  const prefix = process.platform === "win32" ? "C:" : "";
  const node = prefix + "/Program Files/node" + (process.platform === "win32" ? ".exe" : "");
  assert.equal(retirementLfsFilterCommand(executable, script), "'" + node + "' '" + prefix + "/Captain'\\''s plugin/clean.mjs'");
  assert.throws(() => retirementLfsFilterCommand(executable + "%f", script), /percent character/i);
  assert.throws(() => retirementLfsFilterCommand(executable, script + "%f"), /percent character/i);
});

test("fixed LFS retirement formatter hashes pointer-shaped payloads and rejects invalid requests", async () => {
  const script = fileURLToPath(new URL("../scripts/lfs-retirement-clean.mjs", import.meta.url));
  const content = formatLfsPointer({ oid: "a".repeat(64), size: 22 });
  const packets = (...values: Array<Buffer | string | null>) => Buffer.concat(values.flatMap(value => {
    if (value === null) return [Buffer.from("0000")];
    const bytes = Buffer.from(value);
    return [Buffer.from((bytes.length + 4).toString(16).padStart(4, "0")), bytes];
  }));
  const run = async (input: Buffer) => {
    const child = spawn(process.execPath, [script], { windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
    const bound = once(child, "close"), output: Buffer[] = [];
    child.stdout.on("data", chunk => output.push(chunk));
    child.stdin.end(input);
    return { status: await bound, output: Buffer.concat(output) };
  };
  const opening = ["git-filter-client\n", "version=2\n", null, "capability=clean\n", null];
  const result = await run(packets(...opening, "command=clean\n", "pathname=unused %f\n", null,
    content.subarray(0, 16), content.subarray(16), null));
  assert.deepEqual(result.status, [0, null]);
  const expected = formatLfsPointer({ oid: createHash("sha256").update(content).digest("hex"), size: content.length });
  assert.deepEqual(result.output, packets("git-filter-server\n", "version=2\n", null, "capability=clean\n", null,
    "status=success\n", null, expected, null, null));
  for (const input of [Buffer.from("0003"), Buffer.from("ffff"), packets(...opening, "command=smudge\n", null)]) {
    const refused = await run(input);
    assert.deepEqual(refused.status, [1, null]);
    assert.equal(refused.output.includes(Buffer.from("status=success\n")), false);
  }
});
