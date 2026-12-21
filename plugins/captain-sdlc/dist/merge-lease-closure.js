import { createHash } from "node:crypto";
import { putAuthorizedOnceExact, readAuthorizedLeaseSnapshotReadOnly, readAuthorizedReadOnly } from "./authority.js";
const hash = (value) => createHash("sha256").update(value).digest("hex");
const binding = (leaseId, revision, payload) => hash(JSON.stringify({ leaseId, revision, state: "held", payload }));
export async function captureMergeLeaseGeneration(dataRoot, leaseId, owner, token) {
    const lease = await readAuthorizedLeaseSnapshotReadOnly(dataRoot, leaseId);
    if (!lease || lease.state !== "held" || lease.revision === null || lease.payload.intentId !== owner || lease.payload.leaseToken !== token)
        throw new Error("merge lease authority changed while recording its generation");
    return { leaseId, revision: lease.revision, generation: binding(leaseId, lease.revision, lease.payload) };
}
export function closedGenerationState(generation, lease) {
    if (!lease || lease.revision === null || lease.revision < generation.revision)
        throw new Error("completed merge lease generation history is missing or regressed");
    const samePayload = binding(generation.leaseId, generation.revision, lease.payload) === generation.generation;
    if (lease.state === "held" && lease.revision === generation.revision && samePayload)
        return "held";
    if (lease.state === "released" && lease.revision === generation.revision + 1 && samePayload)
        return "released";
    if (lease.revision > generation.revision + 1)
        return "replacement";
    throw new Error("completed merge lease generation differs from its signed receipt");
}
export async function recordMergeLeaseClosure(dataRoot, token, receipt) {
    await putAuthorizedOnceExact(dataRoot, "merge-lease-closures", hash(token), receipt);
}
export async function readMergeLeaseClosure(dataRoot, token) {
    try {
        return await readAuthorizedReadOnly(dataRoot, "merge-lease-closures", hash(token));
    }
    catch (error) {
        if (error.code !== "ENOENT")
            throw error;
    }
}
