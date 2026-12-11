import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { link, mkdir, readFile, readdir, rename, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";

type LeasePayload = { intentId: string; leaseToken: string; [key: string]: unknown };
type LeaseRevision<T extends LeasePayload = LeasePayload> = {
  schemaVersion: 1;
  leaseId: string;
  revision: number;
  previousSha256?: string;
  state: "held" | "released";
  payload: T;
  acquiredAt?: number;
};
type LeaseWatermark = { schemaVersion: 1; leaseId: string; revision: number; revisionSha256: string; previousSha256?: string };

function decodeKey(value: string): Buffer {
  const normalized = value.trim(), decoded = Buffer.from(normalized, "base64");
  if (decoded.length !== 32 || decoded.toString("base64") !== normalized) throw new Error("Captain authority key must decode to exactly 32 bytes");
  return decoded;
}

async function key(root: string): Promise<Buffer> {
  await mkdir(root, { recursive: true });
  const file = path.join(root, "authority.key");
  try { return decodeKey(await readFile(file, "utf8")); }
  catch (error: any) {
    if (error.code !== "ENOENT") throw error;
    const value = randomBytes(32), temp = `${file}.${process.pid}.${randomBytes(16).toString("hex")}.tmp`;
    try {
      await writeFile(temp, value.toString("base64"), { flag: "wx", mode: 0o600 });
      try { await link(temp, file); return value; }
      catch (publish: any) { if (publish.code !== "EEXIST") throw publish; return decodeKey(await readFile(file, "utf8")); }
    } finally { await unlink(temp).catch((cleanup: any) => { if (cleanup.code !== "ENOENT") throw cleanup; }); }
  }
}

const tag = (payload: unknown, secret: Buffer) => createHmac("sha256", secret).update(JSON.stringify(payload)).digest("hex");
const digest = (payload: unknown) => createHash("sha256").update(JSON.stringify(payload)).digest("hex");
const mergeLeaseLifetimeMs = 48 * 60 * 60 * 1000;
const isMergeLease = (payload: LeasePayload) =>
  payload.operation === "integration" || payload.operation === "integration-branch" || payload.operation === "integration-worktree";

export async function writeAuthorized(root: string, bucket: string, id: string, payload: unknown) {
  const dir = path.join(root, bucket); await mkdir(dir, { recursive: true });
  const envelope = { payload, tag: tag(payload, await key(root)) }, target = path.join(dir, `${safe(id)}.json`), temp = `${target}.${process.pid}.${randomBytes(16).toString("hex")}.tmp`;
  try { await writeFile(temp, JSON.stringify(envelope, null, 2), { flag: "wx", mode: 0o600 }); await rename(temp, target); }
  finally { await unlink(temp).catch((error: any) => { if (error.code !== "ENOENT") throw error; }); }
}

export async function readAuthorized<T>(root: string, bucket: string, id: string): Promise<T> {
  const envelope = JSON.parse(await readFile(path.join(root, bucket, `${safe(id)}.json`), "utf8"));
  const expected = Buffer.from(tag(envelope.payload, await key(root)), "hex"), actual = Buffer.from(String(envelope.tag ?? ""), "hex");
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw new Error("Captain authority tag is invalid");
  return envelope.payload as T;
}

export async function putAuthorizedOnceExact<T>(root: string, bucket: string, id: string, payload: T): Promise<T> {
  const dir = path.join(root, bucket); await mkdir(dir, { recursive: true });
  const target = path.join(dir, `${safe(id)}.json`), temp = `${target}.${process.pid}.${randomBytes(16).toString("hex")}.tmp`, envelope = { payload, tag: tag(payload, await key(root)) };
  try {
    await writeFile(temp, JSON.stringify(envelope, null, 2), { flag: "wx", mode: 0o600 });
    try { await link(temp, target); return payload; }
    catch (error: any) {
      if (error.code !== "EEXIST") throw error;
      const existing = await readAuthorized<T>(root, bucket, id);
      if (JSON.stringify(existing) !== JSON.stringify(payload)) throw new Error("signed authorized checkpoint does not match the existing operation");
      return existing;
    }
  } finally { await unlink(temp).catch((error: any) => { if (error.code !== "ENOENT") throw error; }); }
}

async function leaseState<T extends LeasePayload>(root: string, id: string): Promise<LeaseRevision<T> | undefined> {
  const leaseId = safe(id), dir = path.join(root, "lease-revisions"), expression = new RegExp(`^${leaseId}-([0-9]+)\\.json$`); let names: string[] = [], watermarkNames: string[] = [];
  try { watermarkNames = await readdir(path.join(root, "lease-watermarks")); } catch (error: any) { if (error.code !== "ENOENT") throw error; }
  try { names = await readdir(dir); } catch (error: any) { if (error.code !== "ENOENT") throw error; }
  const revisions = names.map(name => expression.exec(name)).filter((match): match is RegExpExecArray => Boolean(match)).map(match => Number(match[1])).sort((a, b) => a - b), watermarks = watermarkNames.map(name => expression.exec(name)).filter((match): match is RegExpExecArray => Boolean(match)).map(match => Number(match[1])).sort((a, b) => a - b);
  if (!revisions.length) {
    if (watermarks.length) throw new Error("authorized lease revision tail regressed behind its signed watermark");
    try {
      const legacy = await readAuthorized<T>(root, "leases", leaseId), initial: LeaseRevision<T> = { schemaVersion: 1, leaseId, revision: 0, state: "held", payload: legacy };
      if (isMergeLease(legacy)) initial.acquiredAt = (await stat(path.join(root, "leases", `${leaseId}.json`))).mtimeMs;
      await putAuthorizedOnceExact(root, "lease-revisions", `${leaseId}-0`, initial);
      return leaseState(root, leaseId);
    } catch (error: any) { if (error.code !== "ENOENT") throw error; return undefined; }
  }
  if (revisions[0] !== 0 || revisions.some((revision, index) => revision !== index)) throw new Error("authorized lease revision chain is not contiguous");
  let previous: LeaseRevision<T> | undefined;
  for (const revision of revisions) {
    const current = await readAuthorized<LeaseRevision<T>>(root, "lease-revisions", `${leaseId}-${revision}`);
    if (current.schemaVersion !== 1 || current.leaseId !== leaseId || current.revision !== revision || (revision === 0 ? current.previousSha256 !== undefined : current.previousSha256 !== digest(previous))) throw new Error("authorized lease revision chain is invalid");
    if (!current.payload || typeof current.payload.intentId !== "string" || typeof current.payload.leaseToken !== "string" || !["held", "released"].includes(current.state)) throw new Error("authorized lease revision payload is invalid");
    await writeLeaseWatermark(root, current);
    previous = current;
  }
  if (watermarks.some(revision => revision > previous!.revision)) throw new Error("authorized lease revision tail regressed behind its signed watermark");
  return previous;
}

async function writeLeaseWatermark(root: string, revision: LeaseRevision) { const value: LeaseWatermark = { schemaVersion: 1, leaseId: revision.leaseId, revision: revision.revision, revisionSha256: digest(revision), ...(revision.previousSha256 ? { previousSha256: revision.previousSha256 } : {}) }; await putAuthorizedOnceExact(root, "lease-watermarks", `${revision.leaseId}-${revision.revision}`, value); }

async function appendLeaseRevision<T extends LeasePayload>(root: string, id: string, previous: LeaseRevision<T> | undefined, state: "held" | "released", payload: T): Promise<LeaseRevision<T>> {
  const revision = (previous?.revision ?? -1) + 1, value: LeaseRevision<T> = { schemaVersion: 1, leaseId: safe(id), revision, ...(previous ? { previousSha256: digest(previous) } : {}), state, payload };
  if (state === "held" && isMergeLease(payload)) value.acquiredAt = Date.now();
  const stored = await putAuthorizedOnceExact(root, "lease-revisions", `${safe(id)}-${revision}`, value); await writeLeaseWatermark(root, stored); return stored;
}

type LeaseSnapshot<T extends LeasePayload = LeasePayload> = {
  state: "held" | "released";
  payload: T;
  revision: number | null;
  acquiredAt?: number;
};

async function mergeLeaseRetired(root: string, id: string, current: LeaseSnapshot): Promise<boolean> {
  const { payload, revision } = current;
  if (current.state !== "held" || !isMergeLease(payload)) return false;
  const heldFile = path.join(root, revision === null ? "leases" : "lease-revisions",
    revision === null ? `${safe(id)}.json` : `${safe(id)}-${revision}.json`);
  let acquiredAt = current.acquiredAt;
  if (acquiredAt === undefined) {
    acquiredAt = (await stat(heldFile)).mtimeMs;
    // Earlier runtimes could migrate a raw lease without carrying its original timestamp.
    if (revision === 0) {
      const legacyId = safe(id);
      try {
        const legacy = await readAuthorizedReadOnly<LeasePayload>(root, "leases", legacyId);
        if (digest(legacy) === digest(payload)) acquiredAt = (await stat(path.join(root, "leases", `${legacyId}.json`))).mtimeMs;
      } catch (error: any) { if (error.code !== "ENOENT") throw error; }
    }
  }
  if (Date.now() - acquiredAt >= mergeLeaseLifetimeMs) return true;

  const operationId = createHash("sha256").update(`merge-operation\0${payload.intentId}`).digest("hex");
  const operationToken = payload.operation === "integration" ? payload.leaseToken : payload.mergeOperationToken;
  if (payload.operation !== "integration" && typeof operationToken === "string") {
    const parent = await readAuthorizedLeaseSnapshotReadOnly(root, operationId);
    if (!parent || parent.state === "released" || parent.payload.operation !== "integration" ||
        parent.payload.sessionId !== payload.sessionId || parent.payload.leaseToken !== operationToken ||
        await mergeLeaseRetired(root, operationId, parent)) return true;
    return false;
  }
  if (typeof operationToken === "string" && /^[a-zA-Z0-9_-]+$/.test(operationToken)) {
    try {
      const closure = await readAuthorizedReadOnly<{ merge_id: string; session_id: string }>(root, "merge-lease-closures", operationToken);
      if (closure.merge_id !== payload.intentId || closure.session_id !== payload.sessionId) throw new Error("signed merge lease closure binding is invalid");
      return true;
    } catch (error: any) { if (error.code !== "ENOENT") throw error; }
  }

  // Back writes cleanup evidence only after its last authorized mutation.
  // Older receipts lack a token, so only retire generations that predate that checkpoint.
  const mergeId = safe(payload.intentId), watermarkDir = path.join(root, "merge-watermarks");
  let names: string[];
  try { names = await readdir(watermarkDir); }
  catch (error: any) { if (error.code === "ENOENT" || error.code === "ENOTDIR") return false; throw error; }
  const expression = new RegExp(`^${mergeId}-([0-9]+)\\.json$`);
  const revisions = names.flatMap(name => { const match = expression.exec(name); return match ? [Number(match[1])] : []; });
  if (!revisions.length) return false;
  const latest = Math.max(...revisions), checkpoint = `${mergeId}-${latest}`;
  const mark = await readAuthorizedReadOnly<{ merge_id: string; revision: number; sha256: string }>(root, "merge-watermarks", checkpoint);
  const record = await readAuthorizedReadOnly<{
    merge_id: string; revision: number; session_id: string; state: string; cleanup?: unknown;
    cleanup_lease_token?: string; temporary_stashes?: Array<{ state: string }>;
  }>(root, "merge-revisions", checkpoint);
  if (mark.merge_id !== mergeId || record.merge_id !== mergeId || mark.revision !== latest ||
      record.revision !== latest || mark.sha256 !== digest(record)) throw new Error("signed merge watermark binding is invalid");
  if (record.session_id !== payload.sessionId || record.state !== "merged" || !record.cleanup ||
      record.temporary_stashes?.some(stash => stash.state !== "restored")) return false;
  if (record.cleanup_lease_token && operationToken) return record.cleanup_lease_token === operationToken;
  return (await stat(path.join(watermarkDir, `${checkpoint}.json`))).mtimeMs > (await stat(heldFile)).mtimeMs;
}

async function leasableState<T extends LeasePayload>(root: string, id: string): Promise<LeaseRevision<T> | undefined> {
  const current = await leaseState<T>(root, id);
  if (!current || !await mergeLeaseRetired(root, id, current)) return current;
  try { await appendLeaseRevision(root, id, current, "released", current.payload); }
  catch (error) { if (!String((error as Error).message).includes("checkpoint does not match")) throw error; }
  return leaseState<T>(root, id);
}

export async function readAuthorizedLease<T extends LeasePayload>(root: string, id: string): Promise<T> {
  const current = await leaseState<T>(root, id);
  if (!current || current.state !== "held" || await mergeLeaseRetired(root, id, current)) { const error: NodeJS.ErrnoException = new Error("authorized lease is not held"); error.code = "ENOENT"; throw error; }
  return current.payload;
}

export async function readAuthorizedLeaseState<T extends LeasePayload>(root: string, id: string): Promise<{ state: "held" | "released"; payload: T } | undefined> {
  const current = await leasableState<T>(root, id);
  return current && { state: current.state, payload: current.payload };
}

export async function ensureAuthorizedLease<T extends LeasePayload>(root: string, id: string, payload: T): Promise<T> {
  for (let attempt = 0; attempt < 4; attempt++) {
    const current = await leasableState<T>(root, id);
    if (current?.state === "held") {
      if (JSON.stringify(current.payload) === JSON.stringify(payload)) return current.payload;
      throw new Error("authorized resource is already leased by another Captain operation");
    }
    try {
      await appendLeaseRevision(root, id, current, "held", payload);
      const published = await leaseState<T>(root, id);
      if (published?.state === "held" && JSON.stringify(published.payload) === JSON.stringify(payload)) return published.payload;
    } catch (error) { if (!String((error as Error).message).includes("checkpoint does not match")) throw error; }
  }
  throw new Error("authorized resource is already leased by another Captain operation");
}

export async function acquireAuthorizedLease<T extends LeasePayload>(root: string, id: string, payload: T) {
  const current = await leasableState<T>(root, id);
  if (current?.state === "held") throw new Error("authorized resource is already leased by another Captain operation");
  try { await appendLeaseRevision(root, id, current, "held", payload); }
  catch (error) { if (!String((error as Error).message).includes("checkpoint does not match")) throw error; throw new Error("authorized resource is already leased by another Captain operation", { cause: error }); }
  const published = await leaseState<T>(root, id);
  if (published?.state !== "held" || JSON.stringify(published.payload) !== JSON.stringify(payload)) throw new Error("authorized resource is already leased by another Captain operation");
  return id;
}

export async function releaseAuthorizedLease(root: string, id: string, intentId: string, leaseToken: string) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const current = await leaseState(root, id);
    if (!current) throw new Error("authorized lease generation owner mismatch");
    if (current.state === "released") {
      if (current.payload.intentId === intentId && current.payload.leaseToken === leaseToken) return;
      throw new Error("authorized lease generation owner mismatch");
    }
    if (current.payload.intentId !== intentId || current.payload.leaseToken !== leaseToken) throw new Error("authorized lease generation owner mismatch");
    try { await appendLeaseRevision(root, id, current, "released", current.payload); }
    catch (error) { if (String((error as Error).message).includes("checkpoint does not match")) continue; throw error; }
    const published = await leaseState(root, id);
    if (published?.state === "released" && published.payload.intentId === intentId && published.payload.leaseToken === leaseToken) return;
    if (published?.state === "held" && (published.payload.intentId !== intentId || published.payload.leaseToken !== leaseToken)) throw new Error("authorized lease generation owner mismatch");
  }
  throw new Error("authorized lease release could not establish its exact generation");
}

