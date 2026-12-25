import type { GitHubInvocation } from "./github-host-transport.js";
import type { GitHubNativeProjectObservation, GitHubNativeProjectRequest } from "./github-native-project.js";
import type { ProjectMembershipHost, ProjectMembershipScope } from "./project-membership.js";

type JsonObject = Record<string, unknown>;
type PermissionInput = Parameters<ProjectMembershipHost["canAdd"]>[0];
type ErrorKind = "read" | "refused" | "indeterminate";

type GitHubProjectMembershipDependencies = {
  invoke: GitHubInvocation;
  readActor(): Promise<number>;
  readProject(input: GitHubNativeProjectRequest): Promise<GitHubNativeProjectObservation>;
};

export class GitHubProjectMembershipError extends Error {
  constructor(readonly kind: ErrorKind, message: string, readonly status?: number) {
    super(message);
    this.name = "GitHubProjectMembershipError";
  }
}

const ownerName = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/;
const repoName = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/;
const nodeId = /^[A-Za-z0-9+/_=-]{1,256}$/;
const correlation = /^[a-f0-9]{64}$/;
const maxResponseBytes = 1024 * 1024;
const accessStatuses = new Set([401, 403, 404]);
const requestRefusals = new Set([400, 422, 429]);
const graphqlAccess = new Map<string, number>([["FORBIDDEN", 403], ["INSUFFICIENT_SCOPES", 403], ["NOT_FOUND", 404], ["UNAUTHORIZED", 401]]);

function permissionQuery(ownerType: ProjectMembershipScope["project"]["ownerType"]) {
  return `query CaptainProjectMembershipPermission($owner: String!, $projectNumber: Int!) {
    viewer { databaseId }
    projectOwner: ${ownerType === "organization" ? "organization" : "user"}(login: $owner) {
      __typename login projectV2(number: $projectNumber) { id number public closed viewerCanUpdate }
    }
  }`;
}

const addQuery = `mutation CaptainAddProjectV2Item($input: AddProjectV2ItemByIdInput!) {
  addProjectV2ItemById(input: $input) {
    clientMutationId
    item {
      __typename id isArchived
      project { id number public }
      content { __typename ... on Issue { id number repository { databaseId nameWithOwner visibility } } }
    }
  }
}`;

function record(value: unknown): JsonObject | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : undefined;
}

function validId(value: unknown): value is string {
  return typeof value === "string" && nodeId.test(value);
}

function numberId(value: number): boolean { return Number.isSafeInteger(value) && value > 0; }

function requireBinding(condition: unknown, message: string, status?: number): asserts condition {
  if (!condition) throw new GitHubProjectMembershipError("refused", message, status);
}

function exactBinding({ scope, actorId }: PermissionInput): PermissionInput {
  const { repository, repositoryVisibility, issue, project, taskId, targetRef } = scope;
  requireBinding(numberId(actorId), "Invalid authenticated actor for Project membership.");
  requireBinding(numberId(repository.id) && typeof repository.fullName === "string" && repoName.test(repository.fullName) &&
    !/\/(?:\.|\.\.)$/.test(repository.fullName) && (repositoryVisibility === "private" || repositoryVisibility === "public") &&
    issue.repositoryId === repository.id && numberId(issue.number) && validId(issue.nodeId), "Invalid exact GitHub repository or issue.");
  requireBinding((project.ownerType === "organization" || project.ownerType === "user") && typeof project.ownerLogin === "string" &&
    ownerName.test(project.ownerLogin) && numberId(project.number) && project.number <= 0x7fffffff && validId(project.nodeId) &&
    (project.visibility === "private" || project.visibility === "public"), "Invalid exact GitHub Project.");
  requireBinding(repositoryVisibility === "public" || project.visibility === "private", "GitHub repository and Project visibility do not authorize this link.");
  return { actorId, scope: { repository: { id: repository.id, fullName: repository.fullName }, repositoryVisibility,
    issue: { repositoryId: issue.repositoryId, number: issue.number, nodeId: issue.nodeId }, taskId, targetRef,
    project: { ownerType: project.ownerType, ownerLogin: project.ownerLogin, number: project.number,
      nodeId: project.nodeId, visibility: project.visibility } } };
}

function matchingProject(value: JsonObject | undefined, selection: ProjectMembershipScope["project"]): value is JsonObject {
  return !!value && value.id === selection.nodeId && value.number === selection.number && value.public === (selection.visibility === "public");
}

function graphqlErrorStatus(value: unknown): number | undefined {
  const error = record(value);
  const extensions = record(error?.extensions);
  const type = error?.type ?? extensions?.type ?? extensions?.code;
  if (typeof type !== "string") return undefined;
  return graphqlAccess.get(type);
}

