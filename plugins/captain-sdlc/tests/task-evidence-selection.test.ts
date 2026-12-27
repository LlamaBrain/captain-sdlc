import assert from "node:assert/strict";
import test from "node:test";
import type { projectCaptainEvidenceAttempt } from "../src/captain-evidence-projection.js";
import { makeTaskEvidenceSelection } from "../src/task-evidence-selection.js";

const repository = { id: 41001, fullName: "captain-fixture/native-tasks" };
const tested = "a".repeat(40), base = "b".repeat(40), testedTree = "c".repeat(40);
const origin: ReturnType<typeof projectCaptainEvidenceAttempt> = {
  schemaVersion: 1, binding: { repository, taskId: "CAP-fixture", runId: "run-fixture", intentId: "intent-fixture", attemptId: "d".repeat(64) },
  sourceRef: "refs/heads/captain/fixture", targetRef: "refs/heads/dev", revisions: { tested, testedTree, base },
  verification: { producer: "captain-sdlc", version: "1", phase: "proof", scenario: "build", check: "build", outcome: "failed",
    recordedAt: "2026-12-24T22:00:00.000Z", commandSha256: "e".repeat(64), exitCode: 1 },
  qa: { acceptedCheckIds: [], needsChangesCheckIds: [], unreviewedCheckIds: ["QA-device"] },
  origin: { receiptIndex: 3, receiptSha256: "f".repeat(64) },
};
const report = { path: "report.md", bytes: Buffer.from("# Measured results\n"), mediaType: "text/markdown", encoding: "utf-8",
  visibility: "public-safe" as const, required: true };
const target = "1".repeat(40);

test("the selected bundle anchors the Captain origin, exact target and open QA without rewriting the tested attempt", () => {
  const manifest = makeTaskEvidenceSelection({ origin, target, destinationVisibility: "public", artifacts: [report] });
  const record = manifest.artifacts.find(artifact => artifact.path === "task-record.json");
  assert.ok(record);
  const payload = JSON.parse(Buffer.from(record.bytes).toString("utf8"));
  assert.equal(payload.binding.attemptId, origin.binding.attemptId);
  assert.deepEqual(payload.revisions, { tested, testedTree, base, target });
  assert.equal(payload.verification.outcome, "failed");
  assert.deepEqual(payload.qa.unreviewedCheckIds, ["QA-device"]);
  assert.equal(payload.origin.receiptSha256, origin.origin.receiptSha256);
  assert.deepEqual(manifest.manifest.artifacts.map(item => [item.path, item.required]), [["report.md", true], ["task-record.json", true]]);
});

test("evidence disclosure rejects private and local originals before staging a public bundle", () => {
  for (const visibility of ["private", "local-only"] as const) {
    assert.throws(() => makeTaskEvidenceSelection({ origin, target, destinationVisibility: "public", artifacts: [{ ...report, visibility }] }),
      /does not allow selected evidence/);
  }
  assert.throws(() => makeTaskEvidenceSelection({ origin, target, destinationVisibility: "private",
    artifacts: [{ ...report, path: "TASK-RECORD.JSON" }] }), /reserved/i);
  assert.throws(() => makeTaskEvidenceSelection({ origin, target, destinationVisibility: "private", artifacts: [report, { ...report, path: "REPORT.MD" }] }),
    /alias/i);
});
