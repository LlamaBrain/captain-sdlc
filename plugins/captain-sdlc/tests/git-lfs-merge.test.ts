import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { MergeWorkflowStore } from "../src/merge-workflow.js";
import { assertMergeTreeGitVersion, withShadowGit } from "../src/git-safe-status.js";
import { fixture, commitFiles, theirsB, git, ok, assertNoUnsafeDriver, oursA, theirsA, poisonConfiguredDrivers, baseA } from "./fixtures/git-lfs-merge.js";

test("isolated merge-tree requires Git 2.43 or newer", () => {
  assert.throws(() => assertMergeTreeGitVersion("git version 2.42.2"), /2\.43/);
  assert.throws(() => assertMergeTreeGitVersion("git version unknown"), /version|2\.43/i);
  assert.doesNotThrow(() => assertMergeTreeGitVersion("git version 2.43.0"));
  assert.doesNotThrow(() => assertMergeTreeGitVersion("git version 2.50.1.windows.1"));
  assert.doesNotThrow(() => assertMergeTreeGitVersion("git version 3.0.0"));
});

test("divergent LFS merge rejects custom merge assignments in local info attributes", async t => {
  const f = await fixture(t);
  await writeFile(path.join(f.source, "task.txt"), "source task\n"); await commitFiles(f.source, ["task.txt"], "fix(test): source task");
  await writeFile(path.join(f.target, "asset_b.uasset"), theirsB); await commitFiles(f.target, ["asset_b.uasset"], "fix(test): target asset");
  const attrs = await git(f.source, "rev-parse", "--path-format=absolute", "--git-path", "info/attributes");
  await writeFile(attrs, "*.txt merge=untrusted\n");
  const command = `node -e "require('node:fs').writeFileSync('${f.marker.replaceAll("\\", "/")}', 'unsafe driver ran')"`;
  await git(f.target, "config", "--local", "merge.untrusted.driver", command);
  await assert.rejects(new MergeWorkflowStore(f.data, async () => ok).prep(f.args), /metadata attributes|merge drivers/i);
  await assert.rejects(git(f.source, "rev-parse", "--verify", "MERGE_HEAD"));
  assert.equal(await git(f.source, "for-each-ref", "--format=%(refname)", "refs/captain-sdlc/lfs-merges/"), "");
  await assertNoUnsafeDriver(f);
});

test("isolated merge-tree returns binary LFS conflicts and preserves text auto-merge without drivers", async t => {
  const f = await fixture(t), special = "asset [one].uasset";
  await writeFile(path.join(f.source, "shared.txt"), "source first\nsecond\nthird\nfourth\nfifth\n");
  await writeFile(path.join(f.source, "asset_a.uasset"), oursA);
  await writeFile(path.join(f.source, special), oursA);
  const sourceHead = await commitFiles(f.source, ["shared.txt", "asset_a.uasset", special], "fix(test): source merge inputs");
  await writeFile(path.join(f.target, "shared.txt"), "first\nsecond\nthird\nfourth\ntarget fifth\n");
  await writeFile(path.join(f.target, "asset_a.uasset"), theirsA);
  await writeFile(path.join(f.target, special), theirsB);
  const targetHead = await commitFiles(f.target, ["shared.txt", "asset_a.uasset", special], "fix(test): target merge inputs");
  await poisonConfiguredDrivers(f);
  const merge = await withShadowGit(f.source, (args, cwd) => git(cwd, ...args), shadow => shadow.mergeTree(sourceHead, targetHead));
  assert.equal(merge.status, "conflicts");
  const fields = merge.output.toString("utf8").split("\0"), tree = fields[0];
  assert.match(tree, /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/);
  assert.equal(await git(f.source, "cat-file", "-t", tree), "tree", "merged objects survive shadow cleanup");
  assert.equal(await git(f.source, "show", `${tree}:shared.txt`), "source first\nsecond\nthird\nfourth\ntarget fifth");
  const stages = fields.filter(field => /^100(?:644|755) [a-f0-9]+ [123]\t/.test(field));
  assert.equal(stages.filter(field => field.endsWith("\tasset_a.uasset")).length, 3);
  assert.equal(stages.filter(field => field.endsWith(`\t${special}`)).length, 2, "add/add LFS conflicts retain both staged pointers");
  await assertNoUnsafeDriver(f);
});

