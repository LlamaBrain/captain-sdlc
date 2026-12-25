import type { GitHubInvocation } from "./github-host-transport.js";
import type { HostedRepository } from "./hosted-squash.js";
import type { IssueIdentity } from "./task-association.js";

type Visibility = "public" | "private";

export type GitHubNativeProjectStatusField = { nodeId: string; name: string; allowedOptionIds: readonly string[] };
export type GitHubNativeProjectSelection = {
  ownerType: "user" | "organization";
  ownerLogin: string;
  number: number;
  nodeId: string;
  visibility: Visibility;
  statusField?: GitHubNativeProjectStatusField;
};

export type GitHubNativeProjectRequest = {
  repository: HostedRepository;
  repositoryVisibility: Visibility;
  issue: IssueIdentity;
  project?: GitHubNativeProjectSelection;
};

type ProjectSelection = { projectNodeId: string; projectVisibility: Visibility };
type ProjectStatus =
  | { state: "not-configured" }
  | { state: "unset"; fieldNodeId: string }
  | { state: "observed"; fieldNodeId: string; optionId: string }
  | { state: "unavailable"; reason: string };

export type GitHubNativeProjectObservation =
  | { state: "disabled" }
  | { state: "pending" | "blocked"; reason: string }
  | ({ state: "not-linked" } & ProjectSelection)
  | ({ state: "linked"; itemNodeId: string; archived: boolean; status: ProjectStatus } & ProjectSelection);

type JsonObject = Record<string, unknown>;
type Membership = { itemNodeId: string; archived: boolean };

const ownerPattern = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/;
const repoPattern = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/;
const idPattern = /^[A-Za-z0-9+/_=-]{1,256}$/;
const pageSize = 50;
const maxPages = 8;
const maxGraphqlBytes = 1024 * 1024;
const accessErrors = new Set(["FORBIDDEN", "UNAUTHORIZED", "INSUFFICIENT_SCOPES", "NOT_FOUND"]);

const issueIdentity = `__typename ... on Issue { id number repository { databaseId nameWithOwner visibility } }`;

function membershipQuery(ownerType: GitHubNativeProjectSelection["ownerType"]) {
  return `query CaptainProjectMembership($owner: String!, $projectNumber: Int!, $issueId: ID!, $after: String, $first: Int!) {
    projectOwner: ${ownerType === "organization" ? "organization" : "user"}(login: $owner) {
      __typename login projectV2(number: $projectNumber) { id number public }
    }
    issue: node(id: $issueId) {
      ${issueIdentity}
      ... on Issue {
        projectItems(first: $first, after: $after, includeArchived: true) {
          totalCount nodes { id isArchived project { id } } pageInfo { hasNextPage endCursor }
        }
      }
    }
  }`;
}

const statusQuery = `query CaptainProjectStatus($itemId: ID!, $fieldName: String!) {
  item: node(id: $itemId) {
    __typename
    ... on ProjectV2Item {
      id isArchived
      content { ${issueIdentity} }
      project {
        id number public
        policyField: field(name: $fieldName) {
          __typename ... on ProjectV2SingleSelectField { id name }
        }
      }
      status: fieldValueByName(name: $fieldName) {
        __typename
        ... on ProjectV2ItemFieldSingleSelectValue {
          optionId field { __typename ... on ProjectV2SingleSelectField { id name } }
        }
      }
    }
  }
}`;

class ProjectReadStop extends Error {
  constructor(readonly state: "blocked" | "pending", readonly reason: string) { super(reason); }
}

function record(value: unknown): JsonObject | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : undefined;
}

function isId(value: unknown): value is string {
  return typeof value === "string" && idPattern.test(value);
}

function requireMatch(condition: unknown, reason: string): asserts condition {
  if (!condition) throw new ProjectReadStop("blocked", reason);
}

function partialListing(): never {
  throw new ProjectReadStop("pending", "partial-listing");
}

function inaccessible(): never {
  throw new ProjectReadStop("pending", "access-unavailable");
}

