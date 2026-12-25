import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { readGitPaths } from "../src/git-paths.js";

const selectors = [["--git-dir"], ["--git-common-dir"], ["--git-path", "rebase-apply"]];
const worktree = path.resolve("worktree");
const directories = [path.join(worktree, ".git"), path.resolve("common"), path.join(worktree, ".git", "rebase-apply")];
const prefix = ["rev-parse", "--path-format=absolute"];

test("multi-path Git lookup preserves selector order and native path separators", async () => {
  const calls: string[][] = [];
  const values = await readGitPaths(worktree, async (args, cwd) => {
    assert.equal(cwd, worktree);
    calls.push(args);
    if (process.platform === "win32") return directories.join("\r\n");
    return directories[calls.length - 1];
  }, selectors);
  assert.deepEqual(values, directories);
  assert.deepEqual(calls, process.platform === "win32"
    ? [prefix.concat(selectors.flat())]
    : selectors.map(selector => prefix.concat(selector)));
});

test("Windows multi-path Git lookup refuses malformed response counts and relative paths", {
  skip: process.platform !== "win32",
}, async () => {
  for (const response of [directories.slice(1).join("\n"), [...directories.slice(1), "relative"].join("\n"), [...directories, directories[0]].join("\n")]) {
    await assert.rejects(readGitPaths(worktree, async () => response, selectors), /invalid Git metadata paths/);
  }
});
