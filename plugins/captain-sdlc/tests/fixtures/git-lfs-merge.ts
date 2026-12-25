import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { type TestContext } from "node:test";
import { promisify } from "node:util";
import type { MergeWorkflowStore } from "../../src/merge-workflow.js";

const exec = promisify(execFile);
const env = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null", GIT_TERMINAL_PROMPT: "0", GIT_ATTR_NOSYSTEM: "1", GIT_NO_REPLACE_OBJECTS: "1" };
for (const key of Object.keys(env)) if (/^GIT_(?:DIR|WORK_TREE|COMMON_DIR|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|CONFIG_COUNT|CONFIG_PARAMETERS|CONFIG_KEY_\d+|CONFIG_VALUE_\d+)$/i.test(key)) delete env[key];
export const git = async (cwd: string, ...args: string[]) => (await exec("git", args, { cwd, env, windowsHide: true, maxBuffer: 16 * 1024 * 1024 })).stdout.trim();
export const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
export const baseA = Buffer.from(Array.from({ length: 512 }, (_, i) => (i * 17 + 3) % 256));
export const baseB = Buffer.from(Array.from({ length: 512 }, (_, i) => (i * 23 + 9) % 256));
export const oursA = Buffer.from(Array.from({ length: 512 }, (_, i) => (i * 31 + 13) % 256));
export const theirsA = Buffer.from(Array.from({ length: 512 }, (_, i) => (i * 37 + 19) % 256));
export const theirsB = Buffer.from(Array.from({ length: 512 }, (_, i) => (i * 41 + 7) % 256));
export const resolvedA = Buffer.from("manual resolution\0\xff", "latin1");
export const ok = { exitCode: 0, stdout: "fixture gate passed", stderr: "" };

export async function fixture(t: TestContext) {
  const container = await mkdtemp(path.join(tmpdir(), "captain-lfs-merge-"));
  t.after(async () => {
    assert.equal(path.dirname(container), path.resolve(tmpdir()));
    assert.ok(path.basename(container).startsWith("captain-lfs-merge-"));
    await rm(container, { recursive: true, force: true });
  });
  const target = path.join(container, "target"), source = path.join(target, ".captain-sdlc", "worktrees", "task"), data = path.join(container, "authority"), marker = path.join(container, "unsafe-driver-ran.txt");
  await mkdir(target);
  await git(target, "init", "-b", "main");
  await git(target, "config", "user.name", "Captain Test");
  await git(target, "config", "user.email", "captain@example.invalid");
  await git(target, "config", "core.autocrlf", "false");
  await git(target, "lfs", "install", "--local");
  await mkdir(path.join(target, ".captain-sdlc"));
  await writeFile(path.join(target, ".captain-sdlc/codex-policy.json"), JSON.stringify({ profile: "low", visualRequired: false,
    commands: { build: "trusted build", ticket: "trusted ticket", "feature-smoke": "trusted smoke", "affected-regression": "trusted regression" },
    commit: { conventional: true, require_version_suffix: false, require_task_trailer: false, version_file: "VERSION", version_surfaces: [], changelog_files: ["CHANGELOG.md"] } }));
  await writeFile(path.join(target, ".captain-sdlc/merge-policy.json"), JSON.stringify({ schema_version: 1, strictness: "low" }));
  await writeFile(path.join(target, ".gitignore"), ".captain-sdlc/worktrees/\n");
  await writeFile(path.join(target, ".gitattributes"), "*.uasset filter=lfs diff=lfs merge=lfs -text\n*.bin binary\n");
  await writeFile(path.join(target, "VERSION"), "1.0.0\n");
  await writeFile(path.join(target, "CHANGELOG.md"), "# Changelog\n");
  await writeFile(path.join(target, "shared.txt"), "first\nsecond\nthird\nfourth\nfifth\n");
  await writeFile(path.join(target, "raw.bin"), "first\nsecond\nthird\nfourth\nfifth\n");
  await writeFile(path.join(target, "asset_a.uasset"), baseA);
  await writeFile(path.join(target, "asset_b.uasset"), baseB);
  await git(target, "add", "."); await git(target, "commit", "-m", "fixture baseline");
  const base = await git(target, "rev-parse", "HEAD");
  await git(target, "worktree", "add", "-b", "task", source);
  const args = { source_worktree: source, target_worktree: target, target_branch: "main", session_id: "lfs-divergent-session" };
  return { container, target, source, data, marker, base, args };
}

export async function commitFiles(root: string, files: string[], message: string) {
  await git(root, "add", "--", ...files);
  await git(root, "commit", "-m", message);
  return git(root, "rev-parse", "HEAD");
}
export async function poisonConfiguredDrivers(f: Awaited<ReturnType<typeof fixture>>) {
  const command = `node -e "require('node:fs').writeFileSync('${f.marker.replaceAll("\\", "/")}', 'unsafe driver ran')"`;
  for (const setting of ["filter.lfs.clean", "filter.lfs.smudge", "filter.lfs.process", "merge.lfs.driver"]) await git(f.target, "config", "--local", setting, command);
}
export async function assertNoUnsafeDriver(f: Awaited<ReturnType<typeof fixture>>) { await assert.rejects(access(f.marker), { code: "ENOENT" }); }
export function interruptOnce(store: MergeWorkflowStore, phase: string) {
  let hit = false;
  (store as any).lfsMergeCheckpoint = async (current: string) => { if (!hit && current === phase) { hit = true; throw new Error(`simulated interruption: ${phase}`); } };
  return () => hit;
}
export async function interruptedId(store: MergeWorkflowStore, args: Awaited<ReturnType<typeof fixture>>["args"]) {
  let mergeId = "";
  await assert.rejects(store.prep(args), (error: any) => {
    assert.match(String(error), /simulated interruption/);
    assert.equal(typeof error.merge_id, "string");
    mergeId = error.merge_id;
    return true;
  });
  return mergeId;
}
