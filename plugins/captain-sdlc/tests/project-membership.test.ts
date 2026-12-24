import assert from "node:assert/strict";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { putAuthorizedOnceExact, readAuthorizedReadOnly } from "../src/authority.js";
import type { GitHubNativeProjectObservation } from "../src/github-native-project.js";
import { ProjectMembershipService, projectMembershipAttemptBucket, projectMembershipGrantBucket, projectMembershipReceiptBucket,
  type ProjectMembershipGrant, type ProjectMembershipHost, type ProjectMembershipRequest } from "../src/project-membership.js";

const repository = { id: 101, fullName: "Fixture/Captain" };
const issue = { repositoryId: repository.id, number: 17, nodeId: "I_fixture_17" };
const project = { ownerType: "organization", ownerLogin: "Fixture", number: 3, nodeId: "PVT_fixture_3", visibility: "private" } as const;
const scope = { repository, repositoryVisibility: "public", taskId: "task-project-membership", targetRef: "refs/heads/dev", issue, project } as const;
const checkpoint = { head: "a".repeat(40), tree: "b".repeat(40), commandSha256: "c".repeat(64) };
const request: ProjectMembershipRequest = { mode: "repository-native", scope, checkpoint, grantId: "project-grant-1" };
const actorId = 415;
const item = { itemNodeId: "PVTI_fixture_item_17", archived: false };
const selected = { projectNodeId: project.nodeId, projectVisibility: project.visibility };

async function fixture(t: TestContext) {
  const dataRoot = await mkdtemp(path.join(tmpdir(), "captain-project-membership-"));
  t.after(() => rm(dataRoot, { recursive: true, force: true }));
  const calls: string[] = [];
  const control = {
    verified: true, writable: true, actorId, membership: undefined as typeof item | undefined,
    observation: undefined as GitHubNativeProjectObservation | undefined, lostResponse: false, accept: true,
    humanStatus: "human-owned", beforeObserve: () => {}, beforePermission: () => {}, beforeAdd: async () => {},
  };
  const host: ProjectMembershipHost = {
    async readActor() {
      calls.push("actor");
      return control.actorId;
    },
    async observe(input) {
      calls.push("observe");
      assert.deepEqual(input, { repository, repositoryVisibility: scope.repositoryVisibility, issue, project });
      control.beforeObserve();
      if (control.observation) return control.observation;
      return control.membership ? { state: "linked", ...selected, ...control.membership,
        status: { state: "observed", fieldNodeId: "PVTSSF_status", optionId: control.humanStatus } }
        : { state: "not-linked", ...selected };
    },
    async canAdd(input) {
      calls.push("permission");
      assert.deepEqual(input, { scope, actorId });
      control.beforePermission();
      return control.writable;
    },
    async addProjectV2ItemById(input) {
      calls.push("add");
      assert.deepEqual(input.scope, scope);
      assert.equal(input.actorId, actorId);
      assert.match(input.clientMutationId, /^[a-f0-9]{64}$/);
      await control.beforeAdd();
      if (control.accept) control.membership = { ...item };
      if (control.lostResponse) throw new Error("fixture response lost");
    },
  };
  const service = () => new ProjectMembershipService(dataRoot, { host,
    async verifyCheckpoint(proposed) {
      calls.push("verify");
      assert.deepEqual(proposed.checkpoint, checkpoint);
      return control.verified;
    },
  });
  const grant = (overrides: Partial<ProjectMembershipGrant> = {}, grantId = request.grantId) =>
    putAuthorizedOnceExact<ProjectMembershipGrant>(dataRoot, projectMembershipGrantBucket, grantId,
      { schemaVersion: 1, scope, checkpoint, actorId, ...overrides });
  return { dataRoot, calls, control, service, grant };
}

test("Project membership defaults to local-only without accessing authorization, verification or the host", async t => {
  const { dataRoot } = await fixture(t);
  const service = new ProjectMembershipService(dataRoot, {
    get host(): never { throw new Error("host accessed"); },
    get verifyCheckpoint(): never { throw new Error("verification accessed"); },
  });

  assert.deepEqual(await service.link({ ...request, mode: undefined }), { state: "local-only" });
  assert.deepEqual(await service.link({ ...request, mode: "local-only" }), { state: "local-only" });
  assert.deepEqual(await readdir(dataRoot), []);
});

