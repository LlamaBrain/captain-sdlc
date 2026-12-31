import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, mkdir, readdir, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { putAuthorizedOnceExact, readAuthorizedReadOnly } from "./authority.js";
import type { TaskEvidenceCustodyDependencies } from "./task-evidence-custody.js";
import { gitEvidenceManifestBytes, gitEvidenceManifestPath } from "./task-evidence-git-publication.js";

type Publication = Parameters<TaskEvidenceCustodyDependencies["publish"]>[0];

export type TaskEvidenceCandidateInput = Pick<Publication, "manifest" | "artifacts"> & {
  stagingDirectory: string;
  /** Captain's retained authority store. The candidate must never contain this store. */
  authorityRoot: string;
  limits: {
    /** Maximum selected artifact count, excluding the canonical manifest. */
    maxFiles: number;
    maxBlobBytes: number;
    /** Maximum combined artifact and manifest bytes. */
    maxBytes: number;
  };
};

export type TaskEvidenceCandidate = {
  candidateDirectory: string;
  commit: string;
  manifest: { path: string; sha256: string; byteLength: number };
};

type File = { path: string; bytes: Uint8Array };
type Tree = { files: Map<string, string>; children: Map<string, Tree> };
type GitObject = { id: string; type: "blob" | "tree" | "commit"; bytes: Uint8Array };
type Identity = { device: string; inode: string; birthtimeNs: string };
type Owner = {
  schemaVersion: 1;
  stagingDirectory: string;
  candidateDirectory: string;
  manifestSha256: string;
  identity: Identity;
};

const retainedRef = "refs/captain/evidence/candidate";
const ownerBucket = "task-evidence-candidate-owners";
const emptyRef = "0".repeat(40);
const hashPattern = /^[a-f0-9]{64}$/;
const windowsDevice = /^(?:CON|PRN|AUX|NUL|CLOCK\$|CONIN\$|CONOUT\$|COM[0-9¹²³]|LPT[0-9¹²³])$/;
const maxGitHubBlobBytes = 9_000_000;
const maxGitHubTreeEntries = 512;
const maxTreeOutput = 524_288;
const candidateWriters = new Map<string, Promise<void>>();
const retryDelays = [0, 75, 150, 300, 600];

function failure(code: string): Error {
  return Object.assign(new Error(`Git evidence candidate ${code}`), { code });
}

function requireMatch(condition: unknown, code: string): asserts condition {
  if (!condition) throw failure(code);
}

function digest(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function hasCode(error: unknown, code: string): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.code === code;
}

