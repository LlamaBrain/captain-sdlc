import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import type { LifecycleStore, Run } from "../src/lifecycle.js";
import { createTaskEvidenceBindings } from "../src/task-evidence-binding.js";
import { createGitHubEvidencePublicationTransport } from "../src/task-evidence-github-transport.js";
import type { TaskEvidenceGitTransport } from "../src/task-evidence-git-publication.js";
import type { AuthorizationReceipt } from "../src/user-authorization.js";

test("offline staging creates a stable compact candidate and source-publication approval cannot upload it", async t => {
  const temporary = await realpath(tmpdir());
  const data = await mkdtemp(path.join(temporary, "captain-evidence-binding-"));
  t.after(async () => {
    assert.equal(path.dirname(await realpath(data)), temporary);
    assert.match(path.basename(data), /^captain-evidence-binding-[A-Za-z0-9]+$/);
    await rm(data, { recursive: true });
  });
  const head = "a".repeat(40), tree = "b".repeat(40);
  const repository = { id: 41001, fullName: "captain-fixture/native-tasks" };
  const selection = { intentId: "intent-fixture", sessionId: "session-owner", receiptIndex: 0, captures: [] };
  const run = {
    intentId: selection.intentId, runId: "run-fixture", sessionId: selection.sessionId, projectRoot: data, worktreePath: data,
    branch: "captain/fixture", taskId: "CAP-fixture", baseHead: head, profile: "feature", revision: 4, commonGitDir: path.join(data, ".git"),
    objective: "Verify exactly the file selected in the synthetic fixture",
    policy: { commands: {}, profile: "feature", visualRequired: false, repositoryNative: { schemaVersion: 1, repository, visibility: "private", targetRef: "refs/heads/dev",
      evidence: { sourceRoots: ["reports"], maxSelectedBytes: 10000, maxRetainedBytes: 20000 } } },
    evidence: [{ kind: "checkpoint_verification", scope: "ticket", exitCode: 1, head, tree, commandSha256: "c".repeat(64),
      recordedAt: "2026-12-24T21:00:00.000Z" }],
  } as unknown as Run;
  const receipts: Partial<AuthorizationReceipt>[] = [{ operation: "publish-draft", decision: "approve", source: "UserPromptSubmit" }];
  const store = {
    async draftPublicationRun() { return run; },
    async userAuthorizations() { return { receipts }; },
    async userRequests() { return { status: "missing", objectiveLines: [], receipts: [] }; },
    async intentRecord() { return { intentId: selection.intentId, taskId: run.taskId, projectRoot: data, prompt: run.objective }; },
  } as unknown as LifecycleStore;
  let contextCalls = 0;
  let currentTarget = head;
  let created = 0, holdReads = true;
  let retainedRemote: Awaited<ReturnType<TaskEvidenceGitTransport["inspectCandidate"]>> | undefined;
  const bind = () => createTaskEvidenceBindings(data, store, {
    async selectTarget() { return { target: currentTarget, policyBlob: "d".repeat(40) }; },
    async readContext() { contextCalls++; return { repository, visibility: "private", actorId: 7 }; },
    async verifyPolicy() { return true; },
    evidenceTransport(scope) {
      const candidate = createGitHubEvidencePublicationTransport(scope);
      return {
        inspectCandidate: candidate.inspectCandidate,
        async getRepository() { return { repository, visibility: "private" }; },
        async readRef() { return { repository, ref: scope.ref, head: retainedRemote?.commit ?? null }; },
        async readCommit() {
          if (holdReads || !retainedRemote) throw new Error("Synthetic independent reader unavailable");
          return { ...retainedRemote, repository };
        },
        async createRef() {
          created++;
          retainedRemote = structuredClone(await candidate.inspectCandidate(scope.commit, scope.maxBytes));
          throw new Error("Synthetic response lost after acceptance");
        },
      };
    },
  });
  const bindings = bind();
  const first = await bindings.stage(selection);
  currentTarget = "1".repeat(40);
  const repeat = await bindings.stage(selection);
  assert.equal(first.state, "staged");
  assert.deepEqual(repeat, first);
  assert.ok("stage_id" in first);
  assert.deepEqual(await bindings.publish({ intentId: selection.intentId, sessionId: selection.sessionId, stageId: first.stage_id, actorId: 7 }),
    { state: "denied", reason: "missing_evidence_publication_authority" });
  assert.equal(contextCalls, 0);
  const preview = await bindings.preview({ intentId: selection.intentId, sessionId: selection.sessionId, stageId: first.stage_id });
  assert.equal(preview.state, "preview");
  assert.ok("approval_digest" in preview);
  assert.equal(contextCalls, 1);
  receipts.push({ operation: "publish-task-evidence", source: "UserPromptSubmit", decision: "approve",
    intentId: selection.intentId, id: "f".repeat(64), repositoryNativeActionDigest: preview.approval_digest });
  const approved = { intentId: selection.intentId, sessionId: selection.sessionId, stageId: first.stage_id, actorId: 7 };
  const uncertain = await bindings.publish(approved);
  assert.equal(uncertain.state, "pending");
  assert.equal(created, 1);
  holdReads = false;
  const recovered = await bind().resume(run);
  assert.ok(recovered);
  assert.deepEqual(recovered.operations.map(item => [item.stage_id, item.state]), [[first.stage_id, "verified"]]);
  assert.equal(created, 1);
  holdReads = true;
  const deniedRead = await bind().publish(approved);
  assert.equal(deniedRead.state, "blocked");
  assert.ok("retainOriginal" in deniedRead && deniedRead.retainOriginal);
  assert.equal(created, 1);
});
