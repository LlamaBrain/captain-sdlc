import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { MergeWorkflowStore } from "../src/merge-workflow.js";
import { abortMerge } from "../src/workspace.js";
import { fixture, commitFiles, theirsB, git, ok, assertNoUnsafeDriver, oursA, theirsA, poisonConfiguredDrivers, baseA, sha, resolvedA } from "./fixtures/git-lfs-merge.js";

test("divergent source text and target LFS edits prepare together with ordinary text auto-merge", async t => {
  const f = await fixture(t);
  await writeFile(path.join(f.source, "shared.txt"), "source first\nsecond\nthird\nfourth\nfifth\n");
  const sourceHead = await commitFiles(f.source, ["shared.txt"], "fix(test): source text");
  await writeFile(path.join(f.target, "shared.txt"), "first\nsecond\nthird\nfourth\ntarget fifth\n");
  await writeFile(path.join(f.target, "asset_a.uasset"), theirsA);
  const targetHead = await commitFiles(f.target, ["shared.txt", "asset_a.uasset"], "fix(test): target text and LFS");
  await poisonConfiguredDrivers(f);
  const pending = await new MergeWorkflowStore(f.data, async () => ok).prep(f.args);
  assert.equal(pending.state, "needs_commit");
  assert.deepEqual(pending.conflicts, []);
  assert.equal(await git(f.source, "rev-parse", "MERGE_HEAD"), targetHead);
  assert.equal(await git(f.source, "rev-parse", "HEAD"), sourceHead);
  assert.equal(await git(f.target, "rev-parse", "HEAD"), targetHead);
  assert.equal(await readFile(path.join(f.source, "shared.txt"), "utf8"), "source first\nsecond\nthird\nfourth\ntarget fifth\n");
  assert.deepEqual(await readFile(path.join(f.source, "asset_a.uasset")), theirsA);
  assert.match(await git(f.source, "show", ":asset_a.uasset"), new RegExp(`oid sha256:${sha(theirsA)}`));
  await assertNoUnsafeDriver(f);
});

test("divergent edits to different LFS assets retain both hydrated results", async t => {
  const f = await fixture(t);
  await writeFile(path.join(f.source, "asset_a.uasset"), oursA);
  const sourceHead = await commitFiles(f.source, ["asset_a.uasset"], "fix(test): source LFS asset");
  await writeFile(path.join(f.target, "asset_b.uasset"), theirsB);
  const targetHead = await commitFiles(f.target, ["asset_b.uasset"], "fix(test): target LFS asset");
  await poisonConfiguredDrivers(f);
  const pending = await new MergeWorkflowStore(f.data, async () => ok).prep(f.args);
  assert.equal(pending.state, "needs_commit");
  assert.equal(await git(f.source, "rev-parse", "HEAD"), sourceHead);
  assert.equal(await git(f.source, "rev-parse", "MERGE_HEAD"), targetHead);
  assert.deepEqual(await readFile(path.join(f.source, "asset_a.uasset")), oursA);
  assert.deepEqual(await readFile(path.join(f.source, "asset_b.uasset")), theirsB);
  assert.match(await git(f.source, "show", ":asset_a.uasset"), new RegExp(`oid sha256:${sha(oursA)}`));
  assert.match(await git(f.source, "show", ":asset_b.uasset"), new RegExp(`oid sha256:${sha(theirsB)}`));
  await assertNoUnsafeDriver(f);
});