test("fresh scope-only discovery without a signed attempt leaves the provider untouched", async t => {
  const subject = await fixture(t);

  assert.deepEqual(await subject.service().reconcileScope(scope), { state: "unassociated" });
  assert.deepEqual(subject.calls, []);
  assert.deepEqual(await readdir(subject.dataRoot), []);
});

test("unsigned or mismatched Project scope cannot read or mutate the provider", async t => {
  const subject = await fixture(t);
  assert.equal((await subject.service().link(request)).state, "denied");
  await subject.grant({ scope: { ...scope, project: { ...project, visibility: "public" } } });

  const mismatched = await subject.service().link(request);

  assert.equal(mismatched.state, "denied");
  assert.equal(mismatched.reason, "authorization-mismatch");
  assert.deepEqual(subject.calls, []);
});

test("current checkpoint and actor must match the signed grant before add", async t => {
  const subject = await fixture(t);
  await subject.grant();
  subject.control.verified = false;
  assert.equal((await subject.service().link(request)).state, "awaiting-verification");
  assert.deepEqual(subject.calls, ["verify"]);
  subject.control.verified = true;
  subject.control.actorId++;

  const result = await subject.service().link(request);

  assert.equal(result.state, "denied");
  assert.equal(result.reason, "actor-mismatch");
  assert.ok(!subject.calls.includes("observe"));
  assert.ok(!subject.calls.includes("add"));
});

test("the signed grant cannot link a private repository into a public Project", async t => {
  const subject = await fixture(t);
  const unsafeScope = { ...scope, repositoryVisibility: "private", project: { ...project, visibility: "public" } } as const;
  await subject.grant({ scope: unsafeScope });

  const refused = await subject.service().link({ ...request, scope: unsafeScope });

  assert.equal(refused.state, "blocked");
  assert.equal(refused.reason, "visibility-separation");
  assert.deepEqual(subject.calls, []);
});

test("fresh Project update permission is required only for new membership", async t => {
  const subject = await fixture(t);
  await subject.grant();
  subject.control.writable = false;

  const denied = await subject.service().link(request);

  assert.equal(denied.state, "denied");
  assert.equal(denied.reason, "project-write-unavailable");
  assert.ok(!subject.calls.includes("add"));
  subject.control.membership = { ...item };
  assert.equal((await subject.service().link(request)).state, "linked");
  assert.equal(subject.calls.filter(call => call === "permission").length, 1);
  assert.ok(!subject.calls.includes("add"));
});

test("membership preflight cannot race a changed local checkpoint or use a mismatched Project visibility", async t => {
  const subject = await fixture(t);
  await subject.grant();
  subject.control.observation = { state: "not-linked", ...selected, projectVisibility: "public" };
  assert.equal((await subject.service().link(request)).reason, "project-mismatch");
  subject.control.observation = undefined;
  subject.control.beforeObserve = () => { subject.control.verified = false; };

  assert.equal((await subject.service().link(request)).state, "awaiting-verification");
  assert.ok(!subject.calls.includes("add"));
  await assert.rejects(readdir(path.join(subject.dataRoot, projectMembershipAttemptBucket)), { code: "ENOENT" });
});

test("a complete preexisting archived item remains archived and a later removal is not automatically reversed", async t => {
  const subject = await fixture(t);
  await subject.grant();
  subject.control.membership = { ...item, archived: true };

  const existing = await subject.service().link(request);

  assert.equal(existing.state, "linked");
  assert.equal(existing.itemNodeId, item.itemNodeId);
  assert.equal(existing.archived, true);
  assert.equal(existing.source, "preexisting");
  assert.equal(subject.control.humanStatus, "human-owned");
  subject.control.membership = undefined;
  assert.equal((await subject.service().link(request)).reason, "membership-drift");
  assert.ok(!subject.calls.includes("add"));
});

test("a human membership that appears during permission checks is preserved as preexisting", async t => {
  const subject = await fixture(t);
  await subject.grant();
  subject.control.beforePermission = () => { subject.control.membership = { ...item, archived: true }; };

  const result = await subject.service().link(request);

  assert.equal(result.state, "linked");
  assert.equal(result.source, "preexisting");
  assert.equal(result.archived, true);
  assert.ok(!subject.calls.includes("add"));
});

