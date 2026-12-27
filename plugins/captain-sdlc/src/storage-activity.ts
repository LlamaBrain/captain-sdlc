import { createHash, randomUUID } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { acquireAuthorizedLease, readAuthorizedLeaseSnapshotReadOnly, readAuthorizedLeaseState, releaseAuthorizedLease, releaseAuthorizedLeaseAtGeneration } from "./authority.js";
import { storageRegistrationId, type WorktreeRegistration } from "./worktree-storage.js";

type Reservation = { intentId: string; leaseToken: string; operation: string; registration_id: string; worktree_path: string; git_dir: string };
type TopicReservation = Reservation & { approval: string; ownerHost: string; ownerPid: number };
export type OrdinaryActivityGeneration = { revision: number; generation: string };
type MutationReservation = Reservation & { ownerHost: string; ownerPid: number };
type MutationKind = "lifecycle" | "producer" | "compaction";
const samePath = (a: string, b: string) => process.platform === "win32" ? path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase() : path.resolve(a) === path.resolve(b);
// Shared cleanup already fences this exact branch resource; ordinary activity must use it too.
const leaseId = (registration: WorktreeRegistration) => createHash("sha256").update(`${path.resolve(registration.common_git_dir)}\0refs/heads/${registration.branch}`.toLowerCase()).digest("hex");
const reservationId = (registration: WorktreeRegistration) => "ordinary-" + storageRegistrationId(registration.common_git_dir, registration.worktree_path);
function owns(payload: Reservation, registration: WorktreeRegistration) {
  return payload.intentId === reservationId(registration) && payload.operation === "ordinary-worktree-active" &&
    payload.registration_id === storageRegistrationId(registration.common_git_dir, registration.worktree_path) &&
    typeof payload.worktree_path === "string" && samePath(payload.worktree_path, registration.worktree_path) &&
    typeof payload.git_dir === "string" && samePath(payload.git_dir, registration.git_dir);
}

function exactGeneration(id: string, revision: number, payload: Reservation) {
  return { revision, generation: createHash("sha256").update(JSON.stringify({ leaseId: id, revision, state: "held", payload })).digest("hex") };
}

export function ordinaryStorageMutationId(registration: WorktreeRegistration) {
  const identity = storageRegistrationId(registration.common_git_dir, registration.worktree_path);
  return createHash("sha256").update(`ordinary-storage-mutation\0${identity}`).digest("hex");
}

/** The short fence serializes filesystem changes while the task retains its branch reservation. */
export async function withOrdinaryStorageMutation<T>(
  dataRoot: string, registration: WorktreeRegistration, kind: MutationKind,
  run: (assertLease: () => Promise<void>, revision: number, stoppedCompaction: boolean) => Promise<T>,
): Promise<T> {
  const id = ordinaryStorageMutationId(registration);
  const registrationId = storageRegistrationId(registration.common_git_dir, registration.worktree_path);
  const owner = reservationId(registration);
  const prior = await readAuthorizedLeaseSnapshotReadOnly<MutationReservation>(dataRoot, id);
  let stoppedCompaction = false;
  if (prior) {
    const old = prior.payload;
    const matches = !prior.legacy && prior.revision !== null && old.intentId === owner && old.registration_id === registrationId &&
      typeof old.worktree_path === "string" && samePath(old.worktree_path, registration.worktree_path) &&
      typeof old.git_dir === "string" && samePath(old.git_dir, registration.git_dir) &&
      old.ownerHost === os.hostname() && Number.isSafeInteger(old.ownerPid) && old.ownerPid > 0;
    const replayable = matches && (old.operation === "ordinary-storage-compaction" || old.operation === "ordinary-storage-lifecycle");
    let stopped = false;
    if (replayable) {
      try { process.kill(old.ownerPid, 0); }
      catch (error) { stopped = (error as NodeJS.ErrnoException).code === "ESRCH"; }
    }
    if (prior.state === "held") {
      if (!replayable || prior.revision === null) throw new Error("Ordinary worktree has an active or unverified storage mutation or producer.");
      if (!stopped) throw new Error("Ordinary worktree storage mutation owner is active or cannot be verified stopped.");
      await releaseAuthorizedLeaseAtGeneration(dataRoot, id, owner, old.leaseToken, prior.revision,
        exactGeneration(id, prior.revision, old).generation);
    }
    // The prior release can itself have been interrupted before the recovery claim.
    stoppedCompaction = stopped && old.operation === "ordinary-storage-compaction";
  }
  const payload: MutationReservation = { intentId: owner, leaseToken: randomUUID(), operation: `ordinary-storage-${kind}`,
    registration_id: registrationId, worktree_path: registration.worktree_path, git_dir: registration.git_dir,
    ownerHost: os.hostname(), ownerPid: process.pid };
  await acquireAuthorizedLease(dataRoot, id, payload);
  let acquired: OrdinaryActivityGeneration | undefined;
  try {
    const snapshot = await readAuthorizedLeaseSnapshotReadOnly<MutationReservation>(dataRoot, id);
    if (!snapshot || snapshot.state !== "held" || snapshot.revision === null ||
        JSON.stringify(snapshot.payload) !== JSON.stringify(payload)) throw new Error("Ordinary storage mutation lease changed.");
    const generation = exactGeneration(id, snapshot.revision, payload);
    acquired = generation;
    return await run(async () => {
      const current = await readAuthorizedLeaseSnapshotReadOnly<MutationReservation>(dataRoot, id);
      if (!current || current.state !== "held" || current.revision !== generation.revision ||
          exactGeneration(id, generation.revision, current.payload).generation !== generation.generation) {
        throw new Error("Ordinary storage mutation lease changed.");
      }
    }, generation.revision, stoppedCompaction);
  } finally {
    if (acquired) {
      await releaseAuthorizedLeaseAtGeneration(dataRoot, id, owner, payload.leaseToken, acquired.revision, acquired.generation);
    } else {
      await releaseAuthorizedLease(dataRoot, id, owner, payload.leaseToken);
    }
  }
}

