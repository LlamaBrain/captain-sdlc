import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, rm, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { putAuthorizedOnceExact, readAuthorizedReadOnly, writeAuthorized } from "../src/authority.js";
import * as issuePublication from "../src/issue-publication.js";
import {
  IssuePublicationService, issuePublicationAttemptBucket, issuePublicationGrantBucket, issuePublicationReceiptBucket,
  type IssuePublicationGrant, type IssuePublicationHost, type IssuePublicationRequest, type PublishedIssue,
} from "../src/issue-publication.js";

const repository = { id: 101, fullName: "Fixture/Captain" };
const scope = { repository, visibility: "private", taskId: "issue-intake-01", targetRef: "refs/heads/dev" } as const;
const checkpoint = { head: "a".repeat(40), tree: "b".repeat(40), commandSha256: "c".repeat(64) };
const publicText = { title: "Track fixture verification", body: "Approved description.\n\nReview may remain open after integration." };
const request: IssuePublicationRequest = { mode: "repository-native", scope, checkpoint, publicText, grantId: "approved-issue-1" };
const actorId = 212;
const textSha256 = createHash("sha256").update(JSON.stringify(publicText)).digest("hex");
const recordSha256 = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const lookupScope = { repository, visibility: scope.visibility, targetRef: scope.targetRef, number: 17 };
const indexBucket = "issue-publication-index";
const indexId = recordSha256(["captain-issue-index-v1", repository.id, lookupScope.number]);
const indexedTask = { taskId: scope.taskId, nodeId: "I_fixture_created" };

test("an offline scope read projects only its already verified issue", async t => {
  const subject = await fixture(t);
  await subject.grant();
  assert.equal(await issuePublication.readPublishedTaskIssue(subject.dataRoot, scope), undefined);
  assert.equal((await subject.service().publish(request)).state, "open");
  const before = subject.calls.length;
  assert.deepEqual(await issuePublication.readPublishedTaskIssue(subject.dataRoot, scope), {
    repositoryId: scope.repository.id, number: 17, nodeId: "I_fixture_created",
  });
  await assert.rejects(() => issuePublication.readPublishedTaskIssue(subject.dataRoot, { ...scope, visibility: "public" }), /issue_scope_conflict/);
  assert.equal(subject.calls.length, before);
});

function lookup() {
  assert.equal(typeof issuePublication.lookupPublishedIssueTask, "function", "CAP-003 must expose signed issue lookup");
  return issuePublication.lookupPublishedIssueTask;
}

async function fixture(t: TestContext) {
  const dataRoot = await mkdtemp(path.join(tmpdir(), "captain-issue-publication-"));
  t.after(() => rm(dataRoot, { recursive: true, force: true }));
  const calls: string[] = [];
  const issues: PublishedIssue[] = [];
  const control = {
    verified: true, complete: true, lostResponse: false, accept: true, actorId,
    visibility: scope.visibility as "private" | "public", listStatus: 0, contextStatus: 0, issueAuthor: actorId, closeOnCreate: false,
    beforeList: () => {}, beforeCreate: async () => {},
  };
  const host: IssuePublicationHost = {
    async readContext() {
      calls.push("context");
      if (control.contextStatus) throw Object.assign(new Error("fixture context error"), { status: control.contextStatus });
      return { repository, visibility: control.visibility, actorId: control.actorId };
    },
    async listIssues(_, correlation) {
      calls.push("list");
      control.beforeList();
      if (control.listStatus) throw Object.assign(new Error("fixture list error"), { status: control.listStatus });
      return { complete: control.complete, issues: issues.filter(issue => issue.body.includes(correlation)) };
    },
    async readIssue(_, number) {
      calls.push("read");
      const issue = issues.find(entry => entry.number === number);
      if (!issue) throw Object.assign(new Error("fixture issue unavailable"), { status: 404 });
      return issue;
    },
    async createIssue(input) {
      calls.push("create");
      assert.deepEqual(input.repository, repository);
      assert.equal(input.visibility, scope.visibility);
      assert.equal(input.actorId, actorId);
      await control.beforeCreate();
      if (control.accept) issues.push({ repository, visibility: scope.visibility, actorId: control.issueAuthor,
        number: 17, nodeId: "I_fixture_created", state: control.closeOnCreate ? "closed" : "open",
        title: input.title, body: input.body });
      if (control.lostResponse) throw new Error("fixture response lost");
    },
  };
  const service = () => new IssuePublicationService(dataRoot, {
    host,
    async verifyCheckpoint(proposed) {
      calls.push("verify");
      assert.deepEqual(proposed.checkpoint, checkpoint);
      return control.verified;
    },
  });
  const grant = (overrides: Partial<IssuePublicationGrant> = {}, grantId = request.grantId) =>
    putAuthorizedOnceExact<IssuePublicationGrant>(dataRoot, issuePublicationGrantBucket, grantId, {
      schemaVersion: 1, scope, checkpoint, actorId, textSha256, ...overrides,
    });
  return { dataRoot, control, calls, issues, grant, service };
}

