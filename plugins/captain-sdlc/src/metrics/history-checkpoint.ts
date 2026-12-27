import { createHash, randomUUID } from "node:crypto";
import { link, lstat, mkdir, open, opendir, realpath, unlink } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { putAuthorizedOnceExact, readAuthorizedReadOnly } from "../authority.js";
import { normalizeObservations } from "./aggregate.js";
import { attemptKey, maxObservations, metricsReference, observationKey, observationSchema, type Observation } from "./contract.js";
import { historyMeasurementsSchema, measureHistoryScope } from "./history-measurements.js";
import { readMetricsInput } from "./input.js";

const bucket = "metrics-history-projections-v1";
const directoryName = "history-v1";
const maxCheckpointBytes = 32 * 1024;
const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:/@+#-]{0,179}$/);
const sequence = z.number().int().positive().safe();
const count = z.number().int().min(0).max(maxObservations);
const timestamp = z.string().datetime({ offset: true }).refine(value => Number.isFinite(Date.parse(value)))
  .transform(value => new Date(value).toISOString());
const sha256 = z.string().regex(/^[a-f0-9]{64}$/);

const metadataSchema = z.object({
  reference: metricsReference,
  sourceId: id,
  generation: sequence,
  observedAt: timestamp.optional(),
  evidenceId: id,
  captainIntentId: z.string().regex(/^intent-[A-Za-z0-9][A-Za-z0-9-]{0,100}$/).optional(),
}).strict();

const coverageSchema = z.object({
  inputObservations: count,
  observations: count,
  wallObservations: count,
  elapsedObservations: count,
  retries: count,
  duplicateObservations: count,
  conflictingIdentities: count,
  invalidObservations: count,
  portableTaskClaims: count,
}).strict();

const checkpointSchema = metadataSchema.extend({
  schemaVersion: z.literal(1),
  coverage: coverageSchema,
  measurements: historyMeasurementsSchema.optional(),
}).strict().refine(({ coverage }) => {
  const { inputObservations, observations, wallObservations, elapsedObservations, retries,
    duplicateObservations, conflictingIdentities, invalidObservations, portableTaskClaims } = coverage;
  return wallObservations <= elapsedObservations && elapsedObservations <= observations && retries <= observations
    && observations + duplicateObservations + 2 * conflictingIdentities + invalidObservations + portableTaskClaims <= inputObservations;
}, "History checkpoint coverage is inconsistent.");
const markerSchema = metadataSchema.extend({
  schemaVersion: z.literal(1),
  projectionId: sha256,
}).strict();

export type HistoryCheckpointMetadata = z.input<typeof metadataSchema>;
export type HistoryCheckpoint = z.output<typeof checkpointSchema>;
export type HistoryTaskMarker = z.output<typeof markerSchema>;
type Snapshot = HistoryCheckpoint | HistoryTaskMarker;
export type HistoryBoundary = Extract<Observation, { kind: "task" }>;

export type HistoryTaskMarkerOptions = HistoryCheckpointMetadata & {
  authorityRoot: string;
  authenticatedProjection: readonly Observation[];
};

