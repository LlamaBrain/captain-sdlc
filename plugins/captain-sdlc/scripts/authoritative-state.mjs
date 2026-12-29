import { createHash } from "node:crypto";
import { access, readdir } from "node:fs/promises";
import path from "node:path";
import { readAuthorizedReadOnly, readAuthorizedLeaseStateReadOnly } from "../dist/authority.js";
import { assertRunRevisionTransition } from "../dist/run-validation.js";

const sha256 = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");

export async function latestRun(data, intentId) {
  const prefix = `${intentId}-`, names = await readdir(path.join(data, "run-revisions")), expression = new RegExp(`^${prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([0-9]+)\\.json$`), revisions = names.map(name => expression.exec(name)).filter(Boolean).map(match => Number(match[1])).sort((a, b) => a - b);
  if (!revisions.length || revisions.some((revision, index) => revision !== index)) throw new Error("Captain signed run revision sequence is missing or noncontiguous");
  let previous, latest;
  for (const revision of revisions) {
    latest = await readAuthorizedReadOnly(data, "run-revisions", `${intentId}-${revision}`);
    if (latest.intentId !== intentId || latest.revision !== revision || (revision === 0 ? latest.previousRevisionSha256 !== undefined : latest.previousRevisionSha256 !== sha256(previous))) throw new Error("Captain signed run revision binding is invalid");
    assertRunRevisionTransition(previous, latest);
    const watermark = await readAuthorizedReadOnly(data, "run-watermarks", `${intentId}-${revision}`);
    if (watermark.intentId !== intentId || watermark.runId !== latest.runId || watermark.revision !== revision ||
        watermark.runSha256 !== sha256(latest) || watermark.previousRevisionSha256 !== latest.previousRevisionSha256)
      throw new Error("Captain signed run watermark is invalid");
    previous = latest;
  }
  let watermarkNames = []; try { watermarkNames = await readdir(path.join(data, "run-watermarks")); } catch (error) { if (error?.code !== "ENOENT") throw error; }
  const watermarks = watermarkNames.map(name => expression.exec(name)).filter(Boolean).map(match => Number(match[1])); if (watermarks.some(revision => revision > latest.revision)) throw new Error("Captain run regressed behind its signed watermark");
  return latest;
}

export class PermitError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

export function permitDiagnostic(error) {
  const code = error instanceof PermitError ? error.code
    : error instanceof SyntaxError || error?.message === "Captain authority tag is invalid" ? "permit_invalid"
    : error?.code ? "permit_unreadable" : "permit_unverifiable";
  const recovery = {
    permit_missing: "Use captain_begin_implementation with the hook-issued intent, or resume the existing task.",
    permit_mismatch: "Use the owning session and worktree. Check captain_session_interruption_status before resuming.",
    permit_expired: "Check captain_status and resume the current signed revision.",
    permit_invalid: "Check captain_runtime_identity and the signed record with captain_doctor.",
    permit_unreadable: "Check authority access and the active profile with captain_runtime_identity.",
    permit_unverifiable: "Use captain_doctor and captain_runtime_task_compatibility to check retained evidence.",
  };
  return `Captain SDLC: ${code}. ${recovery[code]} Stop retrying until the prerequisite changes.`;
}

