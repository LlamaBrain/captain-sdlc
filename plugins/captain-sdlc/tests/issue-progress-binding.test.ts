import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createIssueProgressBindings, reconcileTaskIssueProgress } from "../src/issue-progress-binding.js";
import type { IssueProgressComment, IssueProgressHost } from "../src/issue-progress.js";
import type { LifecycleStore, Run } from "../src/lifecycle.js";
import { recordUserAuthorizations, userAuthorizationStatus } from "../src/user-authorization.js";
import { git } from "../src/workspace.js";

const repository = { id: 712, fullName: "Example/Fixture" };
const issue = { number: 42, nodeId: "I_fixture", repositoryId: repository.id };
const selection = { intentId: "intent-fixture", sessionId: "session-fixture", publicBody: "Device QA remains open." };

async function fixture(t: Parameters<Parameters<typeof test>[1]>[0], nativeAuthority = false) {
  const root = await mkdtemp(path.join(os.tmpdir(), "captain-issue-progress-binding-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  if (nativeAuthority) await git(["init", "--initial-branch=dev"], root);
  let enabled = true, issueState: "open" | "closed" = "open", rev = 4, loseReply = false, visibleFrom = 1;
  let receipts: Array<Record<string, unknown>> = [];
  const currentRun = () => ({
    runId: "run-fixture", revision: rev, intentId: selection.intentId, taskId: "stable-task",
    projectRoot: root, sessionId: selection.sessionId, phase: "implement", status: "paused", evidence: [],
    policy: { ...(enabled ? { repositoryNative: { repository, visibility: "private", targetRef: "refs/heads/dev" } } : {}) },
  } as unknown as Run);
  const store = {
    async draftPublicationRun() { return currentRun(); },
    async userAuthorizations(query: Parameters<typeof userAuthorizationStatus>[1]) {
      return nativeAuthority ? userAuthorizationStatus(root, query) : { receipts };
    },
  } as unknown as LifecycleStore;
  const posted: IssueProgressComment[] = [];
  const host: IssueProgressHost = {
    async readContext() { return { repository, visibility: "private", actorId: 7 }; },
    async readIssue() { return { repository, visibility: "private", state: issueState, locked: false, ...issue }; },
    async listComments() { return { complete: true, comments: posted.filter(comment => comment.id >= visibleFrom) }; },
    async readComment(_scope, id) { return posted.find(comment => comment.id === id)!; },
    async appendComment(input) {
      posted.push({ id: posted.length + 1, body: input.body, actorId: input.actorId, repository, issue });
      if (loseReply) throw new Error("host accepted before transport failed");
    },
  };
  const bindings = createIssueProgressBindings(root, store, {
    host,
    async resolveIssue() { return issue; },
    async readPolicyBlob() { return "c".repeat(40); },
    async verifyPolicy() { return true; },
  });
  return { bindings, root, host, posted, currentRun,
    disable() { enabled = false; }, close() { issueState = "closed"; },
    hideEarlierComments(firstVisible: number) { visibleFrom = firstVisible; },
    advance() { rev += 1; }, loseReply() { loseReply = true; },
    approve(digest: string) {
      receipts = [{ id: "a".repeat(64), intentId: selection.intentId, operation: "publish-issue-progress",
        source: "UserPromptSubmit", decision: "approve", repositoryNativeActionDigest: digest }];
    },
  };
}

test("the exact paused lifecycle event recovers an accepted comment after resume", async t => {
  const f = await fixture(t);
  const preview = await f.bindings.preview(selection);
  assert.equal(preview.state, "preview");
  if (preview.state !== "preview") assert.fail("missing exact preview");
  assert.equal(preview.event.revision, 4);
  assert.match(preview.public_body, /paused/i);
  assert.match(preview.public_body, /Device QA remains open/);
  f.approve(preview.approval_digest);
  f.loseReply();
  assert.equal((await f.bindings.publish({ ...selection, actorId: 7 })).state, "pending");
  f.advance();
  f.close();
  const recovered = await reconcileTaskIssueProgress(f.root, f.currentRun(), issue, f.host);
  assert.deepEqual(recovered?.map(value => [value.state, value.commentId]), [["posted", 1]]);
  assert.equal(await reconcileTaskIssueProgress(f.root, f.currentRun(), issue, f.host), undefined);
  assert.equal(f.posted.length, 1);
});

test("bounded resume checks a later accepted comment even when older attempts remain pending", async t => {
  const f = await fixture(t, true);
  f.loseReply();
  for (let index = 0; index < 5; index += 1) {
    const preview = await f.bindings.preview(selection);
    if (preview.state !== "preview") assert.fail("missing exact preview");
    await recordUserAuthorizations(f.root, { projectRoot: f.root, sessionId: selection.sessionId, turnId: `attempt-${index}`,
      intentId: selection.intentId, source: "UserPromptSubmit", prompt: preview.authorization_instruction });
    assert.equal((await f.bindings.publish({ ...selection, actorId: 7 })).state, "pending");
    f.advance();
  }
  f.hideEarlierComments(5);
  const first = await reconcileTaskIssueProgress(f.root, f.currentRun(), issue, f.host);
  assert.deepEqual(first?.map(result => result.state), Array(4).fill("pending"));
  const later = await reconcileTaskIssueProgress(f.root, f.currentRun(), issue, f.host);
  assert.ok(later?.some(result => result.state === "posted" && result.commentId === 5));
  assert.equal(f.posted.length, 5);
});

test("the ordinary prompt receipt still grants exact progress after an owner pauses", async t => {
  const f = await fixture(t, true);
  const preview = await f.bindings.preview(selection);
  if (preview.state !== "preview") assert.fail("missing exact preview");
  const base = { projectRoot: f.root, prompt: preview.authorization_instruction, source: "UserPromptSubmit" as const };
  await recordUserAuthorizations(f.root, { ...base, sessionId: "different-owner", turnId: "other" });
  assert.equal((await f.bindings.publish({ ...selection, actorId: 7 })).state, "denied");
  const [receipt] = await recordUserAuthorizations(f.root, { ...base, sessionId: selection.sessionId, turnId: "after-pause" });
  assert.equal(receipt.intentId, undefined);
  assert.equal((await f.bindings.publish({ ...selection, actorId: 7 })).state, "posted");
  assert.equal(f.posted.length, 1);
});

test("older revoked approvals cannot hide an accepted comment with a lost response", async t => {
  const f = await fixture(t, true);
  for (let index = 0; index < 4; index += 1) {
    const preview = await f.bindings.preview(selection);
    if (preview.state !== "preview") assert.fail("missing exact preview");
    await recordUserAuthorizations(f.root, { projectRoot: f.root, sessionId: selection.sessionId, turnId: `revoked-${index}`,
      intentId: selection.intentId, source: "UserPromptSubmit",
      prompt: `${preview.authorization_instruction}\nRevoke issue progress ${preview.approval_digest}` });
    assert.notEqual((await f.bindings.publish({ ...selection, actorId: 7 })).state, "posted");
    f.advance();
  }
  const preview = await f.bindings.preview(selection);
  if (preview.state !== "preview") assert.fail("missing exact preview");
  await recordUserAuthorizations(f.root, { projectRoot: f.root, sessionId: selection.sessionId, turnId: "valid",
    intentId: selection.intentId, source: "UserPromptSubmit", prompt: preview.authorization_instruction });
  f.loseReply();
  assert.equal((await f.bindings.publish({ ...selection, actorId: 7 })).state, "pending");
  f.advance();
  assert.deepEqual((await reconcileTaskIssueProgress(f.root, f.currentRun(), issue, f.host))?.map(result => result.state),
    ["posted"]);
  assert.equal(f.posted.length, 1);
});

test("changing the event makes the earlier approval inapplicable and local-only stays local", async t => {
  const f = await fixture(t);
  const preview = await f.bindings.preview(selection);
  if (preview.state !== "preview") assert.fail("missing exact preview");
  f.approve(preview.approval_digest);
  f.advance();
  assert.equal((await f.bindings.publish({ ...selection, actorId: 7 })).state, "denied");
  f.disable();
  assert.equal((await f.bindings.preview(selection)).state, "local-only");
  assert.equal(f.posted.length, 0);
});