function digest(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function storageError(error: unknown, code: string): boolean {
  return Boolean(error && typeof error === "object" && "code" in error && error.code === code);
}

function scopeOf(snapshot: Snapshot): string {
  const { repository, taskId, runId } = snapshot.reference;
  return "projectionId" in snapshot
    ? digest(["signed-run", repository, taskId ?? null, runId, snapshot.sourceId])
    : digest(["source", attemptKey(snapshot.reference), snapshot.sourceId]);
}

export function buildHistoryCheckpoint(input: unknown[], metadata: HistoryCheckpointMetadata): HistoryCheckpoint {
  if (input.length > maxObservations) throw new Error("History source observation limit exceeded.");
  const bound = metadataSchema.parse(metadata);
  const expected = attemptKey(bound.reference);
  const coverage: HistoryCheckpoint["coverage"] = {
    inputObservations: input.length,
    observations: 0,
    wallObservations: 0,
    elapsedObservations: 0,
    retries: 0,
    duplicateObservations: 0,
    conflictingIdentities: 0,
    invalidObservations: 0,
    portableTaskClaims: 0,
  };
  const selected: Observation[] = [];
  for (const item of input) {
    const parsed = observationSchema.safeParse(item);
    if (!parsed.success) {
      coverage.invalidObservations++;
      continue;
    }
    if (attemptKey(parsed.data.reference) !== expected) throw new Error("History source contains another workload scope.");
    if (parsed.data.kind === "task") coverage.portableTaskClaims++;
    else selected.push(parsed.data);
  }
  const normalized = normalizeObservations(selected, () => {});
  coverage.observations = normalized.observations.length;
  coverage.duplicateObservations = normalized.duplicates;
  coverage.conflictingIdentities = normalized.conflictedIdentities;
  const { measurements, ...timingCoverage } = measureHistoryScope(normalized.observations);
  return { schemaVersion: 1, ...bound, coverage: { ...coverage, ...timingCoverage }, measurements };
}

function versionName(generation: number): string {
  return String(generation).padStart(16, "0") + ".json";
}

async function safeDirectory(directory: string): Promise<void> {
  const metadata = await lstat(directory);
  const canonical = await realpath(directory);
  if (!metadata.isDirectory() || metadata.isSymbolicLink() || path.relative(directory, canonical) !== "") {
    throw new Error("History storage must use real directories.");
  }
}

async function ensureDirectory(directory: string): Promise<void> {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await safeDirectory(directory);
}

async function syncDirectory(directory: string): Promise<void> {
  if (process.platform === "win32") return;
  const handle = await open(directory, "r");
  try { await handle.sync(); }
  finally { await handle.close(); }
}

async function publishSnapshot(directory: string, snapshot: Snapshot): Promise<{ status: "created" | "replayed"; path: string }> {
  const root = path.join(path.resolve(directory), directoryName);
  await ensureDirectory(root);
  const scope = path.join(root, scopeOf(snapshot));
  await ensureDirectory(scope);
  const target = path.join(scope, versionName(snapshot.generation));
  const staged = path.join(scope, "pending-" + randomUUID() + ".tmp");
  const payload = JSON.stringify(snapshot) + "\n";
  if (Buffer.byteLength(payload, "utf8") > maxCheckpointBytes) throw new Error("History checkpoint exceeds its byte bound.");
  const handle = await open(staged, "wx", 0o600);
  try {
    try {
      await handle.writeFile(payload, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    try {
      await link(staged, target);
      await syncDirectory(scope);
      await syncDirectory(root);
      return { status: "created", path: target };
    } catch (error) {
      if (!storageError(error, "EEXIST")) throw error;
      if ((await lstat(target)).isSymbolicLink() || await readMetricsInput(target, maxCheckpointBytes) !== payload) {
        throw new Error("History checkpoint conflicts with an existing generation.");
      }
      return { status: "replayed", path: target };
    }
  } finally {
    await unlink(staged);
  }
}

export async function writeHistoryCheckpoint(directory: string, checkpoint: HistoryCheckpoint) {
  return publishSnapshot(directory, checkpointSchema.parse(checkpoint));
}

export function exactHistoryBoundary(value: Observation): value is HistoryBoundary {
  return value.kind === "task" && value.producer.name === "captain" && value.confidence === "exact"
    && value.evidence.authority === "captain";
}

function projectionPayload(marker: HistoryTaskMarker, boundaries: HistoryBoundary[]) {
  return { schemaVersion: 1 as const, markerDigest: digest(marker), boundaries };
}

function projectionForRun(marker: HistoryTaskMarker, authenticated: readonly Observation[]): HistoryBoundary[] {
  const { repository, taskId, runId } = marker.reference;
  if (!taskId || authenticated.length < 1 || authenticated.length > 16) {
    throw new Error("History task projection requires a known task and one to sixteen exact Captain boundaries.");
  }
  const boundaries = new Map<string, HistoryBoundary>();
  const offered = authenticated.map(value => observationSchema.parse(value));
  for (const value of offered) {
    if (!exactHistoryBoundary(value) || value.reference.repository !== repository
      || value.reference.taskId !== taskId || value.reference.runId !== runId) {
      throw new Error("History task projection contains an unverified or mismatched boundary.");
    }
    if ((value.outcome === "accepted" || value.outcome === "cancelled") && (
      value.reference.revision !== marker.reference.revision || value.reference.attemptId !== marker.reference.attemptId)) {
      throw new Error("History task projection does not match the terminal revision.");
    }
    const key = observationKey(value);
    const prior = boundaries.get(key);
    if (prior && JSON.stringify(prior) !== JSON.stringify(value)) {
      throw new Error("History task projection contains conflicting exact boundaries.");
    }
    boundaries.set(key, value);
  }
  return [...boundaries.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, boundary]) => boundary);
}

/** Accept only live boundaries already authenticated by the Captain runtime. */
export async function writeHistoryTaskMarker(directory: string, options: HistoryTaskMarkerOptions) {
  const { authorityRoot, authenticatedProjection, ...metadata } = options;
  const bound = metadataSchema.parse(metadata);
  if (!bound.reference.taskId) throw new Error("History task marker requires a task identity.");
  const { reference, sourceId, generation } = bound;
  const projectionId = digest(["metrics-history-v1", reference.repository, reference.taskId, reference.runId, sourceId, generation]);
  const marker = markerSchema.parse({ schemaVersion: 1, ...bound, projectionId });
  const boundaries = projectionForRun(marker, authenticatedProjection);
  const keyFile = await lstat(path.join(authorityRoot, "authority.key"));
  if (!keyFile.isFile() || keyFile.isSymbolicLink()) throw new Error("History task markers need initialized Captain authority.");
  await putAuthorizedOnceExact(authorityRoot, bucket, projectionId, projectionPayload(marker, boundaries));
  return publishSnapshot(directory, marker);
}

export async function readHistoryTaskMarker(authorityRoot: string, marker: HistoryTaskMarker): Promise<HistoryBoundary[]> {
  const payload = await readAuthorizedReadOnly<ReturnType<typeof projectionPayload>>(authorityRoot, bucket, marker.projectionId,
    (file, kind) => readMetricsInput(file, kind === "key" ? 256 : 65_536));
  if (payload.schemaVersion !== 1 || payload.markerDigest !== digest(marker)) {
    throw new Error("History task projection does not match its persisted scope and generation.");
  }
  return projectionForRun(marker, payload.boundaries);
}

type HistoryIssue = "unreadable-latest-snapshot" | "invalid-history-scope";
type SnapshotReaderResult = { snapshot?: Snapshot; superseded: number; issue?: HistoryIssue };

async function readLatest(scope: string, scopeId: string): Promise<SnapshotReaderResult> {
  const directory = await opendir(scope);
  let latest: string | undefined;
  let versions = 0;
  for await (const entry of directory) {
    if (!/^\d{16}\.json$/.test(entry.name)) continue;
    versions++;
    if (!latest || entry.name > latest) latest = entry.name;
  }
  if (!latest) return { superseded: 0 };
  const superseded = versions - 1;
  try {
    const target = path.join(scope, latest);
    if ((await lstat(target)).isSymbolicLink()) throw new Error("History snapshots must be regular files.");
    const payload = JSON.parse(await readMetricsInput(target, maxCheckpointBytes));
    const snapshot = z.union([checkpointSchema, markerSchema]).parse(payload);
    if (scopeOf(snapshot) !== scopeId || versionName(snapshot.generation) !== latest) {
      throw new Error("History snapshot does not match its storage scope.");
    }
    return { snapshot, superseded };
  } catch {
    return { superseded, issue: "unreadable-latest-snapshot" };
  }
}

export async function* readHistorySnapshots(directory: string): AsyncGenerator<SnapshotReaderResult> {
  const root = path.join(path.resolve(directory), directoryName);
  try { await safeDirectory(root); }
  catch (error) {
    if (storageError(error, "ENOENT")) return;
    throw error;
  }
  const dir = await opendir(root);
  for await (const entry of dir) {
    if (!/^[a-f0-9]{64}$/.test(entry.name)) continue;
    if (!entry.isDirectory() || entry.isSymbolicLink()) {
      yield { superseded: 0, issue: "invalid-history-scope" };
      continue;
    }
    try {
      yield await readLatest(path.join(root, entry.name), entry.name);
    } catch {
      yield { superseded: 0, issue: "unreadable-latest-snapshot" };
    }
  }
}
