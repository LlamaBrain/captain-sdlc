import assert from "node:assert/strict";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { readAuthorizedReadOnly } from "../src/authority.js";

const implementation = await import("../src/draft-publication.js").catch(error => {
  if (error.code !== "ERR_MODULE_NOT_FOUND" || !String(error.message).includes("draft-publication")) throw error;
  return undefined;
});

const sourceHead = "a".repeat(40);
const targetHead = "b".repeat(40);
const newer = "c".repeat(40);
const scope = {
  intentId: "intent-0c53ed14-eaa0-4f41-8af0-a6f6b38db549",
  commonGitDir: path.resolve("synthetic-repository", ".git"),
  repository: { id: 667, fullName: "Fixture/captain" },
  sourceRef: "refs/heads/captain/task",
  targetRef: "refs/heads/dev",
};
const publicText = {
  title: "Make draft handoffs recoverable",
  scope: "Retain one draft for the chosen task.",
  acceptance: ["Recover the existing draft in a new session."],
  nextAction: "Qualify the retry fixture.",
};
const request = { scope, sourceHead, targetHead, expectedRemoteHead: null, mode: "solo" as const, publicText };

async function fixture(t) {
  assert.equal(typeof implementation?.DraftPublicationService, "function", "CAP-002 must expose a draft publication service");
  const root = await mkdtemp(path.join(os.tmpdir(), "captain-draft-publication-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const refs = new Map([[scope.targetRef, targetHead]]);
  const pulls = [];
  const comments = [];
  const calls = [];
  const state = {
    owned: true, hasChanges: true, authorized: true, complete: true, loseCreate: false,
    loseComment: false, losePush: false, unobservedCreate: false, head: sourceHead, localBase: targetHead,
    containsExpectedRemoteHead: true, sourceVerified: true, unavailable: false, providerStatus: undefined, refReads: 0, failAtRefRead: 0,
  };
  const exactPull = (overrides = {}) => ({
    number: 42, repository: scope.repository, sourceRepository: scope.repository,
    sourceRef: scope.sourceRef, targetRef: scope.targetRef, sourceHead, targetHead,
    state: "open", draft: true, correlation: null, body: "Human's original PR description.", ...overrides,
  });
  async function signedAttempts(effect) {
    const bucket = "draft-publication-attempts";
    const files = await readdir(path.join(root, bucket));
    const entries = await Promise.all(files.filter(name => name.endsWith(".json"))
      .map(name => readAuthorizedReadOnly(root, bucket, name.slice(0, -5))));
    assert.ok(entries.some(entry => entry.effect === effect && entry.scope.intentId === scope.intentId),
      `the ${effect} attempt must already be signed before the mutation`);
  }
  const host = {
    async readRef(repository, ref) {
      assert.deepEqual(repository, scope.repository);
      state.refReads++;
      if (state.unavailable || state.refReads === state.failAtRefRead) {
        throw Object.assign(new Error("synthetic provider unavailable"), { status: state.providerStatus });
      }
      return refs.get(ref) ?? null;
    },
    async listPulls(repository, sourceRef, targetRef) {
      assert.deepEqual([repository, sourceRef, targetRef], [scope.repository, scope.sourceRef, scope.targetRef]);
      return { complete: state.complete, pulls: pulls.map(pull => ({ ...pull, sourceHead: refs.get(scope.sourceRef) ?? pull.sourceHead })) };
    },
    async pushRef(input) {
      await signedAttempts("push");
      const attempts = await readdir(path.join(root,"draft-publication-attempts"));
      const name = attempts.find(name => name.startsWith("push-") && name.endsWith(".json"));
      const observed = await readAuthorizedReadOnly(root,"draft-publication-attempts",name.slice(0,-5));
      guard.captured = observed?.baseline?.runs?.[0] === 42;
      calls.push({ type: "push", ...input });
      assert.deepEqual(input.repository, scope.repository);
      assert.equal(refs.get(input.ref) ?? null, input.expectedHead);
      refs.set(input.ref, input.head);
      if (state.losePush) throw new Error("synthetic response lost after push");
    },
    async createDraft(input) {
      await signedAttempts("create");
      calls.push({ type: "create", ...input });
      const pull = exactPull({ body: input.body, sourceHead: input.sourceHead, correlation: input.correlation });
      if (state.unobservedCreate) throw new Error("synthetic unavailable response and no visible PR yet");
      pulls.push(pull);
      if (state.loseCreate) throw new Error("synthetic response lost after creation");
      return pull;
    },
    async listComments(repository, number) {
      assert.deepEqual([repository, number], [scope.repository, 42]);
      return { complete: true, comments: [...comments] };
    },
    async appendComment(input) {
      await signedAttempts("comment");
      calls.push({ type: "comment", ...input });
      const comment = { id: comments.length + 1, correlation: input.correlation, body: input.body };
      comments.push(comment);
      if (state.loseComment) throw new Error("synthetic response lost after commenting");
      return comment;
    },
  };
  const dependencies = {
    host,
    async inspectLocal() {
      return { owned: state.owned, hasChanges: state.hasChanges, sourceHead: state.head,
        targetHead: state.localBase, containsExpectedRemoteHead: state.containsExpectedRemoteHead };
    },
    async verifySourcePublication() { return state.sourceVerified; },
    async authorize(_request, effect) { return state.authorized ? `approval-${effect}` : null; },
  };
  const guard = { hold: "", before: [], after: [], unavailable: false, unexpected: false, revoke: false, captured: false };
  const actions = {
    async before(input) {
      guard.before.push(input.effect);
      if (guard.hold === input.effect) throw new Error("Unsuppressible pull_request_target on refs/heads/dev");
      if (guard.revoke) state.authorized = false;
      return { binding: "d".repeat(64), since: "2026-12-30T01:02:03.000Z", runs: [42], tree: "1".repeat(40),
        workflows: ["test.yml"], marked: true };
    },
    async after(input, baseline) {
      guard.after.push(input.effect);
      assert.deepEqual(baseline.runs, [42]);
      if (guard.unavailable) throw new Error("Evidence delayed");
      return { sourceHead: input.sourceHead, targetHead: input.targetHead, tree: baseline.tree,
        draft: pulls.length ? true : null, ...(pulls.length ? { pullNumber: 42 } : {}),
        runIds: guard.unexpected ? [77194] : [], verified: !guard.unexpected };
    },
  };
  return { root, service: (checks = actions) => new implementation.DraftPublicationService(root, { ...dependencies, actions: checks }),
    refs, pulls, calls, comments, state, exactPull, guard };
}

test("new draft and source effects await local verification without weakening the checkpoint comment", async t => {
  const f = await fixture(t);
  f.state.sourceVerified = false;
  assert.equal((await f.service().publish(request)).state, "unpushed");
  assert.deepEqual(f.calls, []);
  f.state.sourceVerified = true;
  assert.equal((await f.service().publish(request)).state, "draft");
  f.state.sourceVerified = false;
  assert.equal((await f.service().checkpoint({ ...request, expectedRemoteHead: sourceHead },
    { progress: "paused", verifiedHead: null })).state, "draft");
  assert.deepEqual(f.calls.map(call => call.type), ["push", "create", "comment"]);
});

test("passive readback confirms a journaled push without new create authority", async t => {
  const f = await fixture(t);
  f.state.failAtRefRead = 5;
  await f.service().publish(request);
  assert.deepEqual(f.calls.map(call => call.type), ["push"]);
  f.state.sourceVerified = false;
  f.state.authorized = false;
  const recovered = await f.service().reconcile(request);
  assert.equal(recovered?.publishedHead, sourceHead);
  assert.equal(recovered?.pullNumber, undefined);
  assert.deepEqual(f.calls.map(call => call.type), ["push"]);
  const stillBlocked = await f.service().publish(request);
  assert.equal(stillBlocked.state, "unpushed");
  assert.equal(stillBlocked.publishedHead, sourceHead);
  assert.deepEqual(f.calls.map(call => call.type), ["push"]);
  f.state.sourceVerified = true;
  f.state.authorized = true;
  assert.equal((await f.service().publish(request)).state, "draft");
  assert.deepEqual(f.calls.map(call => call.type), ["push", "create"]);
});

test("concurrent starts and a lost draft response converge on one exact signed binding", async t => {
  const f = await fixture(t);
  f.state.loseCreate = true;
  await Promise.all([f.service().publish(request), f.service().publish(request)]);
  const result = await f.service().publish(request);
  assert.equal(result.state, "draft");
  assert.equal(result.pullNumber, 42);
  assert.equal(result.publishedHead, sourceHead);
  assert.equal(f.pulls.length, 1);
  assert.deepEqual(f.calls.map(call => call.type), ["push", "create"]);
  const persisted = await f.service().status(scope);
  assert.equal(persisted.pullNumber, 42);
  assert.equal(persisted.publishedHead, sourceHead);
});

test("a lost branch push reply reconciles the exact observed head without a second push", async t => {
  const f = await fixture(t);
  f.state.losePush = true;
  await f.service().publish(request);
  const result = await f.service().publish(request);
  assert.equal(result.state, "draft");
  assert.deepEqual(f.calls.map(call => call.type), ["push", "create"]);
});

test("a missing response stays uncertain until a late exact host result is visible", async t => {
  const f = await fixture(t);
  f.state.unobservedCreate = true;
  assert.equal((await f.service().publish(request)).state, "uncertain");
  assert.equal((await f.service().publish(request)).state, "uncertain");
  assert.equal(f.calls.filter(call => call.type === "create").length, 1);
  const attempts = async () => (await implementation.readRepositoryDraftAttempts(f.root, scope.commonGitDir))
    .map(attempt => [attempt.effect, attempt.state]);
  assert.deepEqual(await attempts(), [["create", "pending"], ["push", "confirmed"]]);
  const attempt = f.calls.find(call => call.type === "create");
  f.pulls.push(f.exactPull({ body: attempt.body, correlation: attempt.correlation }));
  assert.equal((await f.service().publish(request)).pullNumber, 42);
  assert.deepEqual(await attempts(), [["create", "confirmed"], ["push", "confirmed"]]);
  assert.deepEqual(f.calls.map(call => call.type), ["push", "create"]);
});

test("a transient preflight read failure permits an authorized retry with no uncertain write", async t => {
  const f = await fixture(t);
  f.state.failAtRefRead = 3;
  assert.equal((await f.service().publish(request)).state, "offline");
  assert.deepEqual(f.calls, []);
  assert.equal((await f.service().publish(request)).state, "draft");
  assert.deepEqual(f.calls.map(call => call.type), ["push", "create"]);
});

test("local-only, empty, unauthorized and unowned tasks publish nothing", async t => {
  const f = await fixture(t);
  assert.equal((await f.service().publish({ ...request, mode: "local-only" })).state, "local-only");
  f.state.hasChanges = false;
  assert.equal((await f.service().publish(request)).state, "awaiting-first-commit");
  f.state.hasChanges = true;
  f.state.authorized = false;
  assert.equal((await f.service().publish(request)).state, "denied");
  f.state.authorized = true;
  f.state.owned = false;
  assert.equal((await f.service().publish(request)).state, "blocked");
  assert.deepEqual(f.calls, []);
});

test("changed remote target, branch advancement and incomplete inventory refuse all writes", async t => {
  const f = await fixture(t);
  f.refs.set(scope.targetRef, newer);
  assert.equal((await f.service().publish(request)).state, "blocked");
  f.refs.set(scope.targetRef, targetHead);
  f.refs.set(scope.sourceRef, newer);
  assert.equal((await f.service().publish(request)).state, "blocked");
  f.refs.delete(scope.sourceRef);
  f.state.complete = false;
  assert.equal((await f.service().publish(request)).state, "uncertain");
  assert.deepEqual(f.calls, []);
});

test("an exact bound legacy draft is reused and a deliberate close never creates a replacement", async t => {
  const f = await fixture(t);
  f.refs.set(scope.sourceRef, sourceHead);
  f.pulls.push(f.exactPull());
  const legacy = { ...request, expectedRemoteHead: sourceHead, existingPullNumber: 42 };
  assert.equal((await f.service().publish(legacy)).pullNumber, 42);
  f.pulls[0].state = "closed";
  assert.equal((await f.service().publish(legacy)).state, "blocked");
  assert.equal(f.pulls[0].body, "Human's original PR description.");
  assert.deepEqual(f.calls, []);
});

test("a shared workflow can record an authorized draft binding without automatic publication", async t => {
  const f = await fixture(t);
  const manual = { ...request, mode: "manual" as const };
  assert.equal((await f.service().publish(manual)).state, "unpushed");
  f.refs.set(scope.sourceRef, sourceHead);
  f.pulls.push(f.exactPull());
  const bound = await f.service().publish({ ...manual, expectedRemoteHead: sourceHead, existingPullNumber: 42 });
  assert.equal(bound.state, "draft");
  assert.equal(bound.pullNumber, 42);
  f.state.head = newer;
  const unpublished = await f.service().publish({ ...manual, expectedRemoteHead: sourceHead, sourceHead: newer });
  assert.equal(unpublished.state, "unpushed");
  assert.equal(unpublished.publishedHead, sourceHead);
  assert.deepEqual(f.calls, []);
});

test("an authorized descendant advances the published head without replacing the draft", async t => {
  const f = await fixture(t);
  assert.equal((await f.service().publish(request)).pullNumber, 42);
  f.state.head = newer;
  const update = { ...request, sourceHead: newer, expectedRemoteHead: sourceHead };
  const newerDraft = await f.service().publish(update);
  assert.equal(newerDraft.pullNumber, 42);
  assert.equal(newerDraft.publishedHead, newer);
  assert.deepEqual(f.calls.map(call => call.type), ["push", "create", "push"]);
  assert.equal(f.calls.at(-1).expectedHead, sourceHead);
});

test("meaningful checkpoint comments recover a lost receipt while preserving human body and discussion", async t => {
  const f = await fixture(t);
  await f.service().publish(request);
  f.pulls[0].body = "Human edited the body and removed Captain's initial heading.";
  f.comments.push({ id: 1, correlation: null, body: "A human review note." });
  f.state.loseComment = true;
  const checkpoint = { progress: "paused" as const, verifiedHead: sourceHead, blocker: "Windows device QA is pending." };
  await f.service().checkpoint(request, checkpoint);
  const status = await f.service().checkpoint(request, checkpoint);
  assert.equal(status.state, "draft");
  assert.equal(f.calls.filter(call => call.type === "comment").length, 1);
  assert.equal(f.pulls[0].body, "Human edited the body and removed Captain's initial heading.");
  assert.equal(f.comments[0].body, "A human review note.");
  assert.match(f.comments[1].body, /Windows device QA is pending/);
});

test("the host receives only publishable fields, and offline inspection preserves the existing receipt", async t => {
  const f = await fixture(t);
  const privatePrompt = "D:\\Private\\operator-plan.md with internal approval data";
  const blocked = { ...request, publicText: { ...publicText, nextAction: privatePrompt } };
  assert.equal((await f.service().publish(blocked)).state, "blocked");
  assert.deepEqual(f.calls, []);
  await f.service().publish({ ...request, privatePrompt });
  assert.ok(!JSON.stringify(f.calls).includes("operator-plan"));
  assert.ok(!JSON.stringify(f.calls).includes(scope.commonGitDir));
  f.state.unavailable = true;
  const unavailable = await f.service().publish(request);
  assert.equal(unavailable.state, "offline");
  assert.equal(unavailable.pullNumber, 42);
  assert.equal(unavailable.publishedHead, sourceHead);
  f.state.providerStatus = 403;
  const denied = await f.service().publish(request);
  assert.equal(denied.state, "denied");
  assert.equal(denied.pullNumber, 42);
  assert.equal(f.calls.length, 2);
});

test("read-only repository inventory retains signed bindings and does not create an authority", async t => {
  const f = await fixture(t);
  const read = implementation.readRepositoryDraftPublications;
  assert.deepEqual(await read(f.root, scope.commonGitDir), []);
  assert.deepEqual(await readdir(f.root), []);
  await f.service().publish(request);
  const bindings = await read(f.root, scope.commonGitDir);
  assert.equal(bindings.length, 1);
  assert.equal(bindings[0].pullNumber, 42);
  assert.deepEqual(await read(f.root, path.resolve("other-repository", ".git")), []);
});

// CAP-TSK-CONT exercises the real signed journal with a disposable host.
test("draft guard refuses missing inspection, unsuppressible triggers and revoked authority before any effect", async t => {
  const f = await fixture(t);
  assert.equal((await f.service(null).publish(request)).state, "blocked");
  for (const effect of ["push", "create"]) {
    f.guard.hold = effect;
    const result = await f.service().publish(request);
    assert.equal(result.state, "blocked");
    assert.match(result.reason, /pull_request_target/);
    if (effect === "push") assert.deepEqual(f.calls, []);
    else assert.deepEqual(f.calls.map(c => c.type), ["push"]);
  }
  f.guard.hold = "";
  f.guard.revoke = true;
  assert.equal((await f.service().publish(request)).state, "denied");
  assert.deepEqual(f.calls.map(c => c.type), ["push"]);
});

test("draft guard preserves original Actions baseline before lost push and restart, including later repair", async t => {
  const f = await fixture(t);
  f.state.losePush = true;
  f.guard.unavailable = true;
  const first = await f.service().publish(request);
  assert.equal(first.state, "uncertain");
  assert.deepEqual(f.calls.map(c => c.type), ["push"]);
  assert.equal(f.guard.captured, true);
  assert.deepEqual(f.guard.before, ["push"]);
  f.guard.unavailable = false;
  f.state.loseCreate = true;
  const resumed = await f.service().publish(request);
  assert.equal(resumed.state, "draft");
  assert.deepEqual(f.guard.before, ["push","create"]);
  assert.deepEqual(f.guard.after, ["push","push","create"]);
  f.state.head = newer;
  f.guard.hold = "push";
  const delta = { ...request, expectedRemoteHead: sourceHead, sourceHead: newer };
  assert.equal((await f.service().publish(delta)).state, "blocked");
  f.guard.hold = "";
  assert.equal((await f.service().publish(delta)).publishedHead, newer);
  assert.equal((await f.service().publish(delta)).pullNumber, 42);
  assert.deepEqual(f.calls.map(c => c.type), ["push","create","push"]);
  assert.deepEqual(f.guard.after, ["push","push","create","push"]);
});

test("draft guard retains an unintended Actions run across restart and blocks further publication", async t => {
  const f = await fixture(t);
  f.guard.unexpected = true;
  const first = await f.service().publish(request);
  assert.equal(first.state, "blocked");
  assert.match(first.reason, /77194/);
  f.guard.unexpected = false;
  const replay = await f.service().publish(request);
  assert.equal(replay.state, "blocked");
  assert.match(replay.reason, /77194/);
  assert.deepEqual(f.calls.map(c => c.type), ["push"]);
});

test("draft guard checks comments independently and never advances a ready PR during repair", async t => {
  const f = await fixture(t);
  assert.equal((await f.service().publish(request)).state, "draft");
  f.guard.hold = "comment";
  const checkpoint = await f.service().checkpoint({ ...request, expectedRemoteHead: sourceHead },
    { progress: "paused", verifiedHead: null });
  assert.equal(checkpoint.state, "blocked");
  assert.deepEqual(f.comments, []);
  f.pulls[0].draft = false;
  f.state.head = newer;
  const repair = await f.service().publish({ ...request, sourceHead: newer, expectedRemoteHead: sourceHead });
  assert.equal(repair.state, "blocked");
  assert.deepEqual(f.calls.map(c => c.type), ["push","create"]);
});

test("draft guard keeps suppression markers out of titles and refuses unverified draft effects", async t => {
  const f = await fixture(t);
  const marked = { ...request, publicText: { ...publicText, title: "[skip ci] task" } };
  assert.equal((await f.service().publish(marked)).state, "blocked");
  assert.deepEqual(f.calls, []);
});
