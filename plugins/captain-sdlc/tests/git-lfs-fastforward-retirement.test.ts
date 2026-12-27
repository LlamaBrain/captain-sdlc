import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, stat, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { cleanupRegisteredWorktrees, readWorktreeCleanupCompletion } from "../src/worktree-cleanup.js";
import { readWorktreeRegistration } from "../src/worktree-storage.js";
import { formatLfsPointer } from "../src/lfs.js";
import { git, newAsset, fixture } from "./fixtures/git-lfs-fastforward.js";

for (const scenario of ["healthy hydrated data", "edited hydrated data", "an index-hidden edit", "a dehydrated pointer", "a corrupt local object"] as const) {
  test(`LFS retirement handles ${scenario} without running the configured filter`, { timeout: 240_000 }, async t => {
    const f = await fixture(t, false, false, true);
    await git(f.target, "merge", "--ff-only", f.newHead);
    const common = path.resolve(await git(f.target, "rev-parse", "--path-format=absolute", "--git-common-dir"));
    const registration = await readWorktreeRegistration(f.data, common, f.source);
    assert.ok(registration);
    const asset = path.join(f.source, "assets", "changed.uasset");
    assert.deepEqual(await readFile(asset), newAsset);
    const edited = Buffer.from(newAsset);
    edited[0] ^= 0xff;
    const payload = scenario === "a dehydrated pointer" ? formatLfsPointer({ oid: createHash("sha256").update(newAsset).digest("hex"), size: newAsset.length })
      : scenario === "edited hydrated data" || scenario === "an index-hidden edit" ? edited : newAsset;
    if (scenario === "an index-hidden edit") await git(f.source, "update-index", "--assume-unchanged", "--", "assets/changed.uasset");
    if (payload !== newAsset) await writeFile(asset, payload);
    if (scenario === "a corrupt local object") {
      const oid = createHash("sha256").update(newAsset).digest("hex");
      await writeFile(path.join(common, "lfs", "objects", oid.slice(0, 2), oid.slice(2, 4), oid), edited);
    }
    // Force Git to inspect the hydrated asset rather than relying on its cached stat data.
    await utimes(asset, new Date(1000), new Date(1000));
    const proof = "artifacts/retirement-proof.json", proofBytes = Buffer.from('{"retirement":"verified"}\n');
    await mkdir(path.dirname(path.join(f.source, proof)));
    await writeFile(path.join(f.source, proof), proofBytes);
    const index = path.join(registration.git_dir, "index"), originalIndex = await readFile(index);
    const marker = path.join(f.container, "configured-filter-ran.txt"), sentinel = path.join(f.container, "sentinel.mjs");
    await writeFile(sentinel, `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(marker)}, "ran"); process.exit(23);\n`);
    const quote = (value: string) => "'" + value.replaceAll("\\", "/").replaceAll("'", "'\\''") + "'";
    const configured = `${quote(process.execPath)} ${quote(sentinel)}`;
    for (const role of ["clean", "smudge", "process"]) await git(f.target, "config", "--local", `filter.lfs.${role}`, configured);

    const cache = path.join(f.container, "optional-compile-cache");
    const currentCache = process.env.NODE_COMPILE_CACHE;
    process.env.NODE_COMPILE_CACHE = cache;
    let result;
    try {
      result = await cleanupRegisteredWorktrees(f.data, f.target, [{ registration, head: f.newHead, evidencePaths: [proof] }]);
    } finally {
      if (currentCache === undefined) delete process.env.NODE_COMPILE_CACHE;
      else process.env.NODE_COMPILE_CACHE = currentCache;
    }
    await assert.rejects(stat(marker), { code: "ENOENT" });
    await assert.rejects(stat(cache), { code: "ENOENT" });
    assert.equal(await git(f.target, "config", "--local", "filter.lfs.process"), configured);
    if (scenario === "healthy hydrated data") {
      assert.deepEqual(result.retained_worktrees, []);
      assert.deepEqual(result.removed_worktrees, [f.source]);
      const archive = result.evidence_root;
      assert.ok(archive);
      const [saved] = await readdir(archive);
      assert.deepEqual(await readFile(path.join(archive, saved, proof)), proofBytes);
    } else {
      assert.deepEqual(result.removed_worktrees, []);
      const blocker = {
        "edited hydrated data": /worktree must be clean/i,
        "an index-hidden edit": /worktree must be clean|assume-unchanged/i,
        "a dehydrated pointer": /LFS asset is not hydrated/i,
        "a corrupt local object": /Git LFS object.*(?:hash|size|mismatch|corrupt|integrity)/i,
      };
      assert.match(result.retained_worktrees[0]?.reason ?? "", blocker[scenario]);
      assert.equal(await readWorktreeCleanupCompletion(f.data, registration, f.newHead), undefined);
      assert.deepEqual(await readFile(index), originalIndex);
      assert.deepEqual(await readFile(path.join(f.source, proof)), proofBytes);
      assert.deepEqual(await readFile(asset), payload);
    }
  });
}
