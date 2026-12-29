import path from "node:path";
import { createHash } from "node:crypto";
import { readdir } from "node:fs/promises";
import { putAuthorizedOnceExact, readAuthorizedReadOnly } from "./authority.js";
import { hookIntentId, readUserRequestSource } from "./user-request-source.js";
import { userRequestStatus } from "./user-request.js";
const bucket = "instruction-queue";
const key = (s) => createHash("sha256").update(s).digest("hex");
const directory = (s) => process.platform === "win32" ? path.resolve(s).toLowerCase() : path.resolve(s);
async function optional(data, category, id) {
    try {
        return await readAuthorizedReadOnly(data, category, id);
    }
    catch (error) {
        if (error.code === "ENOENT" && error.path === path.join(data, category, id + ".json"))
            return;
        throw error;
    }
}
/** Resolve the preceding request even before Begin has acquired a session lease. */
export async function previousInstruction(data, source, projectRoot) {
    if (!source.parentSourceId)
        return;
    for (let n = (source.instructionSequence ?? 1) - 1; n >= 0; n--) {
        let sourceId = source.parentSourceId;
        if (n) {
            const event = await readAuthorizedReadOnly(data, "instruction-order", source.parentSourceId + "-" + n);
            if (event.parent !== source.parentSourceId || event.instructionSequence !== n)
                throw new Error("Instruction order binding mismatch");
            sourceId = event.id;
        }
        let id = hookIntentId(sourceId);
        let issued = await optional(data, "intents", id);
        if (!issued) {
            // Named tasks are keyed by repository scope. Resolve their authenticated
            // issuance first, then read the current consumption state of that intent.
            const selector = key(JSON.stringify([path.resolve(projectRoot), source.sessionId, source.turnId, sourceId]));
            const receipt = await optional(data, "intent-issuance", selector);
            if (!receipt || receipt.intent.sourceRequestId !== sourceId)
                continue;
            id = receipt.intent.intentId;
            issued = await readAuthorizedReadOnly(data, "intents", id);
        }
        if (!issued)
            continue;
        if (issued.sessionId !== source.sessionId || issued.turnId !== source.turnId || issued.sourceRequestId !== sourceId ||
            issued.intentId !== id || directory(issued.projectRoot) !== directory(projectRoot))
            throw new Error("Instruction owner or source mismatch");
        if (!issued.consumed && !issued.resumeOf)
            return issued;
    }
}
/** Queue a dependency only. The immutable intent carries the scope and ownership. */
export async function queueInstruction(data, entry) {
    if (entry.intentId !== hookIntentId(entry.sourceId) || entry.after === entry.intentId)
        throw new Error("Invalid instruction dependency");
    return putAuthorizedOnceExact(data, bucket, key(entry.sessionId) + "-" + entry.sourceId, entry);
}
async function released(data, entry) {
    const predecessor = await readAuthorizedReadOnly(data, "intents", entry.after);
    if (predecessor.intentId !== entry.after || directory(predecessor.projectRoot) !== directory(entry.projectRoot))
        throw new Error("Instruction dependency belongs to another repository");
    if (!predecessor.consumed)
        return (await userRequestStatus(data, { projectRoot: entry.projectRoot, intentId: predecessor.intentId })).status === "revoked";
    const { LifecycleStore } = await import("./lifecycle.js");
    const store = new LifecycleStore(data, async () => { throw new Error("Instruction lookup cannot execute gates"); });
    const run = await store.readOwnershipRun(predecessor.intentId, false);
    return run.status === "paused" || (run.status === "green" && run.phase === "complete");
}
export async function assertInstructionEligible(data, query) {
    const status = await userRequestStatus(data, { projectRoot: query.projectRoot, intentId: query.intentId });
    const cancelled = query.sourceId && await optional(data, "instruction-cancellations", query.sourceId);
    if (status.status === "revoked" || cancelled)
        throw Object.assign(new Error("User cancelled this task. Preserve its evidence and pause the current run."), { code: "instruction_revoked" });
    if (!query.sourceId)
        return;
    const entry = await optional(data, bucket, key(query.sessionId) + "-" + query.sourceId);
    if (!entry)
        return;
    if (entry.sessionId !== query.sessionId || entry.sourceId !== query.sourceId || entry.intentId !== query.intentId ||
        directory(entry.projectRoot) !== directory(query.projectRoot))
        throw new Error("Instruction queue binding mismatch");
    if (!await released(data, entry))
        throw new Error("Instruction queued behind " + entry.after + ". Continue after its signed pause or completion.");
}
/** Stop and reconnect deliver ready work. Only normal Begin may acquire ownership. */
export async function nextInstruction(data, query) {
    const prefix = key(query.sessionId) + "-";
    const names = await readdir(path.join(data, bucket)).catch(error => {
        if (error.code !== "ENOENT")
            throw error;
        return [];
    });
    const entries = [];
    for (const name of names.filter(name => name.startsWith(prefix) && name.endsWith(".json"))) {
        const entry = await readAuthorizedReadOnly(data, bucket, name.slice(0, -5));
        if (name !== prefix + entry.sourceId + ".json" || entry.sessionId !== query.sessionId || entry.intentId !== hookIntentId(entry.sourceId))
            throw new Error("Instruction queue identity mismatch");
        const issued = await readAuthorizedReadOnly(data, "intents", entry.intentId);
        if (issued.consumed)
            continue;
        if (issued.sessionId !== entry.sessionId || issued.turnId !== entry.turnId || issued.sourceRequestId !== entry.sourceId ||
            issued.intentId !== entry.intentId || directory(issued.projectRoot) !== directory(entry.projectRoot))
            throw new Error("Instruction queue intent mismatch");
        entries.push(entry);
    }
    for (const entry of entries.sort((a, b) => a.recordedAt.localeCompare(b.recordedAt) || a.instructionSequence - b.instructionSequence)) {
        if (directory(query.projectRoot) !== directory(entry.projectRoot))
            continue;
        if (!await readUserRequestSource(data, entry))
            throw new Error("Missing queued instruction evidence");
        if ((await userRequestStatus(data, entry)).status === "revoked")
            continue;
        if (await released(data, entry))
            return entry;
    }
}