export async function validPermit(data, sessionId, turnId, verified) {
  if (!data || !sessionId || !turnId) throw new PermitError("permit_unverifiable", "Missing client context");
  const id = `${sessionId}-${turnId}`;
  let permit;
  try {
    permit = verified?.permit ?? await readAuthorizedReadOnly(data, "permits", id);
  } catch (error) {
    if (error.code === "ENOENT" && (error.path === path.join(data, "permits", id + ".json") ||
        error.path === path.join(data, "authority.key") && !await exists(path.join(data, "permits", id + ".json"))))
      throw new PermitError("permit_missing", "No permit for this turn");
    throw error;
  }
  if (permit?.schemaVersion !== 1 || permit.activated !== true || !permit.intentId || !permit.sessionLeaseId)
    throw new PermitError("permit_invalid", "Captain turn permit binding is invalid");
  if (permit.sessionId !== sessionId || permit.turnId !== turnId)
    throw new PermitError("permit_mismatch", "Captain turn permit belongs to another session or turn");
  const run = verified?.run ?? await latestRun(data, permit.intentId);
  const activationToken = run.activationToken || run.operationToken;
  if (run.runId !== permit.runId || run.worktreePath !== permit.worktreePath || run.operationToken !== permit.operationToken)
    throw new PermitError("permit_mismatch", "Captain turn permit does not match its run");
  if (run.status === "green" || run.status === "paused" || run.sessionId !== sessionId || run.turnId !== turnId ||
      run.revision !== permit.runRevision || permit.activationToken !== activationToken ||
      run.sessionLeaseId !== permit.sessionLeaseId || run.sessionLeaseToken !== permit.sessionLeaseToken)
    throw new PermitError("permit_expired", "Captain turn permit is stale");
  if (permit.phase !== run.phase || permit.intentId !== run.intentId)
    throw new PermitError("permit_mismatch", "Captain phase or intent does not match its run");
  const activated = await readAuthorizedReadOnly(data, activationToken === run.operationToken ? "begin-activated" : "resume-activated", activationToken);
  const lease = await readAuthorizedLeaseStateReadOnly(data, permit.sessionLeaseId);
  if (activated.operationToken !== activationToken || activated.runId !== permit.runId ||
      lease?.state !== "held" || !ownsRun(lease.payload, run))
    throw new PermitError("permit_expired", "Captain turn permit has no current active ownership");
  return { permit, run };
}

async function exists(file) {
  try { await access(file); return true; }
  catch (error) { if (error.code === "ENOENT") return false; throw error; }
}

function ownsRun(lease, run, expectedLeaseToken = run.sessionLeaseToken) {
  return lease.operation === "session-active" && lease.intentId === run.intentId &&
    lease.runId === run.runId && lease.sessionId === run.sessionId &&
    lease.leaseToken === expectedLeaseToken && lease.operationToken === (run.activationToken || run.operationToken);
}

async function optionalRecord(data, bucket, id) {
  try { return await readAuthorizedReadOnly(data, bucket, id); }
  catch (error) {
    if (error.code === "ENOENT" && error.path === path.join(data, bucket, id + ".json")) return;
    throw error;
  }
}

async function pendingOperation(data, sessionId, intentId, legacy = false) {
  let operation;
  try { operation = await optionalRecord(data, "begin-operations", intentId); }
  catch (error) {
    if (!legacy) throw error;
    // An unindexed, damaged historical file cannot identify its owner.
    const intent = await optionalRecord(data, "intents", intentId);
    if (intent?.sessionId === sessionId) throw error;
    return;
  }
  if (!operation) {
    // The index can precede publication. Never use it as a reservation.
    const intent = await optionalRecord(data, "intents", intentId);
    if (intent?.sessionId === sessionId && !intent.consumed) return;
    throw new Error("Missing signed Begin reservation");
  }
  if (legacy && operation.sessionId !== sessionId) return;
  if (operation.schemaVersion !== 1 || operation.intentId !== intentId || operation.sessionId !== sessionId ||
      !operation.operationToken || !operation.runId) throw new Error("Invalid Begin session binding");
  const activation = await optionalRecord(data, "begin-activated", operation.operationToken);
  if (activation) {
    if (activation.intentId !== intentId || activation.operationToken !== operation.operationToken ||
        activation.runId !== operation.runId || activation.sessionId !== sessionId) throw new Error("Invalid Begin activation");
    return;
  }
  const cancellation = await optionalRecord(data, "begin-cancellations", intentId);
  if (!cancellation) return operation;
  if (cancellation.kind !== "failed_begin_cancelled" || cancellation.intentId !== intentId ||
      cancellation.sessionId !== sessionId || cancellation.operationToken !== operation.operationToken)
    throw new Error("Invalid Begin cancellation");
}

