import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { inventoryRecoveryRoots } from "../src/recovery-inventory.js";
import { git } from "../src/workspace.js";

test("bounded alternate roots account for legacy Git, duplicate exact patches, missing proof and inaccessible roots", async t => {
  const base = await realpath(await mkdtemp(path.join(tmpdir(), "captain-recovery-inventory-")));
  t.after(async () => {
    assert.equal(path.dirname(base), await realpath(tmpdir()));
    assert.ok(path.basename(base).startsWith("captain-recovery-inventory-"));
    await rm(base, { recursive: true });
  });
  const one = path.join(base, "mounted-one"), two = path.join(base, "mounted-two"), missing = path.join(base, "missing");
  const legacy = path.join(one, "older-work"), firstArchive = path.join(one, "evidence"), secondArchive = path.join(two, "evidence");
  await Promise.all([mkdir(legacy, { recursive: true }), mkdir(firstArchive, { recursive: true }), mkdir(secondArchive, { recursive: true })]);
  await git(["init", "-b", "legacy"], legacy);
  await git(["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "--allow-empty", "-m", "legacy only"], legacy);
  const legacyHead = await git(["rev-parse", "HEAD"], legacy);
  const patch = "fixture patch\n", patchSha = createHash("sha256").update(patch).digest("hex");
  const manifest = { files: [{ path: "history.patch", bytes: Buffer.byteLength(patch), sha256: patchSha },
    { path: "required.tap", bytes: 12, sha256: "a".repeat(64) }] };
  for (const archive of [firstArchive, secondArchive]) {
    await writeFile(path.join(archive, "manifest.json"), JSON.stringify(manifest));
    await writeFile(path.join(archive, "history.patch"), patch);
  }
  const first = await inventoryRecoveryRoots([one, two, missing]);
  const second = await inventoryRecoveryRoots([two, missing, one]);
  assert.deepEqual(first.items, second.items);
  assert.ok(first.items.some(item => item.kind === "git" && item.head === legacyHead && item.state === "ownership-unverified"));
  const patches = first.items.filter(item => item.kind === "archive_file" && item.state === "verified");
  assert.equal(patches.length, 2);
  assert.equal(patches[0].evidence_id, patches[1].evidence_id);
  assert.equal(first.items.filter(item => item.state === "missing").length, 2);
  assert.ok(first.roots.some(root => root.path === missing && root.state === "inaccessible"));
});
