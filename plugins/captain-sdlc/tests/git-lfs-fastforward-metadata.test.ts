import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { applyLfsFastForward, prepareLfsFastForward } from "../src/git-lfs-fastforward.js";
import { assertWorktreeBinding, git } from "../src/workspace.js";
import { fixture } from "./fixtures/git-lfs-fastforward.js";

test("Windows LFS fast-forward reads Git metadata in batches and refreshes it after authority validation", {
  skip: process.platform !== "win32",
}, async t => {
  const { source, target, oldHead, newHead } = await fixture(t, false, false, false, undefined, "single-asset");
  const calls: string[][] = [];
  const read = async (args: string[], cwd: string) => {
    calls.push(args);
    return git(args, cwd);
  };
  const plan = await prepareLfsFastForward(target, "main", oldHead, newHead, read);
  const locations = ["rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir"];
  const metadata = ["rev-parse", "--path-format=absolute", "--git-path", "info/attributes", "--git-path", "info/exclude"];
  const assertBatched = (expected: string[], count: number) => {
    assert.equal(calls.filter(args => args.join("\0") === expected.join("\0")).length, count);
    for (const arg of [expected[3], expected.at(-1)]) {
      assert.equal(calls.some(args => args[0] === "rev-parse" && args.at(-1) === arg && args.length < expected.length), false);
    }
  };
  assertBatched(locations, 1);
  assertBatched(metadata, 2);
  const linkedGitDir = path.resolve(await git(["rev-parse", "--absolute-git-dir"], source));
  assert.notEqual(linkedGitDir, plan.common_git_dir);
  const binding = await assertWorktreeBinding(source, "task", plan.common_git_dir, newHead, false, linkedGitDir);
  assert.equal(binding.gitDir, linkedGitDir);
  assert.equal(binding.commonGitDir, plan.common_git_dir);
  await assert.rejects(assertWorktreeBinding(source, "task", plan.common_git_dir, newHead, false, plan.common_git_dir), /linked worktree Git directory binding diverged/);
  calls.length = 0;
  await assert.rejects(applyLfsFastForward(plan, read, async () => {
    assertBatched(metadata, 1);
    await writeFile(path.join(plan.common_git_dir, "info", "exclude"), "# changed after preparation\n");
  }, async () => assert.fail("changed metadata must prevent mutation")), /Git config or info metadata changed/);
  assertBatched(metadata, 2);
  assert.equal(await git(["rev-parse", "HEAD"], target), oldHead);
});
