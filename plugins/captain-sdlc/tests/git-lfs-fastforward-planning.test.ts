import assert from "node:assert/strict";
import { chmod, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { applyLfsFastForward, prepareLfsFastForward } from "../src/git-lfs-fastforward.js";
import { git as captainGit } from "../src/workspace.js";
import { git, oldAsset, newAsset, fixture } from "./fixtures/git-lfs-fastforward.js";

for (const side of ["source", "target"] as const) {
  test(`fast-forward refuses a live ${side} edit immediately before ref publication`, async t => {
    const f = await fixture(t), ready = await f.store.prep(f.args);
    const file = path.join(f[side], "VERSION"), foreign = `foreign ${side} edit\n`;
    (f.store as any).fastForwardCheckpoint = async (phase: string) => { if (phase === "index") await writeFile(file, foreign); };
    await assert.rejects(f.store.back({ merge_id: ready.merge_id, session_id: f.args.session_id }), /changed|conflict|diverg|stale|input/i);
    assert.equal(await readFile(file, "utf8"), foreign);
    assert.equal(await git(f.target, "rev-parse", "HEAD"), f.oldHead);
  });
}

test("target edits during transaction preparation are refused before signing", async t => {
  const f = await fixture(t), ready = await f.store.prep(f.args), foreign = Buffer.from("edited while preparing");
  (f.store as any).fastForwardCheckpoint = async (phase: string) => {
    if (phase === "planned") await writeFile(path.join(f.target, "assets", "changed.uasset"), foreign);
  };
  await assert.rejects(f.store.back({ merge_id: ready.merge_id, session_id: f.args.session_id }), /clean|changed|stale|input/i);
  assert.deepEqual(await readFile(path.join(f.target, "assets", "changed.uasset")), foreign);
  assert.equal(await git(f.target, "rev-parse", "HEAD"), f.oldHead);
  const status = await f.store.status({ merge_id: ready.merge_id, session_id: f.args.session_id });
  assert.equal(status.state, "ready");
  assert.equal(status.lfs_fast_forward, undefined);
});

for (const flag of ["--assume-unchanged", "--skip-worktree"] as const) {
  test(`fast-forward preserves a non-LFS user edit hidden by ${flag}`, async t => {
    const f = await fixture(t), ready = await f.store.prep(f.args), foreign = "hidden user change\n";
    await git(f.target, "update-index", flag, "normal.txt");
    await writeFile(path.join(f.target, "normal.txt"), foreign);
    await assert.rejects(f.store.back({ merge_id: ready.merge_id, session_id: f.args.session_id }), /clean|changed|stale|input|assume|skip/i);
    assert.equal(await readFile(path.join(f.target, "normal.txt"), "utf8"), foreign);
    assert.equal(await git(f.target, "rev-parse", "HEAD"), f.oldHead);
  });
}

test("planning independently verifies old non-LFS content against the old Git tree", async t => {
  const f = await fixture(t), foreign = "bad\n"; // Same length as the old tracked file.
  await writeFile(path.join(f.target, "normal.txt"), foreign);
  await assert.rejects(prepareLfsFastForward(f.target, "main", f.oldHead, f.newHead, captainGit), /old Git object|target differs/i);
  assert.equal(await readFile(path.join(f.target, "normal.txt"), "utf8"), foreign);
  assert.equal(await git(f.target, "rev-parse", "HEAD"), f.oldHead);
});

test("standalone fast-forward planning preserves unrelated staged content", async t => {
  const f = await fixture(t), foreign = "unrelated staged version\n";
  await writeFile(path.join(f.target, "VERSION"), foreign);
  await git(f.target, "add", "VERSION");
  const indexPath = path.resolve(f.target, await git(f.target, "rev-parse", "--git-path", "index"));
  const before = await readFile(indexPath);
  await assert.rejects(prepareLfsFastForward(f.target, "main", f.oldHead, f.newHead, captainGit), /index|staged|changed|tree/i);
  assert.equal(await git(f.target, "show", ":VERSION"), foreign.trim());
  assert.deepEqual(await readFile(indexPath), before);
  assert.equal(await git(f.target, "rev-parse", "HEAD"), f.oldHead);
});

test("Windows fast-forward refuses a lockable LFS input before publication", { skip: process.platform !== "win32" }, async t => {
  const f = await fixture(t, false, true), file = path.join(f.target, "assets", "changed.uasset");
  await chmod(file, 0o444);
  assert.equal((await stat(file)).mode & 0o222, 0);
  try {
    await assert.rejects(prepareLfsFastForward(f.target, "main", f.oldHead, f.newHead, captainGit), /lockable/i);
    assert.equal(await git(f.target, "rev-parse", "HEAD"), f.oldHead);
    assert.deepEqual(await readFile(file), oldAsset);
    assert.equal((await stat(file)).mode & 0o222, 0);
  } finally {
    await chmod(file, 0o666);
  }
});

test("fast-forward refuses LFS paths made lockable only in the incoming commit", async t => {
  const f = await fixture(t);
  await writeFile(path.join(f.source, ".gitattributes"), "*.uasset filter=lfs diff=lfs merge=lfs -text lockable\n*.txt text eol=lf\n");
  await git(f.source, "add", ".gitattributes");
  await git(f.source, "commit", "-m", "fix(test): add lockable attribute");
  const incoming = await git(f.source, "rev-parse", "HEAD");
  await assert.rejects(prepareLfsFastForward(f.target, "main", f.oldHead, incoming, captainGit), /lockable/i);
  assert.equal(await git(f.target, "rev-parse", "HEAD"), f.oldHead);
  assert.deepEqual(await readFile(path.join(f.target, "assets", "changed.uasset")), oldAsset);
});

test("Windows non-lockable read-only inputs follow normal Git mode behavior", { skip: process.platform !== "win32" }, async t => {
  const native = await fixture(t), actual = await fixture(t);
  const nativeFile = path.join(native.target, "assets", "changed.uasset"), actualFile = path.join(actual.target, "assets", "changed.uasset");
  await chmod(nativeFile, 0o444); await chmod(actualFile, 0o444);
  let plan: Awaited<ReturnType<typeof prepareLfsFastForward>> | undefined;
  try {
    await git(native.target, "merge", "--ff-only", native.newHead);
    const expectedMode = (await stat(nativeFile)).mode & 0o222;
    plan = await prepareLfsFastForward(actual.target, "main", actual.oldHead, actual.newHead, captainGit);
    await applyLfsFastForward(plan, captainGit, async () => {}, async () => {});
    assert.deepEqual(await readFile(actualFile), newAsset);
    assert.equal((await stat(actualFile)).mode & 0o222, expectedMode);
  } finally {
    for (const file of [nativeFile, actualFile, ...(plan?.changes ?? []).flatMap(change => change.backup ? [change.backup] : [])]) {
      try { await chmod(file, 0o666); } catch (error: any) { if (error.code !== "ENOENT") throw error; }
    }
  }
});