function validComponent(component: string): boolean {
  return component.length > 0 && component === component.trim() && Buffer.byteLength(component) <= 255 &&
    !/[<>:"\\|?*%\u0000-\u001f\u007f]|\.$|~\d+(?=\.|$)/.test(component) &&
    component.toLowerCase() !== ".git" && !windowsDevice.test(component.split(".", 1)[0].trimEnd().toUpperCase());
}

function validatePaths(paths: readonly string[]) {
  const observed = new Map<string, { path: string; directory: boolean }>();
  let treeBytes = 0;
  for (const file of paths) {
    requireMatch(typeof file === "string" && file.normalize("NFC") === file &&
      Buffer.from(file, "utf8").toString("utf8") === file, "unsafe-path");
    const segments = file.split("/");
    let prefix = "";
    for (const [index, component] of segments.entries()) {
      requireMatch(validComponent(component), "unsafe-path");
      prefix = prefix ? `${prefix}/${component}` : component;
      const directory = index < segments.length - 1;
      const key = prefix.toUpperCase();
      const old = observed.get(key);
      requireMatch(!old || (old.path === prefix && old.directory && directory), "unsafe-path");
      if (!old) {
        observed.set(key, { path: prefix, directory });
        treeBytes += Buffer.byteLength(prefix) + 128;
      }
    }
  }
  requireMatch(observed.size <= maxGitHubTreeEntries && treeBytes <= maxTreeOutput, "budget-exceeded");
}

function selectedFiles(input: TaskEvidenceCandidateInput) {
  const { maxFiles, maxBlobBytes, maxBytes } = input.limits;
  requireMatch([maxFiles, maxBlobBytes, maxBytes].every(value => Number.isSafeInteger(value) && value > 0), "budget-exceeded");
  const { manifest, artifacts } = input;
  requireMatch(manifest?.schemaVersion === 1 && Array.isArray(manifest.artifacts) && Array.isArray(artifacts) &&
    artifacts.length > 0 && artifacts.length === manifest.artifacts.length, "selection-mismatch");
  requireMatch(artifacts.length <= maxFiles, "budget-exceeded");
  validatePaths([...manifest.artifacts.map(artifact => artifact.path), gitEvidenceManifestPath]);
  const expected = new Map(manifest.artifacts.map(artifact => [artifact.path, artifact]));
  const observed = new Set<string>();
  const blobLimit = Math.min(maxBlobBytes, maxGitHubBlobBytes);
  let remaining = maxBytes;
  const selected: File[] = [];
  for (const artifact of artifacts) {
    const approved = expected.get(artifact.path);
    requireMatch(approved && !observed.has(artifact.path) && artifact.bytes instanceof Uint8Array &&
      approved.bytes === artifact.bytes.byteLength && typeof approved.sha256 === "string" && approved.sha256.length === 64 &&
      hashPattern.test(approved.sha256), "selection-mismatch");
    requireMatch(artifact.bytes.byteLength <= blobLimit && artifact.bytes.byteLength <= remaining, "budget-exceeded");
    remaining -= artifact.bytes.byteLength;
    const bytes = Buffer.from(artifact.bytes);
    requireMatch(digest(bytes) === approved.sha256, "selection-mismatch");
    selected.push({ path: artifact.path, bytes });
    observed.add(artifact.path);
  }
  const index = gitEvidenceManifestBytes(manifest);
  requireMatch(index.byteLength <= blobLimit && index.byteLength <= remaining, "budget-exceeded");
  const reference = { path: gitEvidenceManifestPath, sha256: digest(index), byteLength: index.byteLength };
  const files = [...selected, { path: gitEvidenceManifestPath, bytes: index }];
  files.sort((left, right) => Buffer.compare(Buffer.from(left.path), Buffer.from(right.path)));
  return { files, reference };
}

async function canonicalStaging(directory: string): Promise<string> {
  requireMatch(typeof directory === "string" && path.isAbsolute(directory), "unsafe-staging");
  const root = path.resolve(directory);
  try {
    const [stat, canonical] = await Promise.all([lstat(root), realpath(root)]);
    requireMatch(stat.isDirectory() && !stat.isSymbolicLink() && canonical === root, "unsafe-staging");
    return canonical;
  } catch {
    throw failure("unsafe-staging");
  }
}

function localGit(directory: string, args: string[], input?: Uint8Array, limit = 65_536): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const location = args[0] === "init" ? [] : [`--git-dir=${directory}`];
    const child = spawn("git", ["--no-replace-objects", "--no-lazy-fetch", ...location, ...args], {
      cwd: directory, windowsHide: true, stdio: ["pipe", "pipe", "ignore"],
      env: {
        ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_/i.test(name))),
        GIT_ALLOW_PROTOCOL: "", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
        GIT_NO_LAZY_FETCH: "1", GIT_NO_REPLACE_OBJECTS: "1", GIT_TERMINAL_PROMPT: "0",
      },
    });
    const timer = setTimeout(() => { child.kill(); reject(failure("git-timeout")); }, 30_000);
    timer.unref();
    const output: Buffer[] = [];
    let size = 0;
    child.stdout.on("data", (chunk: Buffer) => {
      size += chunk.byteLength;
      if (size <= limit) output.push(chunk);
      else { child.kill(); reject(failure("git-output-limit")); }
    });
    child.stdin.on("error", () => {});
    child.stdin.end(input);
    child.on("error", () => { clearTimeout(timer); reject(failure("git-unavailable")); });
    child.on("close", code => {
      clearTimeout(timer);
      if (code === 0) resolve(Buffer.concat(output));
      else reject(failure("git-failed"));
    });
  });
}