test("issue publication defaults to local-only before reading checkpoint authority or provider", async t => {
  const { dataRoot } = await fixture(t);
  const service = new IssuePublicationService(dataRoot, {
    get host(): never { throw new Error("host checked"); },
    get verifyCheckpoint(): never { throw new Error("checkpoint checked"); },
  });

  for (const mode of [undefined, "local-only"] as const) {
    assert.equal((await service.publish({ ...request, mode })).state, "local-only");
  }
  assert.deepEqual(await readdir(dataRoot), []);
});

test("missing or mismatched signed grant sends no provider reads or writes", async t => {
  const subject = await fixture(t);
  assert.equal((await subject.service().publish(request)).state, "denied");
  await subject.grant({ textSha256: "d".repeat(64) });
  const mismatch = await subject.service().publish(request);

  assert.equal(mismatch.state, "denied");
  assert.equal(mismatch.reason, "authorization_mismatch");
  assert.deepEqual(subject.calls, []);
});

test("the exact verified checkpoint gates any provider access for a new issue", async t => {
  const subject = await fixture(t);
  subject.control.verified = false;
  await subject.grant();

  const result = await subject.service().publish(request);

  assert.equal(result.state, "awaiting-verification");
  assert.deepEqual(subject.calls, ["verify"]);
});

test("a fresh lifecycle session reconciles a pending issue by task scope without the old checkpoint", async t => {
  const subject = await fixture(t);
  assert.deepEqual(await subject.service().reconcileScope(scope), { state: "unassociated" });
  assert.deepEqual(subject.calls, []);
  await subject.grant();
  subject.control.lostResponse = true;
  const lost = await subject.service().publish(request);
  assert.equal(lost.state, "pending");
  subject.control.verified = false;
  const observed = await subject.service().reconcileScope(scope);
  assert.equal(observed.state, "open");
  assert.equal(observed.issue?.nodeId, "I_fixture_created");
  assert.equal(observed.operationId, lost.operationId);
  assert.equal(subject.calls.filter(action => action === "create").length, 1);
  assert.equal(subject.calls.filter(action => action === "verify").length, 2);
});

test("checkout drift during provider preflight stops the create before any claim", async t => {
  const subject = await fixture(t);
  await subject.grant();
  subject.control.beforeList = () => { subject.control.verified = false; };

  const result = await subject.service().publish(request);

  assert.equal(result.state, "awaiting-verification");
  assert.ok(subject.calls.includes("list"));
  assert.ok(!subject.calls.includes("create"));
  await assert.rejects(readdir(path.join(subject.dataRoot, issuePublicationAttemptBucket)), { code: "ENOENT" });
});

test("simultaneous sessions journal one attempt before one create and read the same verified receipt", async t => {
  const subject = await fixture(t);
  await subject.grant();
  subject.control.beforeCreate = async () => {
    const files = (await readdir(path.join(subject.dataRoot, issuePublicationAttemptBucket))).filter(name => /^[a-f0-9]{64}\.json$/.test(name));
    assert.equal(files.length, 1);
    const attempt = await readAuthorizedReadOnly<{ scope: typeof scope; grantId: string; textSha256: string }>(
      subject.dataRoot, issuePublicationAttemptBucket, path.parse(files[0]).name);
    assert.deepEqual(attempt.scope, scope);
    assert.equal(attempt.grantId, request.grantId);
    assert.equal(attempt.textSha256, textSha256);
  };

  const first = await Promise.all([subject.service().publish(request), subject.service().publish(request)]);
  assert.equal(first[0].operationId, first[1].operationId);
  assert.ok(first.every(result => result.state === "open" || result.state === "pending"));
  const after = await subject.service().publish(request);
  assert.equal(after.state, "open");
  assert.deepEqual(after.issue, { repositoryId: repository.id, number: 17, nodeId: "I_fixture_created" });
  assert.equal(subject.calls.filter(call => call === "create").length, 1);
  assert.equal((await readdir(path.join(subject.dataRoot, issuePublicationReceiptBucket))).length, 1);
});

test("a lost response reconciles actor and issue from the original operation in a fresh service", async t => {
  const subject = await fixture(t);
  subject.control.lostResponse = true;
  await subject.grant();
  const first = await subject.service().publish(request);
  assert.equal(first.state, "pending");
  assert.equal(subject.issues.length, 1);
  const checksBeforeResume = subject.calls.filter(call => call === "verify").length;

  subject.control.verified = false;
  const resumed = await subject.service().publish(request);

  assert.equal(resumed.state, "open");
  assert.equal(resumed.operationId, first.operationId);
  assert.equal(subject.calls.filter(call => call === "create").length, 1);
  assert.equal(subject.calls.filter(call => call === "verify").length, checksBeforeResume);
});

