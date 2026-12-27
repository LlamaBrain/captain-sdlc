import assert from "node:assert/strict";
import test from "node:test";
import type { GitHubInvocation } from "../src/github-host-transport.js";
import { createGitHubNativeProjectReader, type GitHubNativeProjectRequest } from "../src/github-native-project.js";

const repository = { id: 141, fullName: "Fixture/Captain" };
const issue = { repositoryId: repository.id, number: 26, nodeId: "I_fixture_issue_26" };
const project = { ownerType: "organization", ownerLogin: "Fixture", number: 5, nodeId: "PVT_fixture_5", visibility: "private",
  statusField: { nodeId: "PVTSSF_fixture_status", name: "Status", allowedOptionIds: ["allowed01"] } } as const;
const request: GitHubNativeProjectRequest = { repository, repositoryVisibility: "public", issue, project };
const projectObject = { id: project.nodeId, number: project.number, public: false };
const issueObject = { __typename: "Issue", id: issue.nodeId, number: issue.number,
  repository: { databaseId: repository.id, nameWithOwner: repository.fullName, visibility: "PUBLIC" } };
const item = { id: "PVTI_fixture_26", isArchived: true, project: { id: project.nodeId } };
const differentItem = { id: "PVTI_other_item", isArchived: false, project: { id: "PVT_unrelated_project" } };
const field: { __typename: "ProjectV2SingleSelectField"; id: string; name: string } = {
  __typename: "ProjectV2SingleSelectField", id: project.statusField.nodeId, name: project.statusField.name,
};

function membership(nodes: (typeof differentItem | null)[], totalCount = nodes.length, cursor: string | null = null) {
  return { data: { projectOwner: { __typename: "Organization", login: project.ownerLogin, projectV2: projectObject },
    issue: { ...issueObject, projectItems: { totalCount, nodes, pageInfo: { hasNextPage: cursor !== null, endCursor: cursor } } } } };
}

function status(value: unknown = { __typename: "ProjectV2ItemFieldSingleSelectValue", optionId: "allowed01", field,
  name: "Provider label outside the selected projection" }) {
  return { data: { item: { __typename: "ProjectV2Item", id: item.id, isArchived: item.isArchived,
    content: issueObject, project: { ...projectObject, policyField: field }, status: value } } };
}

type Query = { query: string; variables: Record<string, unknown> };
function fixture(responses: unknown[]) {
  const calls: Query[] = [];
  const invoke: GitHubInvocation = async (args, stdin) => {
    assert.deepEqual(args, ["api", "graphql", "--hostname", "github.com", "--method", "POST", "--input", "-"]);
    assert.ok(stdin);
    const call = JSON.parse(stdin) as Query;
    assert.match(call.query, /^query CaptainProject/);
    assert.doesNotMatch(call.query, /\bmutation\b/);
    calls.push(call);
    assert.ok(calls.length <= responses.length, "unexpected extra provider query");
    return { stdout: JSON.stringify(responses[calls.length - 1]), exitCode: 0 };
  };
  return { calls, read: createGitHubNativeProjectReader(invoke) };
}

test("native Project observation requires explicit configuration before invoking gh", async () => {
  const { calls, read } = fixture([]);

  assert.deepEqual(await read(), { state: "disabled" });
  assert.deepEqual(await read({ ...request, project: undefined }), { state: "disabled" });
  assert.deepEqual(calls, []);
});

test("a complete exact issue connection proves archived membership and one allowlisted status", async () => {
  const { calls, read } = fixture([membership([differentItem], 2, "cursor-one"), membership([item], 2), status()]);

  assert.deepEqual(await read(request), { state: "linked", projectNodeId: project.nodeId, projectVisibility: "private",
    itemNodeId: item.id, archived: true, status: { state: "observed", fieldNodeId: field.id, optionId: "allowed01" } });
  assert.match(calls[0].query, /projectOwner:\s*organization\(login:\s*\$owner\)/);
  assert.match(calls[0].query, /includeArchived:\s*true/);
  assert.equal(calls[0].variables.after, null);
  assert.equal(calls[1].variables.after, "cursor-one");
  assert.equal(calls[0].variables.issueId, issue.nodeId);
  assert.deepEqual(calls[2].variables, { itemId: item.id, fieldName: "Status" });
  assert.doesNotMatch(calls[0].query, /fieldValueByName|fieldValues/);
});

test("user-owned Projects verify their owner type, number and node ID", async () => {
  const response = membership([]);
  const personal = { ...project, ownerType: "user" } as const;
  const { calls, read } = fixture([{ data: { ...response.data,
    projectOwner: { ...response.data.projectOwner, __typename: "User" } } }]);

  assert.deepEqual(await read({ ...request, project: personal }), { state: "not-linked", projectNodeId: project.nodeId,
    projectVisibility: "private" });
  assert.match(calls[0].query, /projectOwner:\s*user\(login:\s*\$owner\)/);
  assert.equal(calls[0].variables.projectNumber, project.number);
});