function gitObject(type: GitObject["type"], bytes: Uint8Array): GitObject {
  const id = createHash("sha1").update(`${type} ${bytes.byteLength}\0`).update(bytes).digest("hex");
  return { id, type, bytes };
}

function addObject(objects: Map<string, GitObject>, object: GitObject) {
  const existing = objects.get(object.id);
  requireMatch(!existing || (existing.type === object.type && Buffer.from(existing.bytes).equals(object.bytes)), "object-mismatch");
  if (!existing) objects.set(object.id, object);
}

function newTree(): Tree {
  return { files: new Map(), children: new Map() };
}

function place(root: Tree, path: string, id: string) {
  const segments = path.split("/");
  const file = segments.pop()!;
  let current = root;
  for (const segment of segments) {
    let child = current.children.get(segment);
    if (!child) {
      child = newTree();
      current.children.set(segment, child);
    }
    current = child;
  }
  current.files.set(file, id);
}

function planTree(tree: Tree, objects: Map<string, GitObject>): string {
  const rows = [...tree.files].map(([name, id]) => ({ name, order: Buffer.from(name), mode: "100644", id }));
  for (const [name, child] of tree.children) {
    rows.push({ name, order: Buffer.from(`${name}/`), mode: "40000", id: planTree(child, objects) });
  }
  rows.sort((left, right) => Buffer.compare(left.order, right.order));
  const object = gitObject("tree", Buffer.concat(rows.flatMap(row => [Buffer.from(`${row.mode} ${row.name}\0`), Buffer.from(row.id, "hex")])));
  addObject(objects, object);
  return object.id;
}

function planObjects(files: readonly File[]) {
  const tree = newTree();
  const objects = new Map<string, GitObject>();
  const listing = new Set<string>();
  for (const file of files) {
    const object = gitObject("blob", file.bytes);
    addObject(objects, object);
    place(tree, file.path, object.id);
    listing.add(`100644 blob ${object.id}\t${file.path}`);
  }
  const treeId = planTree(tree, objects);
  const identity = "Captain Evidence <evidence@captain.invalid> 946684800 +0000";
  const raw = Buffer.from(`tree ${treeId}\nauthor ${identity}\ncommitter ${identity}\n\nSelected Captain evidence\n`);
  const commit = gitObject("commit", raw);
  addObject(objects, commit);
  return { commit: commit.id, objects, listing };
}

async function directoryIdentity(directory: string): Promise<Identity> {
  const stat = await lstat(directory, { bigint: true });
  requireMatch(stat.isDirectory() && !stat.isSymbolicLink() && stat.ino > 0n && await realpath(directory) === directory,
    "candidate-identity-changed");
  return { device: String(stat.dev), inode: String(stat.ino), birthtimeNs: String(stat.birthtimeNs) };
}

async function readOwner(authority: string, id: string): Promise<Owner | undefined> {
  try {
    return await readAuthorizedReadOnly<Owner>(authority, ownerBucket, id);
  } catch (error) {
    if (!hasCode(error, "ENOENT")) throw error;
    try { await lstat(path.join(authority, ownerBucket, `${id}.json`)); }
    catch (missing) { if (hasCode(missing, "ENOENT")) return undefined; throw missing; }
    return readAuthorizedReadOnly<Owner>(authority, ownerBucket, id);
  }
}

