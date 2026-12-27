import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { putAuthorizedOnceExact, readAuthorizedReadOnly } from "../src/authority.js";
import { IssueProgressService, issueProgressAttemptBucket, issueProgressGrantBucket, issueProgressReceiptBucket,
  type IssueProgressComment, type IssueProgressGrant, type IssueProgressHost, type IssueProgressRequest } from "../src/issue-progress.js";

const repository = { id: 395, fullName: "Fixture/Captain" };
const issue = { repositoryId: repository.id, number: 18, nodeId: "I_fixture_18" };
const scope = { repository, visibility: "private", taskId: "fixture-task-18", targetRef: "refs/heads/dev", issue } as const;
const event = { runId: "fixture-run-18", revision: 4, sha256: "a".repeat(64) };
const actorId = 717;
const publicBody = "The verified checkpoint is ready for review. Product QA remains open.";
const bodySha256 = createHash("sha256").update(publicBody).digest("hex");
const request: IssueProgressRequest = { mode: "repository-native", scope, event, publicBody, grantId: "approved-progress-4" };

async function fixture(t: TestContext) {
  const dataRoot = await mkdtemp(path.join(tmpdir(), "captain-progress-"));
  t.after(() => rm(dataRoot, { recursive: true, force: true }));
  const calls: string[] = [];
  const humanComment: IssueProgressComment = { id: 35, actorId: 833, repository, issue, body: "Human discussion" };
  const comments = [humanComment];
  const subject = { repository, visibility: scope.visibility as "public" | "private", number: issue.number, nodeId: issue.nodeId,
    state: "open" as "open" | "closed", locked: false, title: "Human title", body: "Human issue body", actorId: 833 };
  const control = { verified: true, actorId, visibility: scope.visibility as "public" | "private", complete: true, listStatus: 0,
    lostReply: false, accept: true, beforeList: () => {}, beforeAppend: async () => {} };

  const host: IssueProgressHost = {
    async readContext() {
      calls.push("context");
      return { repository, actorId: control.actorId, visibility: control.visibility };
    },
    async readIssue(_, number) {
      calls.push("issue");
      assert.equal(number, issue.number);
      return subject;
    },
    async listComments(observedScope, correlation) {
      calls.push("list");
      assert.deepEqual(observedScope, scope);
      control.beforeList();
      if (control.listStatus) throw Object.assign(new Error("Private fixture response"), { status: control.listStatus });
      return { complete: control.complete, comments: comments.filter(comment => comment.body.includes(correlation)) };
    },
    async readComment(observedScope, id) {
      calls.push("read");
      assert.deepEqual(observedScope, scope);
      const match = comments.find(comment => comment.id === id);
      if (!match) throw Object.assign(new Error("Fixture comment missing"), { status: 404 });
      return match;
    },
    async appendComment(input) {
      calls.push("append");
      assert.deepEqual(input.scope, scope);
      assert.equal(input.actorId, actorId);
      assert.match(input.correlation, /^[a-f0-9]{64}$/);
      assert.equal(input.body, `${publicBody}\n\n<!-- captain-issue-progress:${input.correlation} -->`);
      await control.beforeAppend();
      if (control.accept) comments.push({ id: comments.length + 35, repository, issue, actorId, body: input.body });
      if (control.lostReply) throw new Error("Comment response lost");
    },
  };
  const service = () => new IssueProgressService(dataRoot, { host,
    async verifyEvent() { calls.push("verify"); return control.verified; } });
  const grant = (overrides: Partial<IssueProgressGrant> = {}, grantId = request.grantId) =>
    putAuthorizedOnceExact<IssueProgressGrant>(dataRoot, issueProgressGrantBucket, grantId,
      { schemaVersion: 1, scope, event, actorId, bodySha256, ...overrides });
  return { dataRoot, calls, comments, subject, control, service, grant };
}

test("issue progress defaults to local-only without consulting authority, verification or the provider", async t => {
  const { dataRoot } = await fixture(t);
  const service = new IssueProgressService(dataRoot, { get host(): never { throw new Error("host accessed"); },
    get verifyEvent(): never { throw new Error("verification accessed"); } });

  for (const mode of [undefined, "local-only"] as const) {
    assert.deepEqual(await service.publish({ ...request, mode }), { state: "local-only" });
  }
  assert.deepEqual(await readdir(dataRoot), []);
});

