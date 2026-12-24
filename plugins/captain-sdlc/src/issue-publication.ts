import { createHash, randomBytes } from "node:crypto";
import { putAuthorizedOnceExact, readAuthorizedReadOnly } from "./authority.js";
import type { HostedRepository } from "./hosted-squash.js";
import type { IssueIdentity } from "./task-association.js";

type Visibility = "public" | "private";
export type IssuePublicationScope = { repository: HostedRepository; visibility: Visibility; taskId: string; targetRef: string };
export type IssuePublicationCheckpoint = { head: string; tree: string; commandSha256: string };
export type IssuePublicationText = { title: string; body: string };
export type IssuePublicationRequest = {
  mode?: "local-only" | "repository-native";
  scope: IssuePublicationScope;
  checkpoint: IssuePublicationCheckpoint;
  publicText: IssuePublicationText;
  grantId: string;
};
export type IssuePublicationGrant = {
  schemaVersion: 1;
  scope: IssuePublicationScope;
  checkpoint: IssuePublicationCheckpoint;
  actorId: number;
  textSha256: string;
};

type IssuePublicationContext = { repository: HostedRepository; visibility: Visibility; actorId: number };
export type PublishedIssue = IssuePublicationContext & IssuePublicationText & {
  number: number;
  nodeId: string;
  state: "open" | "closed";
};
export interface IssuePublicationHost {
  readContext(repository: HostedRepository): Promise<IssuePublicationContext>;
  /** Include all states and every possible match, including copied or malformed correlations. */
  listIssues(repository: HostedRepository, correlation: string): Promise<{ complete: boolean; issues: readonly PublishedIssue[] }>;
  readIssue(repository: HostedRepository, number: number): Promise<PublishedIssue>;
  createIssue(input: IssuePublicationContext & IssuePublicationText): Promise<void>;
}
export interface IssuePublicationDependencies {
  host: IssuePublicationHost;
  /** Check signed verification, active ownership, and the current exact clean checkpoint. */
  verifyCheckpoint(request: Readonly<IssuePublicationRequest>): Promise<boolean>;
}

type PublicationState = "local-only" | "awaiting-verification" | "pending" | "denied" | "offline" | "blocked" | "open" | "closed";
export type IssuePublicationResult = { state: PublicationState; operationId?: string; issue?: IssueIdentity; reason?: string };

type IssueAttempt = {
  schemaVersion: 1;
  operationId: string;
  scope: IssuePublicationScope;
  checkpoint: IssuePublicationCheckpoint;
  grantId: string;
  grantSha256: string;
  textSha256: string;
  actorId: number;
  correlation: string;
  publishedTextSha256: string;
};
type IssueReceipt = { schemaVersion: 1; operationId: string; attemptSha256: string; issue: IssueIdentity };

export const issuePublicationGrantBucket = "issue-publication-grants";
export const issuePublicationAttemptBucket = "issue-publication-attempts";
export const issuePublicationReceiptBucket = "issue-publication-receipts";

const oid = /^(?!0{40}$)[a-f0-9]{40}$/;
const sha256 = /^[a-f0-9]{64}$/;
const repoName = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/;
const targetRef = /^refs\/heads\/[A-Za-z0-9_-][A-Za-z0-9._-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9._-]*)*$/;
const nodeId = /^[A-Za-z0-9+/_=-]{1,256}$/;
const markerPrefix = "captain-issue-publication:";

const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const positiveId = (id: number) => Number.isSafeInteger(id) && id > 0;
const sameRepository = (a: HostedRepository, b: HostedRepository) => a.id === b.id && a.fullName === b.fullName;
const sameScope = (a: IssuePublicationScope, b: IssuePublicationScope) => sameRepository(a.repository, b.repository) &&
  a.visibility === b.visibility && a.taskId === b.taskId && a.targetRef === b.targetRef;
const sameCheckpoint = (a: IssuePublicationCheckpoint, b: IssuePublicationCheckpoint) =>
  a.head === b.head && a.tree === b.tree && a.commandSha256 === b.commandSha256;