export async function captureOrdinaryActivity(dataRoot: string, registration: WorktreeRegistration) {
  const id = leaseId(registration), current = await readAuthorizedLeaseSnapshotReadOnly<Reservation>(dataRoot, id);
  if (!current || current.state === "released") return;
  if (current.legacy || current.revision === null || !owns(current.payload, registration)) {
    throw new Error("Cannot capture an exact ordinary activity generation for the selected task.");
  }
  return exactGeneration(id, current.revision, current.payload);
}

export async function finishExactOrdinaryActivity(dataRoot: string, registration: WorktreeRegistration, expected: OrdinaryActivityGeneration) {
  const id = leaseId(registration), current = await readAuthorizedLeaseSnapshotReadOnly<Reservation>(dataRoot, id);
  if (!current || current.legacy || current.revision === null || !owns(current.payload, registration) ||
      current.revision !== expected.revision + (current.state === "released" ? 1 : 0) ||
      exactGeneration(id, expected.revision, current.payload).generation !== expected.generation) {
    throw new Error("Ordinary task activity advanced beyond its authorized retirement generation.");
  }
  if (current.state === "held") {
    await releaseAuthorizedLeaseAtGeneration(dataRoot, id, current.payload.intentId, current.payload.leaseToken,
      expected.revision, expected.generation);
  }
}

/** This is a task reservation, never a claim about the short-lived helper process. */
export async function readOrdinaryActivity(dataRoot: string, registration: WorktreeRegistration): Promise<"active" | "inactive" | "reserved"> {
  const current = await readAuthorizedLeaseState<Reservation>(dataRoot, leaseId(registration));
  if (!current || current.state === "released") return "inactive";
  return owns(current.payload, registration) ? "active" : "reserved";
}

export async function markOrdinaryActive(
  dataRoot: string, registration: WorktreeRegistration, pendingRetirement?: OrdinaryActivityGeneration,
): Promise<void> {
  const activity = await readOrdinaryActivity(dataRoot, registration);
  if (activity === "active") {
    const current = await captureOrdinaryActivity(dataRoot, registration);
    if (!current) throw new Error("Ordinary activity changed before resume; retry the exact worktree.");
    if (pendingRetirement?.revision === current.revision && pendingRetirement.generation === current.generation) {
      throw new Error("Pending exact retirement still owns the original task reservation; resolve it before resuming.");
    }
    return;
  }
  if (activity === "reserved") throw new Error("Worktree branch is reserved by another storage operation");
  await acquireAuthorizedLease(dataRoot, leaseId(registration), {
    intentId: reservationId(registration), leaseToken: randomUUID(), operation: "ordinary-worktree-active",
    registration_id: storageRegistrationId(registration.common_git_dir, registration.worktree_path),
    worktree_path: registration.worktree_path, git_dir: registration.git_dir,
  });
}

