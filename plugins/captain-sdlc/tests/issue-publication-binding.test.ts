import assert from "node:assert/strict";
import test from "node:test";
import { createIssuePublicationBindings, verifyLiveRepositoryNativePolicy } from "../src/issue-publication-binding.js";
import type { IssuePublicationHost } from "../src/issue-publication.js";
import type { LifecycleStore, Run } from "../src/lifecycle.js";
import type { AuthorizationReceipt } from "../src/user-authorization.js";

const repository = { id: 41001, fullName: "captain-fixture/native-tasks" };
const scope = { schemaVersion: 1 as const, repository, visibility: "private" as const, targetRef: "refs/heads/dev" };
const checkpoint = { head: "a".repeat(40), tree: "b".repeat(40), commandSha256: "c".repeat(64) };
const selection = { intentId: "intent-original", sessionId: "session-original", checkpoint,
  publicText: { title: "Synthetic repository task", body: "A short reviewed summary." } };

function fixture(enabled = true, existingIssue = false) {
  const receipts: Partial<AuthorizationReceipt>[] = [];
  const attempts: string[] = [];
  const run = { intentId: selection.intentId, sessionId: selection.sessionId, projectRoot: "synthetic", taskId: "CAP-fixture",
    policy: enabled ? { repositoryNative: scope } : {} } as Run;
  const store = { draftPublicationRun: async () => run, userAuthorizations: async () => ({ receipts }),
    intentRecord: async () => existingIssue ? { externalTaskReference: { provider: "github", key: `${repository.fullName}#12` } } : undefined,
  } as unknown as LifecycleStore;
  const forbidden = async () => { throw new Error("unexpected GitHub request"); };
  const host: IssuePublicationHost = {
    async readContext() { attempts.push("context"); return { repository, visibility: "private", actorId: 17 }; },
    readIssue: existingIssue ? async (selected, number) => {
      assert.deepEqual(selected, repository);
      assert.equal(number, 12);
      attempts.push("issue");
      return { repository, visibility: "private", actorId: 42, number, nodeId: "I_fixture_12", state: "closed",
        title: "Human title", body: "Human description" };
    } : forbidden,
    listIssues: forbidden, createIssue: forbidden,
  };
  const bindings = createIssuePublicationBindings("unused-fixture-authority", store, {
    host, verifySource: async () => "f".repeat(40), verifyPolicy: async () => true,
  });
  return { bindings, receipts, attempts };
}

test("issue previews preserve default local-only behavior with no GitHub read or grant", async () => {
  const { bindings, attempts } = fixture(false);
  assert.deepEqual(await bindings.preview(selection), { state: "local-only" });
  assert.deepEqual(await bindings.publish({ ...selection, actorId: 17 }), { state: "local-only" });
  assert.deepEqual(attempts, []);
});

test("a task with a signed existing issue resolves it without asking to create a second issue", async () => {
  const { bindings, attempts } = fixture(true, true);
  const issue = { state: "existing-issue", issue: { repository, number: 12, nodeId: "I_fixture_12", issueState: "closed" } };
  assert.deepEqual(await bindings.preview(selection), issue);
  assert.deepEqual(await bindings.publish({ ...selection, actorId: 17 }), issue);
  assert.deepEqual(attempts, ["issue", "issue"]);
});

test("issue publication requires its own authenticated approval, before any provider write", async () => {
  const { bindings, receipts, attempts } = fixture();
  const preview = await bindings.preview(selection);
  assert.ok("approval_digest" in preview);
  assert.equal(preview.actor_id, 17);
  assert.match(preview.authorization_instruction, /^Approve issue publication [a-f0-9]{64}$/);
  receipts.push({ operation: "publish-draft", decision: "approve", source: "UserPromptSubmit",
    draftPublicationDigest: preview.approval_digest },
  { operation: "publish-task-issue", decision: "approve", source: "client-adapter", issuePublicationDigest: preview.approval_digest });

  const result = await bindings.publish({ ...selection, actorId: 17 });
  assert.equal(result.state, "denied");
  assert.deepEqual(attempts, ["context"]);
});

test("hosted target policy must still be the captured regular blob at a stable target and visibility", async () => {
  const blob = "f".repeat(40);
  const transport = {
    async readBranchHead() { return checkpoint.head; },
    async readPolicyBlob(input: typeof repository, head: string) {
      assert.deepEqual(input, repository);
      assert.equal(head, checkpoint.head);
      return { repository, visibility: "private" as const, blob };
    },
  };
  assert.equal(await verifyLiveRepositoryNativePolicy(scope, blob, transport), true);
  assert.equal(await verifyLiveRepositoryNativePolicy(scope, "d".repeat(40), transport), false);
  let reads = 0;
  assert.equal(await verifyLiveRepositoryNativePolicy(scope, blob, { ...transport,
    async readBranchHead() { return ++reads === 1 ? checkpoint.head : "e".repeat(40); },
  }), false);
  assert.equal(await verifyLiveRepositoryNativePolicy(scope, blob, { ...transport,
    async readPolicyBlob() { return { repository, visibility: "public" as const, blob }; },
  }), false);
});
