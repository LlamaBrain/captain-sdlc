import assert from "node:assert/strict";
import test from "node:test";
import type { GitHubInvocation } from "../src/github-host-transport.js";
import type { GitHubNativeProjectObservation, GitHubNativeProjectRequest } from "../src/github-native-project.js";
import type { ProjectMembershipScope } from "../src/project-membership.js";
import { createGitHubProjectMembershipHost, GitHubProjectMembershipError } from "../src/project-membership-github.js";

const owner = "Fixture";
const actorId = 718;
const project = { ownerType: "organization", ownerLogin: owner, number: 5, nodeId: "PVT_fixture_5", visibility: "private" } as const;
const repository = { id: 392, fullName: "Fixture/Captain" };
const issue = { repositoryId: repository.id, number: 32, nodeId: "I_fixture_32" };
const scope: ProjectMembershipScope = { repository, repositoryVisibility: "public", issue, project,
  taskId: "project-task-32", targetRef: "refs/heads/dev" };
const clientMutationId = "d".repeat(64);
const request = { scope, actorId, clientMutationId };
const projectSelection = { projectNodeId: project.nodeId, projectVisibility: project.visibility };
const projectObject: { id: string; number: number; public: boolean } = { id: project.nodeId, number: project.number, public: false };
const issueObject = { __typename: "Issue", id: issue.nodeId, number: issue.number,
  repository: { databaseId: repository.id, nameWithOwner: repository.fullName, visibility: "PUBLIC" } };
const item = { __typename: "ProjectV2Item", id: "PVTI_fixture_32", isArchived: false, project: projectObject, content: issueObject };

type GraphqlRequest = { query: string; variables: Record<string, unknown> };
type Response = { status: number; body: unknown; exitCode?: number };
const permission = () => ({ data: { viewer: { databaseId: actorId }, projectOwner: { __typename: "Organization", login: owner,
  projectV2: { ...projectObject, viewerCanUpdate: true, closed: false } } } });
const accepted = () => ({ data: { addProjectV2ItemById: { clientMutationId, item } } });

function fixture(options: {
  actors?: number[];
  onActor?: (index: number) => void;
  permission?: unknown;
  observation?: GitHubNativeProjectObservation;
  response?: Response | Error;
} = {}) {
  const events: string[] = [];
  const requests: GraphqlRequest[] = [];
  const observations: (GitHubNativeProjectRequest | undefined)[] = [];
  const invoke: GitHubInvocation = async (args, stdin) => {
    assert.deepEqual(args, ["api", "graphql", "--hostname", "github.com", "--method", "POST", "--include", "--input", "-"]);
    assert.ok(stdin);
    const operation = JSON.parse(stdin) as GraphqlRequest;
    requests.push(operation);
    let reply: Response | Error;
    if (operation.query.startsWith("query CaptainProjectMembershipPermission")) {
      events.push("permission");
      reply = { status: 200, body: options.permission ?? permission() };
    } else {
      assert.match(operation.query, /^mutation CaptainAddProjectV2Item\b/);
      events.push("add");
      reply = options.response ?? { status: 200, body: accepted() };
    }
    if (reply instanceof Error) throw reply;
    return { stdout: `HTTP/2 ${reply.status} Fixture\r\n\r\n${JSON.stringify(reply.body)}`, exitCode: reply.exitCode ?? 0 };
  };
  let actorRead = 0;
  const host = createGitHubProjectMembershipHost({ invoke,
    async readActor() {
      events.push("actor");
      const index = actorRead++;
      options.onActor?.(index);
      return options.actors?.[index] ?? actorId;
    },
    async readProject(input) {
      events.push("observe");
      observations.push(input);
      return options.observation ?? { state: "not-linked", ...projectSelection };
    },
  });
  return { host, requests, observations, events };
}

test("Project add permission uses exact GraphQL viewer and canonical owner, number, node and visibility", async () => {
  const allowed = fixture();
  assert.equal(await allowed.host.canAdd(request), true);
  assert.deepEqual(allowed.events, ["actor", "permission"]);
  assert.deepEqual(allowed.requests[0].variables, { owner, projectNumber: project.number });
  assert.match(allowed.requests[0].query, /projectOwner:\s*organization\(login:\s*\$owner\)/);
  assert.match(allowed.requests[0].query, /viewer\s*\{\s*databaseId\s*\}/);
  assert.match(allowed.requests[0].query, /\bviewerCanUpdate\b/);

  const personal = permission();
  personal.data.projectOwner.__typename = "User";
  personal.data.projectOwner.projectV2.viewerCanUpdate = false;
  const denied = fixture({ permission: personal });
  assert.equal(await denied.host.canAdd({ ...request, scope: { ...scope, project: { ...project, ownerType: "user" } } }), false);
  assert.match(denied.requests[0].query, /projectOwner:\s*user\(login:\s*\$owner\)/);
});

test("scope validation refuses a foreign issue or a private issue targeting a public Project before host calls", async () => {
  for (const invalid of [
    { ...scope, issue: { ...issue, repositoryId: repository.id + 1 } },
    { ...scope, repositoryVisibility: "private" as const, project: { ...project, visibility: "public" as const } },
  ]) {
    const subject = fixture();
    await assert.rejects(() => subject.host.addProjectV2ItemById({ ...request, scope: invalid }), { kind: "refused" });
    assert.deepEqual(subject.events, []);
  }
});