test("an incomplete or denied read and a later empty complete list cannot repeat an uncertain create", async t => {
  const subject = await fixture(t);
  await subject.grant();
  subject.control.lostResponse = true;
  subject.control.accept = false;
  assert.equal((await subject.service().publish(request)).state, "pending");

  subject.control.complete = false;
  assert.equal((await subject.service().publish(request)).reason, "partial_listing");
  subject.control.listStatus = 403;
  assert.equal((await subject.service().publish(request)).state, "denied");
  subject.control.listStatus = 0;
  subject.control.complete = true;
  const unresolved = await subject.service().publish(request);

  assert.equal(unresolved.state, "pending");
  assert.equal(unresolved.reason, "uncertain_create");
  assert.equal(subject.calls.filter(call => call === "create").length, 1);
});

test("partial listing before the attempt leaves creation eligible once the complete view returns", async t => {
  const subject = await fixture(t);
  await subject.grant();
  subject.control.complete = false;
  assert.equal((await subject.service().publish(request)).reason, "partial_listing");
  assert.ok(!subject.calls.includes("create"));

  subject.control.complete = true;
  assert.equal((await subject.service().publish(request)).state, "open");
  assert.equal(subject.calls.filter(call => call === "create").length, 1);
});

test("wrong author cannot confirm an issue with a copied correlation marker", async t => {
  const subject = await fixture(t);
  await subject.grant();
  subject.control.issueAuthor = actorId + 1;

  const result = await subject.service().publish(request);

  assert.equal(result.state, "blocked");
  assert.equal(result.reason, "actor_mismatch");
  assert.equal(result.issue, undefined);
  await assert.rejects(readdir(path.join(subject.dataRoot, issuePublicationReceiptBucket)), { code: "ENOENT" });
});

test("closed correlated issue and human edits remain visible without changing or recreating it", async t => {
  const subject = await fixture(t);
  await subject.grant();
  subject.control.lostResponse = true;
  subject.control.closeOnCreate = true;
  assert.equal((await subject.service().publish(request)).state, "pending");
  const closed = await subject.service().publish(request);
  assert.equal(closed.state, "closed");
  assert.equal(closed.issue?.number, 17);

  subject.issues[0].title = "Human title";
  subject.issues[0].body = "Human description without the original marker";
  const edited = await subject.service().publish(request);

  assert.equal(edited.state, "closed");
  assert.equal(edited.reason, "human_edit");
  assert.deepEqual(edited.issue, closed.issue);
  assert.equal(subject.issues[0].title, "Human title");
  assert.equal(subject.issues[0].body, "Human description without the original marker");
  assert.equal(subject.calls.filter(call => call === "create").length, 1);
});

test("live visibility and authenticated actor must match the signed approval", async t => {
  const subject = await fixture(t);
  await subject.grant();
  subject.control.visibility = "public";
  assert.equal((await subject.service().publish(request)).reason, "visibility_drift");
  subject.control.visibility = "private";
  subject.control.actorId += 1;
  assert.equal((await subject.service().publish(request)).reason, "actor_mismatch");
  assert.ok(!subject.calls.includes("create"));
});

test("a fresh approval or revision cannot replace an existing attempt for the same task", async t => {
  const subject = await fixture(t);
  await subject.grant();
  subject.control.lostResponse = true;
  const original = await subject.service().publish(request);
  const newCheckpoint = { ...checkpoint, head: "e".repeat(40) };
  await subject.grant({ checkpoint: newCheckpoint }, "approved-issue-2");

  const drift = await subject.service().publish({ ...request, checkpoint: newCheckpoint, grantId: "approved-issue-2" });

  assert.equal(drift.state, "blocked");
  assert.equal(drift.reason, "binding_drift");
  assert.equal(drift.operationId, original.operationId);
  assert.equal(subject.calls.filter(call => call === "create").length, 1);
});