/** Recover only the exact previously authorized ordinary pruning operation. */
export async function releaseStoppedOrdinaryTopicRetirement(
  dataRoot: string, registration: WorktreeRegistration, approval: string,
  validateApproval: () => Promise<void>,
): Promise<"idle" | "other" | "released"> {
  const id = leaseId(registration);
  const prior = await readAuthorizedLeaseSnapshotReadOnly<TopicReservation>(dataRoot, id);
  if (!prior || prior.state === "released") return "idle";
  const existing = prior.payload;
  if (prior.legacy || prior.revision === null || existing.operation !== "ordinary-topic-retirement" ||
      existing.intentId !== reservationId(registration) ||
      existing.registration_id !== storageRegistrationId(registration.common_git_dir, registration.worktree_path) ||
      typeof existing.worktree_path !== "string" || !samePath(existing.worktree_path, registration.worktree_path) ||
      typeof existing.git_dir !== "string" || !samePath(existing.git_dir, registration.git_dir) ||
      existing.approval !== approval || existing.ownerHost !== os.hostname() ||
      !Number.isSafeInteger(existing.ownerPid) || existing.ownerPid <= 0) {
    return "other";
  }
  let stopped = false;
  try { process.kill(existing.ownerPid, 0); }
  catch (error) { stopped = (error as NodeJS.ErrnoException).code === "ESRCH"; }
  if (!stopped) throw new Error("Prior ordinary topic pruning owner is not verified stopped.");
  await validateApproval();
  await releaseAuthorizedLeaseAtGeneration(dataRoot, id, existing.intentId, existing.leaseToken,
    prior.revision, exactGeneration(id, prior.revision, existing).generation);
  return "released";
}

/** Serialize ref pruning with ordinary activity and with cleanup of the same checkout. */
export async function withOrdinaryTopicRetirement<T>(
  dataRoot: string, registration: WorktreeRegistration, approval: string,
  validateApproval: () => Promise<void>, run: (assertLease: () => Promise<void>) => Promise<T>,
): Promise<T> {
  const id = leaseId(registration);
  const payload: TopicReservation = { intentId: reservationId(registration), leaseToken: randomUUID(),
    operation: "ordinary-topic-retirement", registration_id: storageRegistrationId(registration.common_git_dir, registration.worktree_path),
    worktree_path: registration.worktree_path, git_dir: registration.git_dir, approval, ownerHost: os.hostname(), ownerPid: process.pid };
  if (await releaseStoppedOrdinaryTopicRetirement(dataRoot, registration, approval, validateApproval) === "other") {
    throw new Error("Ordinary topic ref still has another active reservation.");
  }
  await validateApproval();
  await acquireAuthorizedLease(dataRoot, id, payload);
  let acquired: OrdinaryActivityGeneration | undefined;
  try {
    const snapshot = await readAuthorizedLeaseSnapshotReadOnly<TopicReservation>(dataRoot, id);
    if (!snapshot || snapshot.state !== "held" || snapshot.revision === null ||
        JSON.stringify(snapshot.payload) !== JSON.stringify(payload)) throw new Error("Ordinary topic ref retirement lease was not verified.");
    const generation = exactGeneration(id, snapshot.revision, payload);
    acquired = generation;
    return await run(async () => {
      const current = await readAuthorizedLeaseSnapshotReadOnly<TopicReservation>(dataRoot, id);
      if (!current || current.state !== "held" || current.revision !== generation.revision ||
          exactGeneration(id, current.revision, current.payload).generation !== generation.generation) {
        throw new Error("Ordinary topic ref retirement lease changed.");
      }
    });
  } finally {
    if (acquired) await releaseAuthorizedLeaseAtGeneration(dataRoot, id, payload.intentId, payload.leaseToken,
      acquired.revision, acquired.generation);
    else await releaseAuthorizedLease(dataRoot, id, payload.intentId, payload.leaseToken);
  }
}

/** Only explicit completion of the selected task can release its active reservation. */
export async function finishOrdinaryActivity(dataRoot: string, registration: WorktreeRegistration): Promise<void> {
  const current = await readAuthorizedLeaseState<Reservation>(dataRoot, leaseId(registration));
  if (!current || current.state === "released") return;
  if (!owns(current.payload, registration)) throw new Error("Worktree branch has an active foreign reservation; preserve its owner");
  await releaseAuthorizedLease(dataRoot, leaseId(registration), current.payload.intentId, current.payload.leaseToken);
}
