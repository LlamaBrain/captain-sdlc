import { createHash, randomBytes } from "node:crypto";
import { putAuthorizedOnceExact, readAuthorizedReadOnly } from "./authority.js";
import type { GitHubNativeProjectObservation, GitHubNativeProjectRequest, GitHubNativeProjectSelection } from "./github-native-project.js";
import type { HostedRepository } from "./hosted-squash.js";
import type { IssuePublicationCheckpoint } from "./issue-publication.js";
import type { IssueIdentity } from "./task-association.js";

type Project = Omit<GitHubNativeProjectSelection, "statusField">;
export type ProjectMembershipScope = {
  repository: HostedRepository;
  repositoryVisibility: "public" | "private";
  taskId: string;
  targetRef: string;
  issue: IssueIdentity;
  project: Project;
};

export type ProjectMembershipGrant = {
  schemaVersion: 1;
  scope: ProjectMembershipScope;
  checkpoint: IssuePublicationCheckpoint;
  actorId: number;
};

export type ProjectMembershipRequest = {
  mode?: "local-only" | "repository-native";
  scope: ProjectMembershipScope;
  checkpoint: IssuePublicationCheckpoint;
  grantId: string;
};

type ProjectMutationBinding = { scope: ProjectMembershipScope; actorId: number };
export interface ProjectMembershipHost {
  readActor(): Promise<number>;
  observe(request: GitHubNativeProjectRequest): Promise<GitHubNativeProjectObservation>;
  /** Verify the acting account and the exact Project's current update permission. */
  canAdd(input: ProjectMutationBinding): Promise<boolean>;
  /** Revalidate the binding and send one addProjectV2ItemById, without retrying an uncertain response. */
  addProjectV2ItemById(input: ProjectMutationBinding & { clientMutationId: string }): Promise<void>;
}

export interface ProjectMembershipDependencies {
  host: ProjectMembershipHost;
  /** Verify current local ownership, signed grant liveness, and the exact clean checkpoint. */
  verifyCheckpoint(request: Readonly<ProjectMembershipRequest>): Promise<boolean>;
}

type MembershipState = "local-only" | "awaiting-verification" | "denied" | "pending" | "blocked" | "linked";
export type ProjectMembershipResult = {
  state: MembershipState;
  operationId?: string;
  reason?: string;
  itemNodeId?: string;
  archived?: boolean;
  source?: "preexisting" | "readback";
};

type MembershipAttempt = ProjectMembershipGrant & {
  operationId: string;
  grantId: string;
  grantSha256: string;
  priorItemNodeId: string | null;
  clientMutationId: string;
};
type MembershipReceipt = { schemaVersion: 1; operationId: string; attemptSha256: string; itemNodeId: string };
type MembershipObservation = Extract<GitHubNativeProjectObservation, { state: "linked" | "not-linked" }>;

export const projectMembershipGrantBucket = "project-membership-grants";
export const projectMembershipAttemptBucket = "project-membership-attempts";
export const projectMembershipReceiptBucket = "project-membership-receipts";

const oid = /^(?!0{40}$)[a-f0-9]{40}$/;
const sha256 = /^[a-f0-9]{64}$/;
const nodeId = /^[A-Za-z0-9+/_=-]{1,256}$/;
const ownerName = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/;
const repoName = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/;
const branchRef = /^refs\/heads\/[A-Za-z0-9_-][A-Za-z0-9._-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9._-]*)*$/;

const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const positiveId = (value: number) => Number.isSafeInteger(value) && value > 0;
const validNodeId = (value: unknown): value is string => typeof value === "string" && nodeId.test(value);
const validVisibility = (value: unknown) => value === "public" || value === "private";

// One remote item links this issue and Project independent of task aliases, approvals and source revisions.
const scopedOperationId = (scope: ProjectMembershipScope) =>
  digest(["captain-project-membership-v1", scope.repository.id, scope.issue.nodeId, scope.project.nodeId]);

