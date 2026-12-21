import { createHash } from "node:crypto";
import { putAuthorizedOnceExact, readAuthorizedLeaseSnapshotReadOnly, readAuthorizedReadOnly } from "./authority.js";

export type MergeLeaseSnapshot = NonNullable<Awaited<ReturnType<typeof readAuthorizedLeaseSnapshotReadOnly>>>;
export type MergeLeaseGeneration = { leaseId: string; revision: number; generation: string };
export type MergeActivity = {
  token: string;
  operation: MergeLeaseGeneration;
  resources: MergeLeaseGeneration[];
  deferredReleases: Array<{ generation: MergeLeaseGeneration; token: string }>;
};
export type MergeLeaseClosure = {
  schemaVersion: 1;
  mergeId: string;
  sessionId: string;
  mergeRevision: number;
  mergeSha256: string;
  operation: MergeLeaseGeneration;
  resources: MergeLeaseGeneration[];
};

const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const binding = (leaseId: string, revision: number, payload: MergeLeaseSnapshot["payload"]) =>
  hash(JSON.stringify({ leaseId, revision, state: "held", payload }));

export async function captureMergeLeaseGeneration(dataRoot: string, leaseId: string, owner: string, token: string): Promise<MergeLeaseGeneration> {
  const lease = await readAuthorizedLeaseSnapshotReadOnly(dataRoot, leaseId);
  if (!lease || lease.state !== "held" || lease.revision === null || lease.payload.intentId !== owner || lease.payload.leaseToken !== token)
    throw new Error("merge lease authority changed while recording its generation");
  return { leaseId, revision: lease.revision, generation: binding(leaseId, lease.revision, lease.payload) };
}

export function closedGenerationState(generation: MergeLeaseGeneration, lease: MergeLeaseSnapshot | undefined) {
  if (!lease || lease.revision === null || lease.revision < generation.revision) throw new Error("completed merge lease generation history is missing or regressed");
  const samePayload = binding(generation.leaseId, generation.revision, lease.payload) === generation.generation;
  if (lease.state === "held" && lease.revision === generation.revision && samePayload) return "held";
  if (lease.state === "released" && lease.revision === generation.revision + 1 && samePayload) return "released";
  if (lease.revision > generation.revision + 1) return "replacement";
  throw new Error("completed merge lease generation differs from its signed receipt");
}

export async function recordMergeLeaseClosure(dataRoot: string, token: string, receipt: MergeLeaseClosure) {
  await putAuthorizedOnceExact(dataRoot, "merge-lease-closures", hash(token), receipt);
}

export async function readMergeLeaseClosure(dataRoot: string, token: string): Promise<MergeLeaseClosure | undefined> {
  try {
    return await readAuthorizedReadOnly<MergeLeaseClosure>(dataRoot, "merge-lease-closures", hash(token));
  } catch (error: any) {
    if (error.code !== "ENOENT") throw error;
  }
}