/** Release one inspected generation without following a replacement lease. */
export async function releaseAuthorizedLeaseAtGeneration(
  root: string, id: string, intentId: string, leaseToken: string,
  expectedRevision: number, resourceGeneration: string,
): Promise<void> {
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0 ||
      expectedRevision === Number.MAX_SAFE_INTEGER || !/^[0-9a-f]{64}$/i.test(resourceGeneration)) {
    throw new Error("authorized lease generation selector is invalid");
  }
  const leaseId = safe(id);
  const current = await readAuthorizedLeaseSnapshotReadOnly(root, leaseId);
  if (!current || current.legacy || current.payload.intentId !== intentId ||
      current.payload.leaseToken !== leaseToken) {
    throw new Error("authorized lease generation owner mismatch");
  }
  const selectedGeneration = digest({ leaseId, revision: expectedRevision, state: "held", payload: current.payload });
  if (selectedGeneration !== resourceGeneration.toLowerCase()) {
    throw new Error("authorized lease generation changed");
  }
  // Repeating this exact release can never adopt a subsequently held generation.
  if (current.state === "released" && current.revision === expectedRevision + 1) return;
  if (current.state !== "held" || current.revision !== expectedRevision) {
    throw new Error("authorized lease generation changed");
  }
  const previous = await readAuthorizedReadOnly<LeaseRevision>(root, "lease-revisions", `${leaseId}-${expectedRevision}`);
  // Publication is an immutable N+1 compare-and-set. There is deliberately no
  // retry loop that could follow a newly acquired generation with reused tokens.
  await appendLeaseRevision(root, leaseId, previous, "released", previous.payload);
  const published = await readAuthorizedLeaseSnapshotReadOnly(root, leaseId);
  if (published?.state !== "released" || published.revision !== expectedRevision + 1 ||
      JSON.stringify(published.payload) !== JSON.stringify(current.payload)) {
    throw new Error("authorized lease release could not establish its exact generation");
  }
}