const sameIssue = (a: IssueIdentity, b: IssueIdentity) => a.repositoryId === b.repositoryId && a.number === b.number && a.nodeId === b.nodeId;
const scopedOperationId = (scope: IssuePublicationScope) =>
  digest(["captain-issue-create-v1", scope.repository.id, scope.taskId, scope.targetRef]);

export function issuePublicationTextDigest(text: IssuePublicationText): string {
  return digest({ title: text.title, body: text.body });
}

function publicBody(text: IssuePublicationText, correlation: string): IssuePublicationText {
  return { title: text.title, body: `${text.body}\n\n<!-- ${markerPrefix}${correlation} -->` };
}

export function issuePublicationCorrelation(body: string): string | null {
  const matches = [...body.matchAll(/^<!-- captain-issue-publication:([a-f0-9]{64}) -->[ \t]*\r?$/gm)];
  if (matches.length !== 1 || body.indexOf(markerPrefix) !== body.lastIndexOf(markerPrefix)) return null;
  return matches[0][1];
}

class PublicationStop extends Error {
  constructor(readonly state: PublicationState, readonly reason: string) { super(reason); }
}

function requireBinding(condition: unknown, reason: string): asserts condition {
  if (!condition) throw new PublicationStop("blocked", reason);
}

function validateRequest(request: IssuePublicationRequest) {
  const { scope, checkpoint, publicText, grantId } = request;
  requireBinding(positiveId(scope.repository.id) && repoName.test(scope.repository.fullName) && !/\/(?:\.|\.\.)$/.test(scope.repository.fullName) &&
    (scope.visibility === "public" || scope.visibility === "private") && typeof scope.taskId === "string" &&
    scope.taskId.length > 0 && scope.taskId.length <= 512 && scope.taskId.trim() === scope.taskId && !/[\x00-\x1f\x7f]/.test(scope.taskId) &&
    targetRef.test(scope.targetRef) && !scope.targetRef.includes("..") && !/\.(?:lock)?(?:\/|$)/.test(scope.targetRef), "invalid_scope");
  requireBinding(oid.test(checkpoint.head) && oid.test(checkpoint.tree) && sha256.test(checkpoint.commandSha256), "invalid_checkpoint");
  requireBinding(typeof grantId === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(grantId), "invalid_grant");
  requireBinding(typeof publicText.title === "string" && publicText.title.trim().length > 0 && publicText.title.length <= 256 &&
    !/[\x00-\x1f\x7f]/.test(publicText.title) && !publicText.title.includes(markerPrefix) &&
    typeof publicText.body === "string" && publicText.body.trim().length > 0 && Buffer.byteLength(publicText.body) <= 32 * 1024 &&
    !publicText.body.includes("\0") && !publicText.body.includes(markerPrefix), "invalid_public_text");
}

