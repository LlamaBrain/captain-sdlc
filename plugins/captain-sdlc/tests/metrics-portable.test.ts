import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { observationKey, type Observation } from "../src/metrics/contract.js";
import { buildPortableMetrics, replayPortableMetrics, type PortableEvidenceRef } from "../src/metrics/portable.js";

const sha = (digit: string) => digit.repeat(40);
const h = (digit: string) => digit.repeat(64);
const digest = (bytes: Uint8Array) => ({ sha256: createHash("sha256").update(bytes).digest("hex"), byteLength: bytes.byteLength });
const json = (value: unknown) => Buffer.from(JSON.stringify(value) + "\n");
const t0 = "2026-12-23T19:00:00.000Z";
const t1 = "2026-12-23T20:00:00.000Z";
const reference = {
  schemaVersion: 1 as const, repository: "LlamaBrain/captain-sdlc", taskId: "CAP-004",
  runId: "fixture-run", attemptId: "attempt-1", revision: sha("b"), revisionRole: "tested" as const,
};
const testSpan: Observation = {
  schemaVersion: 1, kind: "span", id: "test-1", reference,
  producer: { name: "node-test", version: "24" }, confidence: "exact",
  evidence: { id: "selected-check", authority: "runner", sha256: h("5") },
  activity: "verification", reason: "check", sourceStageId: "test-stage", outcome: "passed", elapsedMs: 25,
};
const start: Observation = {
  schemaVersion: 1, kind: "task", id: "approved-start", outcome: "approved-start",
  reference: { ...reference, revision: sha("a"), revisionRole: "base" },
  producer: { name: "captain", version: "authority-v1" }, confidence: "exact",
  evidence: { id: "receipt-1", authority: "captain", sha256: h("6") }, timestamp: t0,
};
const accepted: Observation = {
  ...start, id: "accepted", outcome: "accepted", reference,
  evidence: { id: "receipt-2", authority: "captain", sha256: h("7") }, timestamp: t1,
};
const artifact: PortableEvidenceRef = {
  repository: "LlamaBrain/evidence", commit: sha("f"), path: "metrics/native/test-summary.json",
  sha256: h("5"), byteLength: 217,
};

function pin(path: string, bytes: Uint8Array): PortableEvidenceRef {
  return { repository: "LlamaBrain/evidence", commit: sha("f"), path, ...digest(bytes) };
}

test("canonical portable export preserves linkage, independent revisions and selected artifact bytes", () => {
  const second: Observation = { ...testSpan, id: "test-2" };
  const bindings = new Map([[observationKey(testSpan), {
    baseSha: sha("a"), integratedSha: sha("c"), artifacts: [artifact],
  }]]);
  const forward = buildPortableMetrics({ observations: [testSpan, second], bindings });
  const reversed = buildPortableMetrics({ observations: [second, testSpan], bindings });
  assert.deepEqual(forward.manifest, reversed.manifest);
  assert.deepEqual(forward.bundle, reversed.bundle);
  const replay = replayPortableMetrics(forward);
  assert.equal(replay.integrity, "self-consistent");
  assert.equal(replay.origin, "not-attested");
  const entry = replay.manifest.entries.find((row) => row.id === "test-1");
  assert.ok(entry);
  assert.deepEqual(entry.producer, testSpan.producer);
  assert.equal(entry.taskId, "CAP-004");
  assert.equal(entry.runId, "fixture-run");
  assert.equal(entry.attemptId, "attempt-1");
  assert.equal(entry.checkId, "test-stage");
  assert.equal(entry.baseSha, sha("a"));
  assert.equal(entry.testedSha, sha("b"));
  assert.equal(entry.integratedSha, sha("c"));
  assert.deepEqual(entry.artifacts, [artifact]);
  assert.equal(replay.report.verification[0].timing.totalMs, 50);
  assert.deepEqual(replay.report, replayPortableMetrics(reversed).report);
});