function validate(input: GitHubNativeProjectRequest, project: GitHubNativeProjectSelection) {
  requireMatch((project.ownerType === "organization" || project.ownerType === "user") &&
    typeof project.ownerLogin === "string" && ownerPattern.test(project.ownerLogin) &&
    Number.isSafeInteger(project.number) && project.number > 0 && project.number <= 0x7fffffff && isId(project.nodeId) &&
    (project.visibility === "private" || project.visibility === "public"), "invalid-project-selection");
  requireMatch(Number.isSafeInteger(input.repository.id) && input.repository.id > 0 &&
    typeof input.repository.fullName === "string" && repoPattern.test(input.repository.fullName) && !/\/(?:\.|\.\.)$/.test(input.repository.fullName) &&
    (input.repositoryVisibility === "private" || input.repositoryVisibility === "public") && input.issue.repositoryId === input.repository.id &&
    Number.isSafeInteger(input.issue.number) && input.issue.number > 0 && isId(input.issue.nodeId), "invalid-issue-selection");
  const field = project.statusField;
  if (field) requireMatch(isId(field.nodeId) && typeof field.name === "string" && field.name.trim().length > 0 &&
    field.name.length <= 128 && !/[\x00-\x1f\x7f]/.test(field.name) && Array.isArray(field.allowedOptionIds) &&
    field.allowedOptionIds.length <= 100 && field.allowedOptionIds.every(isId), "invalid-status-field-selection");
}

async function graphql(invoke: GitHubInvocation, query: string, variables: JsonObject): Promise<JsonObject> {
  let response: Awaited<ReturnType<GitHubInvocation>>;
  try { response = await invoke(["api", "graphql", "--hostname", "github.com", "--method", "POST", "--input", "-"], JSON.stringify({ query, variables })); }
  catch { throw new ProjectReadStop("pending", "provider-unavailable"); }
  if (Buffer.byteLength(response.stdout) > maxGraphqlBytes) throw new ProjectReadStop("pending", "partial-response");

  let envelope: JsonObject | undefined;
  try { envelope = record(JSON.parse(response.stdout)); }
  catch { throw new ProjectReadStop("pending", response.exitCode === 0 ? "partial-response" : "provider-unavailable"); }
  if (typeof envelope?.message === "string" && /^API rate limit exceeded\b/i.test(envelope.message)) {
    throw new ProjectReadStop("pending", "rate-limited");
  }
  if (envelope?.errors !== undefined) {
    if (!Array.isArray(envelope.errors)) throw new ProjectReadStop("pending", "partial-response");
    const codes = envelope.errors.map(value => {
      const error = record(value);
      const extensions = record(error?.extensions);
      return error?.type ?? extensions?.type ?? extensions?.code;
    });
    if (codes.includes("RATE_LIMITED")) throw new ProjectReadStop("pending", "rate-limited");
    if (codes.some(code => typeof code === "string" && accessErrors.has(code))) inaccessible();
    if (envelope.errors.length > 0) throw new ProjectReadStop("pending", "partial-response");
  }
  if (response.exitCode !== 0) throw new ProjectReadStop("pending", "provider-unavailable");
  const data = record(envelope?.data);
  if (!data) throw new ProjectReadStop("pending", "partial-response");
  return data;
}

function verifyProject(value: unknown, selection: GitHubNativeProjectSelection): JsonObject {
  const project = record(value);
  if (!project) inaccessible();
  requireMatch(project.id === selection.nodeId && project.number === selection.number, "project-mismatch");
  requireMatch(project.public === (selection.visibility === "public"), "project-visibility-mismatch");
  return project;
}

function verifyIssue(value: unknown, input: GitHubNativeProjectRequest): JsonObject {
  const issue = record(value);
  if (!issue) inaccessible();
  requireMatch(issue.__typename === "Issue" && issue.id === input.issue.nodeId && issue.number === input.issue.number, "issue-mismatch");
  const repository = record(issue.repository);
  requireMatch(repository?.databaseId === input.repository.id && repository.nameWithOwner === input.repository.fullName, "repository-mismatch");
  requireMatch(repository.visibility === input.repositoryVisibility.toUpperCase(), "repository-visibility-mismatch");
  return issue;
}

