import assert from "node:assert/strict";
import { readFile, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { MergeWorkflowStore } from "../src/merge-workflow.js";
import { git, oldAsset, ok, fixture, interruptOnce } from "./fixtures/git-lfs-fastforward.js";

test("fast-forward refuses a changed user file on recovery and preserves it", async t => {
  const f = await fixture(t), ready = await f.store.prep(f.args);
  interruptOnce(f.store, "file");
  await assert.rejects(f.store.back({ merge_id: ready.merge_id, session_id: f.args.session_id }), /simulated interruption/);
  const foreign = Buffer.from("foreign user edit");
  await writeFile(path.join(f.target, "assets", "changed.uasset"), foreign);
  const resumed = new MergeWorkflowStore(f.data, async () => ok);
  await assert.rejects(resumed.back({ merge_id: ready.merge_id, session_id: f.args.session_id }), /changed|conflict|diverged|foreign|stale/i);
  assert.deepEqual(await readFile(path.join(f.target, "assets", "changed.uasset")), foreign);
  assert.equal(await git(f.target, "rev-parse", "HEAD"), f.oldHead);
});

test("fast-forward preserves a foreign edit to a newly published file on recovery", async t => {
  const f = await fixture(t);
  const tracked = path.join(f.target, "assets", "changed.uasset");
  await utimes(tracked, 1, 1);
  const ready = await f.store.prep(f.args);
  interruptOnce(f.store, "file");
  await assert.rejects(f.store.back({ merge_id: ready.merge_id, session_id: f.args.session_id }), /simulated interruption/);
  const file = path.join(f.target, "assets", "added.uasset"), foreign = Buffer.from("foreign addition edit");
  await writeFile(file, foreign);
  const resumed = new MergeWorkflowStore(f.data, async () => ok);
  await assert.rejects(resumed.back({ merge_id: ready.merge_id, session_id: f.args.session_id }), /changed|conflict|diverged|foreign|stale/i);
  assert.deepEqual(await readFile(file), foreign);
  assert.equal(await git(f.target, "rev-parse", "HEAD"), f.oldHead);
});

for (const phase of ["prepared", "index"] as const) {
  test(`fast-forward preserves an unrelated target edit after ${phase} and never advances its ref`, async t => {
    const f = await fixture(t), ready = await f.store.prep(f.args); interruptOnce(f.store, phase);
    await assert.rejects(f.store.back({ merge_id: ready.merge_id, session_id: f.args.session_id }), /simulated interruption/);
    const file = path.join(f.target, "VERSION"), foreign = "foreign target version\n"; await writeFile(file, foreign);
    await assert.rejects(new MergeWorkflowStore(f.data, async () => ok).back({ merge_id: ready.merge_id, session_id: f.args.session_id }), /changed|conflict|diverg|stale|input/i);
    assert.equal(await readFile(file, "utf8"), foreign);
    assert.equal(await git(f.target, "rev-parse", "HEAD"), f.oldHead);
  });
}

test("fast-forward preserves ignored target manifest input edits before advancing its ref", async t => {
  const f = await fixture(t), file = path.join(f.target, "assets", "ignored.uasset");
  await writeFile(file, "initial ignored data\n");
  const ready = await f.store.prep(f.args); interruptOnce(f.store, "prepared");
  await assert.rejects(f.store.back({ merge_id: ready.merge_id, session_id: f.args.session_id }), /simulated interruption/);
  await writeFile(file, "foreign ignored data\n");
  await assert.rejects(new MergeWorkflowStore(f.data, async () => ok).back({ merge_id: ready.merge_id, session_id: f.args.session_id }), /changed|conflict|diverg|stale|input/i);
  assert.equal(await readFile(file, "utf8"), "foreign ignored data\n");
  assert.equal(await git(f.target, "rev-parse", "HEAD"), f.oldHead);
});

test("fast-forward rejects an unrelated index change after interruption", async t => {
  const f = await fixture(t), ready = await f.store.prep(f.args);
  interruptOnce(f.store, "index");
  await assert.rejects(f.store.back({ merge_id: ready.merge_id, session_id: f.args.session_id }), /simulated interruption/);
  await git(f.target, "update-index", "--assume-unchanged", "normal.txt");
  const index = path.resolve(f.target, await git(f.target, "rev-parse", "--git-path", "index")), foreign = await readFile(index);
  const resumed = new MergeWorkflowStore(f.data, async () => ok);
  await assert.rejects(resumed.back({ merge_id: ready.merge_id, session_id: f.args.session_id }), /index|changed|diverged|stale/i);
  assert.deepEqual(await readFile(index), foreign); assert.equal(await git(f.target, "rev-parse", "HEAD"), f.oldHead);
});

test("a target commit made after transaction preparation is preserved", async t => {
  const f = await fixture(t), ready = await f.store.prep(f.args);
  interruptOnce(f.store, "prepared");
  await assert.rejects(f.store.back({ merge_id: ready.merge_id, session_id: f.args.session_id }), /simulated interruption/);
  await writeFile(path.join(f.target, "normal.txt"), "a user commit\n");
  await git(f.target, "add", "normal.txt"); await git(f.target, "commit", "-m", "fix(test): user target change");
  const foreignHead = await git(f.target, "rev-parse", "HEAD"), resumed = new MergeWorkflowStore(f.data, async () => ok);
  await assert.rejects(resumed.back({ merge_id: ready.merge_id, session_id: f.args.session_id }), /head|changed|diverged|stale|binding/i);
  assert.equal(await git(f.target, "rev-parse", "HEAD"), foreignHead);
  assert.equal(await readFile(path.join(f.target, "normal.txt"), "utf8"), "a user commit\n");
  assert.deepEqual(await readFile(path.join(f.target, "assets", "changed.uasset")), oldAsset);
});
