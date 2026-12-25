import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { repositoryNativeLineagePath, resolveRepositoryNativeLineage, type RepositoryNativeLineageInput,
  type RepositoryNativeLineageManifest, type RepositoryNativeLineageRead } from "../src/repository-native-lineage.js";
import type { SignedTaskAssociation } from "../src/task-association.js";

const repositoryId = 141;
const targetRef = "refs/heads/dev";
const commit = "a".repeat(40);
const planPath = "docs/RC-7.md";
const plan = "# RC-7\r\n\r\nApproved controls.\r\n";
const digest = (bytes: string | Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const approvedPlan = { path: planPath, sha256: digest(plan.replaceAll("\r\n", "\n")) };
const currentKey = "RC-7#safety-controls#de409fbabf6d";
const retiredKey = "RC-7#safety-controls#e9e1c9c0dfb4";
const issue = { repositoryId, number: 26, nodeId: "I_fixture_26" };
const scope = { repositoryId, targetRef, taskId: "task-fixture-26" };
const existing: SignedTaskAssociation = { scope, issue };

function manifest(): RepositoryNativeLineageManifest {
  return { schemaVersion: 1, repositoryId, targetRef, plan: { ...approvedPlan }, tasks: [
    { taskId: "epic-7", issue: { repositoryId, number: 20, nodeId: "I_fixture_20" },
      legacyKeys: [{ key: "RC-7#safety-controls", state: "current" }] },
    { taskId: "historic-15", issue: { repositoryId, number: 15, nodeId: "I_fixture_15" },
      legacyKeys: [{ key: "RC-7#safety-controls#41f3cdcc6ef1", state: "retired" }] },
    { taskId: scope.taskId, issue, parentTaskId: "epic-7", splitFromTaskId: "historic-15",
      legacyKeys: [{ key: currentKey, state: "current" }, { key: retiredKey, state: "retired" }] },
  ] };
}

function fixture(document: RepositoryNativeLineageManifest = manifest(), planBytes = Buffer.from(plan)) {
  const manifestBytes = Buffer.from(JSON.stringify(document));
  const calls: Parameters<RepositoryNativeLineageRead>[0][] = [];
  const input: RepositoryNativeLineageInput = { mode: "repository-native", repositoryId, targetRef, key: currentKey,
    signedAssociations: [existing], authority: { repositoryId, targetRef, commit, manifestSha256: digest(manifestBytes), approvedPlan } };
  const read: RepositoryNativeLineageRead = async locator => {
    calls.push(locator);
    assert.equal(locator.repositoryId, repositoryId);
    assert.equal(locator.targetRef, targetRef);
    assert.equal(locator.commit, commit);
    if (locator.path === repositoryNativeLineagePath) return manifestBytes;
    assert.equal(locator.path, planPath);
    return planBytes;
  };
  return { calls, input, read };
}

test("local-only and unconfigured lineage do not read a manifest, a plan or signed associations", async () => {
  const read: RepositoryNativeLineageRead = async () => { throw new Error("committed reader used"); };
  const input: RepositoryNativeLineageInput = { repositoryId, targetRef, key: retiredKey,
    get signedAssociations(): never { throw new Error("signed associations used"); } };

  assert.deepEqual(await resolveRepositoryNativeLineage(input, read), { status: "local_only" });
  assert.deepEqual(await resolveRepositoryNativeLineage({ mode: "repository-native", repositoryId, targetRef, key: retiredKey,
    get signedAssociations(): never { throw new Error("signed associations used"); } }, read), { status: "unconfigured" });
});

test("a current Taskout key and the identical assigned Flay key resolve a signed stable task; retired keys retain their state", async () => {
  const { calls, input, read } = fixture();

  const taskout = await resolveRepositoryNativeLineage(input, read);
  const flay = await resolveRepositoryNativeLineage({ ...input, expectedTaskId: scope.taskId }, read);
  const retired = await resolveRepositoryNativeLineage({ ...input, key: retiredKey }, read);

  assert.equal(taskout.status, "associated");
  assert.deepEqual(taskout, flay);
  assert.deepEqual(taskout.scope, scope);
  assert.deepEqual(taskout.issue, issue);
  assert.deepEqual(taskout.plan, { ...approvedPlan, commit });
  assert.deepEqual(taskout.matchedKey, { key: currentKey, state: "current" });
  assert.equal(taskout.parentTaskId, "epic-7");
  assert.equal(taskout.splitFromTaskId, "historic-15");
  assert.equal(retired.status, "associated");
  assert.deepEqual(retired.matchedKey, { key: retiredKey, state: "retired" });
  assert.deepEqual(retired.legacyKeys, [{ key: currentKey, state: "current" }, { key: retiredKey, state: "retired" }]);
  assert.deepEqual(calls.map(call => call.path), [repositoryNativeLineagePath, planPath, repositoryNativeLineagePath, planPath,
    repositoryNativeLineagePath, planPath]);
});

test("an approved mapping without matching signed task evidence remains a hint", async () => {
  const { input, read } = fixture();
  const mapped = await resolveRepositoryNativeLineage({ ...input, signedAssociations: [] }, read);

  assert.equal(mapped.status, "mapped");
  assert.deepEqual(mapped.scope, scope);
  assert.deepEqual(mapped.issue, issue);
});

test("legacy aliases match exact text without prefix matching, case folding or key regeneration", async () => {
  const { input, read } = fixture();
  for (const key of [currentKey.toUpperCase(), currentKey.slice(0, -2), `${currentKey}-rewritten`]) {
    assert.deepEqual(await resolveRepositoryNativeLineage({ ...input, key }, read), { status: "not_found" });
  }
  assert.deepEqual(await resolveRepositoryNativeLineage({ ...input, expectedTaskId: "another-task" }, read),
    { status: "blocked", reason: "task_mismatch" });
});

test("the plan and raw committed manifest must match independent frozen digests", async () => {
  const { input, read } = fixture();
  assert.ok(input.authority);
  const rawDigestMismatch = await resolveRepositoryNativeLineage({ ...input,
    authority: { ...input.authority, manifestSha256: "b".repeat(64) } }, read);
  assert.deepEqual(rawDigestMismatch, { status: "blocked", reason: "manifest_digest_mismatch" });

  const changed = fixture(manifest(), Buffer.from("# Different approved scope\n"));
  assert.deepEqual(await resolveRepositoryNativeLineage(changed.input, changed.read), { status: "blocked", reason: "plan_digest_mismatch" });

  const foreignPlan = manifest();
  foreignPlan.plan = { ...approvedPlan, path: "docs/Other.md" };
  const changedReference = fixture(foreignPlan);
  assert.deepEqual(await resolveRepositoryNativeLineage(changedReference.input, changedReference.read),
    { status: "blocked", reason: "plan_binding_mismatch" });
  assert.deepEqual(changedReference.calls.map(call => call.path), [repositoryNativeLineagePath]);
});

test("a changed repository or target and unsafe plan paths stop before a Git read", async () => {
  const { calls, input, read } = fixture();
  assert.ok(input.authority);
  assert.deepEqual(await resolveRepositoryNativeLineage({ ...input, repositoryId: repositoryId + 1 }, read),
    { status: "blocked", reason: "repository_mismatch" });
  assert.deepEqual(await resolveRepositoryNativeLineage({ ...input, targetRef: "refs/heads/main" }, read),
    { status: "blocked", reason: "target_mismatch" });
  assert.deepEqual(await resolveRepositoryNativeLineage({ ...input, authority: { ...input.authority,
    approvedPlan: { ...approvedPlan, path: "docs/../.git/config" } } }, read), { status: "blocked", reason: "invalid_authority" });
  assert.deepEqual(calls, []);
});

test("committed identities cannot alias the same key, task ID, or issue across multiple entries", async () => {
  const duplicateAlias = manifest();
  duplicateAlias.tasks[1].legacyKeys.push({ key: retiredKey, state: "current" });
  const duplicateTask = manifest();
  duplicateTask.tasks[1].taskId = scope.taskId;
  const duplicateIssue = manifest();
  duplicateIssue.tasks[1].issue = { ...issue, nodeId: "I_reused_issue_number" };
  const foreignIssue = manifest();
  foreignIssue.tasks[2].issue = { ...issue, repositoryId: repositoryId + 1 };
  for (const [data, reason] of [[duplicateAlias, "legacy_key_collision"], [duplicateTask, "task_collision"],
    [duplicateIssue, "issue_collision"], [foreignIssue, "repository_mismatch"]] as const) {
    const { input, read } = fixture(data);
    assert.deepEqual(await resolveRepositoryNativeLineage(input, read), { status: "blocked", reason });
  }
});

test("relations require known tasks and reject cycles spanning parent and split edges", async () => {
  const dangling = manifest();
  dangling.tasks[2].parentTaskId = "missing-parent";
  const mixedCycle = manifest();
  mixedCycle.tasks[0].splitFromTaskId = scope.taskId;
  const selfCycle = manifest();
  selfCycle.tasks[2].splitFromTaskId = scope.taskId;
  for (const [data, reason] of [[dangling, "unknown_lineage_task"], [mixedCycle, "lineage_cycle"], [selfCycle, "lineage_cycle"]] as const) {
    const { input, read } = fixture(data);
    assert.deepEqual(await resolveRepositoryNativeLineage(input, read), { status: "blocked", reason });
  }
});

test("a canonical-only task can anchor child and split lineage without inventing a legacy key", async () => {
  const data = manifest();
  data.tasks[0].legacyKeys = [];
  data.tasks[1].legacyKeys = [];
  const { input, read } = fixture(data);

  const result = await resolveRepositoryNativeLineage(input, read);

  assert.equal(result.status, "associated");
  assert.equal(result.parentTaskId, "epic-7");
  assert.equal(result.splitFromTaskId, "historic-15");
});

test("a committed mapping cannot overrule the signed issue or another task's signed historical alias", async () => {
  const { input, read } = fixture();
  const conflictingIssue = { ...existing, issue: { ...issue, nodeId: "I_other" } };
  const conflictingAlias = { scope: { ...scope, taskId: "other-task" },
    issue: { repositoryId, number: 11, nodeId: "I_other_11" }, legacyKeys: [currentKey] };

  for (const signedAssociations of [[conflictingIssue], [existing, conflictingAlias]]) {
    assert.deepEqual(await resolveRepositoryNativeLineage({ ...input, signedAssociations }, read),
      { status: "blocked", reason: "conflicting_signed_link" });
  }
});

test("foreign target aliases do not shadow the verified local binding and missing committed data stays explicit", async () => {
  const { input, read } = fixture();
  const foreign = { scope: { ...scope, targetRef: "refs/heads/main", taskId: "foreign-task" },
    issue: { repositoryId, number: 45, nodeId: "I_other_45" }, legacyKeys: [currentKey] };

  assert.equal((await resolveRepositoryNativeLineage({ ...input, signedAssociations: [foreign, existing] }, read)).status, "associated");
  assert.deepEqual(await resolveRepositoryNativeLineage(input, async () => null), { status: "blocked", reason: "committed_manifest_unavailable" });
  assert.deepEqual(await resolveRepositoryNativeLineage(input, locator => locator.path === planPath ? Promise.resolve(null) : read(locator)),
    { status: "blocked", reason: "committed_plan_unavailable" });
});
