import assert from "node:assert/strict";
import test from "node:test";
import { reconcileTaskAssociation } from "../src/task-association.js";

const scope = { repositoryId: 101, taskId: "cap003-task-intake", targetRef: "refs/heads/dev" };
const issue = { repositoryId: 101, number: 17, nodeId: "I_fixture_task_intake" };
const retainedKey = "CAP003#task-intake#40f4a7de09b2";
const currentKey = "CAP003#task-intake#70f88a28dfe2";
const mode = "repository-native" as const;

test("local-only returns without inspecting selectors or signed hosted associations", () => {
  const result = reconcileTaskAssociation({
    mode: "local-only",
    scope,
    get signedAssociations(): never { throw new Error("local-only inspected signed hosted associations"); },
    get selector(): never { throw new Error("local-only inspected the hosted selector"); },
  });

  assert.equal(result.status, "local_only");
});

test("an exact issue selector without a signed association leaves the task unassociated", () => {
  const result = reconcileTaskAssociation({ mode, scope, signedAssociations: [], selector: { kind: "issue", issue } });

  assert.equal(result.status, "unassociated");
});

test("compatible signed observations resolve one task and issue in either order", () => {
  const previous = { scope: { ...scope }, issue: { ...issue }, legacyKeys: [retainedKey] };
  const current = { scope: { ...scope }, issue: { ...issue }, legacyKeys: [currentKey] };
  const selector = { kind: "issue", issue } as const;

  const first = reconcileTaskAssociation({ mode, scope, signedAssociations: [previous, current], selector });
  const resumed = reconcileTaskAssociation({ mode, scope, signedAssociations: [current, previous], selector });

  for (const result of [first, resumed]) {
    assert.equal(result.status, "associated");
    assert.deepEqual(result.scope, scope);
    assert.deepEqual(result.issue, issue);
  }
});

test("legacy lookup resolves a signed retained key and exposes an unassigned hint", () => {
  const signedAssociations = [{ scope, issue, legacyKeys: [retainedKey] }];
  const retained = reconcileTaskAssociation({ mode, scope, signedAssociations, selector: { kind: "legacy", key: retainedKey } });
  const unassigned = reconcileTaskAssociation({ mode, scope, signedAssociations, selector: { kind: "legacy", key: currentKey } });

  assert.equal(retained.status, "associated");
  assert.deepEqual(retained.scope, scope);
  assert.deepEqual(retained.issue, issue);
  assert.equal(unassigned.status, "blocked");
  assert.equal(unassigned.reason, "unassigned_legacy");
});

test("an exact issue from another repository cannot select an identically numbered issue", () => {
  const result = reconcileTaskAssociation({
    mode,
    scope,
    signedAssociations: [{ scope, issue }],
    selector: { kind: "issue", issue: { ...issue, repositoryId: 102, nodeId: "I_fixture_foreign" } },
  });

  assert.equal(result.status, "blocked");
  assert.equal(result.reason, "repository_mismatch");
});

test("exact issue reconciliation rejects a signed binding on the wrong target", () => {
  const result = reconcileTaskAssociation({
    mode,
    scope,
    signedAssociations: [{ scope: { ...scope, targetRef: "refs/heads/main" }, issue }],
    selector: { kind: "issue", issue },
  });

  assert.equal(result.status, "blocked");
  assert.equal(result.reason, "target_mismatch");
});

test("distinct tasks on different targets resolve their respective signed issues", () => {
  const promotionScope = { ...scope, taskId: "cap003-promotion", targetRef: "refs/heads/main" };
  const promotionIssue = { ...issue, number: 18, nodeId: "I_fixture_promotion" };
  const unrelated = {
    scope: { ...scope, repositoryId: 102, taskId: "unrelated-task" },
    issue: { ...issue, repositoryId: 102, nodeId: "I_fixture_unrelated" },
  };
  const bindings = [{ scope, issue }, { scope: promotionScope, issue: promotionIssue }];
  const signedAssociations = [unrelated, ...bindings];

  for (const binding of bindings) {
    const result = reconcileTaskAssociation({ mode, scope: binding.scope, signedAssociations });
    assert.equal(result.status, "associated");
    assert.deepEqual(result.scope, binding.scope);
    assert.deepEqual(result.issue, binding.issue);
  }
});

test("automatic intake exposes an exact issue already bound to a different task on the same target", () => {
  const result = reconcileTaskAssociation({
    mode,
    scope,
    signedAssociations: [{ scope: { ...scope, taskId: "cap003-existing-owner" }, issue }],
    selector: { kind: "issue", issue },
  });

  assert.equal(result.status, "blocked");
  assert.equal(result.reason, "conflicting_signed_link");
});

test("a selector cannot conceal conflicting signed links for the same exact task scope", () => {
  const reusedNumber = { ...issue, nodeId: "I_fixture_other_identity" };
  const result = reconcileTaskAssociation({
    mode,
    scope,
    signedAssociations: [{ scope, issue }, { scope, issue: reusedNumber }],
    selector: { kind: "issue", issue },
  });

  assert.equal(result.status, "blocked");
  assert.equal(result.reason, "conflicting_signed_link");
});