test("isolated merge-tree uses signed source attributes rather than mutable worktree attributes", async t => {
  const f = await fixture(t);
  await writeFile(path.join(f.source, "shared.txt"), "source first\nsecond\nthird\nfourth\nfifth\n");
  const sourceHead = await commitFiles(f.source, ["shared.txt"], "fix(test): source text");
  await writeFile(path.join(f.target, "shared.txt"), "first\nsecond\nthird\nfourth\ntarget fifth\n");
  await writeFile(path.join(f.target, "asset_a.uasset"), theirsA);
  const targetHead = await commitFiles(f.target, ["shared.txt", "asset_a.uasset"], "fix(test): target changes");
  await poisonConfiguredDrivers(f);
  await writeFile(path.join(f.source, ".gitattributes"), "*.uasset filter=lfs diff=lfs merge=lfs -text\nshared.txt -merge\n");
  const merge = await withShadowGit(f.source, (args, cwd) => git(cwd, ...args), shadow => shadow.mergeTree(sourceHead, targetHead));
  assert.equal(merge.status, "clean");
  const tree = merge.output.toString("utf8").split("\0")[0];
  assert.equal(await git(f.source, "show", `${tree}:shared.txt`), "source first\nsecond\nthird\nfourth\ntarget fifth");
  await assertNoUnsafeDriver(f);
});

test("isolated merge-tree preserves non-LFS binary attributes", async t => {
  const f = await fixture(t);
  await writeFile(path.join(f.source, "raw.bin"), "source first\nsecond\nthird\nfourth\nfifth\n");
  const sourceHead = await commitFiles(f.source, ["raw.bin"], "fix(test): source binary");
  await writeFile(path.join(f.target, "raw.bin"), "first\nsecond\nthird\nfourth\ntarget fifth\n");
  const targetHead = await commitFiles(f.target, ["raw.bin"], "fix(test): target binary");
  await poisonConfiguredDrivers(f);
  const merge = await withShadowGit(f.source, (args, cwd) => git(cwd, ...args), shadow => shadow.mergeTree(sourceHead, targetHead));
  assert.equal(merge.status, "conflicts");
  const fields = merge.output.toString("utf8").split("\0");
  assert.equal(fields.filter(field => /^100(?:644|755) [a-f0-9]+ [123]\traw\.bin$/.test(field)).length, 3);
  await assertNoUnsafeDriver(f);
});

test("Prep rejects LFS storage configured only for the target worktree", async t => {
  const f = await fixture(t);
  await writeFile(path.join(f.source, "asset_a.uasset"), oursA); await commitFiles(f.source, ["asset_a.uasset"], "fix(test): source LFS asset");
  await git(f.target, "config", "--local", "extensions.worktreeConfig", "true");
  await git(f.target, "config", "--worktree", "lfs.storage", path.join(f.container, "other-lfs"));
  const store = new MergeWorkflowStore(f.data, async () => ok);
  await assert.rejects(store.prep(f.args), /lfs\.storage|lfs storage/i);
  assert.equal(await git(f.target, "rev-parse", "HEAD"), f.base);
  assert.deepEqual(await readFile(path.join(f.target, "asset_a.uasset")), baseA);
});

test("a target-only LFS storage change invalidates signed readiness", async t => {
  const f = await fixture(t);
  await writeFile(path.join(f.source, "asset_a.uasset"), oursA); await commitFiles(f.source, ["asset_a.uasset"], "fix(test): source LFS asset");
  await git(f.target, "config", "--local", "extensions.worktreeConfig", "true");
  const store = new MergeWorkflowStore(f.data, async () => ok), ready = await store.prep(f.args);
  assert.equal(ready.state, "ready"); assert.equal(ready.receipt_valid, true);
  await git(f.target, "config", "--worktree", "lfs.storage", path.join(f.container, "other-lfs"));
  const status = await store.status({ merge_id: ready.merge_id, session_id: f.args.session_id });
  assert.equal(status.receipt_valid, false);
  await assert.rejects(store.back({ merge_id: ready.merge_id, session_id: f.args.session_id }), /lfs\.storage|lfs storage|stale|input/i);
  assert.equal(await git(f.target, "rev-parse", "HEAD"), f.base);
  assert.deepEqual(await readFile(path.join(f.target, "asset_a.uasset")), baseA);
});
