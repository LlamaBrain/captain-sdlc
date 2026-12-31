import { createHash, randomBytes } from "node:crypto";
import { lstat, readdir } from "node:fs/promises";
import path from "node:path";
import { putAuthorizedOnceExact, readAuthorizedReadOnly } from "./authority.js";
import type { DraftBaseline, DraftReadback, DraftWriteInput } from "./draft-actions.js";
import type { HostedRepository } from "./hosted-squash.js";

export type DraftPublicationScope = {
  intentId: string;
  commonGitDir: string;
  repository: HostedRepository;
  sourceRef: string;
  targetRef: string;
};

export type DraftPublicationText = { title: string; scope: string; acceptance: string[]; nextAction: string };
export type DraftPublicationRequest = {
  scope: DraftPublicationScope;
  sourceHead: string;
  targetHead: string;
  expectedRemoteHead: string | null;
  mode: "solo" | "manual" | "local-only";
  publicText: DraftPublicationText;
  existingPullNumber?: number;
};
export type DraftPublicationEffect = "push" | "create" | "comment" | "bind";
export type DraftCheckpoint = {
  progress: "implementing" | "verification-failed" | "paused" | "resumed" | "verified" | "handoff";
  verifiedHead: string | null;
  blocker?: string;
};
export type DraftPublicationPull = {
  number: number;
  repository: HostedRepository;
  sourceRepository: HostedRepository | null;
  sourceRef: string;
  targetRef: string;
  sourceHead: string;
  targetHead: string;
  state: "open" | "closed";
  draft: boolean;
  correlation: string | null;
  body: string;
};
export type DraftPublicationComment = { id: number; correlation: string | null; body: string };
export interface DraftPublicationHost {
  readRef(repository: HostedRepository, ref: string): Promise<string | null>;
  listPulls(repository: HostedRepository, sourceRef: string, targetRef: string):
    Promise<{ complete: boolean; pulls: DraftPublicationPull[] }>;
  /** Publish exactly this commit against the expected remote ref, including an absent ref selector. */
  pushRef(input: { repository: HostedRepository; ref: string; head: string; expectedHead: string | null }): Promise<void>;
  createDraft(input: { repository: HostedRepository; sourceRef: string; targetRef: string; sourceHead: string;
    targetHead: string; title: string; body: string; correlation: string }): Promise<DraftPublicationPull>;
  listComments(repository: HostedRepository, pullNumber: number): Promise<{ complete: boolean; comments: DraftPublicationComment[] }>;
  appendComment(input: { repository: HostedRepository; pullNumber: number; body: string; correlation: string }):
    Promise<DraftPublicationComment>;
}

export interface DraftPublicationDependencies {
  actions?: {
    before(input: DraftWriteInput): Promise<DraftBaseline>;
    after(input: DraftWriteInput, baseline: DraftBaseline): Promise<DraftReadback>;
  };
  host: DraftPublicationHost;
  /** Check the authoritative run/lease, owned source, current pins, and the substantive commit. */
  inspectLocal(request: Readonly<DraftPublicationRequest>): Promise<{ owned: boolean; hasChanges: boolean;
    sourceHead: string; targetHead: string; containsExpectedRemoteHead: boolean }>;
  verifySourcePublication?(request: Readonly<DraftPublicationRequest>): Promise<boolean>;
  /** Return current signed policy/authorization identity for the exact effect, or null. */
  authorize(request: Readonly<DraftPublicationRequest>, effect: DraftPublicationEffect,
    checkpoint?: Readonly<DraftCheckpoint>): Promise<string | null>;
}

type DraftPublicationState = "local-only" | "awaiting-first-commit" | "unpushed" | "offline" | "denied" |
  "uncertain" | "blocked" | "draft" | "ready";
export type DraftPublicationResult = { state: DraftPublicationState; localHead: string; targetHead: string;
  pullNumber?: number; publishedHead?: string; verifiedHead?: string; receipt?: string; reason?: string };
export type SignedDraftPublication = { schemaVersion: 1; scope: DraftPublicationScope; revision: number;
  previousDigest: string | null; pullNumber: number; publishedHead: string; targetHead: string; state: "draft" | "ready";
  authority: string; observedAt: string };
export type SignedDraftAttemptFinding = { scope: DraftPublicationScope; effect: Exclude<DraftPublicationEffect, "bind">;
  attemptId: string; sourceHead: string; targetHead: string; expectedRemoteHead: string | null;
  state: "pending" | "confirmed"; pullNumber?: number; receipt?: string };

type Attempt = { schemaVersion: 1; id: string; scope: DraftPublicationScope; effect: Exclude<DraftPublicationEffect, "bind">;
  sourceHead: string; targetHead: string; expectedRemoteHead: string | null; authorization: string; correlation: string;
  pullNumber?: number; publishedHead?: string; contentDigest?: string; write?: DraftWriteInput; baseline?: DraftBaseline };