test("conflicting LFS binaries stay unmerged until explicit resolution and then retain both parents", async t => {
  const f = await fixture(t);
  await writeFile(path.join(f.source, "asset_a.uasset"), oursA);
  const sourceHead = await commitFiles(f.source, ["asset_a.uasset"], "fix(test): source conflicting asset");
  await writeFile(path.join(f.target, "asset_a.uasset"), theirsA);
  const targetHead = await commitFiles(f.target, ["asset_a.uasset"], "fix(test): target conflicting asset");
  await poisonConfiguredDrivers(f);
  const store = new MergeWorkflowStore(f.data, async () => ok), pending = await store.prep(f.args);
  assert.equal(pending.state, "needs_resolution");
  assert.ok(pending.conflicts.includes("asset_a.uasset"));
  const stages = await git(f.source, "ls-files", "--unmerged", "--", "asset_a.uasset");
  assert.match(stages, /\b1\s+asset_a\.uasset/);
  assert.match(stages, /\b2\s+asset_a\.uasset/);
  assert.match(stages, /\b3\s+asset_a\.uasset/);
  for (const [stage, expected] of [[1, baseA], [2, oursA], [3, theirsA]] as const) assert.match(await git(f.source, "show", `:${stage}:asset_a.uasset`), new RegExp(`oid sha256:${sha(expected)}`));
  assert.deepEqual(await readFile(path.join(f.source, "asset_a.uasset")), oursA, "binary conflict retains ours for explicit human resolution");
  await writeFile(path.join(f.source, "asset_a.uasset"), resolvedA);
  await writeFile(path.join(f.source, "VERSION"), "1.0.1\n");
  await writeFile(path.join(f.source, "CHANGELOG.md"), "# Changelog\n- Resolve LFS conflict\n");
  const ready = await store.prep({ ...f.args, merge_id: pending.merge_id, commit: { paths: ["asset_a.uasset", "VERSION", "CHANGELOG.md"], subject: "chore(merge): resolve LFS conflict" } });
  assert.equal(ready.state, "ready");
  await assert.rejects(git(f.source, "rev-parse", "--verify", "MERGE_HEAD"));
  assert.equal(await git(f.source, "ls-files", "--unmerged"), "");
  assert.equal(await git(f.source, "diff", "--cached", "--name-only", "--no-ext-diff"), "");
  const parents = (await git(f.source, "rev-list", "--parents", "-n", "1", "HEAD")).split(" ");
  assert.deepEqual(parents.slice(1), [sourceHead, targetHead]);
  assert.deepEqual(await readFile(path.join(f.source, "asset_a.uasset")), resolvedA);
  assert.match(await git(f.source, "show", "HEAD:asset_a.uasset"), new RegExp(`oid sha256:${sha(resolvedA)}`));
  await assertNoUnsafeDriver(f);
});

test("ordinary text conflicts in an LFS repository retain markers and support explicit two-parent resolution", async t => {
  const f = await fixture(t);
  await writeFile(path.join(f.source, "shared.txt"), "source first\nsecond\nthird\nfourth\nfifth\n");
  const sourceHead = await commitFiles(f.source, ["shared.txt"], "fix(test): source text conflict");
  await writeFile(path.join(f.target, "shared.txt"), "target first\nsecond\nthird\nfourth\nfifth\n");
  const targetHead = await commitFiles(f.target, ["shared.txt"], "fix(test): target text conflict");
  await poisonConfiguredDrivers(f);
  const store = new MergeWorkflowStore(f.data, async () => ok), pending = await store.prep(f.args);
  assert.equal(pending.state, "needs_resolution"); assert.ok(pending.conflicts.includes("shared.txt"));
  const text = await readFile(path.join(f.source, "shared.txt"), "utf8");
  assert.match(text, /<<<<<<<.*\nsource first\n=======\ntarget first\n>>>>>>>/);
  const stages = await git(f.source, "ls-files", "--unmerged", "--", "shared.txt");
  for (const stage of [1, 2, 3]) assert.match(stages, new RegExp(`\\b${stage}\\s+shared\\.txt`));
  await writeFile(path.join(f.source, "shared.txt"), "resolved first\nsecond\nthird\nfourth\nfifth\n");
  await writeFile(path.join(f.source, "VERSION"), "1.0.1\n");
  await writeFile(path.join(f.source, "CHANGELOG.md"), "# Changelog\n- Resolve text conflict\n");
  const ready = await store.prep({ ...f.args, merge_id: pending.merge_id, commit: { paths: ["shared.txt", "VERSION", "CHANGELOG.md"], subject: "chore(merge): resolve text conflict" } });
  assert.equal(ready.state, "ready");
  assert.deepEqual((await git(f.source, "rev-list", "--parents", "-n", "1", "HEAD")).split(" ").slice(1), [sourceHead, targetHead]);
  await assert.rejects(git(f.source, "rev-parse", "--verify", "MERGE_HEAD"));
  assert.equal(await git(f.source, "ls-files", "--unmerged"), "");
  assert.equal(await git(f.source, "diff", "--cached", "--name-only", "--no-ext-diff"), "");
  await assertNoUnsafeDriver(f);
});