function sameScope(left: ProjectMembershipScope, right: ProjectMembershipScope): boolean {
  return left.repository.id === right.repository.id && left.repository.fullName === right.repository.fullName &&
    left.repositoryVisibility === right.repositoryVisibility && left.taskId === right.taskId && left.targetRef === right.targetRef &&
    left.issue.repositoryId === right.issue.repositoryId && left.issue.number === right.issue.number && left.issue.nodeId === right.issue.nodeId &&
    left.project.ownerType === right.project.ownerType && left.project.ownerLogin === right.project.ownerLogin &&
    left.project.number === right.project.number && left.project.nodeId === right.project.nodeId && left.project.visibility === right.project.visibility;
}

const sameCheckpoint = (left: IssuePublicationCheckpoint, right: IssuePublicationCheckpoint) =>
  left.head === right.head && left.tree === right.tree && left.commandSha256 === right.commandSha256;

class MembershipStop extends Error {
  constructor(readonly state: "blocked" | "denied" | "pending", readonly reason: string) { super(reason); }
}

function requireBinding(condition: unknown, reason: string): asserts condition {
  if (!condition) throw new MembershipStop("blocked", reason);
}

function exactScope({ repository, repositoryVisibility, taskId, targetRef, issue, project }: ProjectMembershipScope): ProjectMembershipScope {
  requireBinding(positiveId(repository.id) && repoName.test(repository.fullName) && !/\/(?:\.|\.\.)$/.test(repository.fullName) &&
    validVisibility(repositoryVisibility) && typeof taskId === "string" && taskId.trim() === taskId && taskId.length > 0 && taskId.length <= 512 &&
    !/[\x00-\x1f\x7f]/.test(taskId) && branchRef.test(targetRef) && !targetRef.includes("..") && !/\.(?:lock)?(?:\/|$)/.test(targetRef), "invalid-scope");
  requireBinding(issue.repositoryId === repository.id && positiveId(issue.number) && validNodeId(issue.nodeId), "invalid-issue");
  requireBinding((project.ownerType === "user" || project.ownerType === "organization") && ownerName.test(project.ownerLogin) &&
    positiveId(project.number) && project.number <= 0x7fffffff && validNodeId(project.nodeId) && validVisibility(project.visibility), "invalid-project");
  requireBinding(repositoryVisibility === "public" || project.visibility === "private", "visibility-separation");
  return { repository: { id: repository.id, fullName: repository.fullName }, repositoryVisibility, taskId, targetRef,
    issue: { repositoryId: issue.repositoryId, number: issue.number, nodeId: issue.nodeId },
    project: { ownerType: project.ownerType, ownerLogin: project.ownerLogin, number: project.number, nodeId: project.nodeId, visibility: project.visibility } };
}

function exactRequest(input: ProjectMembershipRequest): ProjectMembershipRequest {
  const { checkpoint, grantId } = input;
  const scope = exactScope(input.scope);
  requireBinding(oid.test(checkpoint.head) && oid.test(checkpoint.tree) && sha256.test(checkpoint.commandSha256) &&
    typeof grantId === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(grantId), "invalid-grant-or-checkpoint");
  return { mode: input.mode, grantId, scope,
    checkpoint: { head: checkpoint.head, tree: checkpoint.tree, commandSha256: checkpoint.commandSha256 } };
}

