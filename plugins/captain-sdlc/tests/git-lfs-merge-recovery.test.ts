import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { MergeWorkflowStore } from "../src/merge-workflow.js";
import { fixture, commitFiles, theirsB, git, ok, assertNoUnsafeDriver, poisonConfiguredDrivers, interruptOnce, interruptedId, baseB } from "./fixtures/git-lfs-merge.js";

test("a signed divergent merge resumes after interruption without replacing its merge operation", async t => {
  const f = await fixture(t);
  await writeFile(path.join(f.source, "task.txt"), "source task\n"); await commitFiles(f.source, ["task.txt"], "fix(test): source task");
  await writeFile(path.join(f.target, "asset_b.uasset"), theirsB); const targetHead = await commitFiles(f.target, ["asset_b.uasset"], "fix(test): target asset");
  await poisonConfiguredDrivers(f);
  const store = new MergeWorkflowStore(f.data, async () => ok), hit = interruptOnce(store, "prepared");
  const mergeId = await interruptedId(store, f.args);
  assert.equal(hit(), true);
  const resumed = await new MergeWorkflowStore(f.data, async () => ok).prep({ ...f.args, merge_id: mergeId });
  assert.equal(resumed.merge_id, mergeId);
  assert.equal(resumed.state, "needs_commit");
  assert.equal(await git(f.source, "rev-parse", "MERGE_HEAD"), targetHead);
  assert.deepEqual(await readFile(path.join(f.source, "asset_b.uasset")), theirsB);
  await assertNoUnsafeDriver(f);
});

test("prepared auto-merge objects remain reachable after Git garbage collection", async t => {
  const f = await fixture(t);
  await writeFile(path.join(f.source, "shared.txt"), "source first\nsecond\nthird\nfourth\nfifth\n");
  await commitFiles(f.source, ["shared.txt"], "fix(test): source text");
  await writeFile(path.join(f.target, "shared.txt"), "first\nsecond\nthird\nfourth\ntarget fifth\n");
  await writeFile(path.join(f.target, "asset_b.uasset"), theirsB);
  await commitFiles(f.target, ["shared.txt", "asset_b.uasset"], "fix(test): target text and asset");
  const store = new MergeWorkflowStore(f.data, async () => ok); interruptOnce(store, "prepared");
  const mergeId = await interruptedId(store, f.args);
  await git(f.target, "gc", "--prune=now");
  const pending = await new MergeWorkflowStore(f.data, async () => ok).prep({ ...f.args, merge_id: mergeId });
  assert.equal(pending.state, "needs_commit");
  assert.equal(await git(f.source, "show", ":shared.txt"), "source first\nsecond\nthird\nfourth\ntarget fifth");
});

test("recovery refuses a removed merge object retention ref", async t => {
  const f = await fixture(t);
  await writeFile(path.join(f.source, "task.txt"), "source task\n"); await commitFiles(f.source, ["task.txt"], "fix(test): source task");
  await writeFile(path.join(f.target, "asset_b.uasset"), theirsB); await commitFiles(f.target, ["asset_b.uasset"], "fix(test): target asset");
  const store = new MergeWorkflowStore(f.data, async () => ok); interruptOnce(store, "prepared");
  const mergeId = await interruptedId(store, f.args);
  const ref = await git(f.target, "for-each-ref", "--format=%(refname)", "refs/captain-sdlc/lfs-merges/");
  assert.match(ref, /^refs\/captain-sdlc\/lfs-merges\/[a-f0-9-]+$/); await git(f.target, "update-ref", "-d", ref);
  await assert.rejects(new MergeWorkflowStore(f.data, async () => ok).prep({ ...f.args, merge_id: mergeId }), /ref|revision|unknown|ambiguous|retention/i);
  await assert.rejects(git(f.source, "rev-parse", "--verify", "MERGE_HEAD"));
  assert.deepEqual(await readFile(path.join(f.source, "asset_b.uasset")), baseB);
});

test("a foreign edit after interrupted divergent publication is preserved and blocks recovery", async t => {
  const f = await fixture(t);
  await writeFile(path.join(f.source, "task.txt"), "source task\n"); const sourceHead = await commitFiles(f.source, ["task.txt"], "fix(test): source task");
  await writeFile(path.join(f.target, "A-incoming.txt"), "incoming\n");
  await writeFile(path.join(f.target, "asset_b.uasset"), theirsB);
  const targetHead = await commitFiles(f.target, ["A-incoming.txt", "asset_b.uasset"], "fix(test): target changes");
  await poisonConfiguredDrivers(f);
  const store = new MergeWorkflowStore(f.data, async () => ok), hit = interruptOnce(store, "file");
  const mergeId = await interruptedId(store, f.args);
  assert.equal(hit(), true);
  const file = path.join(f.source, "A-incoming.txt"), foreign = "foreign user edit\n";
  await writeFile(file, foreign);
  await assert.rejects(new MergeWorkflowStore(f.data, async () => ok).prep({ ...f.args, merge_id: mergeId }), /user|conflict|changed|diverg/i);
  assert.equal(await readFile(file, "utf8"), foreign);
  assert.equal(await git(f.source, "rev-parse", "HEAD"), sourceHead);
  assert.equal(await git(f.target, "rev-parse", "HEAD"), targetHead);
  await assertNoUnsafeDriver(f);
});

test("an unrelated Git operation appearing during LFS merge recovery blocks publication", async t => {
  const f = await fixture(t);
  await writeFile(path.join(f.source, "task.txt"), "source task\n"); await commitFiles(f.source, ["task.txt"], "fix(test): source task");
  await writeFile(path.join(f.target, "asset_b.uasset"), theirsB); const targetHead = await commitFiles(f.target, ["asset_b.uasset"], "fix(test): target asset");
  const store = new MergeWorkflowStore(f.data, async () => ok); interruptOnce(store, "prepared");
  const mergeId = await interruptedId(store, f.args);
  const operation = await git(f.source, "rev-parse", "--path-format=absolute", "--git-path", "CHERRY_PICK_HEAD");
  await writeFile(operation, `${targetHead}\n`);
  await assert.rejects(new MergeWorkflowStore(f.data, async () => ok).prep({ ...f.args, merge_id: mergeId }), /preexisting Git operation CHERRY_PICK_HEAD/i);
  assert.equal(await readFile(operation, "utf8"), `${targetHead}\n`);
  await assert.rejects(git(f.source, "rev-parse", "--verify", "MERGE_HEAD"));
});

test("an unrelated source edit after merge planning blocks recovery and is preserved", async t => {
  const f = await fixture(t);
  await writeFile(path.join(f.source, "task.txt"), "source task\n"); await commitFiles(f.source, ["task.txt"], "fix(test): source task");
  await writeFile(path.join(f.target, "asset_b.uasset"), theirsB); await commitFiles(f.target, ["asset_b.uasset"], "fix(test): target asset");
  const store = new MergeWorkflowStore(f.data, async () => ok); interruptOnce(store, "prepared");
  const mergeId = await interruptedId(store, f.args), foreign = "foreign source edit\n";
  await writeFile(path.join(f.source, "task.txt"), foreign);
  await assert.rejects(new MergeWorkflowStore(f.data, async () => ok).prep({ ...f.args, merge_id: mergeId }), /user|source|changed|diverg/i);
  assert.equal(await readFile(path.join(f.source, "task.txt"), "utf8"), foreign);
  await assert.rejects(git(f.source, "rev-parse", "--verify", "MERGE_HEAD"));
});
