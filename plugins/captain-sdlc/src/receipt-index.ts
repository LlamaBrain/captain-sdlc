import { createHash } from "node:crypto";
import { readdir, stat } from "node:fs/promises";
import { createServer } from "node:net";
import path from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { putAuthorizedOnceExact, readAuthorizedBatchReadOnly, readAuthorizedReadOnly, writeAuthorized } from "./authority.js";

// A disposable routing index. A hit supplies IDs only. Readers still authenticate
// every selected envelope in the original flat stores. No objective or decision
// is copied into the index. Old writers and incomplete writes invalidate the head.
type Bucket = "user-requests" | "user-authorizations";
type Head = { schema: 1; bucket: Bucket; generation: string; pages: Record<string, string> };
type Page = Record<string, string[]>;
type Scopes<T> = (receipt: T) => string[] | Promise<string[]>;
const cache = "receipt-index-v1";
const sha = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const partition = (key: string) => key.slice(0, 2);

async function generation(data: string, bucket: Bucket) {
  const stores = bucket === "user-authorizations" ? [bucket, "authorization-tasks"] : [bucket];
  const stamps = await Promise.all(stores.map(async store => {
    try {
      const s = await stat(path.join(data, store), { bigint: true });
      if (!s.isDirectory()) throw new Error("Invalid signed receipt directory");
      return [s.dev,s.ino,s.size,s.ctimeNs,s.mtimeNs].join("/");
    } catch (error: any) {
      if (error.code === "ENOENT") return null;
      throw error;
    }
  }));
  return sha(stamps);
}

async function current(data: string, bucket: Bucket) {
  try {
    const head = await readAuthorizedReadOnly<Head>(data, cache, bucket);
    if (head.schema === 1 && head.bucket === bucket && head.generation === await generation(data,bucket)) return head;
  } catch {
    // Missing, damaged or incomplete cache. Only the canonical scan may
    // recover this, including when the authority key itself is unavailable.
  }
}

async function page(data: string, head: Head, prefix: string): Promise<Page> {
  const expected = head.pages[prefix];
  if (!expected) return {};
  const entries = await readAuthorizedReadOnly<Page>(data, cache, head.bucket+"-"+prefix);
  if (sha(entries) !== expected) throw new Error("Stale signed receipt index page");
  return entries;
}

async function allIds(data: string, bucket: Bucket) {
  try {
    return (await readdir(path.join(data,bucket))).filter(name=>/^[a-f0-9]{64}\.json$/.test(name)).map(name=>name.slice(0,-5));
  } catch (error: any) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
}

/** Read-only even during recovery. Never sign a new index from a diagnostic. */
export async function scopedReceiptIds(data: string, bucket: Bucket, selectors: string[]) {
  const head = await current(data,bucket);
  if (head) {
    try {
      const ids = new Set<string>();
      for (const key of selectors) {
        for (const id of (await page(data,head,partition(key)))[key] ?? []) ids.add(id);
      }
      if (await generation(data,bucket) === head.generation) return [...ids];
    } catch {
      // A concurrent writer may have replaced a page before publishing the head.
    }
  }
  return allIds(data,bucket);
}

async function update<T extends {id:string}>(data: string, bucket: Bucket, scopes: Scopes<T>,
  records: T[], prior?: Head) {
  const before = await generation(data,bucket);
  if (prior && prior.generation !== before) prior = undefined;
  const head: Head = { schema:1, bucket, generation:before, pages: {...prior?.pages} };
  const pages = new Map<string, Page>();
  const add = async (receipt: T) => {
    for (const key of await scopes(receipt)) {
      const prefix = partition(key);
      const entries = pages.get(prefix) ?? await page(data,head,prefix);
      pages.set(prefix,entries);
      const ids = entries[key] ??= [];
      if (!ids.includes(receipt.id)) ids.push(receipt.id);
    }
  };
  if (prior) {
    try {
      for (const record of records) await add(record);
    } catch {
      return update(data,bucket,scopes,records);
    }
  } else {
    // First write over a legacy store or recovery after an interrupted write.
    for await (const {id,payload} of readAuthorizedBatchReadOnly<T>(data,bucket,await allIds(data,bucket))) {
      if (payload.id !== id) throw new Error("Invalid signed receipt identity");
      await add(payload);
    }
  }
  for (const [prefix, entries] of pages) {
    const digest = sha(entries);
    if (head.pages[prefix] === digest) continue;
    await writeAuthorized(data,cache,bucket+"-"+prefix,entries);
    head.pages[prefix] = digest;
  }
  if (before !== await generation(data,bucket)) throw new Error("Receipt store changed during index recovery. Retry the same instruction.");
  await writeAuthorized(data,cache,bucket,head);
}

// Local writers take turns before attempting the OS pipe. A slow publication
// must not spend the cross-process retry budget of its own queued successors.
const writers = new Map<string, Promise<void>>();
async function withWriter<T>(data: string, bucket: Bucket, publish: () => Promise<T>): Promise<T> {
  const directory = process.platform === "win32" ? path.resolve(data).toLowerCase() : path.resolve(data);
  const name = "captain-receipts-" + sha([directory,bucket]).slice(0,32);
  const previous = writers.get(name);
  let finish!: () => void;
  const turn = new Promise<void>(resolve => { finish = resolve; });
  writers.set(name, turn);
  await previous;
  try {
    const release = await writer(name);
    try { return await publish(); }
    finally { await release(); }
  } finally {
    if (writers.get(name) === turn) writers.delete(name);
    finish();
  }
}

// An OS-owned local pipe serializes the hook and MCP appenders. Process exit
// releases ownership even if the previous writer died between receipt and head.
async function writer(name: string) {
  const address = process.platform === "win32" ? "\\\\.\\pipe\\"+name :
    process.platform === "linux" ? "\0"+name : path.join("/tmp",name);
  for (let i=0;;i++) {
    const server = createServer(stream=>stream.destroy());
    try {
      await new Promise<void>((resolve,reject)=>{
        server.once("error",reject);
        server.listen(address,resolve);
      });
      return () => new Promise<void>(resolve=>server.close(()=>resolve()));
    } catch (error: any) {
      if (error.code !== "EADDRINUSE" || i>=200) throw error;
      await pause(10);
    }
  }
}

export async function publishReceipts<T extends {id:string}>(data: string, bucket: Bucket, scopes: Scopes<T>,
  publish: (append: typeof putAuthorizedOnceExact) => Promise<T[]>): Promise<T[]> {
  return withWriter(data, bucket, async () => {
    let prior = await current(data,bucket);
    // Only advance the recorded stamp for our own canonical inserts. In
    // particular, a legacy hook can publish a veto during source validation
    // or between two edits of a compound instruction.
    const append: typeof putAuthorizedOnceExact = async (root, store, id, payload) => {
      if (prior && prior.generation !== await generation(data,bucket)) prior = undefined;
      const result = await putAuthorizedOnceExact(root, store, id, payload);
      if (prior) prior.generation = await generation(data,bucket);
      return result;
    };
    const records = await publish(append);
    await update(data,bucket,scopes,records,prior);
    return records;
  });
}