test("verified issue publication signs the reverse index and reads only the original task and issue node offline", async t => {
  const read = lookup();
  const subject = await fixture(t);
  assert.equal(await read(subject.dataRoot, lookupScope), undefined);
  await subject.grant();
  const published = await subject.service().publish(request);
  assert.equal(published.state, "open");
  const receipt = await readAuthorizedReadOnly(subject.dataRoot, issuePublicationReceiptBucket, published.operationId!);
  const index = await readAuthorizedReadOnly(subject.dataRoot, indexBucket, indexId);
  assert.deepEqual(index, { schemaVersion: 1, operationId: published.operationId, receiptSha256: recordSha256(receipt) });
  const calls = [...subject.calls];
  subject.control.contextStatus = 403;
  assert.deepEqual(await read(subject.dataRoot, lookupScope), indexedTask);
  assert.equal(await read(subject.dataRoot, { ...lookupScope, number: 18 }), undefined);
  assert.equal(await read(subject.dataRoot, { ...lookupScope, repository: { ...repository, id: 102 } }), undefined);
  assert.deepEqual(subject.calls, calls);
  for (const changed of [
    { ...lookupScope, targetRef: "refs/heads/other-target" },
    { ...lookupScope, visibility: "public" as const },
    { ...lookupScope, repository: { ...repository, fullName: "Fixture/Renamed" } },
  ]) await assert.rejects(read(subject.dataRoot, changed), { reason: "issue_scope_conflict" });
  assert.deepEqual(subject.calls, calls);
});

test("receipt-only recovery fills a missing signed index without any provider write or need for live access", async t => {
  const read = lookup();
  const subject = await fixture(t);
  await subject.grant();
  const published = await subject.service().publish(request);
  const indexPath = path.join(subject.dataRoot, indexBucket, `${indexId}.json`);
  await unlink(indexPath);
  const before = [...subject.calls];
  const results = await Promise.all([read(subject.dataRoot, lookupScope), read(subject.dataRoot, lookupScope)]);
  assert.deepEqual(results, [indexedTask, indexedTask]);
  assert.deepEqual(subject.calls, before);
  assert.equal((await readdir(path.dirname(indexPath))).length, 1);

  await unlink(indexPath);
  subject.control.contextStatus = 403;
  assert.equal((await subject.service().reconcileScope(scope)).state, "denied");
  assert.equal(subject.calls.filter(call => call === "create").length, 1);
  assert.deepEqual(await read(subject.dataRoot, lookupScope), indexedTask);
  assert.equal((await readAuthorizedReadOnly<{ operationId: string }>(subject.dataRoot, indexBucket, indexId)).operationId, published.operationId);
});

test("indexed lookup validates the signed index, receipt, attempt and grant on every read", async t => {
  const read = lookup();
  for (const target of ["index", "receipt", "attempt", "grant"] as const) {
    const subject = await fixture(t);
    await subject.grant();
    const published = await subject.service().publish(request);
    const operationId = published.operationId!;
    const [bucket, id, changes] = {
      index: [indexBucket, indexId, { receiptSha256: "a".repeat(64) }],
      receipt: [issuePublicationReceiptBucket, operationId, { attemptSha256: "a".repeat(64) }],
      attempt: [issuePublicationAttemptBucket, operationId, { correlation: "a".repeat(64) }],
      grant: [issuePublicationGrantBucket, request.grantId, { actorId: actorId + 1 }],
    }[target] as [string, string, Record<string, unknown>];
    const payload = await readAuthorizedReadOnly<Record<string, unknown>>(subject.dataRoot, bucket, id);
    await writeAuthorized(subject.dataRoot, bucket, id, { ...payload, ...changes });
    const calls = [...subject.calls];
    await assert.rejects(read(subject.dataRoot, lookupScope), { reason: "authority_unverified" });
    assert.deepEqual(subject.calls, calls);
  }
});

test("two legacy signed scopes claiming the same existing issue block instead of choosing a task or writing an index", async t => {
  const read = lookup();
  const subject = await fixture(t);
  await subject.grant();
  const published = await subject.service().publish(request);
  const indexPath = path.join(subject.dataRoot, indexBucket, `${indexId}.json`);
  await unlink(indexPath);
  const originalAttempt = await readAuthorizedReadOnly<Record<string, unknown>>(subject.dataRoot, issuePublicationAttemptBucket, published.operationId!);
  const otherScope = { ...scope, taskId: "other-original-task", targetRef: "refs/heads/other" };
  const duplicateOperation = recordSha256(["captain-issue-create-v1", repository.id, otherScope.taskId, otherScope.targetRef]);
  const grantId = "other-approved";
  const grant = await subject.grant({ scope: otherScope }, grantId);
  const attempt = await putAuthorizedOnceExact(subject.dataRoot, issuePublicationAttemptBucket, duplicateOperation,
    { ...originalAttempt, operationId: duplicateOperation, scope: otherScope, grantId, grantSha256: recordSha256(grant) });
  await putAuthorizedOnceExact(subject.dataRoot, issuePublicationReceiptBucket, duplicateOperation,
    { schemaVersion: 1, operationId: duplicateOperation, attemptSha256: recordSha256(attempt), issue: published.issue });

  const before = [...subject.calls];
  await assert.rejects(read(subject.dataRoot, lookupScope), { reason: "issue_scope_conflict" });
  assert.deepEqual(await readdir(path.dirname(indexPath)), []);
  assert.deepEqual(subject.calls, before);
});
