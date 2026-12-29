import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";

// Create one real empty repo per fixture module in a Windows test worker.
// Snapshot bytes before the first caller can write anything. Later repos
// share no writable files, Git objects, refs, index or LFS storage.
export function emptyRepository(
  git: (cwd: string, ...args: string[]) => Promise<string>,
  { lfs = false, name = "Captain Test", email = "captain@example.invalid" } = {},
) {
  async function initialize(target: string) {
    await git(target, "init", "-b", "main");
    await git(target, "config", "core.autocrlf", "false");
    await git(target, "config", "user.name", name);
    await git(target, "config", "user.email", email);
    if (lfs) await git(target, "lfs", "install", "--local");
  }

  async function snapshot(target: string) {
    await initialize(target);
    const entries = await readdir(path.join(target, ".git"), { recursive: true, withFileTypes: true });
    if (!entries.every(entry => entry.isDirectory() || entry.isFile())) return;
    return Promise.all(entries.map(async entry => {
      const absolute = path.join(entry.parentPath, entry.name);
      return { relative: path.relative(target, absolute), bytes: entry.isFile() ? await readFile(absolute) : null };
    }));
  }

  let template: ReturnType<typeof snapshot> | undefined;
  return async (target: string) => {
    await mkdir(target);
    if (process.platform !== "win32") return initialize(target);
    if (!template) {
      template = snapshot(target);
      await template;
      return;
    }
    const entries = await template;
    if (!entries) return initialize(target);
    await mkdir(path.join(target, ".git"));
    for (const { relative, bytes } of entries) {
      const file = path.join(target, relative);
      if (bytes === null) await mkdir(file, { recursive: true });
      else await writeFile(file, bytes, { flag: "wx" });
    }
  };
}
