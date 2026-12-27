import { putAuthorizedOnceExact, readAuthorizedReadOnly } from "./authority.js";

type BudgetRequest = { task: string; selection: string; bytes: number; limit: number };
type Reservation = Omit<BudgetRequest, "limit"> & { schemaVersion: 1; ordinal: number };
type BudgetStatus =
  | { state: "reserved"; selection: string; retainedBytes: number }
  | { state: "blocked"; reason: "task-byte-budget" | "task-reservation-limit"; retainedBytes: number };
const bucket = "task-evidence-budget";
const maxReservations = 128;
const digest = /^[a-f0-9]{64}$/;
const positiveBytes = (value: number) => Number.isSafeInteger(value) && value > 0;

async function reservation(root: string, id: string): Promise<Reservation | undefined> {
  try { return await readAuthorizedReadOnly<Reservation>(root, bucket, id); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

function validateReservation(value: Reservation, task: string, ordinal: number) {
  if (value.schemaVersion !== 1 || value.task !== task || value.ordinal !== ordinal ||
      !digest.test(value.selection) || !positiveBytes(value.bytes)) throw new Error("Signed evidence budget reservation is invalid");
}

export async function taskEvidenceReservations(root: string, task: string) {
  if (!digest.test(task)) throw new Error("Invalid evidence budget scope");
  const entries: Reservation[] = [];
  for (let ordinal = 0; ordinal < maxReservations; ordinal++) {
    const entry = await reservation(root, `${task}-${ordinal}`);
    if (!entry) break;
    validateReservation(entry, task, ordinal);
    entries.push(entry);
  }
  return entries;
}

/** Allocate a bounded signed slot before staging, including after a lost receipt. */
export async function reserveTaskEvidenceBytes(root: string, request: BudgetRequest): Promise<BudgetStatus> {
  const { task, selection, bytes, limit } = request;
  if (!digest.test(task) || !digest.test(selection) || !positiveBytes(bytes) || !positiveBytes(limit)) {
    throw new Error("Invalid evidence budget scope");
  }
  let retainedBytes = 0;
  let alreadyReserved = false;
  for (let ordinal = 0; ordinal < maxReservations; ordinal++) {
    const id = `${task}-${ordinal}`;
    let occupied = await reservation(root, id);
    if (!occupied) {
      if (alreadyReserved) return { state: "reserved", selection, retainedBytes };
      if (retainedBytes + bytes > limit) return { state: "blocked", reason: "task-byte-budget", retainedBytes };
      const candidate: Reservation = { schemaVersion: 1, task, selection, bytes, ordinal };
      try {
        await putAuthorizedOnceExact(root, bucket, id, candidate);
        return { state: "reserved", selection, retainedBytes: retainedBytes + bytes };
      } catch (error) {
        occupied = await reservation(root, id);
        if (!occupied) throw error;
      }
    }
    validateReservation(occupied, task, ordinal);
    retainedBytes += occupied.bytes;
    if (occupied.selection === selection) {
      if (occupied.bytes !== bytes) throw new Error("Evidence budget selection changed its bytes");
      alreadyReserved = true;
    }
  }
  if (alreadyReserved) return { state: "reserved", selection, retainedBytes };
  return { state: "blocked", reason: "task-reservation-limit", retainedBytes };
}
