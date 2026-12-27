import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmod, mkdir, mkdtemp, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { TestContext } from "node:test";
import { promisify } from "node:util";
import { MergeWorkflowStore } from "../../src/merge-workflow.js";
import { ensureWorktree } from "../../src/workspace.js";

export const exec = promisify(execFile);

const env = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null", GIT_TERMINAL_PROMPT: "0" };

for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_INDEX_FILE", "GIT_CONFIG_COUNT", "GIT_CONFIG_PARAMETERS", "GIT_LFS_SKIP_SMUDGE"]) delete env[key];

export const git = async (cwd: string, ...args: string[]) => (await exec("git", args, { cwd, env, windowsHide: true })).stdout.trim();

export const oldAsset = Buffer.from(Array.from({ length: 512 }, (_, i) => (i * 11 + 3) % 256));

export const newAsset = Buffer.from(Array.from({ length: 512 }, (_, i) => (i * 23 + 5) % 256));

export const newFile = Buffer.from("new LFS asset\0\xff", "latin1");

export const ok = { exitCode: 0, stdout: "gate", stderr: "" };

export async function fixture(t: TestContext, withoutAssets = false, lockable = false, registered = false, managedProof?: string, sourceChanges: "mixed" | "single-asset" = "mixed") {
  const container = await mkdtemp(path.join(tmpdir(), "captain-lfs-ff-"));
  t.after(async () => { assert.equal(path.dirname(container), path.resolve(tmpdir())); assert.ok(path.basename(container).startsWith("captain-lfs-ff-")); await rm(container, { recursive: true, force: true }); });
  const target = path.join(container, "target"), data = path.join(container, "authority");
  await mkdir(target); await git(target, "init", "-b", "main");
  await git(target, "config", "user.name", "Captain Test"); await git(target, "config", "user.email", "captain@example.invalid");
  await git(target, "config", "core.autocrlf", "false"); await git(target, "lfs", "install", "--local");
  await mkdir(path.join(target, ".captain-sdlc")); await mkdir(path.join(target, "assets"));
  await writeFile(path.join(target, ".captain-sdlc", "codex-policy.json"), JSON.stringify({ profile: "low", visualRequired: false,
    commands: { build: "build", ticket: "ticket", "feature-smoke": "smoke", "affected-regression": "regression" },
    ...(managedProof ? { artifactPaths: { build: managedProof }, outputRetention: { schema_version: 1, roots: { build: ["artifacts/build"] } } } : {}),
    commit: { conventional: true, require_version_suffix: false, require_task_trailer: false, version_file: "VERSION", version_surfaces: [], changelog_files: ["CHANGELOG.md"] } }));
  await writeFile(path.join(target, ".captain-sdlc", "merge-policy.json"), JSON.stringify({ schema_version: 1, strictness: "low" }));
  await writeFile(path.join(target, ".gitignore"), ".captain-sdlc/worktrees/\nassets/ignored.uasset\n" + (registered ? "artifacts/\n" : ""));
  await writeFile(path.join(target, ".gitattributes"), `*.uasset filter=lfs diff=lfs merge=lfs -text${lockable ? " lockable" : ""}\n*.txt text eol=lf\n`);
  await writeFile(path.join(target, "VERSION"), "1.0.0\n"); await writeFile(path.join(target, "CHANGELOG.md"), "# Changelog\n");
  if (!withoutAssets) { await writeFile(path.join(target, "assets", "changed.uasset"), oldAsset); await writeFile(path.join(target, "assets", "deleted.uasset"), oldAsset); }
  await writeFile(path.join(target, "normal.txt"), "old\n"); await git(target, "add", "."); await git(target, "commit", "-m", "fixture baseline");
  const oldHead = await git(target, "rev-parse", "HEAD"), source = path.join(target, ".captain-sdlc", "worktrees", "task");
  if (registered) assert.equal((await ensureWorktree(target, oldHead, "task", undefined, undefined, data)).worktreePath, source);
  else await git(target, "worktree", "add", "-b", "task", source);
  if (!withoutAssets) {
    if (lockable && process.platform === "win32") for (const name of ["changed.uasset", "deleted.uasset"]) await chmod(path.join(source, "assets", name), 0o666);
    await writeFile(path.join(source, "assets", "changed.uasset"), newAsset);
    if (sourceChanges === "mixed") {
      await writeFile(path.join(source, "assets", "added.uasset"), newFile);
      await unlink(path.join(source, "assets", "deleted.uasset"));
    }
    await git(source, "add", "assets");
  }
  if (sourceChanges === "mixed") {
    await writeFile(path.join(source, "normal.txt"), "new\n");
    await git(source, "add", "normal.txt");
  }
  await git(source, "commit", "-m", "feat(test): update LFS fixture");
  const newHead = await git(source, "rev-parse", "HEAD"), store = new MergeWorkflowStore(data, async () => ok);
  const args = { source_worktree: source, target_worktree: target, target_branch: "main", session_id: "ff-session" };
  return { container, target, source, data, oldHead, newHead, store, args };
}

export function interruptOnce(store: MergeWorkflowStore, phase: string) {
  let hit = false;
  (store as any).fastForwardCheckpoint = async (current: string) => { if (!hit && current === phase) { hit = true; throw new Error(`simulated interruption: ${phase}`); } };
  return () => hit;
}

export async function nestedFixture(t: TestContext) {
  const f = await fixture(t, true);
  await mkdir(path.join(f.source, "Tools", "Captain"), { recursive: true });
  await mkdir(path.join(f.source, "Game", "Fixtures"), { recursive: true });
  await writeFile(path.join(f.source, "Tools", "Captain", "gate.txt"), "nested gate\n");
  await writeFile(path.join(f.source, "Game", "Fixtures", "fixture.uasset"), newFile);
  await git(f.source, "add", "Tools", "Game"); await git(f.source, "commit", "-m", "feat(test): add nested fixture directories");
  f.newHead = await git(f.source, "rev-parse", "HEAD");
  return f;
}