test("requires independently pinned custody attestation for authenticated Captain acceptance", () => {
  assert.throws(() => buildPortableMetrics({ observations: [accepted] }), /authenticated Captain projection/);
  const exported = buildPortableMetrics({ observations: [testSpan], authenticatedCaptain: [accepted, start] });
  const local = replayPortableMetrics(exported);
  assert.equal(local.report.tasks[0].outcome, "unfinished");
  const origin = local.manifest.entries.find((row) => row.id === "accepted")?.origin;
  assert.equal(origin?.receiptSha256, h("7"));
  const manifest = pin("metrics/manifest.json", exported.manifest);
  const pinned = replayPortableMetrics({ ...exported, trust: { manifest } });
  assert.equal(pinned.integrity, "custody-pinned");
  assert.equal(pinned.report.tasks[0].outcome, "unfinished");
  const claims = {
    schemaVersion: 1, kind: "captain-metrics-projection-attestation", manifest,
    bundle: exported.bundleDigest, captainProjection: local.manifest.captainProjection,
  };
  const attestation = json(claims);
  const reference = pin("metrics/attestation.json", attestation);
  assert.throws(() => replayPortableMetrics({ ...exported, attestation }), /trust/);
  const authenticated = replayPortableMetrics({ ...exported, attestation, trust: { manifest, attestation: reference } });
  assert.equal(authenticated.origin, "custodian-attested");
  assert.equal(authenticated.report.tasks[0].outcome, "accepted");
  assert.equal(authenticated.report.tasks[0].leadMs, 3_600_000);
  assert.equal(authenticated.report.duplicates, 0);
  assert.doesNotMatch(exported.manifest.toString(), /authority\.key|worktreePath|transportToken/);

  const unrelated = json({ ...claims, manifest: { ...manifest, commit: sha("e") } });
  assert.throws(() => replayPortableMetrics({ ...exported, attestation: unrelated,
    trust: { manifest, attestation: pin("metrics/attestation.json", unrelated) } }), /bind/);
});

test("rejects inconsistent, oversized or path-invalid portable evidence", () => {
  const exported = buildPortableMetrics({ observations: [testSpan] });
  const restored = JSON.parse(exported.bundle.toString());
  restored.observations[0].elapsedMs = 9_999;
  const bundle = json(restored);
  assert.throws(() => replayPortableMetrics({ ...exported, bundle }), /bundle integrity/);
  const originalManifest = JSON.parse(exported.manifest.toString());
  const manifest = json({ ...originalManifest, bundle: digest(bundle) });
  assert.throws(() => replayPortableMetrics({ manifest, bundle }), /manifest entry/);
  assert.throws(() => replayPortableMetrics({ ...exported, bundle: Buffer.alloc(16 * 1024 * 1024 + 1) }), /bound/);
  assert.throws(() => replayPortableMetrics({ ...exported, trust: { manifest: pin("../manifest.json", exported.manifest) } }), /custody/);
  assert.throws(() => buildPortableMetrics({ observations: [testSpan], bindings: new Map([
    [observationKey(testSpan), { testedSha: sha("d") }],
  ]) }), /tested revision/);
});

test("portable storage refuses a linked output directory before writing either file", async t => {
  const { mkdtemp, mkdir, readdir, realpath, rm, symlink } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const path = await import("node:path");
  const { writePortableMetrics } = await import("../src/metrics/portable-storage.js");
  const temporaryRoot = await realpath(tmpdir());
  const directory = await mkdtemp(path.join(temporaryRoot, "captain-portable-storage-"));
  t.after(async () => {
    assert.equal(path.dirname(directory), temporaryRoot);
    assert.ok(path.basename(directory).startsWith("captain-portable-storage-"));
    await rm(directory, { recursive: true });
  });
  const outside = path.join(directory, "outside");
  const linked = path.join(directory, "linked");
  await mkdir(outside);
  await symlink(outside, linked, process.platform === "win32" ? "junction" : "dir");
  await assert.rejects(writePortableMetrics(path.join(linked, "unexpected"), { observations: [] }), /real directories/);
  assert.deepEqual(await readdir(outside), []);
});