async function readSigned<T>(root: string, bucket: string, id: string): Promise<T | undefined> {
  try { return await readAuthorizedReadOnly<T>(root, bucket, id); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

function providerDenied(error: unknown): boolean {
  const status = (error as { status?: unknown } | null)?.status;
  return status === 401 || status === 403 || status === 404;
}

async function providerRead<T>(effect: () => Promise<T>): Promise<T> {
  try { return await effect(); }
  catch (error) {
    if (providerDenied(error)) throw new MembershipStop("denied", "provider-access-unavailable");
    throw new MembershipStop("pending", "provider-unavailable");
  }
}

/** Authorize an exact membership effect. Project field values remain human-owned observations. */
export class ProjectMembershipService {
  constructor(private readonly dataRoot: string, private readonly dependencies: ProjectMembershipDependencies) {}

  /** Recover the original signed attempt with a remote read only. */
  async reconcileScope(input: ProjectMembershipScope): Promise<ProjectMembershipResult | { state: "unassociated"; operationId?: never; itemNodeId?: never; archived?: never }> {
    let operationId: string | undefined;
    try {
      const scope = exactScope(input);
      operationId = scopedOperationId(scope);
      const attempt = await this.readAttempt(operationId);
      if (!attempt) return { state: "unassociated" };
      requireBinding(attempt.schemaVersion === 1 && attempt.operationId === operationId && sameScope(attempt.scope, scope) &&
        positiveId(attempt.actorId) && sha256.test(attempt.clientMutationId) &&
        (attempt.priorItemNodeId === null || validNodeId(attempt.priorItemNodeId)), "binding-drift");
      const grant = await readSigned<ProjectMembershipGrant>(this.dataRoot, projectMembershipGrantBucket, attempt.grantId);
      requireBinding(grant && grant.schemaVersion === 1 && digest(grant) === attempt.grantSha256 && sameScope(grant.scope, scope) &&
        sameCheckpoint(grant.checkpoint, attempt.checkpoint) && grant.actorId === attempt.actorId, "authority-unverified");
      return await this.reconcile(attempt);
    } catch (error) {
      if (error instanceof MembershipStop) return { state: error.state, operationId, reason: error.reason };
      return { state: "blocked", operationId, reason: "authority-unverified" };
    }
  }

  async link(input: ProjectMembershipRequest): Promise<ProjectMembershipResult> {
    if (input.mode !== "repository-native") return { state: "local-only" };

    let operationId: string | undefined;
    try {
      const request = exactRequest(input);
      const { scope, grantId, checkpoint } = request;
      operationId = scopedOperationId(scope);
      const grant = await readSigned<ProjectMembershipGrant>(this.dataRoot, projectMembershipGrantBucket, grantId);
      if (!grant) return { state: "denied", operationId, reason: "authorization-missing" };
      if (grant.schemaVersion !== 1 || !sameScope(grant.scope, scope) || !sameCheckpoint(grant.checkpoint, checkpoint) || !positiveId(grant.actorId)) {
        return { state: "denied", operationId, reason: "authorization-mismatch" };
      }

      const expected = { schemaVersion: 1 as const, operationId, scope, checkpoint, grantId,
        grantSha256: digest(grant), actorId: grant.actorId };
      const verifyAttempt = (attempt: MembershipAttempt) => {
        requireBinding(attempt.schemaVersion === 1 && attempt.operationId === operationId && sameScope(attempt.scope, scope) &&
          sameCheckpoint(attempt.checkpoint, checkpoint) && attempt.grantId === grantId && attempt.grantSha256 === expected.grantSha256 &&
          attempt.actorId === grant.actorId && sha256.test(attempt.clientMutationId) &&
          (attempt.priorItemNodeId === null || validNodeId(attempt.priorItemNodeId)), "binding-drift");
        return attempt;
      };

      const prior = await this.readAttempt(operationId);
      if (prior) return await this.reconcile(verifyAttempt(prior));

      if (!await this.dependencies.verifyCheckpoint(request)) return { state: "awaiting-verification", operationId, reason: "checkpoint-unverified" };
      await this.verifyActor(grant.actorId);
      let observation = await this.observe(scope);
      if (observation.state === "not-linked") {
        const canAdd = await providerRead(() => this.dependencies.host.canAdd({ scope, actorId: grant.actorId }));
        observation = await this.observe(scope);
        if (observation.state === "not-linked" && !canAdd) return { state: "denied", operationId, reason: "project-write-unavailable" };
      }
      if (observation.state === "not-linked" && !await this.dependencies.verifyCheckpoint(request)) {
        return { state: "awaiting-verification", operationId, reason: "checkpoint-unverified" };
      }

      const attempt: MembershipAttempt = { ...expected, clientMutationId: randomBytes(32).toString("hex"),
        priorItemNodeId: observation.state === "linked" ? observation.itemNodeId : null };
      // A unique client correlation makes this local put-once an exclusive dispatch claim. It is not a remote idempotency key.
      try { await putAuthorizedOnceExact(this.dataRoot, projectMembershipAttemptBucket, operationId, attempt); }
      catch (error) {
        const winner = await readSigned<MembershipAttempt>(this.dataRoot, projectMembershipAttemptBucket, operationId);
        if (!winner) throw error;
        return await this.reconcile(verifyAttempt(winner));
      }

      if (attempt.priorItemNodeId === null) {
        try { await this.dependencies.host.addProjectV2ItemById({ scope, actorId: grant.actorId, clientMutationId: attempt.clientMutationId }); }
        catch (error) {
          if (providerDenied(error)) return { state: "denied", operationId, reason: "provider-access-unavailable" };
          return { state: "pending", operationId, reason: "membership-uncertain" };
        }
      }
      return await this.reconcile(attempt);
    } catch (error) {
      if (error instanceof MembershipStop) return { state: error.state, operationId, reason: error.reason };
      return { state: "blocked", operationId, reason: "authority-unverified" };
    }
  }

  private async readAttempt(operationId: string) {
    let attempt = await readSigned<MembershipAttempt>(this.dataRoot, projectMembershipAttemptBucket, operationId);
    if (!attempt && await readSigned<MembershipReceipt>(this.dataRoot, projectMembershipReceiptBucket, operationId)) {
      attempt = await readSigned<MembershipAttempt>(this.dataRoot, projectMembershipAttemptBucket, operationId);
      requireBinding(attempt, "authority-unverified");
    }
    return attempt;
  }

  private async verifyActor(expected: number) {
    const actor = await providerRead(() => this.dependencies.host.readActor());
    if (actor !== expected) throw new MembershipStop("denied", "actor-mismatch");
  }

  private async observe({ repository, repositoryVisibility, issue, project }: ProjectMembershipScope): Promise<MembershipObservation> {
    const observed = await providerRead(() => this.dependencies.host.observe({ repository, repositoryVisibility, issue, project }));
    if (observed.state !== "linked" && observed.state !== "not-linked") {
      if (observed.state === "disabled") throw new MembershipStop("pending", "project-read-unavailable");
      throw new MembershipStop(observed.state, observed.reason);
    }
    requireBinding(observed.projectNodeId === project.nodeId && observed.projectVisibility === project.visibility, "project-mismatch");
    if (observed.state === "linked") {
      requireBinding(validNodeId(observed.itemNodeId) && typeof observed.archived === "boolean", "membership-drift");
    }
    return observed;
  }

  private async reconcile(attempt: MembershipAttempt): Promise<ProjectMembershipResult> {
    const { operationId, scope, actorId, priorItemNodeId } = attempt;
    await this.verifyActor(actorId);
    const attemptSha256 = digest(attempt);
    const receipt = await readSigned<MembershipReceipt>(this.dataRoot, projectMembershipReceiptBucket, operationId);
    if (receipt) {
      requireBinding(receipt.schemaVersion === 1 && receipt.operationId === operationId && receipt.attemptSha256 === attemptSha256 &&
        validNodeId(receipt.itemNodeId) && (priorItemNodeId === null || receipt.itemNodeId === priorItemNodeId), "authority-unverified");
    }
    const expectedItem = receipt?.itemNodeId ?? priorItemNodeId;
    const observed = await this.observe(scope);
    if (observed.state === "not-linked") {
      requireBinding(expectedItem === null, "membership-drift");
      return { state: "pending", operationId, reason: "membership-uncertain" };
    }
    requireBinding(expectedItem === null || observed.itemNodeId === expectedItem, "membership-drift");
    if (!receipt) {
      await putAuthorizedOnceExact<MembershipReceipt>(this.dataRoot, projectMembershipReceiptBucket, operationId,
        { schemaVersion: 1, operationId, attemptSha256, itemNodeId: observed.itemNodeId });
    }
    return { state: "linked", operationId, itemNodeId: observed.itemNodeId, archived: observed.archived,
      source: priorItemNodeId === null ? "readback" : "preexisting" };
  }
}
