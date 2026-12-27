import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { MergeWorkflowStore } from "../src/merge-workflow.js";
import { git, newAsset, newFile, ok, fixture, interruptOnce } from "./fixtures/git-lfs-fastforward.js";

for (const phase of ["prepared", "file", "backup", "index-lock", "index", "ref"] as const) {
  test(`signed LFS fast-forward resumes after ${phase} interruption`, async t => {
    const f = await fixture(t), ready = await f.store.prep(f.args), interrupted = interruptOnce(f.store, phase);
    await assert.rejects(f.store.back({ merge_id: ready.merge_id, session_id: f.args.session_id }), /simulated interruption/);
    assert.equal(interrupted(), true);
    const resumed = new MergeWorkflowStore(f.data, async () => ok);
    const merged = await resumed.back({ merge_id: ready.merge_id, session_id: f.args.session_id });
    assert.equal(merged.state, "merged"); assert.equal(await git(f.target, "rev-parse", "HEAD"), f.newHead);
    assert.deepEqual(await readFile(path.join(f.target, "assets", "changed.uasset")), newAsset);
    assert.deepEqual(await readFile(path.join(f.target, "assets", "added.uasset")), newFile);
    await assert.rejects(readFile(path.join(f.target, "assets", "deleted.uasset")), (error: any) => error.code === "ENOENT");
    assert.equal(await readFile(path.join(f.target, "normal.txt"), "utf8"), "new\n");
  });
}