const safe = (id: string) => { if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw new Error("unsafe id"); return id; };

/** Authenticate existing evidence without bootstrapping keys or checkpoints. */
export async function readAuthorizedReadOnly<T>(root: string, bucket: string, id: string): Promise<T> {
  const secret = decodeKey(await readFile(path.join(root, "authority.key"), "utf8"));
  const envelope = JSON.parse(await readFile(path.join(root, bucket, `${safe(id)}.json`), "utf8"));
  if (typeof envelope.tag !== "string" || !/^[0-9a-f]{64}$/i.test(envelope.tag)) throw new Error("Captain authority tag is invalid");
  const expected = Buffer.from(tag(envelope.payload, secret), "hex"), actual = Buffer.from(envelope.tag, "hex");
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw new Error("Captain authority tag is invalid");
  return envelope.payload as T;
}

/** Inspect signed lease ownership without migration, watermark publication or recovery. */
export async function readAuthorizedLeaseSnapshotReadOnly<T extends LeasePayload>(
  root: string, id: string, options?: { effective: true },
): Promise<(LeaseSnapshot<T> & { legacy: boolean }) | undefined> {
  const leaseId = safe(id);
  // Absence is meaningful only in an existing authenticated authority store.
  decodeKey(await readFile(path.join(root, "authority.key"), "utf8"));
  const expression = new RegExp(`^${leaseId}-([0-9]+)\\.json$`);
  const names = async (bucket: string): Promise<string[]> => {
    try { return await readdir(path.join(root, bucket)); }
    catch (error: any) { if (error.code !== "ENOENT") throw error; return []; }
  };
  const numbers = (entries: string[]) => entries.map(name => expression.exec(name)).filter((match): match is RegExpExecArray => Boolean(match)).map(match => Number(match[1])).sort((a, b) => a - b);
  const watermarks = numbers(await names("lease-watermarks")), revisions = numbers(await names("lease-revisions"));
  const validPayload = (value: unknown): value is T => Boolean(value && typeof value === "object" && typeof (value as LeasePayload).intentId === "string" && typeof (value as LeasePayload).leaseToken === "string");
  if (!revisions.length) {
    if (watermarks.length) throw new Error("authorized lease revision tail regressed behind its signed watermark");
    let legacy: T;
    try { legacy = await readAuthorizedReadOnly<T>(root, "leases", leaseId); }
    catch (error: any) { if (error.code !== "ENOENT") throw error; return undefined; }
    if (!validPayload(legacy)) throw new Error("authorized legacy lease payload is invalid");
    const snapshot = { state: "held" as const, payload: legacy, revision: null, legacy: true };
    return options?.effective && await mergeLeaseRetired(root, id, snapshot) ? { ...snapshot, state: "released" } : snapshot;
  }
  if (revisions[0] !== 0 || revisions.some((revision, index) => revision !== index)) throw new Error("authorized lease revision chain is not contiguous");
  if (watermarks.some(revision => revision > revisions[revisions.length - 1])) throw new Error("authorized lease revision tail regressed behind its signed watermark");
  let previous: LeaseRevision<T> | undefined;
  for (const revision of revisions) {
    const current = await readAuthorizedReadOnly<LeaseRevision<T>>(root, "lease-revisions", `${leaseId}-${revision}`);
    if (current.schemaVersion !== 1 || current.leaseId !== leaseId || current.revision !== revision || (revision === 0 ? current.previousSha256 !== undefined : current.previousSha256 !== digest(previous))) throw new Error("authorized lease revision chain is invalid");
    if (!validPayload(current.payload) || !["held", "released"].includes(current.state)) throw new Error("authorized lease revision payload is invalid");
    const existing = await readAuthorizedReadOnly<LeaseWatermark>(root, "lease-watermarks", `${leaseId}-${revision}`);
    const expected: LeaseWatermark = { schemaVersion: 1, leaseId, revision, revisionSha256: digest(current), ...(current.previousSha256 ? { previousSha256: current.previousSha256 } : {}) };
    if (JSON.stringify(existing) !== JSON.stringify(expected)) throw new Error("signed lease watermark checkpoint does not match its revision");
    previous = current;
  }
  const { state, payload, revision, acquiredAt } = previous!;
  const snapshot = { state, payload, revision, legacy: false, ...(acquiredAt === undefined ? {} : { acquiredAt }) };
  return options?.effective && await mergeLeaseRetired(root, id, snapshot) ? { ...snapshot, state: "released" } : snapshot;
}

