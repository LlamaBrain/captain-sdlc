import path from "node:path";
import { createHash } from "node:crypto";
import { createReadStream, type Stats } from "node:fs";
import { lstat, readFile, readdir, realpath } from "node:fs/promises";
import type { Run } from "./lifecycle.js";
import type { OutputRetention } from "./output-retention.js";
import type { WorktreeRegistration } from "./worktree-storage.js";

export type RetainedStoragePolicy = {
  schema_version: 1;
  budgetBytes?: number;
  producerManifests: Record<string, string>;
  protectedPaths: string[];
  inventoryRoots?: string[];
  referencePaths?: string[];
};

export type StorageCheckpoint = "checkpoint" | "pause" | "resume" | "terminal" | "startup";
export type RetainedStorageReport = {
  retainedBytes?: number;
  reclaimableBytes?: number;
  recoveredBytes?: number;
  budgetBytes?: number;
  overBudgetBytes?: number;
  measurement?: "logical";
  allocatedBytes?: number | null;
  complete?: boolean;
  items?: ReadonlyArray<{ path: string; bytes: number; disposition: "retained" | "reclaimable"; reason: string }>;
  operations?: ReadonlyArray<{ id: string; state: "complete" | "blocked"; recoveredBytes: number; reason?: string }>;
  blocker?: string;
  next_action?: string;
};
export type ProducedStorageGeneration = {
  generationId: string;
  revision: number;
  scope: string;
  files: Array<{ path: string; bytes: number; sha256: string }>;
  clones?: Array<{ path: string; head: string; outputRoot: string }>;
  producerSha256: string;
};
export interface RetainedLifecycleStorage {
  pendingOwners(commonGitDir: string): Promise<ReadonlyArray<{ ownerId: string; worktreePath: string }>>;
  recordProduced?(input: { run: Run; registration: WorktreeRegistration; generation: ProducedStorageGeneration;
    assertOwner: () => Promise<void> }): Promise<void>;
  compact(input: {
    run: Run;
    registration: WorktreeRegistration;
    checkpoint: StorageCheckpoint;
    options: { budgetBytes?: number; protectedPaths: string[]; inventoryRoots: string[] };
    assertOwner: () => Promise<void>;
  }): Promise<RetainedStorageReport>;
}

export function captureRetainedReferencePaths(value: unknown): string[] {
  if (value === undefined) return [];
  const reference = object(value);
  if (!Array.isArray(reference.files) || !reference.files.length || reference.files.length > 2048) {
    throw new Error("Retained reference policy requires explicit bounded archive file paths.");
  }
  return [...new Set(reference.files.map(storageRelativePath))];
}

export function storageRelativePath(value: unknown): string {
  if (typeof value !== "string" || !/^[A-Za-z0-9._/& -]+$/.test(value) || path.isAbsolute(value) ||
      value.split("/").some(segment => !segment || /[. ]$/.test(segment) || [".git", ".agents", ".codex", "worktrees", ".worktrees"].includes(segment.toLowerCase()))) {
    throw new Error("Retained storage paths must be exact contained repository-relative paths.");
  }
  return value;
}

function storagePaths(value: unknown) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 64) throw new Error("Retained storage path lists must be bounded arrays.");
  return [...new Set(value.map(storageRelativePath))];
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Retained storage policy requires an object.");
  return value as Record<string, unknown>;
}

