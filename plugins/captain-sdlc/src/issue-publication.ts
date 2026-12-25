import { createHash, randomBytes } from "node:crypto";
import { lstat, readdir } from "node:fs/promises";
import path from "node:path";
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
type IssueIndex = { schemaVersion: 1; operationId: string; receiptSha256: string };
export type PublishedIssueTaskSelector = Pick<IssuePublicationScope, "repository" | "visibility" | "targetRef"> & { number: number };

export const issuePublicationGrantBucket = "issue-publication-grants";
export const issuePublicationAttemptBucket = "issue-publication-attempts";
export const issuePublicationReceiptBucket = "issue-publication-receipts";
const issueIndexBucket = "issue-publication-index";

const oid = /^(?!0{40}$)[a-f0-9]{40}$/;
const sha256 = /^[a-f0-9]{64}$/;
const repoName = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/;
const targetRef = /^refs\/heads\/[A-Za-z0-9_-][A-Za-z0-9._-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9._-]*)*$/;
const nodeId = /^[A-Za-z0-9+/_=-]{1,256}$/;
const grantKey = /^[a-zA-Z0-9_-]{1,128}$/;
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
const indexId = (repositoryId: number, number: number) => digest(["captain-issue-index-v1", repositoryId, number]);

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

function validRepositoryTarget(scope: Pick<IssuePublicationScope, "repository" | "visibility" | "targetRef">): boolean {
  return positiveId(scope.repository.id) && repoName.test(scope.repository.fullName) && scope.repository.fullName.trim() === scope.repository.fullName &&
    !/\/(?:\.|\.\.)$/.test(scope.repository.fullName) && (scope.visibility === "public" || scope.visibility === "private") &&
    targetRef.test(scope.targetRef) && scope.targetRef.trim() === scope.targetRef &&
    !scope.targetRef.includes("..") && !/\.(?:lock)?(?:\/|$)/.test(scope.targetRef);
}

function validScope(scope: IssuePublicationScope): boolean {
  return validRepositoryTarget(scope) && typeof scope.taskId === "string" &&
    scope.taskId.length > 0 && scope.taskId.length <= 512 && scope.taskId.trim() === scope.taskId && !/[\x00-\x1f\x7f]/.test(scope.taskId);
}

function validCheckpoint(checkpoint: IssuePublicationCheckpoint): boolean {
  return oid.test(checkpoint.head) && oid.test(checkpoint.tree) && sha256.test(checkpoint.commandSha256);
}

function validateRequest(request: IssuePublicationRequest) {
  const { scope, checkpoint, publicText, grantId } = request;
  requireBinding(validScope(scope), "invalid_scope");
  requireBinding(validCheckpoint(checkpoint), "invalid_checkpoint");
  requireBinding(typeof grantId === "string" && grantKey.test(grantId), "invalid_grant");
  requireBinding(typeof publicText.title === "string" && publicText.title.trim().length > 0 && publicText.title.length <= 256 &&
    !/[\x00-\x1f\x7f]/.test(publicText.title) && !publicText.title.includes(markerPrefix) &&
    typeof publicText.body === "string" && publicText.body.trim().length > 0 && Buffer.byteLength(publicText.body) <= 32 * 1024 &&
    !publicText.body.includes("\0") && !publicText.body.includes(markerPrefix), "invalid_public_text");
}

