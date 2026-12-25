import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { MergeWorkflowStore } from "../src/merge-workflow.js";
import { fixture, commitFiles, theirsB, git, ok, oursA, theirsA, resolvedA, interruptOnce, interruptedId } from "./fixtures/git-lfs-merge.js";

test("a changed binary conflict input after merge planning is preserved and blocks recovery", async t => {
  const f = await fixture(t);
  await writeFile(path.join(f.source, "asset_a.uasset"), oursA); await commitFiles(f.source, ["asset_a.uasset"], "fix(test): source asset");
  await writeFile(path.join(f.target, "asset_a.uasset"), theirsA); await commitFiles(f.target, ["asset_a.uasset"], "fix(test): target asset");
  const store = new MergeWorkflowStore(f.data, async () => ok); interruptOnce(store, "prepared");
  const mergeId = await interruptedId(store, f.args);
  await writeFile(path.join(f.source, "asset_a.uasset"), resolvedA);
  await assert.rejects(new MergeWorkflowStore(f.data, async () => ok).prep({ ...f.args, merge_id: mergeId }), /user|conflict|changed|diverg/i);
  assert.deepEqual(await readFile(path.join(f.source, "asset_a.uasset")), resolvedA);
  await assert.rejects(git(f.source, "rev-parse", "--verify", "MERGE_HEAD"));
});

test("an ignored source-manifest input edited during recovery is preserved and blocks publication", async t => {
  const f = await fixture(t);
  await writeFile(path.join(f.source, ".gitignore"), ".captain-sdlc/worktrees/\nhidden-input.dat\n");
  await writeFile(path.join(f.source, "task.txt"), "source task\n"); await commitFiles(f.source, ["task.txt", ".gitignore"], "fix(test): source task");
  const input = path.join(f.source, "hidden-input.dat"); await writeFile(input, "initial\n");
  await writeFile(path.join(f.target, "asset_b.uasset"), theirsB); await commitFiles(f.target, ["asset_b.uasset"], "fix(test): target asset");
  const store = new MergeWorkflowStore(f.data, async () => ok); interruptOnce(store, "prepared");
  const mergeId = await interruptedId(store, f.args); await writeFile(input, "foreign ignored input\n");
  await assert.rejects(new MergeWorkflowStore(f.data, async () => ok).prep({ ...f.args, merge_id: mergeId }), /source|input|changed|diverg/i);
  assert.equal(await readFile(input, "utf8"), "foreign ignored input\n");
  await assert.rejects(git(f.source, "rev-parse", "--verify", "MERGE_HEAD"));
});

test("a tracked file under a normally excluded directory cannot change during merge recovery", async t => {
  const f = await fixture(t), file = path.join(f.source, "node_modules", "tracked.txt");
  await mkdir(path.dirname(file)); await writeFile(file, "tracked source\n");
  await git(f.source, "add", "-f", "node_modules/tracked.txt"); await git(f.source, "commit", "-m", "fix(test): track excluded directory input");
  await writeFile(path.join(f.target, "asset_b.uasset"), theirsB); await commitFiles(f.target, ["asset_b.uasset"], "fix(test): target asset");
  const store = new MergeWorkflowStore(f.data, async () => ok); interruptOnce(store, "prepared");
  const mergeId = await interruptedId(store, f.args); await writeFile(file, "foreign tracked input\n");
  await assert.rejects(new MergeWorkflowStore(f.data, async () => ok).prep({ ...f.args, merge_id: mergeId }), /source|input|changed|diverg/i);
  assert.equal(await readFile(file, "utf8"), "foreign tracked input\n");
  await assert.rejects(git(f.source, "rev-parse", "--verify", "MERGE_HEAD"));
});

test("an untracked nonignored file under a skipped directory blocks merge recovery", async t => {
  const f = await fixture(t);
  await writeFile(path.join(f.source, "task.txt"), "source task\n"); await commitFiles(f.source, ["task.txt"], "fix(test): source task");
  await writeFile(path.join(f.target, "asset_b.uasset"), theirsB); await commitFiles(f.target, ["asset_b.uasset"], "fix(test): target asset");
  const store = new MergeWorkflowStore(f.data, async () => ok); interruptOnce(store, "prepared");
  const mergeId = await interruptedId(store, f.args), directory = path.join(f.source, "node_modules");
  await mkdir(directory); const file = path.join(directory, "foreign.txt"); await writeFile(file, "foreign untracked input\n");
  await assert.rejects(new MergeWorkflowStore(f.data, async () => ok).prep({ ...f.args, merge_id: mergeId }), /source|input|changed|diverg/i);
  assert.equal(await readFile(file, "utf8"), "foreign untracked input\n");
  await assert.rejects(git(f.source, "rev-parse", "--verify", "MERGE_HEAD"));
});

test("approved generated outputs may change during merge recovery", async t => {
  const f = await fixture(t), policyFile = path.join(f.source, ".captain-sdlc", "codex-policy.json");
  const policy = JSON.parse(await readFile(policyFile, "utf8")); policy.sourceManifestExcludes = ["Library"];
  await writeFile(policyFile, JSON.stringify(policy)); await writeFile(path.join(f.source, "task.txt"), "source task\n");
  await commitFiles(f.source, ["task.txt", ".captain-sdlc/codex-policy.json"], "fix(test): source task and output policy");
  await writeFile(path.join(f.target, "asset_b.uasset"), theirsB); await commitFiles(f.target, ["asset_b.uasset"], "fix(test): target asset");
  const store = new MergeWorkflowStore(f.data, async () => ok); interruptOnce(store, "prepared");
  const mergeId = await interruptedId(store, f.args), directory = path.join(f.source, "Library");
  await mkdir(directory); await writeFile(path.join(directory, "generated.bin"), "generated output\n");
  const pending = await new MergeWorkflowStore(f.data, async () => ok).prep({ ...f.args, merge_id: mergeId });
  assert.equal(pending.state, "needs_commit");
});
