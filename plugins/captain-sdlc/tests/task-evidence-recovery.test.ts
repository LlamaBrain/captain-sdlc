import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import path from "node:path";
import test from "node:test";
import { projectCaptainEvidenceAttempt } from "../src/captain-evidence-projection.js";
import type { Run } from "../src/lifecycle.js";
import { projectTaskEvidenceContext } from "../src/task-evidence-context.js";
import { gitEvidenceManifestBytes, gitEvidenceManifestPath } from "../src/task-evidence-git-publication.js";
import { recoverTaskEvidence } from "../src/task-evidence-recovery.js";
import { makeTaskEvidenceSelection, taskEvidenceRecordPath } from "../src/task-evidence-selection.js";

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

function recoverRecord(payload: Uint8Array) {
  const manifestBytes = gitEvidenceManifestBytes({ schemaVersion: 1, artifacts: [
    { path: taskEvidenceRecordPath, bytes: payload.byteLength, sha256: hash(payload) },
  ] });
  const selected = { ...reference, sha256: hash(manifestBytes), byteLength: manifestBytes.byteLength };
  return recoverTaskEvidence({ ...input, reference: selected, maxBytes: 8192 }, {
    async getRepository() { return { repository, visibility: "private" }; },
    async readRef() { return commit; },
    async readArtifact(request) {
      return { ...request, bytes: request.path === gitEvidenceManifestPath ? manifestBytes : payload };
    },
  });
}

test("fresh checkout-free recovery preserves identities, refs, and scenario emitted by the native evidence stage", async t => {
  const head = "a".repeat(40), targetHead = "e".repeat(40);
  const projectRoot = path.resolve("synthetic-evidence-root");
  const recordedAt = "2026-12-24T22:00:00.000Z";
  for (const boundary of ["task", "QA check", "issue node", "adopted source ref", "target ref", "scenario"]) {
    await t.test(boundary, async () => {
      const taskId = boundary === "task" ? "T".repeat(256) : "CAP-fixture";
      const checkId = boundary === "QA check" ? "Q".repeat(256) : "QA-device";
      const nodeId = boundary === "issue node" ? "I_" + "A".repeat(254) : "I_fixture";
      const branch = boundary === "adopted source ref" ? "captain/" + "s".repeat(151) : "captain/fixture";
      const sourceRef = `refs/heads/${branch}`;
      const targetRef = boundary === "target ref" ? "refs/heads/" + Array(10).fill("t".repeat(100)).join("/") : "refs/heads/dev";
      const run: Run = {
        schemaVersion: 1, revision: 1, runId: "run-fixture", intentId: "intent-fixture",
        sessionId: "session-fixture", turnId: "turn-fixture", taskId, objective: "Verify synthetic work",
        projectRoot, commonGitDir: path.join(projectRoot, ".git"), worktreePath: path.join(projectRoot, "worktree"),
        branch, baseHead: "d".repeat(40), profile: "feature", visualRequired: false,
        startedAt: recordedAt, phase: "implement", status: "running",
        policy: {
          profile: "feature", visualRequired: false, commands: {},
          repositoryNative: { schemaVersion: 1, repository, targetRef, visibility: "private" },
          hitlChecks: [{ id: checkId, criterionId: "device", setup: "Open", action: "Run", expected: "Pass", evidence: "Report" }],
        },
        evidence: [{ kind: "checkpoint_verification", head, tree: "b".repeat(40), scope: "ticket",
          commandSha256: "f".repeat(64), exitCode: 0, recordedAt }],
      };
      const origin = projectCaptainEvidenceAttempt(run, 0, "1");
      const context = projectTaskEvidenceContext({ run, sourceHead: head, targetHead,
        intent: { intentId: run.intentId, sessionId: run.sessionId, turnId: run.turnId, taskId, projectRoot, prompt: run.objective,
          ...(boundary === "adopted source ref" ? { targetBranch: branch } : {}) },
        draft: { schemaVersion: 1, revision: 0, previousDigest: null, state: "ready", pullNumber: 8,
          scope: { intentId: run.intentId, commonGitDir: run.commonGitDir, repository, sourceRef, targetRef },
          publishedHead: head, targetHead, authority: "synthetic", observedAt: recordedAt },
        issueAssociation: { scope: { repositoryId: repository.id, taskId, targetRef },
          issue: { repositoryId: repository.id, number: 8, nodeId } },
      });
      const selected = makeTaskEvidenceSelection({ origin, context, target: targetHead, destinationVisibility: "private", artifacts: [] });
      const recovered = await recoverRecord(selected.artifacts[0].bytes);
      assert.equal(recovered.state, "verified", "reason" in recovered ? recovered.reason : undefined);
      assert.ok("task" in recovered);
      assert.equal(recovered.task.binding.taskId, taskId);
      assert.deepEqual(recovered.task.qa.unreviewedCheckIds, [checkId]);
      assert.equal(recovered.task.context?.issue?.nodeId, nodeId);
      assert.equal(recovered.task.sourceRef, sourceRef);
      assert.equal(recovered.task.targetRef, targetRef);
      assert.equal(recovered.task.context?.pullRequest?.sourceRef, sourceRef);
      assert.equal(recovered.task.context?.pullRequest?.targetRef, targetRef);
      if (boundary === "adopted source ref") assert.equal(recovered.task.context?.requestTargetRef, sourceRef);
      if (boundary === "scenario") assert.deepEqual(recovered.task.verification, origin.verification);
    });
  }
});

test("checkout-free recovery rejects non-canonical branch refs", async () => {
  for (const invalidRef of ["refs/tags/fixture", "refs/heads/.fixture", "refs/heads/captain.lock/fixture", "refs/heads/captain./fixture"]) {
    const task = JSON.parse(record.toString("utf8"));
    task.sourceRef = invalidRef;
    assert.deepEqual(await recoverRecord(Buffer.from(JSON.stringify(task))), {
      state: "blocked", reason: "invalid_task_record", path: taskEvidenceRecordPath,
    });
  }
});

test("recovery rejects identities beyond the stage limit and invalid issue-node syntax", async () => {
  const oversizedTask = JSON.parse(record.toString("utf8"));
  oversizedTask.binding.taskId = "T".repeat(257);
  const blocked = { state: "blocked", reason: "invalid_task_record", path: taskEvidenceRecordPath };
  assert.deepEqual(await recoverRecord(Buffer.from(JSON.stringify(oversizedTask))), blocked);
  for (const nodeId of ["I_" + "A".repeat(255), "not an issue node"]) {
    const task = JSON.parse(record.toString("utf8"));
    task.context.issue = { selector: { provider: "github", key: `${repository.fullName}#8` }, repositoryId: repository.id, number: 8, nodeId };
    assert.deepEqual(await recoverRecord(Buffer.from(JSON.stringify(task))), blocked);
  }
});
