import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { MergeWorkflowStore } from "../src/merge-workflow.js";
import { applyLfsFastForward, moveWindowsDirectoryNoReplace, prepareLfsFastForward } from "../src/git-lfs-fastforward.js";
import { git as captainGit } from "../src/workspace.js";
import { exec, git, newFile, ok, fixture, interruptOnce, nestedFixture } from "./fixtures/git-lfs-fastforward.js";

test("Windows directory rename refuses existing files and directories", { skip: process.platform !== "win32" }, async t => {
  const root = await mkdtemp(path.join(tmpdir(), "captain-dir-rename-"));
  t.after(async () => { assert.ok(path.basename(root).startsWith("captain-dir-rename-")); await rm(root, { recursive: true, force: true }); });
  const staged = path.join(root, "staged"), foreignDirectory = path.join(root, "foreign-dir"), foreignFile = path.join(root, "foreign-file");
  await mkdir(staged); await mkdir(foreignDirectory); await writeFile(foreignFile, "preserve\n");
  await assert.rejects(moveWindowsDirectoryNoReplace(staged, foreignDirectory));
  assert.equal((await stat(foreignDirectory)).isDirectory(), true); assert.deepEqual(await readdir(foreignDirectory), []);
  await assert.rejects(moveWindowsDirectoryNoReplace(staged, foreignFile));
  assert.equal(await readFile(foreignFile, "utf8"), "preserve\n"); assert.equal((await stat(staged)).isDirectory(), true);
});

for (const collision of ["empty directory", "nonempty directory", "file"] as const) {
  test(`Windows fast-forward preserves a foreign ${collision} at a planned directory`, { skip: process.platform !== "win32" }, async t => {
    const f = await nestedFixture(t), ready = await f.store.prep(f.args); interruptOnce(f.store, "prepared");
    await assert.rejects(f.store.back({ merge_id: ready.merge_id, session_id: f.args.session_id }), /simulated interruption/);
    const target = path.join(f.target, "Tools"), sentinel = path.join(target, "foreign.txt");
    if (collision === "file") await writeFile(target, "foreign file\n");
    else { await mkdir(target); if (collision === "nonempty directory") await writeFile(sentinel, "foreign contents\n"); }
    await assert.rejects(new MergeWorkflowStore(f.data, async () => ok).back({ merge_id: ready.merge_id, session_id: f.args.session_id }), /directory|conflict|changed|diverg|input|foreign/i);
    if (collision === "file") assert.equal(await readFile(target, "utf8"), "foreign file\n");
    else { assert.equal((await stat(target)).isDirectory(), true); if (collision === "nonempty directory") assert.equal(await readFile(sentinel, "utf8"), "foreign contents\n"); }
    assert.equal(await git(f.target, "rev-parse", "HEAD"), f.oldHead);
  });
}

test("Windows refuses foreign contents in a staged new directory", { skip: process.platform !== "win32" }, async t => {
  const f = await nestedFixture(t), plan = await prepareLfsFastForward(f.target, "main", f.oldHead, f.newHead, captainGit);
  assert.ok(plan.windows_directories?.length);
  const staged = plan.windows_directories![0].staged, foreign = path.join(staged, "foreign.txt");
  await writeFile(foreign, "preserve staged user data\n");
  await assert.rejects(applyLfsFastForward(plan, captainGit, async () => {}, async () => {}), /directory|foreign|user data/i);
  assert.equal(await readFile(foreign, "utf8"), "preserve staged user data\n");
  assert.equal(await git(f.target, "rev-parse", "HEAD"), f.oldHead);
});

test("Windows refuses unsupported new-directory inheritance before publication", { skip: process.platform !== "win32" }, async t => {
  const f = await fixture(t, true), sourceDir = path.join(f.source, "assets", "Nested");
  await mkdir(sourceDir, { recursive: true }); await writeFile(path.join(sourceDir, "new.uasset"), newFile);
  await git(f.source, "add", "assets/Nested/new.uasset"); await git(f.source, "commit", "-m", "feat(test): add nested asset");
  const head = await git(f.source, "rev-parse", "HEAD"), parent = path.join(f.target, "assets");
  await exec("icacls.exe", [parent, "/grant", "*S-1-1-0:(OI)(CI)R"], { windowsHide: true });
  await assert.rejects(prepareLfsFastForward(f.target, "main", f.oldHead, head, captainGit), /ACL|inheritance/i);
  await assert.rejects(stat(path.join(parent, "Nested")), (error: any) => error.code === "ENOENT");
  assert.equal(await git(f.target, "rev-parse", "HEAD"), f.oldHead);
});
