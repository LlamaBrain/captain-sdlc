import assert from "node:assert/strict";
import { mkdir, readFile, readdir, rename, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { MergeWorkflowStore } from "../src/merge-workflow.js";
import { prepareLfsFastForward } from "../src/git-lfs-fastforward.js";
import { git as captainGit } from "../src/workspace.js";
import { git, newFile, ok, fixture, interruptOnce, nestedFixture } from "./fixtures/git-lfs-fastforward.js";

async function posixExistingParentFixture(t: TestContext, nested = false) {
  const f = await fixture(t, true), relative = nested ? "assets/Outer/Inner" : "assets";
  if (nested) await mkdir(path.join(f.target, ...relative.split("/")), { recursive: true });
  await mkdir(path.join(f.source, ...relative.split("/")), { recursive: true });
  await writeFile(path.join(f.source, ...relative.split("/"), "new.uasset"), newFile);
  await git(f.source, "add", `${relative}/new.uasset`); await git(f.source, "commit", "-m", "feat(test): add asset in existing directory");
  f.newHead = await git(f.source, "rev-parse", "HEAD");
  return f;
}

test("POSIX fast-forward refuses unjournaled new destination directories", { skip: process.platform === "win32" }, async t => {
  const f = await nestedFixture(t);
  await assert.rejects(prepareLfsFastForward(f.target, "main", f.oldHead, f.newHead, captainGit), /directory|parent|unsupported/i);
  await assert.rejects(stat(path.join(f.target, "Tools")), (error: any) => error.code === "ENOENT");
  await assert.rejects(stat(path.join(f.target, "Game")), (error: any) => error.code === "ENOENT");
  assert.equal(await git(f.target, "rev-parse", "HEAD"), f.oldHead);
});

test("POSIX recovery refuses a foreign replacement for an existing destination parent", { skip: process.platform === "win32" }, async t => {
  const f = await posixExistingParentFixture(t), ready = await f.store.prep(f.args); interruptOnce(f.store, "prepared");
  await assert.rejects(f.store.back({ merge_id: ready.merge_id, session_id: f.args.session_id }), /simulated interruption/);
  const original = path.join(f.target, "assets"), preserved = path.join(f.target, "assets-original");
  await rename(original, preserved); await mkdir(original);
  await assert.rejects(new MergeWorkflowStore(f.data, async () => ok).back({ merge_id: ready.merge_id, session_id: f.args.session_id }), /directory|parent|identity|changed|foreign/i);
  assert.deepEqual(await readdir(original), []); assert.deepEqual(await readdir(preserved), []);
  assert.equal(await git(f.target, "rev-parse", "HEAD"), f.oldHead);
});

test("POSIX recovery refuses an ancestor replacement even when its child directory survives", { skip: process.platform === "win32" }, async t => {
  const f = await posixExistingParentFixture(t, true), ready = await f.store.prep(f.args); interruptOnce(f.store, "prepared");
  await assert.rejects(f.store.back({ merge_id: ready.merge_id, session_id: f.args.session_id }), /simulated interruption/);
  const outer = path.join(f.target, "assets", "Outer"), preserved = path.join(f.target, "assets", "Outer-original");
  await rename(outer, preserved); await mkdir(outer); await rename(path.join(preserved, "Inner"), path.join(outer, "Inner"));
  await assert.rejects(new MergeWorkflowStore(f.data, async () => ok).back({ merge_id: ready.merge_id, session_id: f.args.session_id }), /directory|parent|identity|changed|foreign/i);
  assert.deepEqual(await readdir(path.join(outer, "Inner")), []); assert.deepEqual(await readdir(preserved), []);
  assert.equal(await git(f.target, "rev-parse", "HEAD"), f.oldHead);
});

test("POSIX refuses an ancestor identity change after index publication", { skip: process.platform === "win32" }, async t => {
  const f = await posixExistingParentFixture(t, true), ready = await f.store.prep(f.args);
  const outer = path.join(f.target, "assets", "Outer"), preserved = path.join(f.target, "assets", "Outer-original");
  (f.store as any).fastForwardCheckpoint = async (phase: string) => {
    if (phase !== "index") return;
    await rename(outer, preserved); await mkdir(outer); await rename(path.join(preserved, "Inner"), path.join(outer, "Inner"));
  };
  await assert.rejects(f.store.back({ merge_id: ready.merge_id, session_id: f.args.session_id }), /directory|parent|identity|changed|foreign/i);
  assert.deepEqual(await readFile(path.join(outer, "Inner", "new.uasset")), newFile);
  assert.deepEqual(await readdir(preserved), []); assert.equal(await git(f.target, "rev-parse", "HEAD"), f.oldHead);
});

test("POSIX fast-forward still adds LFS files beneath an unchanged existing directory", { skip: process.platform === "win32" }, async t => {
  const f = await posixExistingParentFixture(t), ready = await f.store.prep(f.args);
  const merged = await f.store.back({ merge_id: ready.merge_id, session_id: f.args.session_id });
  assert.equal(merged.state, "merged"); assert.equal(await git(f.target, "rev-parse", "HEAD"), f.newHead);
  assert.deepEqual(await readFile(path.join(f.target, "assets", "new.uasset")), newFile);
});
