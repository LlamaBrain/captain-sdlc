import { createHash, randomBytes } from "node:crypto";
import { readdir } from "node:fs/promises";
import path from "node:path";
import { putAuthorizedOnceExact, readAuthorizedReadOnly } from "./authority.js";
import { qualifiedWorker, reconcileReadyLanding, type ReadyBinding, type ReadyKey, type ReadyObservation } from "./draft-readiness.js";
import { currentWorkerProof, type ReadyEvidenceProvider, type ReadyRunSelector } from "./draft-ready-policy.js";
import { userAuthorizationStatus, type AuthorizationReceipt } from "./user-authorization.js";

export type WorkerKey = ReadyKey & { target: string };
export type WorkerCandidate = {
  ready: ReadyObservation; assignment: string; leadSession: string; grantId: string; projectRoot: string;
  mergeId: string; revision: number; sessionId: string; proofId: string; reviewId: string; approvedTree: string;
  title: string; message: string; rulesSatisfied: boolean; workerAllowed: boolean;
  autoDelete: boolean; deletionAllowed: boolean;
};
export type WorkerPlan = Omit<WorkerCandidate, "ready"> & {
  binding: ReadyBinding; mergeHead: string; nonce: string; method: "squash";
};
type Landing = Parameters<typeof reconcileReadyLanding>[2] & { included: boolean; verified: boolean };
const triggers = ["push", "closed", "synchronize", "delete", "metadata", "other"] as const;
export interface WorkerProvider {
  live?(): void;
  // Authenticated, process-local observations only. Recheck assignment, current
  // providers, review and gates on every read, including the last pre-submit.
  observe(key: WorkerKey): Promise<WorkerCandidate>;
  events(plan: WorkerPlan): Promise<Record<typeof triggers[number], number> & { complete: boolean }>;
  landing(plan: WorkerPlan): Promise<Landing | undefined>;
}
type Writer = WorkerProvider & { back(plan: WorkerPlan, confirm: () => Promise<void>): Promise<"refused" | void> };
const hash = (x: unknown) => createHash("sha256").update(JSON.stringify(x)).digest("hex");
const short = (ref: string) => ref.replace(/^refs\/heads\//, "");
const hex = (x: string) => /^[0-9a-f]{64}$/.test(x);
const blocked = (reason: string) => ({ state: "blocked" as const, reason });
const pending = (reason: string) => ({ state: "pending" as const, reason });
const verified = (head: string) => ({ state: "verified" as const, head });
const claims = "worker-claims", receipts = "worker-landings";
type Claim = { previous: string | null; plan: WorkerPlan };
type Receipt = { claim: string; landed: Landing } | { claim: string; refused: true };

async function approved(data: string, candidate: WorkerCandidate) {
  const { grantId, assignment, leadSession, projectRoot, sessionId, ready: { binding: b } } = candidate;
  const grant = await readAuthorizedReadOnly<AuthorizationReceipt>(data, "user-authorizations", grantId);
  const { id, schemaVersion, recordedAt, ...scope } = grant;
  if (id !== grantId || hash(scope) !== id || schemaVersion !== 1 || !recordedAt ||
      grant.operation !== "integrate-workers" || grant.decision !== "approve" || grant.supplementId ||
      grant.source !== "UserPromptSubmit" || grant.sessionId !== leadSession ||
      grant.workerScope?.repository !== b.repository.fullName || grant.workerScope.assignment !== assignment ||
      grant.targetBranch !== short(b.targetRef)) return false;
  const targetBranch = grant.targetBranch;
  const lead = await userAuthorizationStatus(data, { projectRoot, sessionId: leadSession,
    operation: "integrate-workers", targetBranch });
  const worker = await userAuthorizationStatus(data, { projectRoot, sessionId,
    sourceBranch: short(b.sourceRef), targetBranch, operation: "merge" });
  const latest = lead.receipts.filter(r => (r.operation === "merge" && r.decision === "revoke") ||
    (r.operation === "integrate-workers" && r.workerScope?.repository === b.repository.fullName &&
      r.workerScope.assignment === assignment)).at(-1);
  return latest?.id === id && worker.receipts.at(-1)?.decision !== "revoke";
}

async function prepare(data: string, host: WorkerProvider, key: WorkerKey, nonce: string) {
  const candidate = structuredClone(await host.observe(structuredClone(key)));
  const { ready, ...rest } = candidate;
  const b = ready.binding;
  if (hash(b.repository) !== hash(key.repository) || b.pullNumber !== key.pullNumber ||
      short(b.targetRef) !== key.target || short(b.sourceRef) === key.target ||
      short(ready.topology.integrationRef) === key.target || ready.topology.integrationRef === b.sourceRef ||
      b.owner !== rest.sessionId || !rest.mergeId || !rest.assignment || !rest.leadSession ||
      !Number.isSafeInteger(rest.revision) || rest.revision < 0 ||
      ![rest.proofId, rest.reviewId, rest.grantId].every(hex) || rest.approvedTree !== ready.landing.tree ||
      rest.rulesSatisfied !== true || rest.workerAllowed !== true || typeof rest.autoDelete !== "boolean" ||
      (rest.autoDelete && rest.deletionAllowed !== true) || !rest.title.trim() || rest.title.length > 256 ||
      /[\r\n\0]/.test(rest.title) || rest.message.length > 12000 || rest.message.includes("\0") ||
      /^(?:\s*Captain-Retirement\s*:)|\[(?:skip ci|ci skip|no ci|skip actions|actions skip)\]|^\s*skip-checks\s*:/im.test(rest.title + "\n" + rest.message) ||
      !await qualifiedWorker(data, ready)) return;
  const plan: WorkerPlan = { ...rest, binding: b, mergeHead: ready.mergeHead!, nonce, method: "squash",
    message: (rest.message.trimEnd() + "\n\nCaptain-Retirement: " + nonce).trimStart() };
  const events = await host.events(structuredClone(plan));
  if (events.complete === true && triggers.every(name => events[name] === 0) && await approved(data, candidate)) return plan;
}

async function settle(data: string, host: WorkerProvider, claim: Claim) {
  const { plan } = claim;
  const landed = await host.landing(structuredClone(plan));
  if (!landed) return pending("Reconcile the original Merge Back. No second submission.");
  if (landed.included !== true || landed.verified !== true || landed.tree !== plan.approvedTree ||
      !Array.isArray(landed.requiredAfterLanding) || !Array.isArray(landed.unexpectedRuns) ||
      landed.featureDraftSafe !== true || !(await reconcileReadyLanding(data, plan.binding, landed)).verified)
    return blocked("Landing differs from the approved worker, parent, tree, checks or Actions history.");
  if (landed.requiredAfterLanding.length) return pending("Wait for applicable landing checks.");
  const id = hash(claim);
  await putAuthorizedOnceExact(data, receipts, id, { claim: id, landed });
  return verified(landed.head);
}

// One append-only slot per repository and destination. A concurrent claimant
// gets a different nonce. No response, crash or replacement permits another PUT.
export async function reconcileWorker(data: string, host: Writer, key: WorkerKey) {
  try {
    const prefix = hash([key.repository.id, key.target]) + "-";
    const entries = await readdir(path.join(data, claims)).catch(error => {
      if (error.code === "ENOENT") return [];
      throw error;
    });
    const count = entries.filter(file => file.startsWith(prefix) && file.endsWith(".json")).length;
    const refused = new Set<string>();
    let previous: string | null = null;
    for (let i = 0; i < count; i++) {
      const claim = await readAuthorizedReadOnly<Claim>(data, claims, prefix + i);
      const b = claim.plan.binding;
      if (claim.previous !== previous || short(b.targetRef) !== key.target || hash(b.repository) !== hash(key.repository))
        return blocked("Worker integration history changed.");
      previous = hash(claim);
      const same = key.pullNumber === b.pullNumber;
      const result = await readAuthorizedReadOnly<Receipt>(data, receipts, previous).catch(error => {
        if (error.code !== "ENOENT" || path.resolve(error.path) !== path.resolve(data, receipts, previous + ".json")) throw error;
      });
      if (!result) {
        if (i + 1 !== count) return blocked("Missing earlier worker landing.");
        const outcome = await settle(data, host, claim);
        if (same || outcome.state !== "verified") return outcome;
      } else if (result.claim !== previous) return blocked("Worker receipt mismatch.");
      else if ("refused" in result) refused.add(hash([claim.plan.mergeId, claim.plan.revision]));
      else if (same) return verified(result.landed.head);
    }
    const plan = await prepare(data, host, key, randomBytes(32).toString("hex"));
    if (!plan) return blocked("Recheck assigned feature, current grant, reviewed proof, gates and all Actions events.");
    if (refused.has(hash([plan.mergeId, plan.revision]))) return blocked("A refused Prep requires fresh qualification.");
    const claim: Claim = { previous, plan };
    const slot = prefix + count;
    await putAuthorizedOnceExact(data, claims, slot, claim);
    const confirm = async () => {
      if (hash(await readAuthorizedReadOnly(data, claims, slot)) !== hash(claim) ||
          hash(await prepare(data, host, key, plan.nonce) ?? null) !== hash(plan))
        throw new Error("Worker scope or permission changed before submission.");
      host.live?.();
    };
    try {
      if (await host.back(structuredClone(plan), confirm) === "refused") {
        const id = hash(claim);
        await putAuthorizedOnceExact(data, receipts, id, { claim: id, refused: true });
        return blocked("Submission refused before effect. Require a fresh Prep.");
      }
    }
    catch { /* The server may have accepted the only request. Reconcile by reading. */ }
    return await settle(data, host, claim);
  } catch {
    return blocked("Missing or contested worker evidence. Reconcile the signed feature history.");
  }
}

export type WorkerResult = Awaited<ReturnType<typeof reconcileWorker>>;
export interface WorkerQueue {
  // Snapshot the current assignment ledger, including pending attempts. Wake on
  // intake, review/gate changes, completion, failure, handoff or a new base.
  candidates(): Promise<WorkerKey[]>;
  subscribe(wake: () => void): () => void;
  report?(key: WorkerKey | undefined, result: WorkerResult): Promise<void>;
}
export type WorkerDelivery = WorkerQueue & WorkerProvider & {
  evidence: ReadyEvidenceProvider;
  owner(key: WorkerKey): Promise<ReadyRunSelector>;
};

// The embedding supplies fresh evidence. A locally cached review cannot arm
// the writer. A missing provider leaves the existing readiness hold intact.
export async function observeDelivery(data: string, provider: WorkerDelivery, key: WorkerKey) {
  const candidate = structuredClone(await provider.observe(key));
  const { repository, pullNumber } = key;
  const facts = await currentWorkerProof(data, await provider.owner(key), { repository, pullNumber },
    provider.evidence, candidate.ready);
  if (!facts || facts.proofId !== candidate.proofId || facts.reviewId !== candidate.reviewId ||
      facts.mergeId !== candidate.mergeId || facts.revision !== candidate.revision)
    throw new Error("Current signed run, approval or independent worker review changed.");
  return candidate;
}

export function startWorkerIntegration(queue: WorkerQueue, reconcile: (key: WorkerKey) => Promise<WorkerResult>) {
  let closed = false, queued = false, running: Promise<void> | undefined;
  const report = async (key: WorkerKey | undefined, result: WorkerResult) => {
    try { await queue.report?.(key, result); }
    catch { /* A projection failure cannot authorize replay or block other features. */ }
  };
  async function drain() {
    while (queued && !closed) {
      queued = false;
      const seen = new Set<string>();
      try {
        for (const key of await queue.candidates()) {
          const id = hash([key.repository.id, key.target, key.pullNumber]);
          if (closed) return;
          if (seen.has(id)) continue;
          seen.add(id);
          try { await report(key, await reconcile(structuredClone(key))); }
          catch { await report(key, blocked("Reconcile the worker's current signed evidence.")); }
        }
      } catch { await report(undefined, blocked("Worker assignment inventory unavailable.")); }
    }
  }
  function wake() {
    if (closed) return;
    queued = true;
    running ??= Promise.resolve().then(drain).finally(() => {
      running = undefined;
      if (queued && !closed) wake();
    });
  }
  let unsubscribe: () => void;
  try {
    unsubscribe = queue.subscribe(wake);
    if (typeof unsubscribe !== "function") throw new Error("Missing worker subscription cleanup.");
  } catch (error) {
    closed = true;
    queued = false;
    throw error;
  }
  async function idle() { while (running) await running; }
  wake();
  return { wake, idle, async stop() {
    if (!closed) {
      closed = true;
      queued = false;
      try { await unsubscribe(); }
      catch { await report(undefined, blocked("Worker subscription cleanup failed.")); }
    }
    await idle();
  } };
}