async function readSigned<T>(root: string, bucket: string, id: string): Promise<T | undefined> {
  try { return await readAuthorizedReadOnly<T>(root, bucket, id); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    try { await lstat(path.join(root, bucket, `${id}.json`)); }
    catch (missing) {
      if ((missing as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw missing;
    }
    // An extant record with a missing signing key cannot establish absence.
    return readAuthorizedReadOnly<T>(root, bucket, id);
  }
}

function validReceipt(receipt: IssueReceipt, operationId: string): boolean {
  return receipt.schemaVersion === 1 && receipt.operationId === operationId && sha256.test(receipt.attemptSha256) &&
    positiveId(receipt.issue.repositoryId) && positiveId(receipt.issue.number) &&
    typeof receipt.issue.nodeId === "string" && receipt.issue.nodeId.trim() === receipt.issue.nodeId && nodeId.test(receipt.issue.nodeId);
}

function verifyReceipt(receipt: IssueReceipt, attempt: IssueAttempt) {
  requireBinding(validReceipt(receipt, attempt.operationId) && receipt.attemptSha256 === digest(attempt) &&
    receipt.issue.repositoryId === attempt.scope.repository.id, "authority_unverified");
}

async function verifyStoredAttempt(root: string, attempt: IssueAttempt, operationId: string) {
  requireBinding(attempt.schemaVersion === 1 && attempt.operationId === operationId && validScope(attempt.scope) &&
    scopedOperationId(attempt.scope) === operationId && validCheckpoint(attempt.checkpoint) &&
    typeof attempt.grantId === "string" && grantKey.test(attempt.grantId) && positiveId(attempt.actorId) &&
    [attempt.correlation, attempt.grantSha256, attempt.textSha256, attempt.publishedTextSha256].every(hash => sha256.test(hash)), "authority_unverified");
  const grant = await readSigned<IssuePublicationGrant>(root, issuePublicationGrantBucket, attempt.grantId);
  requireBinding(grant && grant.schemaVersion === 1 && digest(grant) === attempt.grantSha256 &&
    sameScope(grant.scope, attempt.scope) && sameCheckpoint(grant.checkpoint, attempt.checkpoint) &&
    grant.textSha256 === attempt.textSha256 && grant.actorId === attempt.actorId, "authority_unverified");
}

async function findReceiptByIssue(root: string, repositoryId: number, number: number): Promise<{ receipt: IssueReceipt; indexed: boolean } | undefined> {
  const matches = (receipt: IssueReceipt) => receipt.issue.repositoryId === repositoryId && receipt.issue.number === number;
  const indexed = await readSigned<IssueIndex>(root, issueIndexBucket, indexId(repositoryId, number));
  if (indexed) {
    requireBinding(indexed.schemaVersion === 1 && sha256.test(indexed.operationId) && sha256.test(indexed.receiptSha256), "authority_unverified");
    const receipt = await readSigned<IssueReceipt>(root, issuePublicationReceiptBucket, indexed.operationId);
    requireBinding(receipt && validReceipt(receipt, indexed.operationId) && matches(receipt) &&
      digest(receipt) === indexed.receiptSha256, "authority_unverified");
    return { receipt, indexed: true };
  }

  const directory = path.join(root, issuePublicationReceiptBucket);
  const entries = await readdir(directory, { withFileTypes: true }).catch(error => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  });
  let match: IssueReceipt | undefined;
  for (const entry of entries) {
    if (!/^[a-f0-9]{64}\.json$/.test(entry.name)) continue;
    requireBinding(entry.isFile(), "authority_unverified");
    const operationId = entry.name.slice(0, -5);
    const receipt = await readSigned<IssueReceipt>(root, issuePublicationReceiptBucket, operationId);
    requireBinding(receipt && validReceipt(receipt, operationId), "authority_unverified");
    if (!matches(receipt)) continue;
    requireBinding(!match, "issue_scope_conflict");
    match = receipt;
  }
  return match ? { receipt: match, indexed: false } : undefined;
}

async function recordIssueIndex(root: string, receipt: IssueReceipt) {
  const id = indexId(receipt.issue.repositoryId, receipt.issue.number);
  try {
    await putAuthorizedOnceExact<IssueIndex>(root, issueIndexBucket, id,
      { schemaVersion: 1, operationId: receipt.operationId, receiptSha256: digest(receipt) });
  } catch (error) {
    const existing = await readSigned<IssueIndex>(root, issueIndexBucket, id);
    requireBinding(!existing || existing.operationId === receipt.operationId, "issue_scope_conflict");
    throw error;
  }
}

/** Resolve a historical Captain publication using only its exact signed local authority. */
export async function lookupPublishedIssueTask(dataRoot: string, selector: PublishedIssueTaskSelector): Promise<{ taskId: string; nodeId: string } | undefined> {
  try {
    requireBinding(validRepositoryTarget(selector) && positiveId(selector.number), "invalid_scope");
    const found = await findReceiptByIssue(dataRoot, selector.repository.id, selector.number);
    if (!found) return undefined;
    const { receipt } = found;
    const attempt = await readSigned<IssueAttempt>(dataRoot, issuePublicationAttemptBucket, receipt.operationId);
    requireBinding(attempt, "authority_unverified");
    await verifyStoredAttempt(dataRoot, attempt, receipt.operationId);
    verifyReceipt(receipt, attempt);
    requireBinding(sameRepository(attempt.scope.repository, selector.repository) &&
      attempt.scope.visibility === selector.visibility && attempt.scope.targetRef === selector.targetRef, "issue_scope_conflict");
    if (!found.indexed) await recordIssueIndex(dataRoot, receipt);
    return { taskId: attempt.scope.taskId, nodeId: receipt.issue.nodeId };
  } catch (error) {
    if (error instanceof PublicationStop) throw error;
    throw new PublicationStop("blocked", "authority_unverified");
  }
}

/** Project an already verified publication without contacting GitHub. */
export async function readPublishedTaskIssue(dataRoot: string, scope: IssuePublicationScope): Promise<IssueIdentity | undefined> {
  requireBinding(validScope(scope), "invalid_scope");
  const operationId = scopedOperationId(scope);
  const receipt = await readSigned<IssueReceipt>(dataRoot, issuePublicationReceiptBucket, operationId);
  if (!receipt) return undefined;
  const attempt = await readSigned<IssueAttempt>(dataRoot, issuePublicationAttemptBucket, operationId);
  requireBinding(attempt, "authority_unverified");
  await verifyStoredAttempt(dataRoot, attempt, operationId);
  verifyReceipt(receipt, attempt);
  requireBinding(sameScope(scope, attempt.scope), "issue_scope_conflict");
  return { ...receipt.issue };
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
      await verifyStoredAttempt(this.dataRoot, attempt, operationId);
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
    const receipt = await readSigned<IssueReceipt>(this.dataRoot, issuePublicationReceiptBucket, operationId);
    const attemptSha256 = digest(attempt);
    let expectedIssue = receipt?.issue;
    if (receipt) {
      verifyReceipt(receipt, attempt);
      const found = await findReceiptByIssue(this.dataRoot, receipt.issue.repositoryId, receipt.issue.number);
      requireBinding(found && found.receipt.operationId === operationId, "issue_scope_conflict");
      requireBinding(digest(found.receipt) === digest(receipt), "authority_unverified");
      if (!found.indexed) await recordIssueIndex(this.dataRoot, receipt);
    }
    await this.readContext(scope, attempt.actorId);
    if (!receipt) {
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
      const existing = await findReceiptByIssue(this.dataRoot, issue.repositoryId, issue.number);
      requireBinding(!existing || existing.receipt.operationId === operationId, "issue_scope_conflict");
      const confirmed = await putAuthorizedOnceExact<IssueReceipt>(this.dataRoot, issuePublicationReceiptBucket, operationId,
        { schemaVersion: 1, operationId, attemptSha256, issue });
      if (!existing?.indexed) await recordIssueIndex(this.dataRoot, confirmed);
    }

    const humanEdit = issuePublicationTextDigest(observed) !== attempt.publishedTextSha256;
    return { state: observed.state, operationId, issue,
      ...(humanEdit ? { reason: "human_edit" } : observed.state === "closed" ? { reason: "closed_issue" } : {}) };
  }
}
