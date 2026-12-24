import { createHash } from "node:crypto";
import { lstat, readFile, readdir, realpath, statfs } from "node:fs/promises";
import path from "node:path";
import { git, withReadOnlyGit } from "./workspace.js";

type State = "verified" | "missing" | "changed" | "inaccessible" | "ownership-unverified" | "outside-limit";
type Item = { kind: "git" | "archive" | "archive_file"; path: string; state: State; evidence_id: string;
  head?: string; branch?: string; common_git_dir?: string; bytes?: number; expected_sha256?: string; next_action: string };
type Root = { path: string; state: "observed" | "inaccessible" | "partial"; available_bytes?: number };
const maxRoots = 20, maxChildren = 64, maxFiles = 64;
const manifestLimit = 1024 * 1024, evidenceLimit = 32 * 1024 * 1024;
const isMissing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === "ENOENT";
const oid = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const key = (value: string) => process.platform === "win32" ? path.resolve(value).toLowerCase() : path.resolve(value);
const digest = (value: Buffer | string) => createHash("sha256").update(value).digest("hex");
const inside = (root: string, file: string) => {
  const relative = path.relative(key(root), key(file));
  return relative === "" || (!path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(`..${path.sep}`));
};

function evidence(kind: Item["kind"], file: string, state: State, next_action: string): Item {
  return { kind, path: file, state, evidence_id: digest(`${kind}\0${key(file)}`), next_action };
}

async function boundedFile(file: string, maximum: number) {
  const first = await lstat(file);
  if (!first.isFile() || key(await realpath(file)) !== key(file)) throw new Error("Evidence path was redirected");
  if (first.size > maximum) return undefined;
  const contents = await readFile(file);
  const last = await lstat(file);
  if (first.dev !== last.dev || first.ino !== last.ino || first.size !== last.size || first.mtimeMs !== last.mtimeMs || contents.length !== last.size) {
    throw new Error("Evidence changed during observation");
  }
  return contents;
}

async function readArchive(directory: string): Promise<Item[]> {
  const file = path.join(directory, "manifest.json");
  let data: Buffer | undefined;
  try { data = await boundedFile(file, manifestLimit); }
  catch (error) { return isMissing(error) ? [] : [evidence("archive", file, "inaccessible", "Verify the manifest path and read access.")]; }
  if (!data) return [evidence("archive", file, "outside-limit", "Read the selected manifest independently under its existing custody rules.")];
  let entries: unknown[];
  try {
    const parsed = JSON.parse(data.toString("utf8")) as { files?: unknown; protectedPayload?: unknown };
    const list = parsed.files ?? parsed.protectedPayload;
    if (!Array.isArray(list)) throw new Error("Unsupported manifest selection");
    entries = list;
  } catch {
    return [evidence("archive", file, "ownership-unverified", "Resolve the manifest format and signed archive provenance before considering restoration.")];
  }
  const items: Item[] = [{ ...evidence("archive", file, "ownership-unverified", "Match the manifest digest to a repository, task and authenticated receipt."),
    evidence_id: digest(data), bytes: data.length }];
  if (entries.length > maxFiles) items.push(evidence("archive", file, "outside-limit", "Inspect the remaining manifest entries in an explicitly selected bounded pass."));
  for (const entry of entries.slice(0, maxFiles)) {
    if (!entry || typeof entry !== "object") continue;
    const binding = entry as { path?: unknown; bytes?: unknown; sha256?: unknown };
    if (typeof binding.path !== "string" || typeof binding.bytes !== "number" || !Number.isSafeInteger(binding.bytes) || binding.bytes < 0 ||
      typeof binding.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(binding.sha256)) continue;
    const parts = binding.path.split(/[/\\]/);
    const target = path.resolve(directory, binding.path);
    if (!inside(directory, target) || parts.some(part => !part || /^(?:\.{1,2}|\.git|\.env(?:\..*)?|credentials(?:\..*)?|secrets?(?:\..*)?)$/i.test(part) || /[:\x00-\x1f]/.test(part))) {
      items.push(evidence("archive_file", file, "ownership-unverified", "The manifest contains an unsafe or sensitive file selector. Verify its disposition without reading its payload."));
      continue;
    }
    try {
      const contents = await boundedFile(target, evidenceLimit);
      if (!contents) {
        items.push(evidence("archive_file", target, "outside-limit", "Verify the selected evidence bytes in a bounded operator action."));
        continue;
      }
      const actual = digest(contents);
      const state = actual === binding.sha256 && contents.length === binding.bytes ? "verified" : "changed";
      items.push({ ...evidence("archive_file", target, state, state === "verified" ? "Associate the exact bytes with their original signed reference before restoring." : "Find the artifact matching the manifest digest.") ,
        evidence_id: actual, bytes: contents.length, expected_sha256: binding.sha256 });
    } catch (error) {
      const state = isMissing(error) ? "missing" : "inaccessible";
      items.push({ ...evidence("archive_file", target, state, "Recover or explicitly disposition the exact proof required by the manifest."), expected_sha256: binding.sha256 });
    }
  }
  return items;
}