test("a separate signed grant is required, and exact event verification precedes host reads", async t => {
  const subject = await fixture(t);
  assert.equal((await subject.service().publish(request)).state, "denied");
  await subject.grant({ bodySha256: "b".repeat(64) }, "different-text");
  assert.equal((await subject.service().publish({ ...request, grantId: "different-text" })).reason, "authorization_mismatch");
  assert.deepEqual(subject.calls, []);

  await subject.grant();
  subject.control.verified = false;
  const unverified = await subject.service().publish(request);
  assert.equal(unverified.state, "blocked");
  assert.equal(unverified.reason, "event_unverified");
  assert.deepEqual(subject.calls, ["verify"]);
});

test("a malformed Unicode summary cannot borrow the approved hash of replacement text", async t => {
  const subject = await fixture(t);
  const malformed = "Summary with \uD800";
  const replacement = "Summary with \uFFFD";
  assert.equal(Buffer.from(malformed).toString("utf8"), replacement);
  await subject.grant({ bodySha256: createHash("sha256").update(replacement).digest("hex") });

  const result = await subject.service().publish({ ...request, publicBody: malformed });

  assert.equal(result.state, "blocked");
  assert.equal(result.reason, "invalid_public_body");
  assert.deepEqual(subject.calls, []);
});

test("fresh publication blocks a changed issue node, visibility or acting account", async t => {
  const subject = await fixture(t);
  await subject.grant();
  subject.subject.nodeId = "I_replacement";
  assert.equal((await subject.service().publish(request)).reason, "issue_mismatch");
  subject.subject.nodeId = issue.nodeId;
  subject.subject.visibility = "public";
  assert.equal((await subject.service().publish(request)).reason, "visibility_drift");
  subject.subject.visibility = "private";
  subject.control.actorId += 1;
  assert.equal((await subject.service().publish(request)).reason, "actor_mismatch");
  assert.ok(!subject.calls.includes("append"));
});

test("deliberately closed or locked issues receive no progress comment, even when they close during preflight", async t => {
  const subject = await fixture(t);
  await subject.grant();
  subject.subject.state = "closed";
  assert.equal((await subject.service().publish(request)).state, "closed");
  subject.subject.state = "open";
  subject.subject.locked = true;
  assert.equal((await subject.service().publish(request)).reason, "issue_locked");
  subject.subject.locked = false;
  subject.control.beforeList = () => { subject.subject.state = "closed"; };

  assert.equal((await subject.service().publish(request)).state, "closed");
  assert.ok(!subject.calls.includes("append"));
  assert.equal(subject.comments.length, 1);
});

test("partial preflight or an event that changes during the preflight cannot create a claim", async t => {
  const subject = await fixture(t);
  await subject.grant();
  subject.control.complete = false;
  assert.equal((await subject.service().publish(request)).reason, "partial_listing");
  subject.control.complete = true;
  subject.control.beforeList = () => { subject.control.verified = false; };

  assert.equal((await subject.service().publish(request)).reason, "event_unverified");
  await assert.rejects(readdir(path.join(subject.dataRoot, issueProgressAttemptBucket)), { code: "ENOENT" });
  assert.ok(!subject.calls.includes("append"));
});

test("concurrent clients first sign one attempt and append one comment without altering human fields", async t => {
  const subject = await fixture(t);
  await subject.grant();
  subject.control.beforeAppend = async () => {
    const bucket = path.join(subject.dataRoot, issueProgressAttemptBucket);
    const records = (await readdir(bucket)).filter(name => /^[a-f0-9]{64}\.json$/.test(name));
    assert.equal(records.length, 1);
    const attempt = await readAuthorizedReadOnly<{ scope: typeof scope; event: typeof event; grantId: string; bodySha256: string }>(
      subject.dataRoot, issueProgressAttemptBucket, path.parse(records[0]).name);
    assert.deepEqual(attempt.scope, scope);
    assert.deepEqual(attempt.event, event);
    assert.equal(attempt.grantId, request.grantId);
    assert.equal(attempt.bodySha256, bodySha256);
  };
  const [first, second] = await Promise.all([subject.service().publish(request), subject.service().publish(request)]);
  assert.equal(first.operationId, second.operationId);
  assert.ok([first, second].every(result => result.state === "posted" || result.state === "pending"));
  const readback = await subject.service().reconcileScope(scope, event);

  assert.equal(readback.state, "posted");
  assert.equal(readback.commentId, 36);
  assert.equal(subject.calls.filter(call => call === "append").length, 1);
  assert.equal((await readdir(path.join(subject.dataRoot, issueProgressReceiptBucket))).length, 1);
  assert.equal(subject.subject.title, "Human title");
  assert.equal(subject.subject.body, "Human issue body");
  assert.equal(subject.comments[0].body, "Human discussion");
});