async function readMembership(invoke: GitHubInvocation, input: GitHubNativeProjectRequest, selection: GitHubNativeProjectSelection) {
  const query = membershipQuery(selection.ownerType);
  const cursors = new Set<string>();
  const itemIds = new Set<string>();
  let total: number | undefined;
  let after: string | null = null;
  let selected: Membership | undefined;
  for (let page = 0; page < maxPages; page++) {
    const data = await graphql(invoke, query, { owner: selection.ownerLogin, projectNumber: selection.number,
      issueId: input.issue.nodeId, after, first: pageSize });
    const owner = record(data.projectOwner);
    if (!owner) inaccessible();
    requireMatch(owner.__typename === (selection.ownerType === "organization" ? "Organization" : "User") &&
      owner.login === selection.ownerLogin, "project-owner-mismatch");
    verifyProject(owner.projectV2, selection);
    const issue = verifyIssue(data.issue, input);
    const connection = record(issue.projectItems);
    const pageInfo = record(connection?.pageInfo);
    const count = connection?.totalCount;
    const nodes = connection?.nodes;
    if (!Array.isArray(nodes) || nodes.length > pageSize || !pageInfo || typeof pageInfo.hasNextPage !== "boolean" ||
        typeof count !== "number" || !Number.isSafeInteger(count) || count < 0 || count > maxPages * pageSize ||
        (total !== undefined && count !== total)) partialListing();
    total = count;

    for (const node of nodes) {
      const item = record(node);
      const projectId = record(item?.project)?.id;
      if (!item || !isId(item.id) || !isId(projectId) || typeof item.isArchived !== "boolean" || itemIds.has(item.id)) partialListing();
      itemIds.add(item.id);
      if (projectId === selection.nodeId) {
        requireMatch(!selected, "ambiguous-membership");
        selected = { itemNodeId: item.id, archived: item.isArchived };
      }
    }

    if (!pageInfo.hasNextPage) {
      if (itemIds.size !== count) partialListing();
      return selected;
    }
    const cursor = pageInfo.endCursor;
    if (itemIds.size >= count || nodes.length === 0 || typeof cursor !== "string" || cursor.length === 0 || cursor.length > 2048 || cursors.has(cursor)) partialListing();
    cursors.add(cursor);
    after = cursor;
  }
  return partialListing();
}

function sameField(value: unknown, policy: GitHubNativeProjectStatusField): boolean {
  const field = record(value);
  return field?.__typename === "ProjectV2SingleSelectField" && field.id === policy.nodeId && field.name === policy.name;
}

async function readStatus(invoke: GitHubInvocation, input: GitHubNativeProjectRequest, selection: GitHubNativeProjectSelection,
  item: Membership, policy: GitHubNativeProjectStatusField): Promise<ProjectStatus> {
  let data: JsonObject;
  try { data = await graphql(invoke, statusQuery, { itemId: item.itemNodeId, fieldName: policy.name }); }
  catch (error) {
    if (error instanceof ProjectReadStop && error.state === "pending") return { state: "unavailable", reason: error.reason };
    throw error;
  }
  const observed = record(data.item);
  if (!observed) inaccessible();
  requireMatch(observed.__typename === "ProjectV2Item" && observed.id === item.itemNodeId && observed.isArchived === item.archived,
    "membership-drift");
  verifyIssue(observed.content, input);
  const project = verifyProject(observed.project, selection);
  if (!sameField(project.policyField, policy)) return { state: "unavailable", reason: "field-mismatch" };
  if (observed.status === null) return { state: "unset", fieldNodeId: policy.nodeId };
  const status = record(observed.status);
  if (status?.__typename !== "ProjectV2ItemFieldSingleSelectValue" || !sameField(status.field, policy)) {
    return { state: "unavailable", reason: "field-mismatch" };
  }
  if (typeof status.optionId !== "string" || !policy.allowedOptionIds.includes(status.optionId)) {
    return { state: "unavailable", reason: "option-not-allowed" };
  }
  return { state: "observed", fieldNodeId: policy.nodeId, optionId: status.optionId };
}

/** Observations carry no lifecycle authority and never change Project membership or fields. */
export function createGitHubNativeProjectReader(invoke: GitHubInvocation) {
  return async (input?: GitHubNativeProjectRequest): Promise<GitHubNativeProjectObservation> => {
    const project = input?.project;
    if (!input || !project) return { state: "disabled" };
    try {
      validate(input, project);
      const selected = { projectNodeId: project.nodeId, projectVisibility: project.visibility };
      const item = await readMembership(invoke, input, project);
      if (!item) return { state: "not-linked", ...selected };
      const status = project.statusField ? await readStatus(invoke, input, project, item, project.statusField) : { state: "not-configured" as const };
      return { state: "linked", ...selected, ...item, status };
    } catch (error) {
      if (error instanceof ProjectReadStop) return { state: error.state, reason: error.reason };
      throw error;
    }
  };
}