/** Preserve the existing public read-only lease result shape. */
export async function readAuthorizedLeaseStateReadOnly<T extends LeasePayload>(root: string, id: string): Promise<{ state: "held" | "released"; payload: T } | undefined> {
  const snapshot = await readAuthorizedLeaseSnapshotReadOnly<T>(root, id, { effective: true });
  return snapshot && { state: snapshot.state, payload: snapshot.payload };
}

/** Migrate and release only one fully bound inspected raw legacy generation. */
export async function releaseAuthorizedLegacyLeaseAtGeneration(
  root: string, id: string, intentId: string, leaseToken: string,
  resourceGeneration: string, afterMigration?: () => Promise<void>, afterRevision?: () => Promise<void>,
): Promise<void> {
  const leaseId = safe(id);
  let current: Awaited<ReturnType<typeof readAuthorizedLeaseSnapshotReadOnly>>;
  let partial = false;
  try { current = await readAuthorizedLeaseSnapshotReadOnly(root, leaseId); }
  catch { current = await readAuthorizedLegacyLeaseMigrationReadOnly(root, leaseId, intentId, resourceGeneration); partial = true; }
  if (!current || current.payload.intentId !== intentId || current.payload.leaseToken !== leaseToken) throw new Error("authorized legacy lease generation owner mismatch");
  const payload = current.payload;
  if (typeof payload.commonGitDir !== "string" || typeof payload.targetBranch !== "string" || typeof payload.targetOid !== "string" || !/^[0-9a-f]{40,64}$/i.test(payload.targetOid) ||
      createHash("sha256").update(`${path.resolve(payload.commonGitDir)}\0refs/heads/${payload.targetBranch}`.toLowerCase()).digest("hex") !== leaseId) throw new Error("authorized legacy lease resource binding is invalid");
  if (!/^[0-9a-f]{64}$/i.test(resourceGeneration) || digest({ leaseId, revision: null, state: "held", payload }) !== resourceGeneration.toLowerCase()) throw new Error("authorized legacy lease generation changed");
  if (!current.legacy && current.revision !== 0 && !(current.revision === 1 && current.state === "released")) throw new Error("authorized legacy lease generation changed");
  if (current.legacy || partial) {
    const initial: LeaseRevision = { schemaVersion: 1, leaseId, revision: 0, state: "held", payload };
    await putAuthorizedOnceExact(root, "lease-revisions", `${leaseId}-0`, initial);
    if (!partial) await afterRevision?.();
    await writeLeaseWatermark(root, initial);
    await afterMigration?.();
  }
  await releaseAuthorizedLeaseAtGeneration(root, leaseId, intentId, leaseToken, 0, digest({ leaseId, revision: 0, state: "held", payload }));
}

