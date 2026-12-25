import assert from "node:assert/strict";
import test from "node:test";
import type { LifecycleStore, Run } from "../src/lifecycle.js";
import type { ProjectMembershipHost } from "../src/project-membership.js";
import { createProjectMembershipBindings } from "../src/project-membership-binding.js";
import type { AuthorizationReceipt } from "../src/user-authorization.js";

const repository = { id: 41001, fullName: "captain-fixture/native-tasks" };
const checkpoint = { head: "a".repeat(40), tree: "b".repeat(40), commandSha256: "c".repeat(64) };
const selection = { intentId: "intent-fixture", sessionId: "session-a", checkpoint };
const issue = { repositoryId: repository.id, number: 2, nodeId: "I_exact_issue" };

function fixture(projectVisibility: "public" | "private" | undefined) {
  const project = projectVisibility ? { ownerType: "organization", ownerLogin: "captain-fixture",
    number: 1, nodeId: "PVT_exact", visibility: projectVisibility } : undefined;
  const run = { ...selection, projectRoot: "synthetic", taskId: "CAP-fixture", policy: {
    repositoryNative: { repository, visibility: "private", targetRef: "refs/heads/dev", project },
  } } as unknown as Run;
  const attempts: string[] = [];
  const receipts: Partial<AuthorizationReceipt>[] = [];
  const host: ProjectMembershipHost = {
    async readActor() { attempts.push("actor"); return 21; },
    async observe() { throw new Error("Unexpected Project read"); },
    async canAdd() { throw new Error("Unexpected Project write preflight"); },
    async addProjectV2ItemById() { throw new Error("Unexpected Project mutation"); },
  };
  const store = { draftPublicationRun: async () => run, userAuthorizations: async () => ({ receipts }) } as unknown as LifecycleStore;
  const subject = createProjectMembershipBindings("unused-project-fixture-authority", store, {
    host, resolveIssue: async () => issue, verifySource: async () => "b".repeat(40), verifyPolicy: async () => true,
  });
  return { subject, attempts, receipts };
}

test("Project link preview binds an owned signed issue, verified checkpoint and exact actor", async () => {
  const { subject, attempts, receipts } = fixture("private");
  const preview = await subject.preview(selection);
  assert.ok("approval_digest" in preview);
  assert.equal(preview.actor_id, 21);
  assert.deepEqual(preview.scope.issue, issue);
  assert.equal(preview.scope.project.nodeId, "PVT_exact");
  assert.match(preview.authorization_instruction, /^Approve project membership [a-f0-9]{64}$/);
  receipts.push({ operation: "link-task-project", decision: "approve", source: "client-adapter",
    repositoryNativeActionDigest: preview.approval_digest });
  assert.deepEqual(await subject.link({ ...selection, actorId: 21 }), {
    state: "denied", reason: "missing_project_membership_authority",
  });
  assert.deepEqual(attempts, ["actor"]);
});

test("Project link remains offline in local-only or private-to-public mode", async () => {
  const local = fixture(undefined), publicDestination = fixture("public");
  assert.deepEqual(await local.subject.preview(selection), { state: "local-only" });
  assert.deepEqual(await publicDestination.subject.preview(selection), { state: "blocked", reason: "visibility_separation" });
  assert.deepEqual([...local.attempts, ...publicDestination.attempts], []);
});
