import assert from "node:assert/strict";
import { mkdir, readFile, readdir, rename, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { MergeWorkflowStore } from "../src/merge-workflow.js";
import { git, newFile, ok, interruptOnce, nestedFixture } from "./fixtures/git-lfs-fastforward.js";

for (const phase of ["directory-moved", "directory"] as const) {
  test(`Windows signed fast-forward resumes after ${phase}`, { skip: process.platform !== "win32" }, async t => {
    const f = await nestedFixture(t), ready = await f.store.prep(f.args), hit = interruptOnce(f.store, phase);
    await assert.rejects(f.store.back({ merge_id: ready.merge_id, session_id: f.args.session_id }), /simulated interruption/);
    assert.equal(hit(), true); assert.equal(await git(f.target, "rev-parse", "HEAD"), f.oldHead);
    const resumed = await new MergeWorkflowStore(f.data, async () => ok).back({ merge_id: ready.merge_id, session_id: f.args.session_id });
    assert.equal(resumed.state, "merged"); assert.equal(await git(f.target, "rev-parse", "HEAD"), f.newHead);
    assert.equal(await readFile(path.join(f.target, "Tools", "Captain", "gate.txt"), "utf8"), "nested gate\n");
    assert.deepEqual(await readFile(path.join(f.target, "Game", "Fixtures", "fixture.uasset")), newFile);
  });
}

test("Windows recovery preserves foreign contents added to a published directory", { skip: process.platform !== "win32" }, async t => {
  const f = await nestedFixture(t), ready = await f.store.prep(f.args); interruptOnce(f.store, "directory-moved");
  await assert.rejects(f.store.back({ merge_id: ready.merge_id, session_id: f.args.session_id }), /simulated interruption/);
  const directory = path.join(f.target, "Game"), foreign = path.join(directory, "foreign.txt");
  await writeFile(foreign, "preserve foreign contents\n");
  await assert.rejects(new MergeWorkflowStore(f.data, async () => ok).back({ merge_id: ready.merge_id, session_id: f.args.session_id }), /directory|conflict|changed|diverg|input|foreign/i);
  assert.equal(await readFile(foreign, "utf8"), "preserve foreign contents\n");
  assert.equal(await git(f.target, "rev-parse", "HEAD"), f.oldHead);
});

test("Windows recovery resumes after the second signed directory move", { skip: process.platform !== "win32" }, async t => {
  const f = await nestedFixture(t), ready = await f.store.prep(f.args); let moves = 0;
  (f.store as any).fastForwardCheckpoint = async (phase: string) => { if (phase === "directory-moved" && ++moves === 2) throw new Error("simulated second directory interruption"); };
  await assert.rejects(f.store.back({ merge_id: ready.merge_id, session_id: f.args.session_id }), /simulated second directory interruption/);
  assert.equal(moves, 2); assert.equal(await git(f.target, "rev-parse", "HEAD"), f.oldHead);
  const resumed = await new MergeWorkflowStore(f.data, async () => ok).back({ merge_id: ready.merge_id, session_id: f.args.session_id });
  assert.equal(resumed.state, "merged"); assert.equal(await git(f.target, "rev-parse", "HEAD"), f.newHead);
  assert.equal(await readFile(path.join(f.target, "Tools", "Captain", "gate.txt"), "utf8"), "nested gate\n");
  assert.deepEqual(await readFile(path.join(f.target, "Game", "Fixtures", "fixture.uasset")), newFile);
});

test("Windows recovery refuses a replacement for a published signed directory", { skip: process.platform !== "win32" }, async t => {
  const f = await nestedFixture(t), ready = await f.store.prep(f.args); interruptOnce(f.store, "directory-moved");
  await assert.rejects(f.store.back({ merge_id: ready.merge_id, session_id: f.args.session_id }), /simulated interruption/);
  const original = path.join(f.target, "Game"), preserved = path.join(f.target, "Game-original");
  await rename(original, preserved); await mkdir(original);
  await assert.rejects(new MergeWorkflowStore(f.data, async () => ok).back({ merge_id: ready.merge_id, session_id: f.args.session_id }), /directory|identity|changed|diverg|input|foreign/i);
  assert.equal((await stat(original)).isDirectory(), true); assert.equal((await stat(preserved)).isDirectory(), true);
  assert.equal(await git(f.target, "rev-parse", "HEAD"), f.oldHead);
});

test("Windows refuses a directory identity change after index publication", { skip: process.platform !== "win32" }, async t => {
  const f = await nestedFixture(t), ready = await f.store.prep(f.args);
  const original = path.join(f.target, "Game"), preserved = path.join(f.target, "Game-original");
  (f.store as any).fastForwardCheckpoint = async (phase: string) => {
    if (phase !== "index") return;
    await rename(original, preserved); await mkdir(original); await rename(path.join(preserved, "Fixtures"), path.join(original, "Fixtures"));
  };
  await assert.rejects(f.store.back({ merge_id: ready.merge_id, session_id: f.args.session_id }), /directory|parent|identity|changed|foreign/i);
  assert.deepEqual(await readFile(path.join(original, "Fixtures", "fixture.uasset")), newFile);
  assert.deepEqual(await readdir(preserved), []); assert.equal(await git(f.target, "rev-parse", "HEAD"), f.oldHead);
});