async function readSigned<T>(root: string, bucket: string, id: string): Promise<T | undefined> {
  try { return await readAuthorizedReadOnly<T>(root, bucket, id); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

function readDenied(error: unknown): boolean {
  const status = (error as { status?: unknown } | null)?.status;
  return status === 401 || status === 403 || status === 404;
}

async function observe<T>(read: () => Promise<T>): Promise<T> {
  try { return await read(); }
  catch (error) {
    if (readDenied(error)) throw new PublicationStop("denied", "provider_access_unavailable");
    throw new PublicationStop("offline", "provider_unavailable");
  }
}

function verifyContext(context: IssuePublicationContext, scope: IssuePublicationScope, actorId: number) {
  requireBinding(sameRepository(context.repository, scope.repository), "repository_drift");
  requireBinding(context.visibility === scope.visibility, "visibility_drift");
  requireBinding(context.actorId === actorId, "actor_mismatch");
}

function verifyIssue(issue: PublishedIssue, attempt: IssueAttempt): IssueIdentity {
  verifyContext(issue, attempt.scope, attempt.actorId);
  requireBinding(positiveId(issue.number) && typeof issue.nodeId === "string" && nodeId.test(issue.nodeId) &&
    (issue.state === "open" || issue.state === "closed") && typeof issue.body === "string" && typeof issue.title === "string", "issue_drift");
  return { repositoryId: issue.repository.id, number: issue.number, nodeId: issue.nodeId };
}

export class IssuePublicationService {
  constructor(private readonly dataRoot: string, private readonly dependencies: IssuePublicationDependencies) {}

  async reconcileScope(scope: IssuePublicationScope): Promise<IssuePublicationResult | { state: "unassociated"; issue?: never; operationId?: never }> {
    const operationId = scopedOperationId(scope);
    try {
      let attempt = await readSigned<IssueAttempt>(this.dataRoot, issuePublicationAttemptBucket, operationId);
      if (!attempt && await readSigned<IssueReceipt>(this.dataRoot, issuePublicationReceiptBucket, operationId)) {
        attempt = await readSigned<IssueAttempt>(this.dataRoot, issuePublicationAttemptBucket, operationId);
        requireBinding(attempt, "authority_unverified");
      }
      if (!attempt) return { state: "unassociated" };
      requireBinding(attempt.schemaVersion === 1 && attempt.operationId === operationId &&
        sameScope(attempt.scope, scope) && positiveId(attempt.actorId) && sha256.test(attempt.correlation), "binding_drift");
      const grant = await readSigned<IssuePublicationGrant>(this.dataRoot, issuePublicationGrantBucket, attempt.grantId);
      requireBinding(grant && grant.schemaVersion === 1 && digest(grant) === attempt.grantSha256 &&
        sameScope(grant.scope, scope) && sameCheckpoint(grant.checkpoint, attempt.checkpoint) &&
        grant.textSha256 === attempt.textSha256 && grant.actorId === attempt.actorId, "authority_unverified");
      return await this.reconcile(attempt);
    } catch (error) {
      if (error instanceof PublicationStop) return { state: error.state, operationId, reason: error.reason };
      return { state: "blocked", operationId, reason: "authority_unverified" };
    }
  }

  async publish(input: IssuePublicationRequest): Promise<IssuePublicationResult> {
    if (input.mode !== "repository-native") return { state: "local-only" };
    let operationId: string | undefined;
    try {
      validateRequest(input);
      const request: IssuePublicationRequest = { mode: input.mode, grantId: input.grantId,
        scope: { ...input.scope, repository: { ...input.scope.repository } },
        checkpoint: { ...input.checkpoint }, publicText: { ...input.publicText } };
      const { scope, checkpoint, grantId } = request;
      // A new approval, changed text or changed visibility cannot create a second issue for this scope.
      operationId = scopedOperationId(scope);
      const grant = await readSigned<IssuePublicationGrant>(this.dataRoot, issuePublicationGrantBucket, grantId);
      if (!grant) return { state: "denied", operationId, reason: "authorization_missing" };
      const textSha256 = issuePublicationTextDigest(request.publicText);
      if (grant.schemaVersion !== 1 || !sameScope(grant.scope, scope) || !sameCheckpoint(grant.checkpoint, checkpoint) ||
          !positiveId(grant.actorId) || grant.textSha256 !== textSha256) {
        return { state: "denied", operationId, reason: "authorization_mismatch" };
      }
      const expected = { schemaVersion: 1 as const, operationId, scope, checkpoint, grantId, grantSha256: digest(grant), textSha256, actorId: grant.actorId };
      const verifyAttempt = (attempt: IssueAttempt) => {
        requireBinding(attempt.schemaVersion === 1 && attempt.operationId === operationId && sameScope(attempt.scope, scope) &&
          sameCheckpoint(attempt.checkpoint, checkpoint) && attempt.grantId === grantId && attempt.grantSha256 === expected.grantSha256 &&
          attempt.textSha256 === textSha256 && attempt.actorId === grant.actorId && sha256.test(attempt.correlation) &&
          attempt.publishedTextSha256 === issuePublicationTextDigest(publicBody(request.publicText, attempt.correlation)), "binding_drift");
        return attempt;
      };

      const existing = await readSigned<IssueAttempt>(this.dataRoot, issuePublicationAttemptBucket, operationId);
      if (existing) return await this.reconcile(verifyAttempt(existing));
      const orphan = await readSigned<IssueReceipt>(this.dataRoot, issuePublicationReceiptBucket, operationId);
      if (orphan) {
        const current = await readSigned<IssueAttempt>(this.dataRoot, issuePublicationAttemptBucket, operationId);
        requireBinding(current, "authority_unverified");
        return await this.reconcile(verifyAttempt(current));
      }
      if (!await this.dependencies.verifyCheckpoint(request)) return { state: "awaiting-verification", operationId, reason: "checkpoint_unverified" };
      await this.readContext(scope, grant.actorId);

      const correlation = randomBytes(32).toString("hex");
      const content = publicBody(request.publicText, correlation);
      const candidates = await this.list(scope, correlation);
      requireBinding(candidates.length === 0, "unowned_correlation");
      if (!await this.dependencies.verifyCheckpoint(request)) return { state: "awaiting-verification", operationId, reason: "checkpoint_unverified" };

      const attempt: IssueAttempt = { ...expected, correlation, publishedTextSha256: issuePublicationTextDigest(content) };
      try { await putAuthorizedOnceExact(this.dataRoot, issuePublicationAttemptBucket, operationId, attempt); }
      catch (error) {
        const winner = await readSigned<IssueAttempt>(this.dataRoot, issuePublicationAttemptBucket, operationId);
        if (!winner) throw error;
        return await this.reconcile(verifyAttempt(winner));
      }

      try {
        await this.dependencies.host.createIssue({ repository: scope.repository, visibility: scope.visibility, actorId: grant.actorId, ...content });
      } catch (error) {
        if (readDenied(error)) return { state: "denied", operationId, reason: "provider_access_unavailable" };
        return { state: "pending", operationId, reason: "uncertain_create" };
      }
      return await this.reconcile(attempt);
    } catch (error) {
      if (error instanceof PublicationStop) return { state: error.state, operationId, reason: error.reason };
      return { state: "blocked", operationId, reason: "authority_unverified" };
    }
  }

  private async readContext(scope: IssuePublicationScope, actorId: number) {
    const context = await observe(() => this.dependencies.host.readContext(scope.repository));
    verifyContext(context, scope, actorId);
  }

  private async list(scope: IssuePublicationScope, correlation: string) {
    const result = await observe(() => this.dependencies.host.listIssues(scope.repository, correlation));
    if (!result.complete) throw new PublicationStop("pending", "partial_listing");
    return result.issues.filter(issue => issue.body.includes(correlation));
  }

  private async reconcile(attempt: IssueAttempt): Promise<IssuePublicationResult> {
    const { scope, operationId, correlation } = attempt;
    await this.readContext(scope, attempt.actorId);
    const receipt = await readSigned<IssueReceipt>(this.dataRoot, issuePublicationReceiptBucket, operationId);
    const attemptSha256 = digest(attempt);
    let expectedIssue = receipt?.issue;
    if (receipt) {
      requireBinding(receipt.schemaVersion === 1 && receipt.operationId === operationId && receipt.attemptSha256 === attemptSha256 &&
        expectedIssue?.repositoryId === scope.repository.id, "authority_unverified");
    } else {
      const candidates = await this.list(scope, correlation);
      requireBinding(candidates.length <= 1, "ambiguous_correlation");
      if (candidates.length === 0) return { state: "pending", operationId, reason: "uncertain_create" };
      expectedIssue = verifyIssue(candidates[0], attempt);
      requireBinding(issuePublicationCorrelation(candidates[0].body) === correlation, "unverified_correlation");
    }

    requireBinding(expectedIssue, "authority_unverified");
    const observed = await observe(() => this.dependencies.host.readIssue(scope.repository, expectedIssue.number));
    const issue = verifyIssue(observed, attempt);
    requireBinding(sameIssue(issue, expectedIssue), "issue_drift");
    if (!receipt) {
      requireBinding(issuePublicationCorrelation(observed.body) === correlation, "unverified_correlation");
      await putAuthorizedOnceExact<IssueReceipt>(this.dataRoot, issuePublicationReceiptBucket, operationId,
        { schemaVersion: 1, operationId, attemptSha256, issue });
    }

    const humanEdit = issuePublicationTextDigest(observed) !== attempt.publishedTextSha256;
    return { state: observed.state, operationId, issue,
      ...(humanEdit ? { reason: "human_edit" } : observed.state === "closed" ? { reason: "closed_issue" } : {}) };
  }
}