export function captureRetainedStorage(value: unknown, retention: OutputRetention | undefined, explicitOutputRoots: boolean,
  commands: Record<string, string>): RetainedStoragePolicy {
  const raw = object(value);
  if (raw.schema_version !== 1 || Object.keys(raw).some(key => !["schema_version", "budgetBytes", "producerManifests", "protectedPaths", "inventoryRoots"].includes(key))) {
    throw new Error("Retained storage policy requires schema_version 1 and known fields.");
  }
  const budget = raw.budgetBytes;
  if (budget !== undefined && (typeof budget !== "number" || !Number.isSafeInteger(budget) || budget < 0)) {
    throw new Error("Retained storage budget must use non-negative integer bytes.");
  }
  const manifests = raw.producerManifests === undefined ? {} : object(raw.producerManifests);
  if (Object.keys(manifests).length > 16) throw new Error("Retained storage requires bounded producer scopes.");
  const producerManifests: Record<string, string> = {};
  for (const [scope, value] of Object.entries(manifests)) {
    const manifest = storageRelativePath(value);
    if (!explicitOutputRoots || !/^[a-z][a-z-]*$/.test(scope) || !Object.hasOwn(commands, scope) ||
        !(retention?.roots[scope] ?? []).some(root => manifest.startsWith(root + "/"))) {
      throw new Error(`Retained output manifest for ${scope} requires an explicit owned output slot and a trusted command.`);
    }
    producerManifests[scope] = manifest;
  }
  const inventoryRoots = storagePaths(raw.inventoryRoots);
  if (inventoryRoots.map(relative => relative.toLowerCase()).some(relative => relative === ".captain-sdlc" ||
      (relative.startsWith(".captain-sdlc/") && !relative.startsWith(".captain-sdlc/output/")))) {
    throw new Error("Retained storage inventory must preserve Captain control metadata.");
  }
  return { schema_version: 1, ...(budget !== undefined ? { budgetBytes: budget } : {}), producerManifests,
    protectedPaths: storagePaths(raw.protectedPaths), ...(inventoryRoots.length ? { inventoryRoots } : {}) };
}

const pathKey = (relative: string) => process.platform === "win32" ? relative.toLowerCase() : relative;
const inOutputSlot = (relative: string, roots: string[]) => roots.some(root =>
  pathKey(relative) === pathKey(root) || pathKey(relative).startsWith(pathKey(root) + "/"));
const missing = (error: unknown) => (error as NodeJS.ErrnoException | undefined)?.code === "ENOENT";
const sameDirectoryIdentity = (a: Stats, b: Stats) => a.dev === b.dev && a.ino === b.ino && a.birthtimeMs === b.birthtimeMs;

async function regularOutput(root: string, relative: string) {
  storageRelativePath(relative);
  const target = path.resolve(root, relative);
  for (let cursor = target; cursor !== root; cursor = path.dirname(cursor)) {
    const info = await lstat(cursor);
    if (info.isSymbolicLink() || pathKey(await realpath(cursor)) !== pathKey(cursor)) throw new Error("Producer output crosses a reparse point.");
    if (info.isDirectory()) {
      try { await lstat(path.join(cursor, ".git")); throw new Error("Producer output crosses a nested Git checkout."); }
      catch (error) { if (!missing(error)) throw error; }
    }
  }
  const info = await lstat(target);
  if (!info.isFile() || info.nlink !== 1) throw new Error("Producer output must be a single regular owned file.");
  return { target, info };
}

async function readProducerManifest(root: string, relative: string) {
  const { target, info } = await regularOutput(root, relative);
  if (info.size > 64 * 1024) throw new Error("Producer manifest exceeds 64 KiB.");
  const raw = await readFile(target, "utf8");
  if (Buffer.byteLength(raw) > 64 * 1024) throw new Error("Producer manifest changed during reading.");
  return raw;
}

