import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, stat, unlink, utimes, writeFile } from "node:fs/promises";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import * as authority from "../src/authority.js";

const payload = { intentId: "intent-fixture", leaseToken: "fixture-generation-token", targetBranch: "fixture", targetOid: "a".repeat(40) };
const generation = (leaseId: string, revision: number, value = payload) => createHash("sha256").update(JSON.stringify({ leaseId, revision, state: "held", payload: value })).digest("hex");
async function snapshot(root: string): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  async function visit(directory: string, prefix = "") {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const name = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) await visit(path.join(directory, entry.name), name);
      else result[name] = createHash("sha256").update(await readFile(path.join(directory, entry.name))).digest("hex");
    }
  }
  await visit(root); return result;
}
async function fixture(body: (root: string, id: string) => Promise<void>) {
  const root = await mkdtemp(path.join(os.tmpdir(), "captain-generation-cas-"));
  try { await authority.acquireAuthorizedLease(root, "fixture_lease", payload); await body(root, "fixture_lease"); }
  finally { await rm(root, { recursive: true, force: true }); }
}

test("exact generation release publishes one release and repeats without mutation", async () => {
  assert.equal(typeof authority.releaseAuthorizedLeaseAtGeneration, "function", "missing exact generation CAS release");
  await fixture(async (root, id) => {
    await authority.releaseAuthorizedLeaseAtGeneration(root, id, payload.intentId, payload.leaseToken, 0, generation(id, 0));
    assert.equal((await authority.readAuthorizedLeaseSnapshotReadOnly(root, id))?.state, "released");
    const after = await snapshot(root);
    await authority.releaseAuthorizedLeaseAtGeneration(root, id, payload.intentId, payload.leaseToken, 0, generation(id, 0));
    assert.deepEqual(await snapshot(root), after);
  });
});

test("stale ABA generation with the same owner and token stays held", async () => {
  assert.equal(typeof authority.releaseAuthorizedLeaseAtGeneration, "function");
  await fixture(async (root, id) => {
    await authority.releaseAuthorizedLease(root, id, payload.intentId, payload.leaseToken);
    await authority.acquireAuthorizedLease(root, id, payload);
    const before = await snapshot(root);
    await assert.rejects(authority.releaseAuthorizedLeaseAtGeneration(root, id, payload.intentId, payload.leaseToken, 0, generation(id, 0)), /generation changed/);
    assert.deepEqual(await snapshot(root), before);
    assert.equal((await authority.readAuthorizedLeaseSnapshotReadOnly(root, id))?.revision, 2);
  });
});

test("foreign owner and mismatched opaque generation refuse without mutation", async () => {
  assert.equal(typeof authority.releaseAuthorizedLeaseAtGeneration, "function");
  await fixture(async (root, id) => {
    const before = await snapshot(root);
    await assert.rejects(authority.releaseAuthorizedLeaseAtGeneration(root, id, "foreign-intent", payload.leaseToken, 0, generation(id, 0)), /owner mismatch/);
    await assert.rejects(authority.releaseAuthorizedLeaseAtGeneration(root, id, payload.intentId, payload.leaseToken, 0, "f".repeat(64)), /generation changed/);
    assert.deepEqual(await snapshot(root), before);
  });
});

test("replaying an old release never releases a replacement owner", async () => {
  assert.equal(typeof authority.releaseAuthorizedLeaseAtGeneration, "function");
  await fixture(async (root, id) => {
    await authority.releaseAuthorizedLeaseAtGeneration(root, id, payload.intentId, payload.leaseToken, 0, generation(id, 0));
    await authority.acquireAuthorizedLease(root, id, { ...payload, intentId: "replacement-intent", leaseToken: "replacement-token" });
    const before = await snapshot(root);
    await assert.rejects(authority.releaseAuthorizedLeaseAtGeneration(root, id, payload.intentId, payload.leaseToken, 0, generation(id, 0)), /owner mismatch/);
    assert.deepEqual(await snapshot(root), before);
  });
});

