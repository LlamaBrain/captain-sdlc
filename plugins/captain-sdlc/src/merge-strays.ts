import { lstat } from "node:fs/promises";
import path from "node:path";
import { assertSafeGitAttributesInWorktree, git, gitRaw, readOnlyWorktreeStatus } from "./workspace.js";

type StrayFile = { path: string; blob: string };
export type TemporaryMergeStash = {
  side: "source" | "target";
  head: string;
  marker: string;
  files: StrayFile[];
  state: "parking" | "parked" | "restored" | "restore_blocked";
  stash_oid?: string;
  failure?: string;
};

const records = (output: string) => output.split("\0").filter(Boolean);
const stashConfig = ["-c", "core.autocrlf=false", "-c", "user.name=Captain SDLC", "-c", "user.email=captain@localhost.invalid"];

export async function snapshotMergeStrays(worktree: string): Promise<StrayFile[]> {
  const { status: porcelain } = await readOnlyWorktreeStatus(worktree, false, "none");
  const status = records(porcelain);
  const tracked = status.find(entry => !entry.startsWith("?? "));
  if (tracked) throw new Error("Merge Prep needs a clean tracked index and worktree. Resolve " + JSON.stringify(tracked.slice(3)) + " in " + worktree);
  const paths = status.map(entry => entry.slice(3)).sort();
  for (const relative of paths) {
    const segments = relative.split("/");
    if (relative.includes("\\") || relative.includes("\uFFFD") || segments.some(unsupportedSegment) ||
        /(^|\/)\.git(attributes|ignore)$/i.test(relative) || /^\.captain-sdlc\/[^/]+$/i.test(relative) || /^changes\.md$/i.test(relative)) {
      throw new Error("Merge Prep needs an explicit disposition for " + JSON.stringify(relative) + " in " + worktree);
    }
  }
  if (!paths.length) return [];
  await assertNoGitConversion(worktree, paths);
  const files: StrayFile[] = [];
  for (const relative of paths) {
    const blob = await worktreeBlob(worktree, relative);
    if (!blob) throw new Error("Merge Prep stray file changed before it could be parked: " + JSON.stringify(relative));
    files.push({ path: relative, blob });
  }
  return files;
}