async function observeGit(directory: string, authorizedGitRoots: readonly string[]): Promise<Item[]> {
  const marker = path.join(directory, ".git");
  let isMarker: boolean;
  try {
    const stat = await lstat(marker);
    if (key(await realpath(marker)) !== key(marker)) return [evidence("git", directory, "ownership-unverified", "Resolve the redirected Git marker with the repository owner.")];
    isMarker = stat.isFile();
    if (!stat.isDirectory() && !isMarker) return [];
  } catch (error) { return isMissing(error) ? [] : [evidence("git", directory, "inaccessible", "Verify the original checkout marker and its ownership.")]; }
  if (isMarker) {
    const content = await boundedFile(marker, 4_096).catch(() => undefined);
    const gitDir = content && /^gitdir: (.+)$/m.exec(content.toString("utf8"))?.[1]?.trim();
    const resolved = gitDir ? await realpath(path.resolve(directory, gitDir)).catch(() => undefined) : undefined;
    if (!resolved || !authorizedGitRoots.some(root => inside(root, resolved))) {
      return [evidence("git", directory, "ownership-unverified", "Match the displaced worktree marker to an explicitly selected retained Git common directory.")];
    }
  }
  try {
    const [root, head, common, branch] = await withReadOnlyGit(() => Promise.all([
      git(["rev-parse", "--show-toplevel"], directory), git(["rev-parse", "--verify", "HEAD^{commit}"], directory),
      git(["rev-parse", "--path-format=absolute", "--git-common-dir"], directory), git(["symbolic-ref", "--quiet", "HEAD"], directory).catch(() => ""),
    ]));
    if (!oid.test(head) || key(root) !== key(directory) || !authorizedGitRoots.some(root => inside(root, common))) {
      return [evidence("git", directory, "ownership-unverified", "Verify the repository binding and exact HEAD with its owner.")];
    }
    return [{ ...evidence("git", directory, "ownership-unverified", "Compare the exact tip with the owning repository and recover or assign the existing task before any change."),
      evidence_id: digest(`${key(common)}\0${branch}\0${head}`), head, common_git_dir: common, ...(branch ? { branch } : {}) }];
  } catch {
    return [evidence("git", directory, "inaccessible", "Verify Git access and the original checkout binding.")];
  }
}

export async function inventoryRecoveryRoots(selected: readonly string[], knownCommonGitDir?: string) {
  if (selected.length > maxRoots) throw new Error(`Select at most ${maxRoots} recovery roots per pass`);
  const roots: Root[] = [], items: Item[] = [];
  const allowed = [...new Map(selected.map(root => [key(root), path.resolve(root)])).values()].sort();
  const authorizedGitRoots = [...allowed, ...(knownCommonGitDir ? [knownCommonGitDir] : [])];
  for (const root of allowed) {
    try {
      if (root === path.parse(root).root || !(await lstat(root)).isDirectory() || key(await realpath(root)) !== key(root)) throw new Error("Inventory root must be a dedicated ordinary directory");
      const children = (await readdir(root, { withFileTypes: true })).filter(entry => entry.isDirectory() && !entry.name.startsWith("."))
        .map(entry => entry.name).sort();
      const space = await statfs(root).catch(() => undefined);
      roots.push({ path: root, state: children.length > maxChildren ? "partial" : "observed",
        ...(space ? { available_bytes: space.bavail * space.bsize } : {}) });
      for (const directory of [root, ...children.slice(0, maxChildren).map(child => path.join(root, child))]) {
        if (key(await realpath(directory)) !== key(directory)) continue;
        items.push(...await observeGit(directory, authorizedGitRoots), ...await readArchive(directory));
      }
    } catch {
      if (!roots.some(item => item.path === root)) roots.push({ path: root, state: "inaccessible" });
      else roots.find(item => item.path === root)!.state = "partial";
    }
  }
  return { read_only: true as const, observed_at: new Date().toISOString(), roots, items };
}
