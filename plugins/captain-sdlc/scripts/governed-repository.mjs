import { execFile } from "node:child_process";
import { promisify } from "node:util";

const exec = promisify(execFile);

export async function repositoryUsesLowStrictness(cwd) {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_PAGER: "cat", GIT_NO_REPLACE_OBJECTS: "1", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null" };
  try {
    const result = await exec("git", ["show", "HEAD:.captain-sdlc/merge-policy.json"], { cwd, env, windowsHide: true });
    return JSON.parse(result.stdout).strictness === "low";
  } catch {
    return false;
  }
}

export async function verifyLowStrictCompletion(cwd) {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_PAGER: "cat", GIT_NO_REPLACE_OBJECTS: "1", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null" };
  try {
    // This is a turn-hygiene check, not task proof. A clean committed worktree
    // is valid; requiring a dirty file encourages scratch junk and blocks closure.
    await exec("git", ["diff", "--check", "HEAD"], { cwd, env, windowsHide: true });
    return { ok: true };
  } catch (error) {
    return { ok: false, reason: error?.stderr?.trim() || "low-strict completion verification failed" };
  }
}

// Only an explicit Git absence result proves that a directory is outside Git.
// Missing binaries, unreadable objects and ownership failures remain protected.
export async function repositoryState(cwd) {
  const env = { ...process.env, LC_ALL: "C", GIT_TERMINAL_PROMPT: "0", GIT_PAGER: "cat", GIT_NO_REPLACE_OBJECTS: "1", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null" };
  for (const variable of ["GIT_DIR","GIT_WORK_TREE","GIT_COMMON_DIR","GIT_INDEX_FILE","GIT_OBJECT_DIRECTORY"]) delete env[variable];
  try {
    const result = await exec("git", ["--no-optional-locks","ls-tree","--full-tree","HEAD","--",".captain-sdlc/codex-policy.json"], { cwd, env, windowsHide: true });
    return result.stdout.trim() ? "governed" : "local";
  } catch (error) {
    return error.code === 128 && /^fatal: not a git repository \(or any of the parent directories\): \.git\s*$/i.test(error.stderr)
      ? "outside" : "unknown";
  }
}

export async function repositoryIsGoverned(cwd) {
  const state = await repositoryState(cwd);
  return state === "governed" || state === "unknown";
}