async function reservations(data, sessionId, leaseId, recoverLegacy) {
  const bucket = path.join("begin-by-session", leaseId);
  const entries = async name => readdir(path.join(data, name)).catch(error => {
    if (error.code !== "ENOENT") throw error;
    return [];
  });
  let names = await entries(bucket);
  // Only an explicit continuation in an unindexed session needs pre-0.24.4 discovery.
  const legacy = names.length === 0 && recoverLegacy;
  if (legacy) names = await entries("begin-operations");
  const pending = [];
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    const id = name.slice(0, -5);
    if (!legacy) {
      const ref = await readAuthorizedReadOnly(data, bucket, id);
      if (ref.schemaVersion !== 1 || ref.sessionId !== sessionId || ref.intentId !== id)
        throw new Error("Invalid session index");
    }
    const operation = await pendingOperation(data, sessionId, id, legacy);
    if (operation) pending.push(operation);
    if (pending.length > 1) break;
  }
  return pending;
}

export async function sessionStartup(data, sessionId, { inspectPending = false, recoverLegacy = false, inspectReleased = false } = {}) {
  // Begin and Resume acquire this same exclusive resource. Historical runs in
  // unrelated sessions must never become prerequisites for a fresh prompt.
  const leaseId = createHash("sha256").update(`session-active\0${sessionId}`).digest("hex");
  if (!await exists(path.join(data, "authority.key"))) {
    if (await exists(path.join(data, "run-revisions"))) throw new Error("Captain authority is unavailable");
    return { pending: [] };
  }
  const lease = await readAuthorizedLeaseStateReadOnly(data, leaseId);
  if (lease?.state !== "held") {
    const pending = inspectPending ? await reservations(data, sessionId, leaseId, recoverLegacy) : [];
    // A released lease identifies the last owner, never permission to acquire it.
    if (inspectReleased && !pending.length && lease?.state === "released" && lease.payload.sessionId === sessionId) {
      const run = await latestRun(data, lease.payload.intentId);
      if (run.status === "paused" && ownsRun(lease.payload, run, run.activationToken || run.operationToken))
        return { pending, pausedRun: run };
    }
    return { pending };
  }
  const run = await latestRun(data, lease.payload.intentId);
  // Begin writes revision zero, then acquires the lease, then signs the lease
  // binding in revision one. Only Begin may complete this interrupted sequence.
  if (run.sessionId === sessionId && run.phase === "tdd_red" && run.status === "running" &&
      run.activationToken === run.operationToken && run.revision <= 1 &&
      (run.revision === 0 ? run.sessionLeaseId === undefined && run.sessionLeaseToken === undefined
        : run.sessionLeaseId === leaseId && run.sessionLeaseToken === run.operationToken) &&
      ownsRun(lease.payload, run, run.operationToken)) {
    const operation = await pendingOperation(data, sessionId, run.intentId);
    if (operation) {
      if (operation.runId !== run.runId || operation.operationToken !== run.operationToken ||
          operation.turnId !== run.turnId || operation.projectRoot !== run.projectRoot ||
          operation.objective !== run.objective || operation.taskId !== run.taskId)
        throw new Error("Interrupted Begin does not match its signed run");
      return { pending: [operation] };
    }
  }
  if (run.sessionId !== sessionId || run.sessionLeaseId !== leaseId || !ownsRun(lease.payload, run))
    throw new Error("Captain session lease does not match its run");
  return { activeRun: run.status === "green" || run.status === "paused" ? null : run, pending: [] };
}

export async function activeRunForSession(data, sessionId) {
  return (await sessionStartup(data, sessionId)).activeRun ?? null;
}