async function verifyOwner(owner: Owner, scope: Omit<Owner, "identity">) {
  requireMatch(owner.schemaVersion === scope.schemaVersion && owner.stagingDirectory === scope.stagingDirectory &&
    owner.candidateDirectory === scope.candidateDirectory && owner.manifestSha256 === scope.manifestSha256, "candidate-scope-mismatch");
  const actual = await directoryIdentity(scope.candidateDirectory).catch(error => {
    if (hasCode(error, "ENOENT")) throw failure("candidate-directory-missing");
    throw error;
  });
  requireMatch(owner.identity.device === actual.device && owner.identity.inode === actual.inode &&
    owner.identity.birthtimeNs === actual.birthtimeNs, "candidate-identity-changed");
}

async function claimOwner(authority: string, id: string, scope: Omit<Owner, "identity">): Promise<Owner> {
  const known = await readOwner(authority, id);
  if (known) return known;
  try {
    await mkdir(scope.candidateDirectory, { mode: 0o700 });
  } catch (error) {
    if (!hasCode(error, "EEXIST")) throw error;
    for (const pause of retryDelays) {
      if (pause) await delay(pause);
      const owner = await readOwner(authority, id);
      if (owner) return owner;
    }
    throw failure("candidate-unattested");
  }
  const identity = await directoryIdentity(scope.candidateDirectory);
  return putAuthorizedOnceExact(authority, ownerBucket, id, { ...scope, identity });
}

function loosePath(id: string): string {
  return `objects/${id.slice(0, 2)}/${id.slice(2)}`;
}

function trustedConfig(raw: string): boolean {
  const [header, ...lines] = raw.trimEnd().split(/\r?\n/);
  const normalized = lines.map(line => line.trim().replace(/\s*=\s*/, "="));
  return header === "[core]" && normalized.includes("repositoryformatversion=0") && normalized.includes("bare=true") &&
    normalized.length === new Set(normalized.map(line => line.split("=", 1)[0])).size &&
    normalized.every(line => /^(?:repositoryformatversion=0|bare=true|(?:filemode|symlinks|ignorecase|precomposeunicode)=(?:true|false))$/.test(line));
}

async function inspectLayout(directory: string, plan: ReturnType<typeof planObjects>) {
  const allowedDirectories = new Set(["objects", "objects/info", "objects/pack", "refs", "refs/heads", "refs/tags", "refs/captain", "refs/captain/evidence"]);
  const allowedFiles = new Set(["HEAD", "config", retainedRef]);
  for (const id of plan.objects.keys()) {
    allowedDirectories.add(`objects/${id.slice(0, 2)}`);
    allowedFiles.add(loosePath(id));
  }
  const known = new Set<string>();
  async function inspect(relative: string): Promise<void> {
    const entries = await readdir(path.join(directory, relative));
    requireMatch(entries.length <= allowedFiles.size + allowedDirectories.size, "candidate-layout-conflict");
    for (const entry of entries) {
      const child = relative ? `${relative}/${entry}` : entry;
      if (entry.endsWith(".lock") || (relative.startsWith("objects/") && entry.startsWith("tmp_obj_"))) throw failure("candidate-busy");
      const directoryEntry = allowedDirectories.has(child);
      requireMatch(directoryEntry || allowedFiles.has(child), "candidate-layout-conflict");
      const stat = await lstat(path.join(directory, child));
      if (relative.startsWith("objects/") && stat.isFile() && stat.nlink > 1) throw failure("candidate-busy");
      requireMatch(!stat.isSymbolicLink() && (directoryEntry ? stat.isDirectory() : stat.isFile() && stat.nlink === 1), "candidate-layout-conflict");
      known.add(child);
      if (directoryEntry) await inspect(child);
    }
  }
  await inspect("");
  if (known.has("HEAD")) {
    requireMatch((await readFile(path.join(directory, "HEAD"), "utf8")) === "ref: refs/heads/candidate\n", "candidate-layout-conflict");
  }
  if (known.has("config")) requireMatch(trustedConfig(await readFile(path.join(directory, "config"), "utf8")), "candidate-layout-conflict");
  if (known.has(retainedRef)) {
    requireMatch((await readFile(path.join(directory, retainedRef), "utf8")) === `${plan.commit}\n`, "candidate-ref-conflict");
  }
  return { pinned: known.has(retainedRef), initialized: ["HEAD", "config", "objects", "refs"].every(entry => known.has(entry)) };
}

