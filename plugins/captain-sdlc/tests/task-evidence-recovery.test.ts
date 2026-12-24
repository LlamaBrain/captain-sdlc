import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { gitEvidenceManifestBytes, gitEvidenceManifestPath } from "../src/task-evidence-git-publication.js";
import { recoverTaskEvidence } from "../src/task-evidence-recovery.js";

const repository = { id: 41001, fullName: "captain-fixture/native-tasks" };
const commit = "c".repeat(40), ref = `refs/heads/captain/evidence/${"d".repeat(64)}`;
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const proof = Buffer.from("fixture proof\n");
const record = Buffer.from(JSON.stringify({ schemaVersion: 1,
  binding: { repository, taskId: "CAP-fixture", intentId: "intent-fixture", runId: "run-fixture", attemptId: "a".repeat(64) },
  revisions: { tested: "a".repeat(40), testedTree: "b".repeat(40), base: "d".repeat(40), target: "e".repeat(40) },
  targetRef: "refs/heads/dev", sourceRef: "refs/heads/captain/fixture",
  verification: { producer: "captain-sdlc", version: "1", phase: "proof", check: "ticket", outcome: "passed",
    recordedAt: "2026-12-24T22:00:00.000Z" },
  origin: { receiptIndex: 4, receiptSha256: "f".repeat(64) },
  context: { schemaVersion: 1, scopeSha256: "b".repeat(64), approvedPlans: [],
    acceptance: { acceptedCheckIds: [], needsChangesCheckIds: [], unreviewedCheckIds: ["QA-device"] },
    provenance: { scopeSource: "signed-intent", runRevision: 4, intentSha256: "e".repeat(64),
      draftSha256: "c".repeat(64), draftRevision: 0 } },
  qa: { acceptedCheckIds: [], needsChangesCheckIds: [], unreviewedCheckIds: ["QA-device"] } }));
const manifest = gitEvidenceManifestBytes({ schemaVersion: 1, artifacts: [
  { path: "proof.txt", bytes: proof.length, sha256: hash(proof) },
  { path: "task-record.json", bytes: record.length, sha256: hash(record) },
] });
const reference = { repository, commit, path: gitEvidenceManifestPath, sha256: hash(manifest), byteLength: manifest.byteLength };
const input = { reference, ref, visibility: "private" as const, maxBytes: 4096 };

function fixture() {
  const control = { wrongBytes: false, visibility: "private" as "public" | "private", head: commit, reads: [] as string[] };
  return { control, transport: {
    async getRepository() { return { repository, visibility: control.visibility }; },
    async readRef() { return control.head; },
    async readArtifact(request: { repository: typeof repository; commit: string; path: string }) {
      control.reads.push(request.path);
      const bytes = request.path === gitEvidenceManifestPath ? manifest
        : request.path === "task-record.json" ? record : control.wrongBytes ? Buffer.from("wrong") : proof;
      return { ...request, bytes };
    },
  } };
}

test("fresh recovery verifies the independent committed manifest and all selected bytes without an original checkout", async () => {
  const { transport, control } = fixture();
  const reported = await recoverTaskEvidence(input, transport);
  assert.equal(reported.state, "verified");
  assert.ok("task" in reported);
  assert.equal(reported.task.binding.taskId, "CAP-fixture");
  assert.deepEqual(reported.task.qa.unreviewedCheckIds, ["QA-device"]);
  assert.equal(reported.task.verification.outcome, "passed");
  assert.equal(reported.task.context?.provenance.draftRevision, 0);
  assert.deepEqual(control.reads, [gitEvidenceManifestPath, "proof.txt", "task-record.json"]);
});

test("a changed ref, visibility or selected proof remains blocked independently", async () => {
  const { control, transport } = fixture();
  control.head = "0".repeat(40);
  assert.deepEqual(await recoverTaskEvidence(input, transport), { state: "blocked", reason: "evidence_ref_changed" });
  assert.deepEqual(control.reads, []);
  control.head = commit;
  control.visibility = "public";
  assert.deepEqual(await recoverTaskEvidence(input, transport), { state: "blocked", reason: "evidence_visibility_changed" });
  assert.deepEqual(control.reads, []);
  control.visibility = "private";
  control.wrongBytes = true;
  assert.deepEqual(await recoverTaskEvidence(input, transport), {
    state: "blocked", reason: "evidence_bytes_changed", path: "proof.txt",
  });
});