test("two simultaneous sessions use one signed attempt and read back one exact item", async t => {
  const subject = await fixture(t);
  await subject.grant();
  subject.control.beforeAdd = async () => {
    const records = (await readdir(path.join(subject.dataRoot, projectMembershipAttemptBucket))).filter(name => /^[a-f0-9]{64}\.json$/.test(name));
    assert.equal(records.length, 1);
    const attempt = await readAuthorizedReadOnly<{ scope: typeof scope; grantId: string; actorId: number }>(
      subject.dataRoot, projectMembershipAttemptBucket, path.parse(records[0]).name);
    assert.deepEqual(attempt.scope, scope);
    assert.equal(attempt.grantId, request.grantId);
    assert.equal(attempt.actorId, actorId);
  };

  const simultaneous = await Promise.all([subject.service().link(request), subject.service().link(request)]);
  assert.equal(simultaneous[0].operationId, simultaneous[1].operationId);
  assert.ok(simultaneous.every(result => result.state === "pending" || result.state === "linked"));
  const result = await subject.service().link(request);

  assert.equal(result.state, "linked");
  assert.equal(result.itemNodeId, item.itemNodeId);
  assert.equal(subject.calls.filter(call => call === "add").length, 1);
  assert.equal((await readdir(path.join(subject.dataRoot, projectMembershipReceiptBucket))).length, 1);
});

test("lost add response recovers on a new service even if the local source changed", async t => {
  const subject = await fixture(t);
  await subject.grant();
  subject.control.lostResponse = true;
  const interrupted = await subject.service().link(request);
  assert.equal(interrupted.state, "pending");
  assert.equal(interrupted.reason, "membership-uncertain");
  subject.control.verified = false;
  subject.control.membership = { ...item, archived: true };
  subject.control.humanStatus = "changed-by-human";

  const resumed = await subject.service().reconcileScope(scope);

  assert.equal(resumed.state, "linked");
  assert.equal(resumed.itemNodeId, item.itemNodeId);
  assert.equal(resumed.archived, true);
  assert.equal(resumed.operationId, interrupted.operationId);
  assert.equal(subject.control.humanStatus, "changed-by-human");
  assert.equal(subject.calls.filter(call => call === "add").length, 1);
});

test("partial or offline observations cannot authorize an add or repeat an uncertain mutation", async t => {
  const subject = await fixture(t);
  await subject.grant();
  subject.control.observation = { state: "pending", reason: "partial-listing" };
  assert.equal((await subject.service().link(request)).reason, "partial-listing");
  assert.ok(!subject.calls.includes("add"));
  subject.control.observation = undefined;
  subject.control.lostResponse = true;
  subject.control.accept = false;
  const attempted = await subject.service().link(request);
  assert.equal(attempted.reason, "membership-uncertain");
  subject.control.observation = { state: "pending", reason: "provider-unavailable" };
  assert.equal((await subject.service().link(request)).reason, "provider-unavailable");
  subject.control.observation = { state: "pending", reason: "access-unavailable" };
  assert.equal((await subject.service().link(request)).reason, "access-unavailable");
  subject.control.observation = undefined;

  const absent = await subject.service().link(request);

  assert.equal(absent.state, "pending");
  assert.equal(absent.reason, "membership-uncertain");
  assert.equal(absent.operationId, attempted.operationId);
  assert.equal(subject.calls.filter(call => call === "add").length, 1);
});

test("a replaced hosted item and newly signed revision cannot overwrite the recorded intent or resend add", async t => {
  const subject = await fixture(t);
  await subject.grant();
  const result = await subject.service().link(request);
  assert.equal(result.state, "linked");
  subject.control.membership = { ...item, itemNodeId: "PVTI_replacement" };
  assert.equal((await subject.service().link(request)).reason, "membership-drift");
  const changed = { ...checkpoint, head: "d".repeat(40) };
  await subject.grant({ checkpoint: changed }, "project-grant-2");

  const rewritten = await subject.service().link({ ...request, checkpoint: changed, grantId: "project-grant-2" });

  assert.equal(rewritten.reason, "binding-drift");
  assert.equal(rewritten.operationId, result.operationId);
  assert.equal(subject.calls.filter(call => call === "add").length, 1);
});
