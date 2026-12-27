import assert from "node:assert/strict";
import { readFile, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { MergeWorkflowStore } from "../src/merge-workflow.js";
import { readOnlyWorktreeStatus } from "../src/workspace.js";
import { git, oldAsset, newAsset, newFile, ok, fixture, interruptOnce } from "./fixtures/git-lfs-fastforward.js";

test("read-only target status distinguishes refreshed LFS file metadata from changed asset bytes", async t => {
  const f = await fixture(t);
  const tracked = path.join(f.target, "assets", "changed.uasset");
  const index = await git(f.target, "rev-parse", "--path-format=absolute", "--git-path", "index");
  const before = await readFile(index);
  await utimes(tracked, 1, 1);
  const clean = await readOnlyWorktreeStatus(f.target);
  assert.equal(clean.status, "");
  await writeFile(tracked, newAsset);
  await utimes(tracked, 1, 1);
  const dirty = await readOnlyWorktreeStatus(f.target);
  assert.equal(dirty.status, " M assets/changed.uasset\0");
  assert.deepEqual(await readFile(index), before);
  await assert.rejects(f.store.prep(f.args), /clean tracked index and worktree.*assets\/changed\.uasset/);
  assert.deepEqual(await readFile(tracked), newAsset);
});

test("fast-forward refuses an ignored user file that collides with an added LFS path", async t => {
  const f = await fixture(t), file = path.join(f.source, "assets", "ignored.uasset");
  await writeFile(file, newFile); await git(f.source, "add", "-f", "assets/ignored.uasset"); await git(f.source, "commit", "-m", "feat(test): add ignored asset");
  const userFile = path.join(f.target, "assets", "ignored.uasset"), original = Buffer.from("keep this local data");
  await writeFile(userFile, original);
  const ready = await f.store.prep(f.args);
  await assert.rejects(f.store.back({ merge_id: ready.merge_id, session_id: f.args.session_id }), /collision|existing|untracked|ignored/i);
  assert.deepEqual(await readFile(userFile), original); assert.equal(await git(f.target, "rev-parse", "HEAD"), f.oldHead);
  assert.deepEqual(await readFile(path.join(f.target, "assets", "changed.uasset")), oldAsset);
});

test("an LFS-configured repository with no matching files still uses safe fast-forward", async t => {
  const f = await fixture(t, true), ready = await f.store.prep(f.args);
  const merged = await f.store.back({ merge_id: ready.merge_id, session_id: f.args.session_id });
  assert.equal(merged.state, "merged");
  assert.equal(await git(f.target, "rev-parse", "HEAD"), f.newHead);
  assert.equal(await readFile(path.join(f.target, "normal.txt"), "utf8"), "new\n");
});

for (const metadata of ["config", "attributes", "exclude"] as const) {
  test(`target ${metadata} edits after preparation are preserved and block recovery`, async t => {
    const f = await fixture(t), ready = await f.store.prep(f.args);
    interruptOnce(f.store, "prepared");
    await assert.rejects(f.store.back({ merge_id: ready.merge_id, session_id: f.args.session_id }), /simulated interruption/);
    let changedFile: string;
    if (metadata === "config") {
      await git(f.target, "config", "core.autocrlf", "true");
      changedFile = path.join(f.target, ".git", "config");
    } else {
      changedFile = path.join(f.target, ".git", "info", metadata);
      await writeFile(changedFile, "# changed by user\n");
    }
    const bytes = await readFile(changedFile), resumed = new MergeWorkflowStore(f.data, async () => ok);
    await assert.rejects(resumed.back({ merge_id: ready.merge_id, session_id: f.args.session_id }), /config|metadata|attributes|exclude|changed|stale/i);
    assert.deepEqual(await readFile(changedFile), bytes); assert.equal(await git(f.target, "rev-parse", "HEAD"), f.oldHead);
    assert.deepEqual(await readFile(path.join(f.target, "assets", "changed.uasset")), oldAsset);
  });
}

test("fast-forward publishes a self-contained index when the target used a split index", async t => {
  const f = await fixture(t);
  await git(f.target, "update-index", "--split-index");
  assert.notEqual(await git(f.target, "rev-parse", "--shared-index-path"), "");
  const ready = await f.store.prep(f.args);
  const merged = await f.store.back({ merge_id: ready.merge_id, session_id: f.args.session_id });
  assert.equal(merged.state, "merged");
  assert.equal(await git(f.target, "rev-parse", "--shared-index-path"), "");
  assert.equal(await git(f.target, "status", "--porcelain"), "");
  assert.deepEqual(await readFile(path.join(f.target, "assets", "changed.uasset")), newAsset);
});
