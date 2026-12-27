import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { readAuthorizedReadOnly } from "../src/authority.js";
import { buildTaskEvidenceManifest } from "../src/task-evidence.js";
import type { TaskEvidenceCustodyDependencies } from "../src/task-evidence-custody.js";

const implementation = await import("../src/task-evidence-custody.js").catch(error => {
  if (error.code !== "ERR_MODULE_NOT_FOUND" || !String(error.message).includes("task-evidence-custody")) throw error;
  return undefined;
});

const repository = { id: 202, fullName: "fixture/evidence" };
const commit = "6".repeat(40);
const publicPath = "proof/qualification.log";
const privatePath = "proof/private-context.log";
const publicBytes = Buffer.from("original qualification proof\n");
const privateBytes = Buffer.from("private original\n");
const manifest = buildTaskEvidenceManifest({
  binding: {
    repository: { id: 101, fullName: "fixture/source" }, taskId: "task-101", intentId: "intent-101",
    runId: "run-1", attemptId: "qualification-1",
  },
  revisions: { tested: "1".repeat(40), testedTree: "2".repeat(40), base: "3".repeat(40), target: "4".repeat(40) },
  verification: {
    producer: "captain", version: "0.19.2", scenario: "interrupted compaction", phase: "qualification",
    check: "run original proof", outcome: "passed", recordedAt: "2026-12-24T18:00:00.000Z",
  },
  artifacts: [
    { path: publicPath, bytes: publicBytes, mediaType: "text/plain", encoding: "utf8", visibility: "public-safe", required: true },
    { path: privatePath, bytes: privateBytes, mediaType: "text/plain", encoding: "utf8", visibility: "private", required: false },
  ],
});
const selection = { repository, commit, visibility: "public" as const, selectedPaths: [publicPath] };
const request = { manifest, selection, mode: "online" as const };
type Publication = Parameters<TaskEvidenceCustodyDependencies["publish"]>[0];