type AttemptInput = Omit<Attempt, "schemaVersion" | "id" | "correlation" | "authorization">;
type HostObservation = { sourceHead: string | null; pulls: DraftPublicationPull[]; confirmedPush?: Attempt };

const oid = /^(?!0{40}$)[a-f0-9]{40}$/;
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const topic = /^refs\/heads\/[A-Za-z0-9_-][A-Za-z0-9._-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9._-]*)*$/;
const stateBucket = "draft-publication-states";
const attemptBucket = "draft-publication-attempts";
const effectBucket = "draft-publication-effects";
const maxRevisions = 512;
const maxRepositoryInventory = 10_000;

export function draftPublicationCorrelation(body: string): string | null {
  const markers = [...body.matchAll(/^<!-- captain-publication:([a-f0-9]{64}) -->[ \t]*\r?$/gm)];
  return markers.length === 1 ? markers[0][1] : null;
}

class PublicationBlock extends Error {
  constructor(readonly state: DraftPublicationState, detail: string) { super(detail); }
}

function providerReadFailure(error: unknown, detail: string): never {
  const status = (error as { status?: unknown } | null)?.status;
  if (status === 401 || status === 403) throw new PublicationBlock("denied", "Verify GitHub read permissions for the exact repository.");
  throw new PublicationBlock("offline", detail);
}

function requireMatch(condition: unknown, detail: string): asserts condition {
  if (!condition) throw new PublicationBlock("blocked", detail);
}

