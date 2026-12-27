import assert from "node:assert/strict";
import test from "node:test";
import type { Run } from "../src/lifecycle.js";
import { projectCaptainEvidenceAttempt } from "../src/captain-evidence-projection.js";

const repository = { id: 41001, fullName: "captain-fixture/native-tasks" };
const tested = "a".repeat(40), testedTree = "b".repeat(40), base = "c".repeat(40);
const run = {
  intentId: "intent-fixture", runId: "run-fixture", taskId: "CAP-fixture", revision: 8,
  branch: "captain/synthetic", projectRoot: "C:/Private/original", worktreePath: "C:/Private/temporary-checkout",
  objective: "Private user wording", baseHead: base,
  policy: { repositoryNative: { repository, targetRef: "refs/heads/dev", visibility: "private" },
    hitlChecks: [{ id: "QA-device" }], profiles: ["feature"], profile: "feature", commands: {}, visualRequired: false },
  evidence: [
    { scope: "ticket", exitCode: 0, commandSha256: "d".repeat(64) },
    { scope: "ticket", exitCode: 1, commandSha256: "d".repeat(64), recordedAt: "2026-12-24T00:00:00.000Z",
      head: tested, tree: testedTree, stdout: "private source log" },
    { kind: "checkpoint_verification", scope: "affected-regression", exitCode: 0, commandSha256: "e".repeat(64),
      recordedAt: "2026-12-24T01:00:00.000Z", head: tested, tree: testedTree, ticketFilter: "Windows private path" },
  ],
} as unknown as Run;

test("portable Captain projection preserves exact tested object and unresolved QA while excluding private raw material", () => {
  const failed = projectCaptainEvidenceAttempt(run, 1, "0.20.0");
  const passed = projectCaptainEvidenceAttempt(run, 2, "0.20.0");
  assert.equal(failed.verification.outcome, "failed");
  assert.equal(passed.verification.outcome, "passed");
  assert.notEqual(failed.binding.attemptId, passed.binding.attemptId);
  assert.deepEqual(failed.revisions, { tested, testedTree, base });
  assert.equal(failed.targetRef, "refs/heads/dev");
  assert.deepEqual(failed.qa.unreviewedCheckIds, ["QA-device"]);
  assert.match(failed.origin.receiptSha256, /^[0-9a-f]{64}$/);
  assert.equal(failed.origin.receiptIndex, 1);
  assert.doesNotMatch(JSON.stringify(failed) + JSON.stringify(passed), /C:\/Private|Private user|private source log|private path/);
  assert.equal(projectCaptainEvidenceAttempt({ ...run, revision: 12 }, 1, "0.20.0").binding.attemptId, failed.binding.attemptId);
});

test("legacy unbound attempts and local-only source require independent provenance", () => {
  assert.throws(() => projectCaptainEvidenceAttempt(run, 0, "0.20.0"), /exact tested revision/);
  assert.throws(() => projectCaptainEvidenceAttempt({ ...run, policy: { ...run.policy, repositoryNative: undefined } }, 1, "0.20.0"),
    /recognized repository-native task/);
});
