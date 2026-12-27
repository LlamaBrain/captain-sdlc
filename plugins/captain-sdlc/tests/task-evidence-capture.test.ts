import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { readTaskEvidenceCapture } from "../src/task-evidence-capture.js";

test("capture reads only the exact selected verified bytes within a registered output root", async t => {
  const temporary = await realpath(tmpdir());
  const root = await mkdtemp(path.join(temporary, "captain-evidence-capture-"));
  t.after(async () => {
    const resolved = await realpath(root);
    assert.equal(path.dirname(resolved), temporary);
    assert.match(path.basename(resolved), /^captain-evidence-capture-[A-Za-z0-9]+$/);
    await rm(resolved, { recursive: true });
  });
  await mkdir(path.join(root, "reports"));
  await mkdir(path.join(root, "other"));
  const bytes = Buffer.from("compact fixture\n");
  await writeFile(path.join(root, "reports", "result.txt"), bytes);
  await writeFile(path.join(root, "other", "result.txt"), bytes);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const selected = { path: "proof/result.txt", sourcePath: "reports/result.txt", sha256, byteLength: bytes.length,
    mediaType: "text/plain", encoding: "utf-8", visibility: "private" as const, required: true };
  const policy = { sourceRoots: ["reports"], maxSelectedBytes: 100, maxRetainedBytes: 200 };
  assert.deepEqual((await readTaskEvidenceCapture(root, policy, [selected]))[0].bytes, bytes);
  await assert.rejects(() => readTaskEvidenceCapture(root, policy, [{ ...selected, sourcePath: "other/result.txt" }]), /registered evidence root/);
  await assert.rejects(() => readTaskEvidenceCapture(root, policy, [{ ...selected, sha256: "f".repeat(64) }]), /changed/);
  await assert.rejects(() => readTaskEvidenceCapture(root, { ...policy, maxSelectedBytes: 4 }, [selected]), /byte budget/);
  await symlink(path.join(root, "other"), path.join(root, "reports", "redirect"), "junction");
  await assert.rejects(() => readTaskEvidenceCapture(root, policy, [{ ...selected, sourcePath: "reports/redirect/result.txt" }]),
    /link|reparse/i);
});