function canonicalDirectory(input: string) {
  const normalized = path.resolve(input);
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

function validScope(input: DraftPublicationScope): DraftPublicationScope {
  function validRef(ref: string) {
    return topic.test(ref) && ref.length <= 256 && !ref.includes("..") && !ref.endsWith(".") &&
      !ref.split("/").some(component => component.endsWith(".lock"));
  }
  requireMatch(/^[A-Za-z0-9_-]{1,128}$/.test(input.intentId) && path.isAbsolute(input.commonGitDir) &&
    Number.isSafeInteger(input.repository.id) && input.repository.id > 0 &&
    /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(input.repository.fullName) &&
    validRef(input.sourceRef) && validRef(input.targetRef) && input.sourceRef !== input.targetRef &&
    !/^refs\/heads\/(?:main|dev|master|trunk)$/i.test(input.sourceRef), "Invalid task publication binding.");
  return { intentId: input.intentId, commonGitDir: canonicalDirectory(input.commonGitDir),
    repository: { id: input.repository.id, fullName: input.repository.fullName }, sourceRef: input.sourceRef, targetRef: input.targetRef };
}

function publicLine(value: string, maximum: number): string {
  requireMatch(typeof value === "string" && value.length > 0 && value.length <= maximum && value.trim() === value &&
    !/[\r\n\t\u0000-\u001f\u007f<>`\\@]/.test(value) && !/(?:^|\s)(?:[A-Za-z]:[\\/]|[~.]?\/)/.test(value) &&
    !/\b(?:https?:\/\/|file:|gh[pousr]_|github_pat_|sk-|authorization\s*:|bearer\s+)/i.test(value),
    "Public draft text contains a path, private value, or unsupported markup.");
  return value;
}

function validatedRequest(input: DraftPublicationRequest): DraftPublicationRequest {
  const scope = validScope(input.scope);
  requireMatch(oid.test(input.sourceHead) && oid.test(input.targetHead) &&
    (input.expectedRemoteHead === null || oid.test(input.expectedRemoteHead)) &&
    ["solo", "manual", "local-only"].includes(input.mode) &&
    (input.existingPullNumber === undefined || Number.isSafeInteger(input.existingPullNumber) && input.existingPullNumber > 0),
  "Invalid exact publication selection.");
  const text = input.publicText;
  requireMatch(Array.isArray(text.acceptance) && text.acceptance.length > 0 && text.acceptance.length <= 12,
    "Public draft acceptance must contain a bounded list of criteria.");
  requireMatch(!/\[(?:skip (?:ci|actions)|ci skip|no ci|actions skip)\]/i.test(text.title), "Remove the suppression directive from the public title.");
  const publicText = { title: publicLine(text.title, 120), scope: publicLine(text.scope, 512),
    acceptance: text.acceptance.map(line => publicLine(line, 256)), nextAction: publicLine(text.nextAction, 256) };
  return { scope, sourceHead: input.sourceHead, targetHead: input.targetHead, expectedRemoteHead: input.expectedRemoteHead,
    mode: input.mode, publicText, ...(input.existingPullNumber ? { existingPullNumber: input.existingPullNumber } : {}) };
}

const scopeId = (scope: DraftPublicationScope) => digest([scope.repository.id, scope.intentId]);
const sameScope = (left: DraftPublicationScope, right: DraftPublicationScope) => digest(left) === digest(right);
const sameRepository = (left: HostedRepository | null, right: HostedRepository) =>
  left?.id === right.id && left.fullName === right.fullName;
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";
const marker = (correlation: string) => `<!-- captain-publication:${correlation} -->`;

async function signed<T>(dataRoot: string, bucket: string, id: string): Promise<T | undefined> {
  try { return await readAuthorizedReadOnly<T>(dataRoot, bucket, id); }
  catch (error) {
    if (!missing(error)) throw error;
    try { await lstat(path.join(dataRoot, bucket, `${id}.json`)); }
    catch (observation) { if (missing(observation)) return undefined; throw observation; }
    throw error;
  }
}

async function publicationEntries(dataRoot: string, bucket = stateBucket): Promise<string[]> {
  try { return await readdir(path.join(dataRoot, bucket)); }
  catch (error) { if (missing(error)) return []; throw error; }
}

async function readHistory(dataRoot: string, scope: DraftPublicationScope, entries: string[]): Promise<SignedDraftPublication | undefined> {
  const prefix = scopeId(scope) + "-";
  const revisions = entries.filter(file => file.startsWith(prefix) && file.endsWith(".json"))
    .map(file => Number(file.slice(prefix.length, -5))).sort((a, b) => a - b);
  requireMatch(revisions.length < maxRevisions && revisions.every((rev, index) => rev === index),
    "Signed draft publication history is incomplete or exceeds the read limit.");
  let latest: SignedDraftPublication | undefined;
  for (const revision of revisions) {
    const next = await signed<SignedDraftPublication>(dataRoot, stateBucket, `${prefix}${revision}`);
    requireMatch(next?.schemaVersion === 1 && next.revision === revision && sameScope(next.scope, scope) &&
      Number.isSafeInteger(next.pullNumber) && next.pullNumber > 0 && oid.test(next.publishedHead) && oid.test(next.targetHead) &&
      ["draft", "ready"].includes(next.state) && typeof next.authority === "string" && next.authority.length > 0 &&
      next.previousDigest === (latest ? digest(latest) : null) && (!latest || next.pullNumber === latest.pullNumber),
    "Signed draft publication binding changed or is unavailable.");
    latest = next;
  }
  return latest;
}

/** Read existing publication authority without contacting the host or creating local state. */
export async function readRepositoryDraftPublications(dataRoot: string, commonGitDir: string): Promise<SignedDraftPublication[]> {
  const canonical = canonicalDirectory(commonGitDir);
  const entries = (await publicationEntries(dataRoot)).filter(file => file.endsWith(".json"));
  requireMatch(entries.length <= maxRepositoryInventory, "Draft publication inventory exceeds the bounded read limit.");
  const groups = new Map<string, string[]>();
  for (const file of entries) {
    const match = /^([a-f0-9]{64})-(0|[1-9][0-9]*)\.json$/.exec(file);
    requireMatch(match, "Invalid signed draft publication inventory entry.");
    const group = groups.get(match[1]) ?? [];
    group.push(file);
    groups.set(match[1], group);
  }
  const publications: SignedDraftPublication[] = [];
  for (const [key, group] of groups) {
    const root = await signed<SignedDraftPublication>(dataRoot, stateBucket, `${key}-0`);
    requireMatch(root && scopeId(validScope(root.scope)) === key, "Signed draft publication inventory has no verified initial binding.");
    if (root.scope.commonGitDir === canonical) {
      const latest = await readHistory(dataRoot, root.scope, group);
      requireMatch(latest, "Signed draft publication vanished during inventory.");
      publications.push(latest);
    }
  }
  return publications.sort((left, right) => left.scope.intentId.localeCompare(right.scope.intentId));
}

/** Report durable write attempts even when the branch or matching pull request is inaccessible. */
export async function readRepositoryDraftAttempts(dataRoot: string, commonGitDir: string): Promise<SignedDraftAttemptFinding[]> {
  const canonical = canonicalDirectory(commonGitDir);
  const entries = (await publicationEntries(dataRoot, attemptBucket)).filter(file => file.endsWith(".json")).sort();
  requireMatch(entries.length <= maxRepositoryInventory, "Draft publication attempt inventory exceeds the bounded read limit.");
  const findings: SignedDraftAttemptFinding[] = [];
  for (const file of entries) {
    const match = /^((create|push|comment)-[a-f0-9]{64})\.json$/.exec(file);
    requireMatch(match, "Invalid signed draft publication attempt entry.");
    const attempt = await signed<Attempt>(dataRoot, attemptBucket, match[1]);
    requireMatch(attempt?.schemaVersion === 1 && attempt.id === match[1] && attempt.effect === match[2] &&
      sameScope(validScope(attempt.scope), attempt.scope) && oid.test(attempt.sourceHead) && oid.test(attempt.targetHead) &&
      (attempt.expectedRemoteHead === null || oid.test(attempt.expectedRemoteHead)) &&
      typeof attempt.authorization === "string" && attempt.authorization.length > 0,
    "Signed draft publication attempt is invalid or unavailable.");
    if (attempt.scope.commonGitDir !== canonical) continue;
    const result = await signed<{ schemaVersion: number; attempt: string; attemptDigest: string; pullNumber?: number }>(
      dataRoot, effectBucket, attempt.id);
    requireMatch(!result || result.schemaVersion === 1 && result.attempt === attempt.id && result.attemptDigest === digest(attempt),
      "Signed draft publication effect does not match its write attempt.");
    const pullNumber = result?.pullNumber ?? attempt.pullNumber;
    findings.push({ scope: attempt.scope, effect: attempt.effect, attemptId: attempt.id, sourceHead: attempt.sourceHead,
      targetHead: attempt.targetHead, expectedRemoteHead: attempt.expectedRemoteHead, state: result ? "confirmed" : "pending",
      ...(pullNumber ? { pullNumber } : {}), ...(result ? { receipt: attempt.id } : {}) });
  }
  return findings;
}

function draftBody(text: DraftPublicationText, correlation: string) {
  return ["## Captain task", "", text.scope, "", "**Acceptance**", ...text.acceptance.map(item => `- [ ] ${item}`),
    "", `**Next action** · ${text.nextAction}`, "", marker(correlation)].join("\n");
}

export class DraftPublicationService {
  constructor(private readonly dataRoot: string, private readonly dependencies: DraftPublicationDependencies) {}

  async status(input: DraftPublicationScope): Promise<SignedDraftPublication | undefined> {
    return readHistory(this.dataRoot, validScope(input), await publicationEntries(this.dataRoot));
  }

  private result(request: DraftPublicationRequest, status: SignedDraftPublication | undefined,
    state: DraftPublicationState, reason?: string, verifiedHead?: string): DraftPublicationResult {
    return { state, localHead: request.sourceHead, targetHead: request.targetHead,
      ...(status ? { publishedHead: status.publishedHead, pullNumber: status.pullNumber,
        receipt: `${scopeId(status.scope)}-${status.revision}` } : {}), ...(verifiedHead ? { verifiedHead } : {}),
      ...(reason ? { reason } : {}) };
  }

  private async observe(request: DraftPublicationRequest): Promise<HostObservation> {
    const { scope: { repository, sourceRef, targetRef } } = request;
    const [sourceHead, currentTarget, listing] = await Promise.all([
      this.dependencies.host.readRef(repository, sourceRef), this.dependencies.host.readRef(repository, targetRef),
      this.dependencies.host.listPulls(repository, sourceRef, targetRef),
    ]).catch(error => providerReadFailure(error, "Refresh authenticated GitHub refs and pull requests."));
    requireMatch(currentTarget === request.targetHead, "The live destination head differs from the authorized head.");
    requireMatch(sourceHead === null || oid.test(sourceHead), "The hosted source head is invalid.");
    if (!listing.complete) throw new PublicationBlock("uncertain", "Refresh the complete GitHub pull request listing before publishing.");
    requireMatch(listing.pulls.every(pull => sameRepository(pull.repository, repository) &&
      pull.sourceRef === sourceRef && pull.targetRef === targetRef && Number.isSafeInteger(pull.number) && pull.number > 0) &&
      new Set(listing.pulls.map(pull => pull.number)).size === listing.pulls.length, "Ambiguous or mismatched pull request evidence.");
    return { sourceHead, pulls: listing.pulls };
  }

  private async local(request: DraftPublicationRequest, advancing: boolean) {
    const local = await this.dependencies.inspectLocal(request);
    requireMatch(local.owned && local.sourceHead === request.sourceHead && local.targetHead === request.targetHead,
      "The current signed owner, source head, or target head changed. Reconcile the task before publishing.");
    if (!local.hasChanges || request.sourceHead === request.targetHead) {
      throw new PublicationBlock("awaiting-first-commit", "Commit a substantive approved change before opening a draft.");
    }
    if (advancing) requireMatch(local.containsExpectedRemoteHead, "The local head is not a descendant of the approved remote source.");
  }

  private async approval(request: DraftPublicationRequest, effect: DraftPublicationEffect, checkpoint?: DraftCheckpoint) {
    if ((effect === "push" || effect === "create") && this.dependencies.verifySourcePublication &&
        !await this.dependencies.verifySourcePublication(request)) {
      throw new PublicationBlock("unpushed", "Verify the exact clean signed checkpoint before publishing its source.");
    }
    const authorization = await this.dependencies.authorize(request, effect, checkpoint);
    if (!authorization) throw new PublicationBlock("denied", `Obtain current ${effect} authority for these exact bindings.`);
    return authorization;
  }

  private async checkRoute(scope: DraftPublicationScope) {
    const stop = await signed<{ runIds: number[] }>(this.dataRoot, "draft-run-holds", scopeId(scope));
    requireMatch(!stop, "Unexpected or unresolved Actions run " + stop?.runIds.join(", "));
  }

  private async claim(input: AttemptInput, id: string, authorization: string, request: DraftPublicationRequest,
    checkpoint?: DraftCheckpoint) {
    const { scope, effect, sourceHead, targetHead, expectedRemoteHead, pullNumber, publishedHead } = input;
    const { repository, sourceRef, targetRef } = scope;
    const write: DraftWriteInput = { repository, sourceRef, targetRef, effect, targetHead,
      sourceHead: publishedHead ?? sourceHead, expectedRemoteHead, ...(pullNumber ? { pullNumber } : {}) };
    const actions = this.dependencies.actions;
    requireMatch(actions, "Authenticated workflow inspection is unavailable.");
    await this.checkRoute(scope);
    const open = await readRepositoryDraftAttempts(this.dataRoot, scope.commonGitDir);
    if (open.some(item => sameScope(item.scope, scope) && item.state === "pending" && item.attemptId !== id)) {
      throw new PublicationBlock("uncertain", "Reconcile the earlier draft operation and its Actions history first.");
    }
    let baseline: DraftBaseline;
    try { baseline = await actions.before(write); }
    catch (error) {
      throw new PublicationBlock("blocked", error instanceof Error ? error.message : "Draft workflow coverage is unknown.");
    }
    await this.local(request, effect === "push" && expectedRemoteHead !== null);
    if (effect === "push" && !pullNumber) await this.approval(request, "create");
    requireMatch(await this.approval(request, effect, checkpoint) === authorization,
      "The publication grant changed while inspecting workflow coverage.");
    await this.checkRoute(scope);
    const attempt: Attempt = { schemaVersion: 1, id, ...input, authorization, write, baseline, correlation: randomBytes(32).toString("hex") };
    try { return { attempt: await putAuthorizedOnceExact(this.dataRoot, attemptBucket, id, attempt), won: true }; }
    catch (error) {
      const prior = await this.existingAttempt(input.scope, input.effect, id);
      if (prior) return { attempt: prior, won: false };
      throw error;
    }
  }

  private async existingAttempt(scope: DraftPublicationScope, effect: Attempt["effect"], id: string) {
    const attempt = await signed<Attempt>(this.dataRoot, attemptBucket, id);
    requireMatch(!attempt || attempt.schemaVersion === 1 && attempt.id === id && attempt.effect === effect &&
      sameScope(attempt.scope, scope), "Signed publication attempt differs from the requested task.");
    return attempt;
  }

  private async readback(attempt: Attempt) {
    const { id, write, baseline, scope } = attempt;
    await this.checkRoute(scope);
    const prior = await signed<DraftReadback>(this.dataRoot, "draft-run-readbacks", id);
    if (prior) return prior;
    requireMatch(write && baseline && this.dependencies.actions, "No trusted baseline for this earlier draft attempt.");
    let observed: DraftReadback | undefined;
    let runIds: number[] = [];
    try {
      observed = await this.dependencies.actions.after(write, baseline);
      runIds = observed.runIds;
    } catch (error) {
      const run = error instanceof Error && /^Unexpected or unresolved Actions run (\d+)$/.exec(error.message);
      if (run) runIds = [Number(run[1])];
    }
    if (runIds.length) {
      await putAuthorizedOnceExact(this.dataRoot, "draft-run-holds", scopeId(scope), { id, runIds });
      throw new PublicationBlock("blocked", "Unexpected or unresolved Actions run " + runIds.join(", "));
    }
    if (!observed?.verified || observed.sourceHead !== write.sourceHead || observed.targetHead !== write.targetHead ||
        observed.tree !== baseline.tree || (observed.pullNumber ? observed.draft !== true : observed.draft !== null) ||
        (write.pullNumber && write.pullNumber !== observed.pullNumber) ||
        (write.effect !== "push" && !observed.pullNumber)) {
      await putAuthorizedOnceExact(this.dataRoot, "draft-run-unverified", id, { id, attemptDigest: digest(attempt) });
      throw new PublicationBlock("uncertain", "Reconcile the signed attempt against its original workflow baseline.");
    }
    return putAuthorizedOnceExact(this.dataRoot, "draft-run-readbacks", id, observed);
  }

  private async confirm(attempt: Attempt, evidence: { pullNumber?: number; publishedHead?: string; commentId?: number; verifiedHead?: string | null }) {
    const result = await this.readback(attempt);
    requireMatch(!evidence.pullNumber || result.pullNumber === evidence.pullNumber, "Unexpected pull request in the workflow readback.");
    await putAuthorizedOnceExact(this.dataRoot, effectBucket, attempt.id,
      { schemaVersion: 1, attempt: attempt.id, attemptDigest: digest(attempt), ...evidence });
  }

  private verifyPull(request: DraftPublicationRequest, observation: HostObservation, pull: DraftPublicationPull) {
    requireMatch(pull.state === "open", "The selected pull request is closed. Verify its disposition with the owner.");
    requireMatch(sameRepository(pull.sourceRepository, request.scope.repository) && pull.sourceHead === observation.sourceHead &&
      pull.targetHead === request.targetHead, "The pull request's exact same-repository head or base changed.");
    requireMatch(observation.pulls.every(other => other.number === pull.number || other.state !== "open"),
      "Multiple open pull requests have the task's branch binding. Resolve the ambiguity before publishing.");
  }

  private async record(request: DraftPublicationRequest, pull: DraftPublicationPull, authority: string,
    expectedHead: string | null): Promise<SignedDraftPublication> {
    for (let retry = 0; retry < 4; retry++) {
      const previous = await this.status(request.scope), state = pull.draft ? "draft" : "ready";
      requireMatch(!previous || previous.pullNumber === pull.number, "This task already owns another pull request.");
      if (previous?.publishedHead === pull.sourceHead && previous.targetHead === pull.targetHead && previous.state === state) return previous;
      requireMatch(!previous || previous.publishedHead === expectedHead || previous.publishedHead === pull.sourceHead,
        "The signed published revision advanced while recording the pull request.");
      const revision = previous ? previous.revision + 1 : 0;
      requireMatch(revision < maxRevisions - 1, "The signed draft publication history exceeds its write limit.");
      const next: SignedDraftPublication = { schemaVersion: 1, scope: request.scope, revision,
        previousDigest: previous ? digest(previous) : null, pullNumber: pull.number, publishedHead: pull.sourceHead,
        targetHead: pull.targetHead, state, authority, observedAt: new Date().toISOString() };
      const id = `${scopeId(request.scope)}-${revision}`;
      try { return await putAuthorizedOnceExact(this.dataRoot, stateBucket, id, next); }
      catch (error) { if (!await signed<SignedDraftPublication>(this.dataRoot, stateBucket, id)) throw error; }
    }
    throw new PublicationBlock("uncertain", "The task's draft changed repeatedly. Refresh its signed publication status.");
  }

  private pushId(request: DraftPublicationRequest) {
    return `push-${digest([scopeId(request.scope), request.sourceHead, request.expectedRemoteHead, request.targetHead])}`;
  }

  private async advanceBranch(request: DraftPublicationRequest, observation: HostObservation, creating: boolean,
    readbackOnly: boolean): Promise<HostObservation> {
    const { scope, sourceHead, targetHead, expectedRemoteHead } = request;
    if (sourceHead === expectedRemoteHead && observation.sourceHead === sourceHead) return observation;
    const id = this.pushId(request);
    let attempt = await this.existingAttempt(scope, "push", id);
    if (!attempt) {
      if (readbackOnly) return observation;
      requireMatch(observation.sourceHead === expectedRemoteHead, "The remote topic is ahead of or differs from the approved source pin.");
      const before = await this.observe(request);
      requireMatch(before.sourceHead === expectedRemoteHead &&
        digest(before.pulls.map(pullIdentity)) === digest(observation.pulls.map(pullIdentity)),
      "The hosted branch or pull request changed before the ref update.");
      await this.local(request, expectedRemoteHead !== null);
      if (creating) await this.approval(request, "create");
      const authorization = await this.approval(request, "push");
      const pullNumber = before.pulls.find(pull => pull.state === "open")?.number;
      const claimed = await this.claim({ scope, effect: "push", sourceHead, targetHead, expectedRemoteHead,
        ...(pullNumber ? { pullNumber } : {}) }, id, authorization, request);
      attempt = claimed.attempt;
      if (claimed.won) {
        // A failed reply may follow a successful CAS. Only readback resolves the attempt.
        try { await this.dependencies.host.pushRef({ repository: scope.repository, ref: scope.sourceRef,
          head: sourceHead, expectedHead: expectedRemoteHead }); } catch { /* Preserve the signed outstanding attempt. */ }
      }
    }
    await this.readback(attempt);
    const after = await this.observe(request);
    if (after.sourceHead !== sourceHead) {
      if (after.sourceHead !== expectedRemoteHead) throw new PublicationBlock("blocked", "The live ref changed during the push. Preserve it and reconcile.");
      throw new PublicationBlock("uncertain", "Read back the signed push attempt before making another ref update.");
    }
    await this.confirm(attempt, { publishedHead: sourceHead });
    return { ...after, confirmedPush: attempt };
  }

  async publish(input: DraftPublicationRequest): Promise<DraftPublicationResult> {
    return this.publishEffects(input, false);
  }

  async reconcile(input: DraftPublicationRequest): Promise<DraftPublicationResult | undefined> {
    const request = validatedRequest(input);
    if (request.mode !== "solo") return;
    const current = await this.status(request.scope);
    if (current?.publishedHead === request.sourceHead) return;
    const creation = !current && await this.existingAttempt(request.scope, "create", `create-${scopeId(request.scope)}`);
    const matchingCreation = creation && creation.sourceHead === request.sourceHead && creation.targetHead === request.targetHead;
    if (matchingCreation || await this.existingAttempt(request.scope, "push", this.pushId(request))) {
      return this.publishEffects(request, true);
    }
  }

  private async publishEffects(input: DraftPublicationRequest, readbackOnly: boolean): Promise<DraftPublicationResult> {
    let request = input, current: SignedDraftPublication | undefined;
    let confirmedPushHead: string | undefined;
    try {
      request = validatedRequest(input);
      current = await this.status(request.scope);
      if (request.mode === "local-only") return this.result(request, current, "local-only", "Keep this scope local.");
      if (request.mode === "manual" && !request.existingPullNumber && !current) {
        return this.result(request, current, "unpushed", "Use the approved manual publication route.");
      }
      await this.local(request, false);
      const { scope, sourceHead, targetHead, expectedRemoteHead, publicText } = request;
      const id = `create-${scopeId(scope)}`, creation = await this.existingAttempt(scope, "create", id);
      await this.checkRoute(scope);
      let observation = await this.observe(request);
      let pull = current ? observation.pulls.find(item => item.number === current!.pullNumber) : undefined;
      if (current) requireMatch(pull && (!request.existingPullNumber || request.existingPullNumber === pull.number),
        "The bound pull request cannot be verified. Preserve its signed identity.");
      if (!pull && creation) {
        await this.readback(creation);
        const candidates = observation.pulls.filter(item => item.correlation === creation.correlation);
        if (candidates.length !== 1) throw new PublicationBlock("uncertain", "Reconcile the signed draft creation with its exact hosted pull request.");
        pull = candidates[0];
        this.verifyPull(request, observation, pull);
        requireMatch(pull.sourceHead === creation.sourceHead && pull.targetHead === creation.targetHead,
          "The recovered draft is at a different head or base than its signed creation.");
        await this.confirm(creation, { pullNumber: pull.number, publishedHead: pull.sourceHead });
        current = await this.record(request, pull, creation.authorization, null);
      }
      if (!pull && request.existingPullNumber && !readbackOnly) {
        pull = observation.pulls.find(item => item.number === request.existingPullNumber);
        requireMatch(pull && observation.sourceHead === expectedRemoteHead, "The explicitly selected legacy draft binding changed.");
        this.verifyPull(request, observation, pull);
        const authorization = await this.approval(request, "bind"), refreshed = await this.observe(request);
        const selected = refreshed.pulls.find(item => item.number === pull!.number);
        requireMatch(selected && digest(pullIdentity(selected)) === digest(pullIdentity(pull)),
          "The explicitly selected draft changed before its binding was recorded.");
        this.verifyPull(request, refreshed, selected);
        await this.local(request, false);
        requireMatch(await this.approval(request, "bind") === authorization, "The exact draft binding authority changed.");
        current = await this.record(request, selected, authorization, null);
      }
      if (pull) {
        this.verifyPull(request, observation, pull);
        requireMatch(current && (current.publishedHead === expectedRemoteHead || current.publishedHead === sourceHead),
          "The latest signed published revision differs from the proposed update.");
      } else if (observation.pulls.length) {
        throw new PublicationBlock("blocked", "Select and authorize the existing pull request before binding or publishing this branch.");
      }
      if (request.mode === "manual") {
        const state = pull?.sourceHead === request.sourceHead && current ? current.state : "unpushed";
        return this.result(request, current, state, state === "unpushed" ? "Use the approved manual publication route." : undefined);
      }
      requireMatch(!pull || pull.draft || observation.sourceHead === sourceHead, "Return the ready PR to draft before repairing its source.");
      observation = await this.advanceBranch(request, observation, !current, readbackOnly);
      confirmedPushHead = observation.confirmedPush?.sourceHead;
      if (readbackOnly && !current) {
        return { ...this.result(request, current, "unpushed", confirmedPushHead ?
          "The exact signed topic push was confirmed. Draft creation is pending." : "The source is awaiting publication."),
          ...(confirmedPushHead ? { publishedHead: confirmedPushHead } : {}) };
      }
      if (current) {
        const refreshed = observation.pulls.find(item => item.number === current!.pullNumber);
        requireMatch(refreshed && refreshed.sourceHead === sourceHead, "The hosted pull request did not reach the verified topic head.");
        this.verifyPull(request, observation, refreshed);
        current = await this.record(request, refreshed, observation.confirmedPush?.authorization ?? current.authority, expectedRemoteHead);
      } else {
        // Another session can publish the attempt or its draft after this observation.
        requireMatch(observation.pulls.length === 0, "Resolve an existing pull request before authorizing creation.");
        const before = await this.observe(request);
        requireMatch(before.sourceHead === sourceHead && before.pulls.length === 0, "The hosted topic changed before draft creation.");
        await this.local(request, false);
        const authorization = await this.approval(request, "create");
        const { attempt, won } = await this.claim({ scope, effect: "create", sourceHead, targetHead, expectedRemoteHead }, id, authorization, request);
        if (won) {
          try { await this.dependencies.host.createDraft({ repository: scope.repository, sourceRef: scope.sourceRef, targetRef: scope.targetRef,
            sourceHead, targetHead, title: publicText.title, body: draftBody(publicText, attempt.correlation), correlation: attempt.correlation }); }
          catch { /* Reconcile the signed effect through the all-state listing. */ }
        }
        await this.readback(attempt);
        observation = await this.observe(request);
        const candidates = observation.pulls.filter(item => item.correlation === attempt.correlation);
        if (candidates.length !== 1) throw new PublicationBlock("uncertain", "Read back the signed creation before taking any action on the draft.");
        const created = candidates[0];
        this.verifyPull(request, observation, created);
        requireMatch(created.sourceHead === attempt.sourceHead && created.targetHead === attempt.targetHead && created.draft,
          "The created pull request is not the exact authorized draft.");
        await this.confirm(attempt, { pullNumber: created.number, publishedHead: created.sourceHead });
        current = await this.record(request, created, attempt.authorization, null);
      }
      return this.result(request, current, current.state);
    } catch (error) {
      if (error instanceof PublicationBlock) return { ...this.result(request, current, error.state, error.message),
        ...(confirmedPushHead ? { publishedHead: confirmedPushHead } : {}) };
      throw error;
    }
  }

  async checkpoint(input: DraftPublicationRequest, checkpoint: DraftCheckpoint): Promise<DraftPublicationResult> {
    let request = input, current: SignedDraftPublication | undefined;
    try {
      request = validatedRequest(input);
      current = await this.status(request.scope);
      if (request.mode !== "solo") return this.result(request, current, request.mode === "local-only" ? "local-only" : "unpushed");
      requireMatch(current, "Bind the existing draft before publishing a checkpoint.");
      await this.local(request, false);
      const progress = checkpoint.progress;
      const verifiedHead = checkpoint.verifiedHead;
      requireMatch(["implementing", "verification-failed", "paused", "resumed", "verified", "handoff"].includes(progress) &&
        (verifiedHead === null || oid.test(verifiedHead)), "Invalid checkpoint progress or verified revision.");
      const blocker = checkpoint.blocker === undefined ? undefined : publicLine(checkpoint.blocker, 256);
      const event = { progress, verifiedHead, ...(blocker ? { blocker } : {}) };
      const { scope, sourceHead, targetHead, expectedRemoteHead, publicText } = request;
      const { repository } = scope, { pullNumber, publishedHead } = current;
      const id = `comment-${digest([scopeId(scope), pullNumber, publishedHead, sourceHead, event, publicText])}`;
      const observePull = async () => {
        const observation = await this.observe(request), pull = observation.pulls.find(item => item.number === pullNumber);
        requireMatch(pull && observation.sourceHead === publishedHead, "The bound pull request or its published head changed before the checkpoint.");
        this.verifyPull(request, observation, pull);
        requireMatch(pull.draft, "Return the ready PR to draft before publishing a checkpoint.");
        return pull;
      };
      const listComments = async () => {
        const listing = await this.dependencies.host.listComments(repository, pullNumber)
          .catch(error => providerReadFailure(error, "Refresh authenticated pull request discussion before posting."));
        if (!listing.complete) throw new PublicationBlock("uncertain", "Complete pull request discussion evidence is unavailable.");
        return listing.comments;
      };
      const pull = await observePull();
      let attempt = await this.existingAttempt(scope, "comment", id);
      const content = ["## Captain checkpoint", "", publicText.scope, "", "**Acceptance**",
        ...publicText.acceptance.map(item => `- [ ] ${item}`), "", `**Progress** · ${progress}`,
        `**Published revision** · ${publishedHead}`, `**Last verified revision** · ${verifiedHead ?? "Awaiting verification"}`,
        ...(blocker ? [`**Blocker** · ${blocker}`] : []), `**Next action** · ${publicText.nextAction}`].join("\n");
      const before = await listComments();
      if (!attempt) {
        await observePull();
        await this.local(request, false);
        const authorization = await this.approval(request, "comment", event);
        const claimed = await this.claim({ scope, effect: "comment", sourceHead, targetHead, expectedRemoteHead, pullNumber,
          publishedHead, contentDigest: digest(content) }, id, authorization, request, event);
        attempt = claimed.attempt;
        if (claimed.won) {
          try { await this.dependencies.host.appendComment({ repository, pullNumber,
            body: `${content}\n\n${marker(attempt.correlation)}`, correlation: attempt.correlation }); }
          catch { /* Reconcile the existing comment without mutating the human discussion. */ }
        }
      }
      await this.readback(attempt);
      const matches = before.some(comment => comment.correlation === attempt.correlation) ? before : await listComments();
      const selected = matches.filter(comment => comment.correlation === attempt.correlation);
      if (selected.length !== 1 || selected[0].body !== `${content}\n\n${marker(attempt.correlation)}`) {
        throw new PublicationBlock("uncertain", "Read back the exact owned checkpoint comment before another publication.");
      }
      await this.confirm(attempt, { pullNumber, commentId: selected[0].id, verifiedHead });
      return this.result(request, current, pull.draft ? "draft" : "ready", undefined, verifiedHead ?? undefined);
    } catch (error) {
      if (error instanceof PublicationBlock) return this.result(request, current, error.state, error.message);
      throw error;
    }
  }
}

function pullIdentity(pull: DraftPublicationPull) {
  return [pull.number, pull.sourceRepository, pull.sourceHead, pull.targetHead, pull.state, pull.draft];
}
