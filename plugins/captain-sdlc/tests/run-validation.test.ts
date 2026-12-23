import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import * as validation from "../src/run-validation.js";

const historical = validation.assertHistoricalOwnershipRunRevisionTransition ?? validation.assertRunRevisionTransition;

function pair() {
  const previous = {
    schemaVersion: 1, phase: "tdd_red", status: "running", runId: "run-fixture",
    intentId: "intent-fixture", operationToken: "operation", activationToken: "activation",
    taskId: "documentation-fixture", objective: "Document a supported workflow",
    projectRoot: "/fixture/project", worktreePath: "/fixture/project/.captain-sdlc/worktrees/feature",
    commonGitDir: "/fixture/project/.git", gitDir: "/fixture/project/.git/worktrees/feature",
    baseHead: "a".repeat(40), branch: "captain/docs-fixture", profile: "low", visualRequired: false,
    policy: { commands: {}, profile: "low" }, startedAt: "2026-11-15T00:00:00Z",
    sessionId: "fixture-session", turnId: "fixture-turn", sessionLeaseId: "fixture-lease",
    sessionLeaseToken: "fixture-token", evidence: [],
  };
  const documentationScope = {
    schemaVersion: 2, expectedHead: previous.baseHead,
    policySha256: createHash("sha256").update(JSON.stringify(previous.policy)).digest("hex"),
    sessionId: previous.sessionId, turnId: previous.turnId,
    verifiedUnityHydration: { schemaVersion: 1, entries: [{ kind: "file", path: "Assets/Plugins/fixture.bin", sha256: "b".repeat(64) }] },
  };
  const current = { ...previous, schemaVersion: 2, phase: "implement", documentationScope,
    evidence: [{ kind: "documentation_scope", ...documentationScope }] };
  return { previous, current };
}

test("accepts the installed historical hydrated-documentation transition for ownership only", () => {
  const { previous, current } = pair();
  historical(previous, current);
  historical(current, { ...current, phase: "complete", status: "green" });
  assert.throws(() => validation.assertRunRevisionTransition(previous, current), /schema transition/);
  assert.equal(validation.isSupportedRunSchema(current), false);
});

test("historical ownership still requires the exact policy, execution head, and appended evidence", () => {
  const { previous, current } = pair();
  for (const update of [
    { policySha256: "c".repeat(64) },
    { expectedHead: "d".repeat(40) },
    { verifiedUnityHydration: { schemaVersion: 2 } },
  ]) {
    const documentationScope = { ...current.documentationScope, ...update };
    assert.throws(() => historical(previous, { ...current, documentationScope,
      evidence: [{ kind: "documentation_scope", ...documentationScope }] }), /schema transition/);
  }
  assert.throws(() => historical(previous, { ...current, evidence: [] }), /schema transition/);
});

test("legacy hydration cannot be substituted later, injected into start, or piggybacked onto scope v1", () => {
  const { previous, current } = pair();
  assert.throws(() => historical(undefined, current), /initial signed run/);
  assert.throws(() => historical(current, { ...current, documentationScope: { ...current.documentationScope,
    verifiedUnityHydration: { schemaVersion: 1, entries: [] } } }), /immutable documentation scope/);
  const documentationScope = { ...current.documentationScope, schemaVersion: 1 };
  assert.throws(() => historical(previous, { ...current, documentationScope,
    evidence: [{ kind: "documentation_scope", ...documentationScope }] }), /schema transition/);
});

test("historical ownership retains immutable fields and dirty-commit accounting checks", () => {
  const { previous, current } = pair();
  assert.throws(() => historical(previous, { ...current, taskId: "different" }), /immutable binding/);
  assert.throws(() => historical(previous, { ...current,
    accountedCommit: { head: "d".repeat(40), tree: "e".repeat(40), commitCount: 1 } }), /prepared transaction/);
});
