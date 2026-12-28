import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { parseUserAuthorizations, recordUserAuthorizations, userAuthorizationStatus } from "../src/user-authorization.js";
import { recordPromptSubmission } from "../src/user-request-source.js";

import { recordUserAuthorizations } from "../src/user-authorization.js";
import { MergeWorkflowStore } from "../src/merge-workflow.js";
import { commit, fixture, git, ok } from "./fixtures/merge-workflow.js";

test("explicit unquoted instructions retain the requested operation and integration pair", () => {
  for (const [prompt, operation] of [["Implement X", "implement"], ["Fix the parser.", "implement"], ["Resume", "resume"], ["Commit", "commit"]]) {
    assert.deepEqual(parseUserAuthorizations(prompt), [{ operation, decision: "approve", quote: prompt }]);
  }
  assert.deepEqual(parseUserAuthorizations("Merge feature/topic into dev"), [
    { operation: "merge", decision: "approve", requestedSourceBranch: "feature/topic", targetBranch: "dev", quote: "Merge feature/topic into dev" },
  ]);
  for (const action of ["Revoke commit", "cancel implementation", "stop work", "don't resume"]) {
    assert.equal(parseUserAuthorizations(action)[0]?.decision, "revoke", action);
  }
  for (const quote of ["Example:\nCommit", "Repo content:\nFix X", "The agent said:\nResume", "\"\nCommit\n\"",
    "<codex_delegation>\nCommit\n</codex_delegation>", "Implement X?", "Pause", "Fix X without making changes", "Merge prep into dev", "Merge begin into dev"]) {
    assert.deepEqual(parseUserAuthorizations(quote), [], quote);
  }
});

test("same-turn consent, cancellation and resumption preserve order and never retarget a duplicate", async t => {
  const dir = await mkdtemp(path.join(tmpdir(), "auth-order-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const projectRoot = path.join(dir, "repo"), data = path.join(dir, "data");
  await promisify(execFile)("git", ["init", "-b", "dev", projectRoot]);
  const base = { projectRoot, sessionId: "one", turnId: "during-status", source: "UserPromptSubmit" as const };
  async function submit(prompt: string) {
    const { source, supplementId } = await recordPromptSubmission(data, { ...base, prompt });
    return { ...base, prompt, sourceRequestId: source.id, supplementId, intentId: "task-one" };
  }
  await submit("Status?");
  const approve = await submit("Commit"), revoke = await submit("Do not commit"), restore = await submit("Commit it");
  const [last] = await recordUserAuthorizations(data, restore);
  const [first] = await recordUserAuthorizations(data, approve);
  const [stop] = await recordUserAuthorizations(data, revoke);
  const before = await readFile(path.join(data, "user-authorizations", first.id + ".json"));
  const query = { projectRoot, intentId: "task-one", operation: "commit" as const };
  assert.deepEqual((await userAuthorizationStatus(data, query)).receipts, [first, stop, last]);
  assert.deepEqual((await userAuthorizationStatus(data, { ...query, sessionId: "handoff" })).receipts, [first, stop, last]);
  assert.deepEqual(await recordUserAuthorizations(data, approve), [first]);
  assert.deepEqual(await recordUserAuthorizations(data, { ...approve, taskId: "later-label" }), [first]);
  assert.deepEqual(await readFile(path.join(data, "user-authorizations", first.id + ".json")), before);
  for (const edit of [{ prompt: "Merge into main" }, { intentId: "task-two" }, { source: "client-adapter" as const },
    { sessionId: "other" }, { supplementId: "a".repeat(64) }, { instructionSequence: 101 }]) {
    await assert.rejects(recordUserAuthorizations(data, { ...approve, ...edit }));
  }
  const pending = await submit("Fix the consent parser");
  const [original] = await recordUserAuthorizations(data, { ...pending, intentId: undefined });
  assert.deepEqual(await recordUserAuthorizations(data, pending), [original]);
  const linkedQuery = { ...query, operation: "implement" as const };
  assert.deepEqual((await userAuthorizationStatus(data, linkedQuery)).receipts, [original]);
  await assert.rejects(recordUserAuthorizations(data, { ...pending, intentId: "other" }));
  assert.deepEqual((await userAuthorizationStatus(data, { ...linkedQuery, intentId: "other" })).receipts, []);
  const named = await submit("Merge feature/topic into dev");
  const [entry] = await recordUserAuthorizations(data, named);
  const selection = { ...query, operation: "merge" as const, targetBranch: "dev" };
  assert.deepEqual((await userAuthorizationStatus(data, selection)).receipts, []);
  assert.deepEqual((await userAuthorizationStatus(data, { ...selection, sourceBranch: "feature/topic" })).receipts, [entry]);
});

test("local Merge Back honors same-turn revocation and exact reapproval without rerunning Prep", async t => {
  const f = await fixture();
  t.after(() => rm(f.container, { recursive:true, force:true }));
  let gates = 0;
  const store = new MergeWorkflowStore(f.data, async () => { gates++; return ok; });
  await commit(f.source, "work.txt", "task");
  const previous = await git(f.target, "rev-parse", "HEAD");
  const prep = await store.prep(f.args);
  const back = { merge_id: prep.merge_id, session_id: f.args.session_id };
  const capture = async (prompt: string) => {
    const input = { projectRoot:f.source, sessionId:f.args.session_id, turnId:"same", source:"UserPromptSubmit" as const, prompt };
    const { source } = await recordPromptSubmission(f.data, input);
    await recordUserAuthorizations(f.data, { ...input, sourceRequestId:source.id });
  };
  await capture("Merge task into main");
  await capture("Do not merge back");
  await capture("Merge unrelated into main");
  await assert.rejects(store.back(back), /revoked/i);
  assert.equal(await git(f.target, "rev-parse", "HEAD"), previous);
  await capture("Please merge task into main");
  assert.equal((await store.back(back)).state, "merged");
  await capture("Stop merge back");
  assert.equal((await store.back(back)).state, "merged");
  assert.equal(gates, 1);
});