async function graphql(invoke: GitHubInvocation, query: string, variables: JsonObject, mutating: boolean) {
  const failureKind = mutating ? "indeterminate" : "read";
  const failureMessage = mutating ? "GitHub Project add outcome is unverified. Reconcile the signed attempt before proceeding."
    : "GitHub Project permission could not be verified.";
  let response: Awaited<ReturnType<GitHubInvocation>>;
  try {
    response = await invoke(["api", "graphql", "--hostname", "github.com", "--method", "POST", "--include", "--input", "-"],
      JSON.stringify({ query, variables }));
  } catch { throw new GitHubProjectMembershipError(failureKind, failureMessage); }

  const head = /^HTTP\/\d+(?:\.\d+)?[ \t]+(\d{3})[^\r\n]*\r?\n/.exec(response.stdout);
  const separator = /\r?\n\r?\n/.exec(response.stdout);
  if (!head || !separator || Buffer.byteLength(response.stdout) > maxResponseBytes) {
    throw new GitHubProjectMembershipError(failureKind, failureMessage);
  }
  const status = Number(head[1]);
  if (accessStatuses.has(status) || requestRefusals.has(status)) {
    throw new GitHubProjectMembershipError("refused", "GitHub refused the exact Project request.", status);
  }
  if (status !== 200) throw new GitHubProjectMembershipError(failureKind, failureMessage, status);

  let envelope: JsonObject | undefined;
  try { envelope = record(JSON.parse(response.stdout.slice(separator.index + separator[0].length))); }
  catch { throw new GitHubProjectMembershipError(failureKind, failureMessage, status); }
  const errors = envelope?.errors;
  if (errors !== undefined && (!Array.isArray(errors) || errors.length > 0)) {
    if (Array.isArray(errors) && (!mutating || envelope?.data == null)) {
      const statuses = errors.map(graphqlErrorStatus);
      const refused = statuses[0];
      if (refused && statuses.every(code => code === refused)) {
        throw new GitHubProjectMembershipError("refused", "GitHub denied access to the exact Project request.", refused);
      }
    }
    throw new GitHubProjectMembershipError(failureKind, failureMessage, status);
  }
  const data = record(envelope?.data);
  if (response.exitCode !== 0 || !data) throw new GitHubProjectMembershipError(failureKind, failureMessage, status);
  return data;
}

function verifyResponse(value: unknown, scope: ProjectMembershipScope, clientMutationId: string) {
  const result = record(value);
  const item = record(result?.item);
  const content = record(item?.content);
  const repository = record(content?.repository);
  if (result?.clientMutationId !== clientMutationId || item?.__typename !== "ProjectV2Item" || !validId(item.id) ||
      typeof item.isArchived !== "boolean" || !matchingProject(record(item.project), scope.project) ||
      content?.__typename !== "Issue" || content.id !== scope.issue.nodeId || content.number !== scope.issue.number ||
      repository?.databaseId !== scope.repository.id || repository.nameWithOwner !== scope.repository.fullName ||
      repository.visibility !== scope.repositoryVisibility.toUpperCase()) {
    throw new GitHubProjectMembershipError("indeterminate", "GitHub Project add response did not verify the correlation and exact issue item.", 200);
  }
}

export function createGitHubProjectMembershipHost(dependencies: GitHubProjectMembershipDependencies): ProjectMembershipHost {
  async function verifyActor(expected: number) {
    let actor: number;
    try { actor = await dependencies.readActor(); }
    catch (error) {
      const status = (error as { status?: unknown } | null)?.status;
      if (typeof status === "number" && accessStatuses.has(status)) {
        throw new GitHubProjectMembershipError("refused", "GitHub actor access is unavailable.", status);
      }
      throw new GitHubProjectMembershipError("read", "GitHub actor could not be verified.");
    }
    requireBinding(actor === expected, "GitHub authenticated actor differs from the signed Project actor.", 403);
  }

  async function checkPermission({ scope, actorId }: PermissionInput) {
    await verifyActor(actorId);
    const selection = scope.project;
    const data = await graphql(dependencies.invoke, permissionQuery(selection.ownerType),
      { owner: selection.ownerLogin, projectNumber: selection.number }, false);
    requireBinding(record(data.viewer)?.databaseId === actorId, "GitHub GraphQL viewer differs from the signed Project actor.", 403);
    const owner = record(data.projectOwner);
    requireBinding(owner?.__typename === (selection.ownerType === "organization" ? "Organization" : "User") &&
      owner.login === selection.ownerLogin, "GitHub Project owner differs from the approved owner.");
    const project = record(owner.projectV2);
    requireBinding(matchingProject(project, selection), "GitHub Project identity or visibility differs from the approved Project.");
    if (typeof project.viewerCanUpdate !== "boolean" || typeof project.closed !== "boolean") {
      throw new GitHubProjectMembershipError("read", "GitHub did not provide the current Project permission and state.");
    }
    return project.viewerCanUpdate && !project.closed;
  }

  return {
    readActor: () => dependencies.readActor(),
    observe: input => dependencies.readProject(input),
    canAdd: async input => checkPermission(exactBinding(input)),
    async addProjectV2ItemById(input) {
      const { clientMutationId } = input;
      requireBinding(typeof clientMutationId === "string" && correlation.test(clientMutationId), "Invalid signed Project add correlation.");
      const binding = exactBinding(input);
      const { scope, actorId } = binding;
      requireBinding(await checkPermission(binding), "GitHub Project update permission is unavailable or the Project is closed.", 403);

      const { repository, repositoryVisibility, issue, project } = scope;
      const observed = await dependencies.readProject({ repository: { ...repository }, repositoryVisibility,
        issue: { ...issue }, project: { ...project } });
      requireBinding(observed.state === "linked" || observed.state === "not-linked", "Exact GitHub Project membership could not be verified before adding.");
      requireBinding(observed.projectNodeId === project.nodeId && observed.projectVisibility === project.visibility,
        "Observed GitHub Project identity or visibility differs from the approved Project.");
      if (observed.state === "linked") {
        requireBinding(validId(observed.itemNodeId) && typeof observed.archived === "boolean", "Existing GitHub Project item is unverified.");
        return;
      }
      await verifyActor(actorId);

      const data = await graphql(dependencies.invoke, addQuery,
        { input: { projectId: project.nodeId, contentId: issue.nodeId, clientMutationId } }, true);
      verifyResponse(data.addProjectV2ItemById, scope, clientMutationId);
    },
  };
}