test("repository identity, repository visibility and Project visibility are independent gates", async () => {
  const input = membership([]);
  const scenarios = [
    { data: { ...input.data, issue: { ...input.data.issue, repository: { ...issueObject.repository, databaseId: 142 } } } },
    { data: { ...input.data, issue: { ...input.data.issue, repository: { ...issueObject.repository, visibility: "PRIVATE" } } } },
    { data: { ...input.data, projectOwner: { ...input.data.projectOwner, projectV2: { ...projectObject, public: true } } } },
  ];
  for (const [index, reason] of ["repository-mismatch", "repository-visibility-mismatch", "project-visibility-mismatch"].entries()) {
    const { read } = fixture([scenarios[index]]);
    assert.deepEqual(await read(request), { state: "blocked", reason });
  }
});

test("substituted Project and issue nodes fail closed despite matching human-facing numbers", async () => {
  const input = membership([]);
  const foreignProject = { data: { ...input.data, projectOwner: { ...input.data.projectOwner,
    projectV2: { ...projectObject, id: "PVT_replacement" } } } };
  const foreignIssue = { data: { ...input.data, issue: { ...input.data.issue, id: "I_replacement" } } };

  assert.deepEqual(await fixture([foreignProject]).read(request), { state: "blocked", reason: "project-mismatch" });
  assert.deepEqual(await fixture([foreignIssue]).read(request), { state: "blocked", reason: "issue-mismatch" });
});

test("partial GraphQL data and unavailable Project scopes never imply an absent link", async () => {
  const input = membership([]);
  const denied = { ...input, errors: [{ type: "FORBIDDEN", message: "Provider text must not leak" }] };
  const partial = { ...input, errors: [{ type: "INTERNAL", message: "Provider text must not leak" }] };
  const projectMissing = { data: { ...input.data, projectOwner: { ...input.data.projectOwner, projectV2: null } } };

  assert.deepEqual(await fixture([denied]).read(request), { state: "pending", reason: "access-unavailable" });
  assert.deepEqual(await fixture([partial]).read(request), { state: "pending", reason: "partial-response" });
  assert.deepEqual(await fixture([projectMissing]).read(request), { state: "pending", reason: "access-unavailable" });
});

test("a rate-limited response keeps the Project pending without retrying or exposing provider text", async () => {
  let calls = 0;
  const read = createGitHubNativeProjectReader(async () => {
    calls++;
    return { stdout: JSON.stringify({ message: "API rate limit exceeded. Provider context is private." }), exitCode: 1 };
  });

  assert.deepEqual(await read(request), { state: "pending", reason: "rate-limited" });
  assert.equal(calls, 1);
});

test("pagination refuses truncation, repeated cursors, hidden nodes and ambiguous membership", async () => {
  const wrongCount = membership([item], 2);
  const repeating = [membership([differentItem], 3, "repeated"), membership([item], 3, "repeated")];
  const hiddenNode = membership([null]);
  const overBudget = membership([item], 100_000, "continues");
  const duplicateMembership = membership([item, { ...item, id: "PVTI_other_copy" }]);

  for (const pages of [[wrongCount], repeating, [hiddenNode], [overBudget]]) {
    assert.deepEqual(await fixture(pages).read(request), { state: "pending", reason: "partial-listing" });
  }
  assert.deepEqual(await fixture([duplicateMembership]).read(request), { state: "blocked", reason: "ambiguous-membership" });
});

test("membership needs no status query unless an exact field is opted in", async () => {
  const { calls, read } = fixture([membership([item])]);

  const observed = await read({ ...request, project: { ...project, statusField: undefined } });

  assert.equal(observed.state, "linked");
  assert.deepEqual(observed.status, { state: "not-configured" });
  assert.equal(calls.length, 1);
});

test("unapproved options and same-name replacement fields leave the item linked without projecting provider values", async () => {
  const unapproved = status({ __typename: "ProjectV2ItemFieldSingleSelectValue", optionId: "unapproved01", field });
  const replacementField = status();
  replacementField.data.item.project.policyField = { ...field, id: "PVTSSF_replacement" };
  const unset = status(null);

  for (const [response, expected] of [
    [unapproved, { state: "unavailable", reason: "option-not-allowed" }],
    [replacementField, { state: "unavailable", reason: "field-mismatch" }],
    [unset, { state: "unset", fieldNodeId: field.id }],
  ] as const) {
    const result = await fixture([membership([item]), response]).read(request);
    assert.equal(result.state, "linked");
    assert.deepEqual(result.status, expected);
  }
});

test("reobserving a different issue from the selected Project item exposes membership drift", async () => {
  const response = status();
  response.data.item.content = { ...issueObject, id: "I_drifted" };

  assert.deepEqual(await fixture([membership([item]), response]).read(request), { state: "blocked", reason: "issue-mismatch" });
});