export async function captureProducerOutputs(root: string, relativeManifest: string, roots: string[]) {
  const before = new Set<string>();
  const knownSlots = new Map<string, Stats | null>();
  const remember = (relative: string) => {
    before.add(pathKey(relative));
    if (before.size > 4096) throw new Error("Producer inventory exceeds the bounded path count.");
  };
  async function snapshot(relative: string): Promise<Stats | null | false> {
    const target = path.join(root, relative);
    let info;
    try { info = await lstat(target); } catch (error) { if (missing(error)) return null; throw error; }
    remember(relative);
    if (!info.isDirectory() || info.isSymbolicLink() || pathKey(await realpath(target)) !== pathKey(target)) return false;
    const entries = await readdir(target);
    if (entries.some(entry => entry.toLowerCase() === ".git")) return false;
    for (const name of entries) remember(`${relative}/${name}`);
    for (const name of entries) await snapshot(`${relative}/${name}`);
    const after = await lstat(target).catch(error => { if (missing(error)) return; throw error; });
    return after?.isDirectory() && !after.isSymbolicLink() && sameDirectoryIdentity(info, after) ? info : false;
  }
  for (const relative of roots) {
    storageRelativePath(relative);
    const segments = relative.split("/");
    for (let i = 1; i < segments.length; i++) {
      const parent = path.join(root, ...segments.slice(0, i));
      try {
        const info = await lstat(parent);
        if (!info.isDirectory() || info.isSymbolicLink() || pathKey(await realpath(parent)) !== pathKey(parent)) {
          throw new Error("Producer output slot crosses an unverified path.");
        }
      } catch (error) { if (!missing(error)) throw error; }
    }
    const scanned = await snapshot(relative);
    if (scanned !== false) knownSlots.set(pathKey(relative), scanned);
  }
  const priorManifest = await readProducerManifest(root, relativeManifest).catch(error => {
    if (!missing(error)) throw error;
    return undefined;
  });
  return async () => {
    const raw = await readProducerManifest(root, relativeManifest), parsed = object(JSON.parse(raw));
    if (raw === priorManifest || parsed.schema_version !== 1 || !Array.isArray(parsed.files) || parsed.files.length > 512) {
      throw new Error("Producer must publish a fresh bounded version-1 output manifest.");
    }
    const declaredClones = parsed.clones === undefined ? [] : parsed.clones;
    if (!Array.isArray(declaredClones) || declaredClones.length > 4) throw new Error("Producer manifest may name up to four temporary clones.");
    const selected = new Set<string>();
    const outputs: ProducedStorageGeneration["files"] = [];
    const clones: NonNullable<ProducedStorageGeneration["clones"]> = [];
    for (const entry of declaredClones) {
      const clone = object(entry), relative = storageRelativePath(clone.path), key = pathKey(relative);
      const outputRoot = roots.find(slot => pathKey(slot) === pathKey(path.posix.dirname(relative)));
      if (!outputRoot || !/^[a-f0-9]{32}$/.test(path.posix.basename(relative)) || selected.has(key) ||
          typeof clone.head !== "string" || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(clone.head) || /^0+$/.test(clone.head)) {
        throw new Error("Producer clone requires a unique 32-hex directory directly in an approved output slot and an exact Git HEAD.");
      }
      const beforeSlot = knownSlots.get(pathKey(outputRoot));
      if (beforeSlot === undefined || before.has(key)) {
        throw new Error(`Producer clone must be verified absent before the command: ${relative}`);
      }
      const afterSlot = await lstat(path.join(root, outputRoot));
      if (!afterSlot.isDirectory() || afterSlot.isSymbolicLink() || (beforeSlot && !sameDirectoryIdentity(beforeSlot, afterSlot))) {
        throw new Error(`Producer clone output slot changed during the command: ${outputRoot}`);
      }
      selected.add(key);
      clones.push({ path: relative, head: clone.head, outputRoot });
    }
    for (const entry of parsed.files) {
      const relative = storageRelativePath(entry), key = pathKey(relative);
      if (!inOutputSlot(relative, roots) || key === pathKey(relativeManifest) || selected.has(key) ||
          clones.some(clone => key.startsWith(pathKey(clone.path) + "/"))) {
        throw new Error("Producer manifest contains an out-of-scope or duplicate path.");
      }
      selected.add(key);
      if (before.has(key)) continue;
      const { target, info } = await regularOutput(root, relative);
      const hash = createHash("sha256");
      for await (const bytes of createReadStream(target)) hash.update(bytes);
      const after = (await regularOutput(root, relative)).info;
      if (after.ino !== info.ino || after.dev !== info.dev || after.size !== info.size || after.mtimeMs !== info.mtimeMs || after.ctimeMs !== info.ctimeMs) {
        throw new Error("Producer output changed while recording its fingerprint.");
      }
      outputs.push({ path: relative, bytes: info.size, sha256: hash.digest("hex") });
    }
    return { files: outputs, ...(clones.length ? { clones } : {}) };
  };
}

export function retainedStorageOptions(run: Run) {
  const policy = run.policy.retainedStorage!;
  const paths = new Set([...policy.protectedPaths, ...Object.values(policy.producerManifests),
    ...Object.values(run.policy.artifactPaths ?? {}), ...(run.policy.approvedPlans ?? []).map(plan => plan.path)]);
  for (const evidence of run.evidence) {
    if (evidence.kind === "artifacts" && evidence.artifacts && typeof evidence.artifacts === "object") {
      for (const artifact of Object.values(evidence.artifacts)) if (typeof artifact?.path === "string") paths.add(artifact.path);
    }
  }
  return { budgetBytes: policy.budgetBytes, protectedPaths: [...paths], inventoryRoots: policy.inventoryRoots ?? [] };
}