function unsupportedSegment(segment: string) {
  if (!segment || segment === "." || segment === ".." || segment.toLowerCase() === ".git") return true;
  return process.platform === "win32" && (/[<>:"|?*]|[. ]$/.test(segment) ||
    /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(segment));
}

export async function parkMergeStrays(worktree: string, stash: TemporaryMergeStash): Promise<string> {
  let oid = await findStash(worktree, stash.marker);
  if (!oid) {
    const actual = await snapshotMergeStrays(worktree);
    if (JSON.stringify(actual) !== JSON.stringify(stash.files)) throw new Error("Merge Prep stray files changed after parking was recorded");
    await git(["--literal-pathspecs", ...stashConfig, "stash", "push", "--include-untracked", "--message", stash.marker, "--",
      ...stash.files.map(file => file.path)], worktree);
    oid = await findStash(worktree, stash.marker);
    if (!oid) throw new Error("Git did not create the recorded temporary merge stash");
  }
  await assertStashContents(worktree, stash, oid);
  return oid;
}

async function findStash(worktree: string, marker: string) {
  const lines = (await gitRaw(["stash", "list", "--format=%H%x00%s"], worktree)).split(/\r?\n/);
  const matches = lines.filter(line => line.endsWith(": " + marker)).map(line => line.split("\0", 1)[0]);
  if (matches.length > 1) throw new Error("Merge Prep temporary stash marker is ambiguous");
  return matches[0];
}

export async function containsIgnoredStrays(worktree: string, paths: string[]) {
  try { await lstat(worktree); }
  catch (error: any) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
  return Boolean(await gitRaw(["--literal-pathspecs", "ls-files", "--others", "--ignored", "--exclude-standard", "-z", "--", ...paths], worktree));
}

export async function remainingStrayPath(worktree: string, stash: TemporaryMergeStash) {
  for (const file of stash.files) {
    try {
      await lstat(path.join(worktree, file.path));
      return file.path;
    } catch (error: any) {
      if (error.code !== "ENOENT") throw error;
    }
  }
}

export async function restoreMergeStrays(worktree: string, stash: TemporaryMergeStash): Promise<void> {
  const oid = stash.stash_oid;
  if (!oid) throw new Error("Temporary merge stash has no recorded Git object to restore");
  await assertStashContents(worktree, stash, oid);
  const paths = stash.files.map(file => file.path);
  await assertNoGitConversion(worktree, paths);
  const tracked = records(await gitRaw(["--literal-pathspecs", "ls-files", "-z", "--", ...paths], worktree));
  if (tracked.length) throw new Error("The integrated checkout tracks " + tracked.map(relative => JSON.stringify(relative)).join(", "));
  const present = [];
  for (const file of stash.files) {
    const blob = await worktreeBlob(worktree, file.path);
    if (!blob) continue;
    if (blob !== file.blob) throw new Error("The checkout already contains " + JSON.stringify(file.path));
    present.push(file.path);
  }
  if (present.length === stash.files.length) return;
  if (present.length) throw new Error("The checkout already contains part of this stash: " + present.map(relative => JSON.stringify(relative)).join(", "));
  await git([...stashConfig, "stash", "apply", oid], worktree);
  for (const file of stash.files) {
    if (await worktreeBlob(worktree, file.path) !== file.blob) throw new Error("Could not verify restored file " + JSON.stringify(file.path));
  }
}

async function worktreeBlob(worktree: string, relative: string): Promise<string | undefined> {
  const segments = relative.split("/");
  try {
    let current = worktree;
    for (const directory of segments.slice(0, -1)) {
      current = path.join(current, directory);
      if (!(await lstat(current)).isDirectory()) throw new Error("Expected a regular directory while handling " + JSON.stringify(relative));
    }
    if (!(await lstat(path.join(current, segments.at(-1)!))).isFile()) throw new Error("Expected a regular file at " + JSON.stringify(relative));
  } catch (error: any) {
    if (error.code === "ENOENT") return undefined;
    throw error;
  }
  return git(["hash-object", "--no-filters", "--", relative], worktree);
}

async function assertNoGitConversion(worktree: string, paths: string[]) {
  await assertSafeGitAttributesInWorktree(worktree, paths);
  const attributes = records(await gitRaw(["check-attr", "-z", "text", "eol", "ident", "working-tree-encoding", "filter", "--", ...paths], worktree));
  for (let index = 0; index < attributes.length; index += 3) {
    if (!["unspecified", "unset"].includes(attributes[index + 2])) {
      throw new Error("Git attribute " + attributes[index + 1] + " requires an explicit disposition for " + JSON.stringify(attributes[index]));
    }
  }
}

async function assertStashContents(worktree: string, stash: TemporaryMergeStash, oid: string) {
  const identities = (await git(["rev-parse", oid + "^1", oid + "^2^{tree}", oid + "^{tree}", stash.head + "^{tree}"], worktree)).split(/\r?\n/);
  if (identities[0] !== stash.head || identities[1] !== identities[3] || identities[2] !== identities[3]) {
    throw new Error("Temporary merge stash " + oid + " contains tracked changes or has the wrong base");
  }
  const files = records(await gitRaw(["ls-tree", "-rz", oid + "^3"], worktree)).map(entry => {
    const tab = entry.indexOf("\t"), header = entry.slice(0, tab).split(" ");
    return { path: entry.slice(tab + 1), blob: header[2] };
  }).sort((left, right) => left.path < right.path ? -1 : left.path > right.path ? 1 : 0);
  if (JSON.stringify(files) !== JSON.stringify(stash.files)) throw new Error("Temporary merge stash " + oid + " differs from the signed file snapshot");
}