test("actor, owner, Project node, Project number and visibility drift refuse a mutation", async () => {
  const foreignViewer = permission();
  foreignViewer.data.viewer.databaseId++;
  const foreignOwner = permission();
  foreignOwner.data.projectOwner.login = "Other";
  const otherProject = permission();
  otherProject.data.projectOwner.projectV2.id = "PVT_replacement";
  const otherNumber = permission();
  otherNumber.data.projectOwner.projectV2.number++;
  const publicProject = permission();
  publicProject.data.projectOwner.projectV2.public = true;
  const readOnly = permission();
  readOnly.data.projectOwner.projectV2.viewerCanUpdate = false;
  const closed = permission();
  closed.data.projectOwner.projectV2.closed = true;
  for (const subject of [fixture({ actors: [actorId + 1] }), ...[foreignViewer, foreignOwner, otherProject,
    otherNumber, publicProject, readOnly, closed].map(permission => fixture({ permission }))]) {
    await assert.rejects(() => subject.host.addProjectV2ItemById(request), { kind: "refused" });
    assert.ok(!subject.events.includes("add"));
  }
});

test("the adapter sends one fixed add mutation after fresh actor, permission and exact issue reads", async () => {
  const subject = fixture();
  await subject.host.addProjectV2ItemById(request);

  assert.deepEqual(subject.events, ["actor", "permission", "observe", "actor", "add"]);
  assert.deepEqual(subject.observations, [{ repository, repositoryVisibility: scope.repositoryVisibility, issue, project }]);
  assert.deepEqual(subject.requests[1].variables, { input: { projectId: project.nodeId, contentId: issue.nodeId, clientMutationId } });
  assert.match(subject.requests[1].query, /addProjectV2ItemById\(input:\s*\$input\)/);
  assert.doesNotMatch(subject.requests[1].query, /updateProjectV2ItemFieldValue|clearProjectV2ItemFieldValue|fieldValues/);
});

test("asynchronous reads cannot change the caller's approved issue and Project mutation inputs", async () => {
  const changingScope: ProjectMembershipScope = { ...scope, project: { ...project }, issue: { ...issue } };
  const subject = fixture({ onActor: index => {
    if (index !== 0) return;
    changingScope.project.number = 9;
    changingScope.issue.nodeId = "I_changed_during_read";
  } });

  await subject.host.addProjectV2ItemById({ ...request, scope: changingScope });

  assert.deepEqual(subject.requests[0].variables, { owner, projectNumber: project.number });
  assert.deepEqual(subject.requests[1].variables, { input: { projectId: project.nodeId, contentId: issue.nodeId, clientMutationId } });
});

test("an existing archived item skips add, while partial membership and changed actor stop dispatch", async () => {
  const archived = fixture({ observation: { state: "linked", ...projectSelection, itemNodeId: item.id,
    archived: true, status: { state: "not-configured" } } });
  await archived.host.addProjectV2ItemById(request);
  assert.ok(!archived.events.includes("add"));

  const partial = fixture({ observation: { state: "pending", reason: "partial-listing" } });
  const actorDrift = fixture({ actors: [actorId, actorId + 1] });
  const visibilityDrift = fixture({ observation: { state: "not-linked", ...projectSelection, projectVisibility: "public" } });
  for (const subject of [partial, actorDrift, visibilityDrift]) {
    await assert.rejects(() => subject.host.addProjectV2ItemById(request), GitHubProjectMembershipError);
    assert.ok(!subject.events.includes("add"));
  }
});

test("HTTP and explicit GraphQL access refusals are distinguished from uncertain mutation results without retry", async () => {
  const accessError = { errors: [{ type: "FORBIDDEN", message: "Private provider edit denied" }] };
  const scenarios = [
    { response: { status: 403, body: accessError, exitCode: 1 }, kind: "refused", status: 403 },
    { response: { status: 200, body: accessError, exitCode: 1 }, kind: "refused", status: 403 },
    { response: { status: 503, body: { message: "Host unavailable" }, exitCode: 1 }, kind: "indeterminate", status: 503 },
    { response: { status: 200, body: { ...accepted(), ...accessError }, exitCode: 1 }, kind: "indeterminate", status: 200 },
    { response: new Error("Lost mutation response"), kind: "indeterminate", status: undefined },
  ];
  for (const { response, kind, status } of scenarios) {
    const subject = fixture({ response });
    await assert.rejects(() => subject.host.addProjectV2ItemById(request), (error: unknown) =>
      error instanceof GitHubProjectMembershipError && error.kind === kind && error.status === status &&
      !error.message.includes("Private provider"));
    assert.equal(subject.events.filter(event => event === "add").length, 1);
  }
});

test("a mismatched echo, item node or returned issue cannot make an add response conclusive", async () => {
  const result = accepted().data.addProjectV2ItemById;
  for (const value of [
    { ...result, clientMutationId: "e".repeat(64) },
    { ...result, item: { ...item, id: "" } },
    { ...result, item: { ...item, content: { ...issueObject, id: "I_replacement" } } },
    { ...result, item: { ...item, project: { ...projectObject, public: true } } },
  ]) {
    const subject = fixture({ response: { status: 200, body: { data: { addProjectV2ItemById: value } } } });
    await assert.rejects(() => subject.host.addProjectV2ItemById(request), { kind: "indeterminate", status: 200 });
    assert.equal(subject.events.filter(event => event === "add").length, 1);
  }
});
