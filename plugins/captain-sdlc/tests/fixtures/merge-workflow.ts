import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { LifecycleStore } from "../../src/lifecycle.js";
import { assertWorktreeBinding, ensureWorktree, loadPolicy } from "../../src/workspace.js";

const exec = promisify(execFile);

export const git = async (cwd: string, ...args: string[]) => (await exec("git", args, { cwd, windowsHide: true })).stdout.trim();

export const ok = { exitCode: 0, stdout: "pass", stderr: "" };

export async function fixture(strictness = "low", registered = false, hostedRepository?: { id: number; fullName: string }, pruneLocal = false,
  retirement_reference?: { files: string[]; required: boolean }, fixtureTemp = tmpdir(), hostedConfig: Record<string, unknown> = {}) {
  const container = await mkdtemp(path.join(fixtureTemp, "captain-merge-")), target = path.join(container, "target"), source = path.join(target, ".captain-sdlc", "worktrees", "task"), data = path.join(container, "authority");
  await mkdir(target); await git(target, "init", "-b", "main"); await git(target, "config", "core.autocrlf", "false"); await git(target, "config", "user.name", "Captain Test"); await git(target, "config", "user.email", "captain@example.invalid"); await mkdir(path.join(target, ".captain-sdlc"));
  await writeFile(path.join(target, ".captain-sdlc", "codex-policy.json"), JSON.stringify({ profile: "low", visualRequired: false, commands: { build: "trusted build", ticket: "trusted ticket", "feature-smoke": "trusted smoke", "affected-regression": "trusted affected", "super-smoke": "trusted ritual" }, commit: { conventional: true, require_version_suffix: false, require_task_trailer: false, version_file: "VERSION", version_surfaces: [], changelog_files: ["CHANGELOG.md"] }, sourceManifestExcludes: ["Temp"] }));
  const hosted_squash = hostedRepository ? { ...hostedRepository, allow_captain_merge: true, automation_mode: "solo",
    prune_local_ref: pruneLocal, required_checks: [{ name: "fixture-ci", appId: 4432 }], ...hostedConfig } : undefined;
  await writeFile(path.join(target, ".captain-sdlc", "merge-policy.json"), JSON.stringify({ schema_version: 1, strictness, hosted_squash, retirement_reference })); await writeFile(path.join(target, ".gitignore"), "Temp/\nvendor/\nvendor.meta\n.captain-sdlc/worktrees/\n"); await writeFile(path.join(target, "shared.txt"), "base\n"); await writeFile(path.join(target, "VERSION"), "1.0.0\n"); await writeFile(path.join(target, "CHANGELOG.md"), "base\n"); await git(target, "add", "."); await git(target, "commit", "-m", "baseline"); await git(target, "worktree", "add", "-b", "task", source);
  if (registered) {
    await git(target, "worktree", "remove", source);
    await ensureWorktree(target, await git(target, "rev-parse", "HEAD"), "task", "task", undefined, data);
  }
  return { container, target, source, data, args: { source_worktree: source, target_worktree: target, target_branch: "main", session_id: "session-a" } };
}

export async function commit(cwd: string, filename: string, text: string) { await writeFile(path.join(cwd, filename), text); await git(cwd, "add", filename); await git(cwd, "commit", "-m", "fix(test): change fixture"); }

export async function mergeCommit(cwd: string, paths: string[], subject: string) { await writeFile(path.join(cwd, "VERSION"), "1.0.1\n"); await writeFile(path.join(cwd, "CHANGELOG.md"), "base\nmerge preparation\n"); return { paths: [...paths, "VERSION", "CHANGELOG.md"], subject }; }

export async function activeOwner(f: Awaited<ReturnType<typeof fixture>>, sessionId: string) { const binding = await assertWorktreeBinding(f.source), policy = await loadPolicy(f.source, binding.head), lifecycle = new LifecycleStore(f.data, async () => ok); await lifecycle.markIntent({ intentId: "active", sessionId, turnId: "turn", projectRoot: f.target, prompt: "active implementation" }); return lifecycle.begin({ intentId: "active", objective: "active implementation", projectRoot: f.target, worktreePath: f.source, baseHead: binding.head, branch: binding.branch, commonGitDir: binding.commonGitDir, gitDir: binding.gitDir, policy }); }

export async function bookkeepingFixture() {
  const f = await fixture();
  const policyPath = path.join(f.target, ".captain-sdlc/codex-policy.json");
  const policy = JSON.parse(await readFile(policyPath, "utf8"));
  policy.commit.bookkeeping = { path_file: ".captain-sdlc/captain.ignore" };
  await writeFile(policyPath, JSON.stringify(policy));
  await mkdir(path.join(f.target, ".captain-sdlc/notebook"));
  await writeFile(path.join(f.target, ".captain-sdlc/notebook/notes.json"), "{}\n");
  await writeFile(path.join(f.target, ".captain-sdlc/captain.ignore"), "# Operational records stay tracked\n/.captain-sdlc/notebook/\n/Churn/*.md\n");
  await git(f.target, "add", ".captain-sdlc/codex-policy.json", ".captain-sdlc/captain.ignore", ".captain-sdlc/notebook/notes.json");
  await git(f.target, "commit", "-m", "fixture bookkeeping opt-in");
  await git(f.source, "merge", "--ff-only", await git(f.target, "rev-parse", "HEAD"));
  return f;
}