/** Read the single incomplete legacy migration checkpoint without repairing it. */
export async function readAuthorizedLegacyLeaseMigrationReadOnly<T extends LeasePayload = LeasePayload>(
  root: string, id: string, intentId: string, resourceGeneration: string,
): Promise<{ state: "held"; payload: T; revision: 0; legacy: false }> {
  const leaseId = safe(id), payload = await readAuthorizedReadOnly<T>(root, "leases", leaseId);
  if (payload.intentId !== intentId || typeof payload.leaseToken !== "string" || !payload.leaseToken || typeof payload.commonGitDir !== "string" || typeof payload.targetBranch !== "string" || typeof payload.targetOid !== "string" || !/^[0-9a-f]{40,64}$/i.test(payload.targetOid) ||
      createHash("sha256").update(`${path.resolve(payload.commonGitDir)}\0refs/heads/${payload.targetBranch}`.toLowerCase()).digest("hex") !== leaseId || !/^[0-9a-f]{64}$/i.test(resourceGeneration) || digest({ leaseId, revision: null, state: "held", payload }) !== resourceGeneration.toLowerCase()) throw new Error("partial legacy lease migration binding is invalid");
  const names = async (bucket: string) => { try { return await readdir(path.join(root, bucket)); } catch (error: any) { if (error.code !== "ENOENT") throw error; return []; } };
  const expression = new RegExp(`^${leaseId}-[0-9]+\\.json$`);
  const revisions = (await names("lease-revisions")).filter(name => expression.test(name)), marks = (await names("lease-watermarks")).filter(name => expression.test(name));
  if (revisions.length !== 1 || revisions[0] !== `${leaseId}-0.json` || marks.length) throw new Error("partial legacy lease migration is not the exact missing-watermark checkpoint");
  const current = await readAuthorizedReadOnly<LeaseRevision<T>>(root, "lease-revisions", `${leaseId}-0`);
  const initial = { schemaVersion: 1, leaseId, revision: 0, state: "held", payload };
  if (digest(current) !== digest(initial)) throw new Error("partial legacy lease migration revision binding is invalid");
  return { state: "held", payload, revision: 0, legacy: false };
}