test("aborting an LFS merge never invokes repository-defined drivers or loses conflict data", async t => {
  const f = await fixture(t);
  await writeFile(path.join(f.source, "asset_a.uasset"), oursA); await commitFiles(f.source, ["asset_a.uasset"], "fix(test): source conflicting asset");
  await writeFile(path.join(f.target, "asset_a.uasset"), theirsA); const targetHead = await commitFiles(f.target, ["asset_a.uasset"], "fix(test): target conflicting asset");
  await poisonConfiguredDrivers(f);
  const pending = await new MergeWorkflowStore(f.data, async () => ok).prep(f.args);
  assert.equal(pending.state, "needs_resolution");
  assert.ok(pending.prepared_merge);
  try {
    await abortMerge(f.source, pending.prepared_merge!);
    await assert.rejects(git(f.source, "rev-parse", "--verify", "MERGE_HEAD"));
  } catch (error) {
    assert.match(String(error), /lfs|safe|unsupported|abort/i);
    assert.equal(await git(f.source, "rev-parse", "MERGE_HEAD"), targetHead);
    assert.match(await git(f.source, "ls-files", "--unmerged", "--", "asset_a.uasset"), /\b[123]\s+asset_a\.uasset/);
  }
  assert.deepEqual(await readFile(path.join(f.source, "asset_a.uasset")), oursA);
  await assertNoUnsafeDriver(f);
});

test("conflicting criss-cross LFS merges fail closed before publication", async t => {
  const f = await fixture(t);
  await writeFile(path.join(f.source, "source-base.txt"), "source base\n"); const a = await commitFiles(f.source, ["source-base.txt"], "fix(test): source base");
  await writeFile(path.join(f.target, "target-base.txt"), "target base\n"); const b = await commitFiles(f.target, ["target-base.txt"], "fix(test): target base");
  const left = await git(f.source, "commit-tree", `${a}^{tree}`, "-p", a, "-p", b, "-m", "merge left base");
  const right = await git(f.target, "commit-tree", `${b}^{tree}`, "-p", b, "-p", a, "-m", "merge right base");
  await git(f.source, "update-ref", "refs/heads/task", left, a); await git(f.target, "update-ref", "refs/heads/main", right, b);
  await writeFile(path.join(f.source, "shared.txt"), "source first\nsecond\nthird\nfourth\nfifth\n");
  const sourceHead = await commitFiles(f.source, ["shared.txt"], "fix(test): source text conflict");
  await writeFile(path.join(f.target, "shared.txt"), "target first\nsecond\nthird\nfourth\nfifth\n");
  await commitFiles(f.target, ["shared.txt"], "fix(test): target text conflict");
  const bases = (await git(f.source, "merge-base", "--all", "HEAD", "main")).split(/\r?\n/);
  assert.equal(bases.length, 2);
  await assert.rejects(new MergeWorkflowStore(f.data, async () => ok).prep(f.args), /multiple merge bases/i);
  assert.equal(await git(f.source, "rev-parse", "HEAD"), sourceHead);
  await assert.rejects(git(f.source, "rev-parse", "--verify", "MERGE_HEAD"));
  assert.equal(await readFile(path.join(f.source, "shared.txt"), "utf8"), "source first\nsecond\nthird\nfourth\nfifth\n");
});