async function verifyObjects(directory: string, plan: ReturnType<typeof planObjects>) {
  const listing = new TextDecoder("utf-8", { fatal: true }).decode(
    await localGit(directory, ["ls-tree", "--full-tree", "-rz", plan.commit], undefined, maxTreeOutput));
  const rows = listing.slice(0, -1).split("\0");
  requireMatch(listing.endsWith("\0") && rows.length === plan.listing.size && new Set(rows).size === rows.length &&
    rows.every(row => plan.listing.has(row)), "tree-mismatch");
  for (const object of plan.objects.values()) {
    const bytes = await localGit(directory, ["cat-file", object.type, object.id], undefined, object.bytes.byteLength);
    requireMatch(bytes.equals(object.bytes), "object-mismatch");
  }
}

async function prepareOwned(directory: string, plan: ReturnType<typeof planObjects>) {
  const status = await inspectLayout(directory, plan);
  if (status.pinned) {
    requireMatch(status.initialized, "candidate-layout-conflict");
    await verifyObjects(directory, plan);
    return;
  }
  if (!status.initialized) {
    await localGit(directory, ["init", "--quiet", "--bare", "--template=", "--object-format=sha1", "--initial-branch=candidate"]);
  }
  for (const object of plan.objects.values()) {
    const observed = (await localGit(directory, ["hash-object", "-t", object.type, "-w", "--stdin"], object.bytes)).toString("ascii").trim();
    requireMatch(observed === object.id, "object-mismatch");
  }
  await verifyObjects(directory, plan);
  await localGit(directory, ["update-ref", "--no-deref", retainedRef, plan.commit, emptyRef]);
  const observed = (await localGit(directory, ["rev-parse", "--verify", `${retainedRef}^{commit}`])).toString("ascii").trim();
  requireMatch(observed === plan.commit, "commit-mismatch");
}

/** Build or reuse a retained candidate in the directory physically bound by Captain's authority. */
export async function prepareTaskEvidenceCandidate(input: TaskEvidenceCandidateInput): Promise<TaskEvidenceCandidate> {
  const { files, reference } = selectedFiles(input);
  const { authorityRoot } = input;
  const parent = await canonicalStaging(input.stagingDirectory);
  const id = digest(Buffer.from(JSON.stringify([1, parent, reference.sha256])));
  const directory = path.join(parent, `captain-evidence-candidate-${id.slice(0, 32)}`);

  // A local peer's temporary Git objects must not consume the external contention retries.
  // Queue access only. Each caller must establish its own authority and verify the candidate.
  const previous = candidateWriters.get(directory);
  let release!: () => void;
  const current = new Promise<void>(resolve => { release = resolve; });
  candidateWriters.set(directory, current);
  try {
    if (previous) {
      await previous;
      await canonicalStaging(parent);
    }
    const authority = await canonicalStaging(authorityRoot);
    const scope = { schemaVersion: 1 as const, stagingDirectory: parent, candidateDirectory: directory, manifestSha256: reference.sha256 };
    const owner = await claimOwner(authority, id, scope);
    const plan = planObjects(files);
    for (const [attempt, pause] of retryDelays.entries()) {
      if (pause) await delay(pause);
      await verifyOwner(owner, scope);
      try {
        await prepareOwned(directory, plan);
        return { candidateDirectory: directory, commit: plan.commit, manifest: reference };
      } catch (error) {
        if (attempt === retryDelays.length - 1 || !["candidate-busy", "git-failed", "ENOENT"].some(code => hasCode(error, code))) throw error;
      }
    }
    throw failure("candidate-busy");
  } finally {
    release();
    if (candidateWriters.get(directory) === current) candidateWriters.delete(directory);
  }
}