test("a fresh session confirms a lost response after the issue closes without revalidating or retransmitting", async t => {
  const subject = await fixture(t);
  await subject.grant();
  subject.control.lostReply = true;
  const pending = await subject.service().publish(request);
  assert.equal(pending.state, "pending");
  const priorVerifications = subject.calls.filter(call => call === "verify").length;
  subject.subject.state = "closed";
  subject.control.verified = false;

  const recovered = await subject.service().reconcileScope(scope, event);

  assert.equal(recovered.state, "posted");
  assert.equal(recovered.commentId, 36);
  assert.equal(recovered.operationId, pending.operationId);
  assert.equal(subject.calls.filter(call => call === "verify").length, priorVerifications);
  assert.equal(subject.calls.filter(call => call === "append").length, 1);
});

test("an incomplete, denied or empty complete listing after a lost response never repeats POST", async t => {
  const subject = await fixture(t);
  await subject.grant();
  subject.control.accept = false;
  subject.control.lostReply = true;
  assert.equal((await subject.service().publish(request)).state, "pending");
  subject.control.complete = false;
  assert.equal((await subject.service().reconcileScope(scope, event)).reason, "partial_listing");
  subject.control.listStatus = 403;
  assert.equal((await subject.service().reconcileScope(scope, event)).state, "denied");
  subject.control.complete = true;
  subject.control.listStatus = 0;

  assert.equal((await subject.service().reconcileScope(scope, event)).reason, "uncertain_append");
  assert.equal(subject.calls.filter(call => call === "append").length, 1);
});

test("a correlation copied into another comment cannot create a signed receipt", async t => {
  const subject = await fixture(t);
  await subject.grant();
  subject.control.lostReply = true;
  assert.equal((await subject.service().publish(request)).state, "pending");
  const own = subject.comments[1];
  subject.comments.push({ ...own, id: 90, actorId: 833 });
  assert.equal((await subject.service().reconcileScope(scope, event)).reason, "ambiguous_correlation");
  subject.comments.splice(1, 1);

  assert.equal((await subject.service().reconcileScope(scope, event)).reason, "actor_mismatch");
  await assert.rejects(readdir(path.join(subject.dataRoot, issueProgressReceiptBucket)), { code: "ENOENT" });
  assert.equal(subject.calls.filter(call => call === "append").length, 1);
});

test("human edits to a previously receipted comment are visible and preserved without relisting or editing", async t => {
  const subject = await fixture(t);
  await subject.grant();
  assert.equal((await subject.service().publish(request)).state, "posted");
  subject.comments[1].body = "Operator edited the historical comment";
  subject.control.complete = false;
  const before = subject.calls.filter(call => call === "list").length;

  const result = await subject.service().reconcileScope(scope, event);

  assert.equal(result.state, "posted");
  assert.equal(result.reason, "human_edit");
  assert.equal(result.commentId, 36);
  assert.equal(subject.comments[1].body, "Operator edited the historical comment");
  assert.equal(subject.calls.filter(call => call === "list").length, before);
  assert.equal(subject.calls.filter(call => call === "append").length, 1);
});

test("the same signed lifecycle revision cannot be rebound to a new event digest or grant", async t => {
  const subject = await fixture(t);
  await subject.grant();
  const prior = await subject.service().publish(request);
  const eventChanged = { ...event, sha256: "e".repeat(64) };
  await subject.grant({ event: eventChanged }, "replacement-progress-grant");

  const rebound = await subject.service().publish({ ...request, event: eventChanged, grantId: "replacement-progress-grant" });

  assert.equal(rebound.state, "blocked");
  assert.equal(rebound.reason, "binding_drift");
  assert.equal(rebound.operationId, prior.operationId);
  assert.equal(subject.calls.filter(call => call === "append").length, 1);
});

test("a new signed lifecycle revision can append once without replacing the prior event's receipt", async t => {
  const subject = await fixture(t);
  await subject.grant();
  const earlier = await subject.service().publish(request);
  const laterEvent = { ...event, revision: event.revision + 1, sha256: "c".repeat(64) };
  await subject.grant({ event: laterEvent }, "approved-next-progress");

  const later = await subject.service().publish({ ...request, event: laterEvent, grantId: "approved-next-progress" });

  assert.equal(later.state, "posted");
  assert.notEqual(later.operationId, earlier.operationId);
  assert.notEqual(later.commentId, earlier.commentId);
  assert.deepEqual(await subject.service().reconcileScope(scope, event), earlier);
  assert.equal(subject.calls.filter(call => call === "append").length, 2);
});

test("a scope and event with no attempt has no provider reads during discovery", async t => {
  const subject = await fixture(t);
  assert.deepEqual(await subject.service().reconcileScope(scope, event), { state: "unassociated" });
  assert.deepEqual(subject.calls, []);
  assert.deepEqual(await readdir(subject.dataRoot), []);
});