/** A repossessed intent can never publish a new Begin, even after projection replay. */
export async function assertIntentNotRepossessed(root: string, intentId: string): Promise<void> {
  const id = safe(intentId);
  const optional = async (bucket: string) => {
    try { return await readAuthorizedReadOnly<Record<string, unknown>>(root, bucket, id); }
    catch (error: any) { if (error.code === "ENOENT") return undefined; throw error; }
  };
  const [marker, watermark, result] = await Promise.all([optional("branch-lease-repossessions"), optional("branch-lease-repossession-watermarks"), optional("branch-lease-repossession-results")]);
  if (!marker && !watermark && !result) return;
  if (!marker || marker.schema_version !== 1 || marker.kind !== "orphan_branch_lease_repossessed" || marker.old_intent_id !== intentId || typeof marker.recovery_id !== "string" || !/^[0-9a-f]{64}$/.test(marker.recovery_id)) throw new Error("signed repossessed intent marker is invalid or regressed");
  if (watermark && (watermark.schema_version !== 1 || watermark.old_intent_id !== intentId || watermark.recovery_id !== marker.recovery_id || watermark.marker_sha256 !== digest(marker))) throw new Error("signed repossessed intent watermark is invalid");
  if (result && (result.schema_version !== 1 || result.old_intent_id !== intentId || result.recovery_id !== marker.recovery_id || result.state !== "released")) throw new Error("signed repossessed intent result is invalid");
  throw new Error("implementation intent was repossessed and revoked; retain the existing task checkout and use its normal operation");
}