async function fixture(t: TestContext, maxPublishBytes = 1024) {
  assert.equal(typeof implementation?.TaskEvidenceCustodyService, "function", "CAP-003 must expose the custody service");
  const root = await mkdtemp(path.join(os.tmpdir(), "captain-task-evidence-custody-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const calls: string[] = [];
  const publications: Publication[] = [];
  const original = new Map([[publicPath, Buffer.from(publicBytes)], [privatePath, Buffer.from(privateBytes)]]);
  const providerBytes = new Map<string, Uint8Array>();
  const state = {
    cancelAuthorization: false,
    wrongAuthorization: false,
    loseResponse: false,
    offline: false,
    revoked: false,
    corruptManifest: false,
    foreignCorrelation: false,
    visibility: "public" as "public" | "private",
  };
  async function journal(bucket: string): Promise<string[]> {
    try {
      return (await readdir(path.join(root, bucket))).filter(name => name.endsWith(".json"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
  }
  const dependencies: TaskEvidenceCustodyDependencies = {
    maxPublishBytes,
    async authorize(scope) {
      calls.push("authorize");
      if (state.cancelAuthorization) return undefined;
      return { id: "exact-operator-approval", scopeSha256: state.wrongAuthorization ? "7".repeat(64) : scope.scopeSha256 };
    },
    async readOriginal(path) {
      calls.push(`original:${path}`);
      const bytes = original.get(path);
      if (!bytes) throw new Error("original unavailable");
      return new Uint8Array(bytes);
    },
    reader: {
      async getRepository(observedRepository) {
        calls.push("repository");
        assert.deepEqual(observedRepository, repository);
        if (state.offline || state.revoked) throw new Error("unavailable");
        return { repository, visibility: state.visibility };
      },
      async readPublication(query) {
        calls.push("manifest");
        const published = publications.at(-1);
        if (!published || state.offline || state.revoked) throw new Error("unavailable");
        assert.deepEqual(query, { repository, commit, correlation: published.correlation });
        return {
          repository,
          commit: published.destination.commit,
          correlation: state.foreignCorrelation ? "foreign" : published.correlation,
          manifest: state.corruptManifest ? { schemaVersion: 1, artifacts: [] } : published.manifest,
        };
      },
      async readArtifact(query) {
        calls.push(`artifact:${query.path}`);
        const bytes = providerBytes.get(query.path);
        if (!bytes || state.offline || state.revoked) throw new Error("unavailable");
        return { ...query, bytes: new Uint8Array(bytes) };
      },
    },
    async publish(publication) {
      const attempts = await journal("task-evidence-custody-attempts");
      assert.equal(attempts.length, 1);
      const attempt = await readAuthorizedReadOnly<{ correlation: string }>(root, "task-evidence-custody-attempts", attempts[0].slice(0, -5));
      assert.equal(attempt.correlation, publication.correlation, "attempt must be signed before dispatch");
      calls.push("publish");
      publications.push(publication);
      for (const artifact of publication.artifacts) providerBytes.set(artifact.path, new Uint8Array(artifact.bytes));
      if (state.loseResponse) {
        state.offline = true;
        throw new Error("provider accepted the exact publication before the response was lost");
      }
    },
  };
  return {
    root, calls, publications, state, original, providerBytes, journal,
    service: () => new implementation!.TaskEvidenceCustodyService(root, dependencies),
  };
}

test("local-only mode leaves originals in place and opens no provider or authorization channel", async t => {
  const f = await fixture(t);
  const result = await f.service().run({ manifest, mode: "local-only" });
  assert.equal(result.state, "local-only");
  assert.equal(result.retainOriginal, true);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(await readdir(f.root), []);
  assert.deepEqual(f.original.get(publicPath), publicBytes);
});

test("offline staging signs the exact selection without copying, disclosing, or publishing an original", async t => {
  const f = await fixture(t);
  const staged = await f.service().run({ ...request, mode: "offline" });
  assert.equal(staged.state, "pending");
  assert.equal(staged.retainOriginal, true);
  assert.deepEqual(f.calls, ["authorize", `original:${publicPath}`]);
  const records = await f.journal("task-evidence-custody-staged");
  assert.equal(records.length, 1);
  const signed = await readFile(path.join(f.root, "task-evidence-custody-staged", records[0]), "utf8");
  for (const privateValue of [publicBytes.toString().trim(), privatePath, privateBytes.toString().trim()]) {
    assert.ok(!signed.includes(privateValue));
  }
  assert.deepEqual(await f.journal("task-evidence-custody-attempts"), []);
  assert.deepEqual(f.original.get(publicPath), publicBytes);
  const beforePassiveResume = [...f.calls];
  assert.equal((await f.service().run({ manifest, mode: "reconcile" })).reason, "staged");
  assert.deepEqual(f.calls, beforePassiveResume);

  const verified = await f.service().run(request);
  assert.equal(verified.state, "verified");
  assert.equal(f.publications.length, 1);
  assert.deepEqual(f.publications[0].artifacts.map(artifact => artifact.path), [publicPath]);
  assert.deepEqual(f.publications[0].manifest.artifacts.map(artifact => artifact.path), [publicPath]);
  assert.ok(!JSON.stringify(f.publications[0]).includes(privatePath));
  assert.deepEqual(f.original.get(publicPath), publicBytes);
});

test("lost acceptance reconciles one signed attempt through the exact correlated manifest and bytes", async t => {
  const f = await fixture(t);
  f.state.loseResponse = true;
  const interrupted = await f.service().run(request);
  assert.equal(interrupted.state, "pending");
  assert.equal(interrupted.retainOriginal, true);
  assert.equal(f.publications.length, 1);
  assert.deepEqual(await f.journal("task-evidence-custody-receipts"), []);

  f.state.offline = false;
  f.state.foreignCorrelation = true;
  assert.equal((await f.service().run(request)).state, "pending");
  f.state.foreignCorrelation = false;
  f.state.corruptManifest = true;
  assert.equal((await f.service().run(request)).state, "pending");
  f.state.corruptManifest = false;
  const verified = await f.service().run({ manifest, mode: "reconcile" });
  assert.equal(verified.state, "verified");
  assert.equal(verified.reference?.destination.commit, commit);
  const receipts = await f.journal("task-evidence-custody-receipts");
  assert.equal(receipts.length, 1);
  const readsBeforeReplay = f.calls.filter(call => call === "authorize" || call.startsWith("original:")).length;
  assert.deepEqual(await f.service().run(request), verified);
  assert.equal(f.calls.filter(call => call === "authorize" || call.startsWith("original:")).length, readsBeforeReplay);
  assert.equal(f.publications.length, 1);
  assert.deepEqual(await f.journal("task-evidence-custody-receipts"), receipts);
});

test("revoked access after a verified receipt and missing required remote bytes preserve local originals", async t => {
  const f = await fixture(t);
  assert.equal((await f.service().run(request)).state, "verified");
  f.state.revoked = true;
  const revoked = await f.service().run(request);
  assert.equal(revoked.state, "blocked");
  assert.equal(revoked.retainOriginal, true);
  assert.equal(revoked.reference, undefined);
  assert.ok(revoked.previousReceipt);
  f.state.revoked = false;
  f.providerBytes.delete(publicPath);
  const missing = await f.service().run(request);
  assert.equal(missing.state, "blocked");
  assert.equal(missing.retainOriginal, true);
  assert.equal(missing.previousReceipt, revoked.previousReceipt);
  assert.deepEqual(f.original.get(publicPath), publicBytes);
  assert.equal(f.publications.length, 1);
});

test("changed custody scope, unverified staged bytes, and an over-budget selection cannot publish", async t => {
  const f = await fixture(t);
  f.state.wrongAuthorization = true;
  assert.equal((await f.service().run(request)).reason, "authority-mismatch");
  assert.deepEqual(f.calls, ["authorize"]);
  f.state.wrongAuthorization = false;
  await f.service().run({ ...request, mode: "offline" });
  assert.equal((await f.service().run({ ...request, selection: { ...selection, visibility: "private" } })).reason, "scope-conflict");
  assert.equal((await f.service().run({ ...request, selection: { ...selection, commit: "7".repeat(40) } })).reason, "scope-conflict");

  f.state.visibility = "private";
  assert.equal((await f.service().run(request)).reason, "repository-visibility-changed");
  f.state.visibility = "public";
  f.original.set(publicPath, Buffer.alloc(publicBytes.byteLength));
  assert.equal((await f.service().run(request)).reason, "original-mismatch");
  f.original.delete(publicPath);
  assert.equal((await f.service().run(request)).reason, "original-unavailable");
  assert.equal(f.publications.length, 0);
  assert.deepEqual(await f.journal("task-evidence-custody-attempts"), []);

  const small = await fixture(t, publicBytes.byteLength - 1);
  assert.equal((await small.service().run(request)).reason, "budget-exceeded");
  assert.deepEqual(small.calls, []);
});

test("concurrent fresh sessions claim one publication and converge on its immutable receipt", async t => {
  const f = await fixture(t);
  const results = await Promise.all([f.service().run(request), f.service().run(request)]);
  assert.ok(results.some(result => result.state === "verified"));
  assert.equal((await f.service().run(request)).state, "verified");
  assert.equal(f.publications.length, 1);
  assert.equal((await f.journal("task-evidence-custody-attempts")).length, 1);
  assert.equal((await f.journal("task-evidence-custody-receipts")).length, 1);
});
