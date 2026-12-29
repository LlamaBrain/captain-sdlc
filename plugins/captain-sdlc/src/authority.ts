import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { link, mkdir, readFile, readdir, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { runNativeReleaseIntentChecker, type NativeReleaseIntentChecker, type NativeReleaseIntentContext } from "./release-intent.js";

type LeasePayload = { intentId: string; leaseToken: string; [key: string]: unknown };
type LeaseRevision<T extends LeasePayload = LeasePayload> = {
  schemaVersion: 1;
  leaseId: string;
  revision: number;
  previousSha256?: string;
  state: "held" | "released";
  payload: T;
};
type LeaseWatermark = { schemaVersion: 1; leaseId: string; revision: number; revisionSha256: string; previousSha256?: string };

function decodeKey(value: string): Buffer {
  const normalized = value.trim(), decoded = Buffer.from(normalized, "base64");
  if (decoded.length !== 32 || decoded.toString("base64") !== normalized) throw new Error("Captain authority key must decode to exactly 32 bytes");
  return decoded;
}

async function key(root: string): Promise<Buffer> {
  const file = path.join(root, "authority.key");
  try { return decodeKey(await readFile(file, "utf8")); }
  catch (error: any) {
    if (error.code !== "ENOENT") throw error;
    await mkdir(root, { recursive: true });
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
  // Revalidating a revision chain revisits every immutable watermark. Authenticate
  // the existing file before staging another copy. Never cache a key or a result
  // across calls. Only a missing file can reach the atomic publication below.
  const matching = (existing: T) => {
    if (JSON.stringify(existing) !== JSON.stringify(payload)) throw new Error("signed authorized checkpoint does not match the existing operation");
    return existing;
  };
  const watermark = bucket.endsWith("-watermarks");
  if (watermark) {
    const file = path.join(root, bucket, safe(id) + ".json");
    const contents = await readFile(file, "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
    if (contents !== undefined) {
      return matching(await readAuthorizedReadOnly<T>(root, bucket, id,
        async (name, kind) => kind === "envelope" ? contents : readFile(name, "utf8")));
    }
  }
  const dir = path.join(root, bucket); await mkdir(dir, { recursive: true });
  const target = path.join(dir, `${safe(id)}.json`), temp = `${target}.${process.pid}.${randomBytes(16).toString("hex")}.tmp`, envelope = { payload, tag: tag(payload, await key(root)) };
  try {
    await writeFile(temp, JSON.stringify(envelope, null, 2), { flag: "wx", mode: 0o600 });
    try { await link(temp, target); return payload; }
    catch (error: any) {
      if (error.code !== "EEXIST") throw error;
      const read = watermark ? readAuthorizedReadOnly : readAuthorized;
      return matching(await read<T>(root, bucket, id));
    }
  } finally { await unlink(temp).catch((error: any) => { if (error.code !== "ENOENT") throw error; }); }
}

async function leaseState<T extends LeasePayload>(root: string, id: string): Promise<LeaseRevision<T> | undefined> {
  const leaseId = safe(id), dir = path.join(root, "lease-revisions"), expression = new RegExp(`^${leaseId}-([0-9]+)\\.json$`); let names: string[] = [], watermarkNames: string[] = [];
  try { names = await readdir(dir); } catch (error: any) { if (error.code !== "ENOENT") throw error; }
  try { watermarkNames = await readdir(path.join(root, "lease-watermarks")); } catch (error: any) { if (error.code !== "ENOENT") throw error; }
  const revisions = names.map(name => expression.exec(name)).filter((match): match is RegExpExecArray => Boolean(match)).map(match => Number(match[1])).sort((a, b) => a - b), watermarks = watermarkNames.map(name => expression.exec(name)).filter((match): match is RegExpExecArray => Boolean(match)).map(match => Number(match[1])).sort((a, b) => a - b);
  if (!revisions.length) {
    if (watermarks.length) throw new Error("authorized lease revision tail regressed behind its signed watermark");
    try {
      const legacy = await readAuthorized<T>(root, "leases", leaseId), initial: LeaseRevision<T> = { schemaVersion: 1, leaseId, revision: 0, state: "held", payload: legacy };
      await putAuthorizedOnceExact(root, "lease-revisions", `${leaseId}-0`, initial);
      return leaseState(root, leaseId);
    } catch (error: any) { if (error.code !== "ENOENT") throw error; return undefined; }
  }
  if (revisions[0] !== 0 || revisions.some((revision, index) => revision !== index)) throw new Error("authorized lease revision chain is not contiguous");
  // A complete immutable chain needs one key snapshot, verified again before
  // returning. Incomplete chains still publish through the original atomic path.
  const complete = revisions.length > 1 && watermarks.length === revisions.length &&
    watermarks.every((revision, index) => revision === index);
  const keyFile = path.join(root, "authority.key");
  // ENOENT means a free lease to callers. Losing evidence during a scan must fail closed.
  const existing = (file: string) => readFile(file, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") throw new Error("signed lease evidence disappeared during lookup", { cause: error });
    throw error;
  });
  const snapshot = complete ? await existing(keyFile) : undefined;
  const scan = snapshot === undefined ? undefined : async (file: string, kind: "key" | "envelope") =>
    kind === "key" ? snapshot : existing(file);
  let previous: LeaseRevision<T> | undefined;
  for (const revision of revisions) {
    const entry = `${leaseId}-${revision}`;
    const current = scan
      ? await readAuthorizedReadOnly<LeaseRevision<T>>(root, "lease-revisions", entry, scan)
      : await readAuthorized<LeaseRevision<T>>(root, "lease-revisions", entry);
    if (current.schemaVersion !== 1 || current.leaseId !== leaseId || current.revision !== revision || (revision === 0 ? current.previousSha256 !== undefined : current.previousSha256 !== digest(previous))) throw new Error("authorized lease revision chain is invalid");
    if (!current.payload || typeof current.payload.intentId !== "string" || typeof current.payload.leaseToken !== "string" || !["held", "released"].includes(current.state)) throw new Error("authorized lease revision payload is invalid");
    if (scan) {
      const mark = await readAuthorizedReadOnly<LeaseWatermark>(root, "lease-watermarks", entry, scan);
      if (JSON.stringify(mark) !== JSON.stringify(leaseWatermark(current)))
        throw new Error("signed authorized checkpoint does not match the existing operation");
    } else await writeLeaseWatermark(root, current);
    previous = current;
  }
  if (snapshot !== undefined && !timingSafeEqual(decodeKey(snapshot), decodeKey(await existing(keyFile))))
    throw new Error("Captain authority key changed during lookup. Retry against the current authority.");
  if (watermarks.some(revision => revision > previous!.revision)) throw new Error("authorized lease revision tail regressed behind its signed watermark");
  return previous;
}

function leaseWatermark(revision: LeaseRevision): LeaseWatermark {
  return { schemaVersion: 1, leaseId: revision.leaseId, revision: revision.revision, revisionSha256: digest(revision), ...(revision.previousSha256 ? { previousSha256: revision.previousSha256 } : {}) };
}

async function writeLeaseWatermark(root: string, revision: LeaseRevision) {
  await putAuthorizedOnceExact(root, "lease-watermarks", `${revision.leaseId}-${revision.revision}`, leaseWatermark(revision));
}

async function appendLeaseRevision<T extends LeasePayload>(root: string, id: string, previous: LeaseRevision<T> | undefined, state: "held" | "released", payload: T): Promise<LeaseRevision<T>> {
  const revision = (previous?.revision ?? -1) + 1, value: LeaseRevision<T> = { schemaVersion: 1, leaseId: safe(id), revision, ...(previous ? { previousSha256: digest(previous) } : {}), state, payload };
  const stored = await putAuthorizedOnceExact(root, "lease-revisions", `${safe(id)}-${revision}`, value); await writeLeaseWatermark(root, stored); return stored;
}

export async function readAuthorizedLease<T extends LeasePayload>(root: string, id: string): Promise<T> {
  const current = await leaseState<T>(root, id);
  if (!current || current.state !== "held") { const error: NodeJS.ErrnoException = new Error("authorized lease is not held"); error.code = "ENOENT"; throw error; }
  return current.payload;
}

export async function readAuthorizedLeaseState<T extends LeasePayload>(root: string, id: string): Promise<{ state: "held" | "released"; payload: T } | undefined> {
  const current = await leaseState<T>(root, id);
  return current && { state: current.state, payload: current.payload };
}

export async function ensureAuthorizedLease<T extends LeasePayload>(root: string, id: string, payload: T): Promise<T> {
  for (let attempt = 0; attempt < 4; attempt++) {
    const current = await leaseState<T>(root, id);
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
  const current = await leaseState<T>(root, id);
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
export async function readAuthorizedReadOnly<T>(
  root: string, bucket: string, id: string,
  readText: (file: string, kind: "key" | "envelope") => Promise<string> = file => readFile(file, "utf8"),
): Promise<T> {
  const secret = decodeKey(await readText(path.join(root, "authority.key"), "key"));
  const envelope = JSON.parse(await readText(path.join(root, bucket, safe(id) + ".json"), "envelope"));
  if (typeof envelope.tag !== "string" || !/^[0-9a-f]{64}$/i.test(envelope.tag)) throw new Error("Captain authority tag is invalid");
  const expected = Buffer.from(tag(envelope.payload, secret), "hex"), actual = Buffer.from(envelope.tag, "hex");
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw new Error("Captain authority tag is invalid");
  return envelope.payload as T;
}


/** Keep the key within this scan. Verify all envelopes, including unrelated
 * entries, before a caller publishes a status result. Preserve input order. */
export async function* readAuthorizedBatchReadOnly<T>(
  root: string, bucket: string, ids: readonly string[],
  readText: (file: string, kind: "key" | "envelope") => Promise<string> = file => readFile(file, "utf8"),
): AsyncGenerator<{ id: string; payload: T }> {
  if (!ids.length) return;
  const keyFile = path.join(root, "authority.key");
  const keyText = await readText(keyFile, "key");
  const initial = decodeKey(keyText);
  const batchSize = 8;
  for (let offset = 0; offset < ids.length; offset += batchSize) {
    const batch = await Promise.all(ids.slice(offset, offset + batchSize).map(async id => ({
      id,
      payload: await readAuthorizedReadOnly<T>(root, bucket, id, async (file, kind) =>
        kind === "key" ? keyText : readText(file, kind)),
    })));
    yield* batch;
  }
  if (!timingSafeEqual(initial, decodeKey(await readText(keyFile, "key"))))
    throw new Error("Captain authority key changed during lookup. Retry against the current authority.");
}

/** Inspect signed lease ownership without migration, watermark publication or recovery. */
export async function readAuthorizedLeaseSnapshotReadOnly<T extends LeasePayload>(root: string, id: string): Promise<{ state: "held" | "released"; payload: T; revision: number | null; legacy: boolean } | undefined> {
  return inspectLeaseChain<T>(root, id);
}

/** Only the final held-to-released transition may lack its checkpoint. The
 * caller must verify the signed interruption receipt before publishing it. */
export async function inspectInterruptedRelease(root: string, id: string) {
  let finish: (() => Promise<void>) | undefined;
  const lease = await inspectLeaseChain<LeasePayload>(root, id, revision => {
    finish = () => writeLeaseWatermark(root, revision);
  });
  return { lease, finish };
}


async function openChainScan(root: string, initialLeaseProbe = false) {
  const file = path.join(root, "authority.key");
  const readKey = (allowEmpty = false) => readFile(file, "utf8").catch(async error => {
    // Only the initial lease probe may signal an uninitialized authority to
    // bookkeeping. A lost key after opening a scan is always an integrity error.
    if (allowEmpty && error.code === "ENOENT") {
      const entries = await readdir(root).catch(cause => {
        if (cause.code !== "ENOENT") throw cause;
        return [];
      });
      if (entries.length === 0) throw error;
    }
    if (error.code === "ENOENT") throw new Error("Captain authority key disappeared during lookup", { cause: error });
    throw error;
  });
  const text = await readKey(initialLeaseProbe), initial = decodeKey(text);
  return {
    scan: async (name: string, kind: "key" | "envelope") => kind === "key" ? text : readFile(name, "utf8"),
    async verify() {
      if (!timingSafeEqual(initial, decodeKey(await readKey())))
        throw new Error("Captain authority key changed during lookup. Retry against the current authority.");
    },
  };
}

// Consume the entire scan before publishing or repairing a checkpoint. Missing
// watermarks are distinct from a missing revision, corrupt tag or lost key.
export async function* readRunCheckpoints<T>(root: string, intent: string, count: number) {
  const { scan, verify } = await openChainScan(root);
  for (let revision = 0; revision < count; revision++) {
    const id = intent + "-" + revision;
    const [run, watermark] = await Promise.all([
      readAuthorizedReadOnly<T>(root, "run-revisions", id, scan).catch(error => {
        if (error.code === "ENOENT") throw new Error("signed run revision disappeared during lookup", { cause: error });
        throw error;
      }),
      readAuthorizedReadOnly<unknown>(root, "run-watermarks", id, scan).catch(error => {
        if (error.code !== "ENOENT") throw error;
        return undefined;
      }),
    ]);
    yield { revision, run, watermark };
  }
  await verify();
}

async function inspectLeaseChain<T extends LeasePayload>(root: string, id: string, incomplete?: (revision: LeaseRevision<T>) => void): Promise<{ state: "held" | "released"; payload: T; revision: number | null; legacy: boolean } | undefined> {
  const leaseId = safe(id);
  // Absence is meaningful only in an existing authenticated authority store.
  const { scan, verify } = await openChainScan(root, true);
  const expression = new RegExp(`^${leaseId}-([0-9]+)\\.json$`);
  const names = async (bucket: string): Promise<string[]> => {
    try { return await readdir(path.join(root, bucket)); }
    catch (error: any) { if (error.code !== "ENOENT") throw error; return []; }
  };
  const numbers = (entries: string[]) => entries.map(name => expression.exec(name)).filter((match): match is RegExpExecArray => Boolean(match)).map(match => Number(match[1])).sort((a, b) => a - b);
  const revisions = numbers(await names("lease-revisions")), watermarks = numbers(await names("lease-watermarks"));
  const validPayload = (value: unknown): value is T => Boolean(value && typeof value === "object" && typeof (value as LeasePayload).intentId === "string" && typeof (value as LeasePayload).leaseToken === "string");
  if (!revisions.length) {
    if (watermarks.length) throw new Error("authorized lease revision tail regressed behind its signed watermark");
    let legacy: T;
    try { legacy = await readAuthorizedReadOnly<T>(root, "leases", leaseId, scan); }
    catch (error: any) { if (error.code !== "ENOENT") throw error; await verify(); return undefined; }
    await verify();
    if (!validPayload(legacy)) throw new Error("authorized legacy lease payload is invalid");
    return { state: "held", payload: legacy, revision: null, legacy: true };
  }
  if (revisions[0] !== 0 || revisions.some((revision, index) => revision !== index)) throw new Error("authorized lease revision chain is not contiguous");
  if (watermarks.some(revision => revision > revisions[revisions.length - 1])) throw new Error("authorized lease revision tail regressed behind its signed watermark");
  let previous: LeaseRevision<T> | undefined;
  for (const revision of revisions) {
    const current = await readAuthorizedReadOnly<LeaseRevision<T>>(root, "lease-revisions", `${leaseId}-${revision}`, scan);
    if (current.schemaVersion !== 1 || current.leaseId !== leaseId || current.revision !== revision || (revision === 0 ? current.previousSha256 !== undefined : current.previousSha256 !== digest(previous))) throw new Error("authorized lease revision chain is invalid");
    if (!validPayload(current.payload) || !["held", "released"].includes(current.state)) throw new Error("authorized lease revision payload is invalid");
    if (incomplete && revision === revisions.at(-1) && current.state === "released" &&
        previous?.state === "held" && JSON.stringify(current.payload) === JSON.stringify(previous.payload) &&
        !watermarks.includes(revision)) {
      incomplete(current);
      previous = current;
      continue;
    }
    const existing = await readAuthorizedReadOnly<LeaseWatermark>(root, "lease-watermarks", `${leaseId}-${revision}`, scan);
    const expected: LeaseWatermark = { schemaVersion: 1, leaseId, revision, revisionSha256: digest(current), ...(current.previousSha256 ? { previousSha256: current.previousSha256 } : {}) };
    if (JSON.stringify(existing) !== JSON.stringify(expected)) throw new Error("signed lease watermark checkpoint does not match its revision");
    previous = current;
  }
  await verify();
  return { state: previous!.state, payload: previous!.payload, revision: previous!.revision, legacy: false };
}

/** Preserve the existing public read-only lease result shape. */
export async function readAuthorizedLeaseStateReadOnly<T extends LeasePayload>(root: string, id: string): Promise<{ state: "held" | "released"; payload: T } | undefined> {
  const snapshot = await readAuthorizedLeaseSnapshotReadOnly<T>(root, id);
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

/** Keep the existing SDK authority inside the trusted native invocation. */
export async function runAuthorizedNativeReleaseIntentChecker(root: string, checker: NativeReleaseIntentChecker, cwd: string, forbiddenRoots: string[], context: NativeReleaseIntentContext) {
  return runNativeReleaseIntentChecker(checker, cwd, forbiddenRoots, context, () => key(root));
}