test("repeated signed watermark checks authenticate without temporary writes", async () => {
  await fixture(async (root, id) => {
    const folder = path.join(root, "lease-watermarks"), file = path.join(folder, id + "-0.json");
    const original = await readFile(file, "utf8");
    // Detect transient publishes too. A byte-for-byte final snapshot misses them.
    const stamp = new Date("2024-01-01T00:00:00Z");
    await utimes(folder, stamp, stamp);
    const before = (await stat(folder)).mtimeMs;
    assert.deepEqual(await authority.readAuthorizedLease(root, id), payload);
    assert.equal((await stat(folder)).mtimeMs, before, "a verified watermark needs no temporary publication");
    const mark = JSON.parse(original);
    await assert.rejects(authority.putAuthorizedOnceExact(root, "lease-watermarks", id + "-0",
      { ...mark.payload, revision: 1 }), /does not match/);
    await writeFile(file, JSON.stringify({ ...mark, tag: "invalid" }));
    await assert.rejects(authority.readAuthorizedLease(root, id), /tag is invalid/);
    await unlink(file);
    const consumers = await Promise.all(Array.from({ length: 4 }, () => authority.readAuthorizedLease(root, id)));
    for (const owner of consumers) assert.deepEqual(owner, payload);
    assert.equal(await readFile(file, "utf8"), original);
    assert.deepEqual(await readdir(folder), [id + "-0.json"]);
  });
});

test("complete lease scans read the authority key twice and authenticate every generation", async () => {
  await fixture(async (root, id) => {
    await authority.releaseAuthorizedLease(root, id, payload.intentId, payload.leaseToken);
    await authority.acquireAuthorizedLease(root, id, payload);
    const key = path.join(root, "authority.key"), original = await readFile(key, "utf8");
    const mark = path.join(root, "lease-watermarks", id + "-1.json");
    const revision = path.join(root, "lease-revisions", id + "-1.json");
    const nativeRead = fs.promises.readFile;
    let reads = 0, rotate = false;
    fs.promises.readFile = (async (name: string, encoding: "utf8") => {
      if (name === key) reads++;
      if (rotate && name === revision) await writeFile(key, Buffer.alloc(32, 7).toString("base64"));
      return nativeRead(name, encoding);
    }) as typeof nativeRead;
    syncBuiltinESMExports();
    try {
      assert.deepEqual(await authority.readAuthorizedLease(root, id), payload);
      assert.equal(reads, 2);
      reads = 0;
      assert.equal((await authority.readAuthorizedLeaseSnapshotReadOnly(root, id))?.revision, 2);
      assert.equal(reads, 2);
      rotate = true;
      await assert.rejects(authority.readAuthorizedLeaseSnapshotReadOnly(root, id), /authority key changed/);
      await writeFile(key, original);
      await assert.rejects(authority.readAuthorizedLease(root, id), /authority key changed/);
    } finally {
      fs.promises.readFile = nativeRead;
      syncBuiltinESMExports();
      await writeFile(key, original);
    }

    await unlink(key);
    await assert.rejects(authority.readAuthorizedLease(root, id), /signed lease evidence disappeared/);
    await writeFile(key, original);
    for (const file of [mark, revision]) {
      const bytes = await readFile(file, "utf8");
      await writeFile(file, JSON.stringify({ ...JSON.parse(bytes), tag: "0".repeat(64) }));
      await assert.rejects(authority.readAuthorizedLease(root, id), /tag is invalid/);
      await writeFile(file, bytes);
    }
    const bytes = await readFile(mark, "utf8");
    await unlink(mark);
    assert.deepEqual(await authority.readAuthorizedLease(root, id), payload);
    assert.equal(await readFile(mark, "utf8"), bytes);
    await authority.writeAuthorized(root, "lease-watermarks", id + "-1", { ...JSON.parse(bytes).payload, revision: 0 });
    await assert.rejects(authority.readAuthorizedLease(root, id), /checkpoint does not match/);
  });
});
