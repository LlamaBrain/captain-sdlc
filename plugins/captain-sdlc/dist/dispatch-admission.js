import { createHash } from "node:crypto";
import { watch } from "node:fs";
import { mkdir, readdir } from "node:fs/promises";
import path from "node:path";
import { putAuthorizedOnceExact, readAuthorizedReadOnly } from "./authority.js";
import { readUserRequestSource } from "./user-request-source.js";
import { requestsTaskContinuation, userRequestStatus } from "./user-request.js";
const admissionHash = (input) => createHash("sha256").update(JSON.stringify(input)).digest("hex");
const dispatchRequestsBucket = "dispatch-requests";
async function signedMessage(data, key) {
    const source = await readUserRequestSource(data, key);
    if (!source)
        return;
    if (!key.supplementId)
        return source.originalText;
    const note = await readAuthorizedReadOnly(data, "user-request-supplements", key.supplementId);
    const { id, recordedAt, ...binding } = note;
    if (id !== key.supplementId || admissionHash(binding) !== id || binding.sourceId !== source.id ||
        binding.sourceSha256 !== admissionHash(source))
        throw new Error("Supplement does not match the authenticated source");
    return binding.originalText;
}
// Only route possible additions for assessment. Preserve explicit pauses, corrections,
// redirects, restrictions and existing Captain directives on the original intake path.
export async function captureDispatchRequest(data, request) {
    const message = (await signedMessage(data, request))?.trim();
    if (!message || !requestsTaskContinuation(message) ||
        /\[Captain |\b(?:stop|cancel|withdraw|revoke|instead|rather than|do not|don't|pause|commit|merge|push|publish)\b/i.test(message) ||
        /\b(?:this|that|same|previous|current|earlier)\s+(?:change|patch|task|fix|work|request|implementation)\b/i.test(message) ||
        /\b(?:in|on|of|to|for|from|with)\s+(?:this|that)\s+\w+/i.test(message) ||
        /^(?:please\s+)?(?:continue|resume|go ahead|fix it|do it|approve|authorize)\b/i.test(message))
        return;
    const id = request.supplementId ?? request.sourceId;
    await putAuthorizedOnceExact(data, dispatchRequestsBucket, id, request);
    return id;
}
async function admissionPermission(data, key) {
    const prompt = await signedMessage(data, key);
    if (!prompt)
        return "unverified";
    const status = await userRequestStatus(data, key);
    if (status.status === "revoked")
        return "stop";
    const receipt = status.receipts.find(r => r.objectiveLines.length);
    if (status.status !== "expressed" || receipt?.decision !== "expressed" || receipt.basis !== "direct_instruction" ||
        receipt.source !== "UserPromptSubmit" || receipt.sessionId !== key.sessionId || receipt.turnId !== key.turnId ||
        receipt.originalText !== prompt || receipt.scopeSha256 !== status.scopeSha256)
        return "unverified";
    return receipt;
}
function canonicalWriterPaths(paths) {
    if (!paths.length)
        throw new Error("Empty writer scope");
    return paths.map(name => {
        if (name.split("/").some(segment => !segment || /[. ]$|[\\:*?"<>|\x00-\x1f]/.test(segment)))
            throw new Error("Expected canonical repository-relative paths");
        return name.normalize("NFC").toLowerCase();
    });
}
function overlap(a, b) {
    return a.some(x => b.some(y => x === y || x.startsWith(y + "/") || y.startsWith(x + "/")));
}
function admissionBinding(view, receipt) {
    const { activeIntentId, activeRunId, generation, parts } = view;
    if (!generation || !activeIntentId || !activeRunId || !parts.length || new Set(parts.map(p => p.id)).size !== parts.length)
        throw new Error("Expected an exact admission generation and unique approved portions");
    for (const part of parts) {
        if (!part.id)
            throw new Error("Missing portion identity");
        canonicalWriterPaths(part.paths);
    }
    return { activeIntentId, activeRunId, generation, parts, intentId: receipt.intentId, receiptId: receipt.id, scope: receipt.scopeSha256 };
}
function admissionBlocker(view, job) {
    const { operationId } = job;
    const claims = view.claims.map(claim => ({ owner: claim.owner, paths: canonicalWriterPaths(claim.paths) }));
    if (!Number.isSafeInteger(view.remaining) || view.remaining < 1)
        return { operationId, state: "budget" };
    const conflict = claims.find(c => overlap(c.paths, canonicalWriterPaths(job.paths)));
    if (conflict)
        return { operationId, state: "overlap", owner: conflict.owner };
    if (!Number.isSafeInteger(view.freeSlots) || view.freeSlots < 1)
        return { operationId, state: "capacity" };
}
// This coalesces local observers only. Durable deduplication and contention across
// processes are handled by the host's atomic reservation, keyed by operationId.
const inFlight = new WeakMap();
async function lookup(host, id) {
    try {
        return await host.lookup(id);
    }
    catch {
        return "unknown";
    }
}
export async function admitIndependentWork(data, key, host) {
    const parts = [];
    const receipt = await admissionPermission(data, key);
    if (typeof receipt === "string")
        return { state: receipt, parts };
    const initial = structuredClone(await host.inspect(receipt));
    if ((key.activeIntentId !== undefined && key.activeIntentId !== initial.activeIntentId) ||
        (key.runId !== undefined && key.runId !== initial.activeRunId))
        throw new Error("Dispatch owner changed");
    if (initial.disposition !== "add")
        return { state: initial.disposition, parts };
    if (initial.activeIntentId === key.intentId)
        return { state: "correct", parts };
    if (!Number.isSafeInteger(initial.remaining) || initial.remaining < 1)
        return { state: "budget", parts };
    const plan = admissionBinding(initial, receipt);
    const id = key.supplementId ?? key.sourceId;
    await putAuthorizedOnceExact(data, "dispatch-admissions", id, plan);
    const planHash = admissionHash(plan);
    const pending = inFlight.get(host) ?? new Map();
    inFlight.set(host, pending);
    for (const part of plan.parts) {
        const operationId = admissionHash([id, planHash, part.id]);
        const job = { ...part, operationId, intentId: key.intentId, generation: plan.generation };
        const observed = await lookup(host, operationId);
        if (observed !== "absent") {
            parts.push({ operationId, state: observed === "started" ? "started" : "uncertain" });
            continue;
        }
        const recheck = async () => {
            const current = await admissionPermission(data, key);
            if (typeof current === "string")
                throw new Error("Admission permission changed or withdrawn");
            const view = await host.inspect(current);
            if (view.disposition !== "add" || admissionHash(admissionBinding(view, current)) !== planHash)
                throw new Error("Admission changed before reservation");
            return admissionBlocker(view, job);
        };
        const wait = await recheck();
        if (wait) {
            parts.push(wait);
            continue;
        }
        const reserve = async () => {
            const prior = await lookup(host, operationId);
            if (prior !== "absent")
                return { operationId, state: prior === "started" ? "started" : "uncertain" };
            let failedFence;
            const fence = async () => {
                try {
                    if (await recheck())
                        throw new Error("Admission capacity or writer ownership changed");
                }
                catch (e) {
                    failedFence = e;
                    throw e;
                }
            };
            try {
                return { operationId, state: await host.reserveOnce(job, fence) };
            }
            catch {
                if (failedFence)
                    throw failedFence;
                const state = await lookup(host, operationId);
                return { operationId, state: state === "started" ? "started" : "uncertain" };
            }
        };
        const localKey = JSON.stringify([path.resolve(data), operationId]);
        let task = pending.get(localKey);
        if (!task) {
            task = reserve().finally(() => pending.delete(localKey));
            pending.set(localKey, task);
        }
        parts.push(await task);
    }
    return { state: "admitted", parts };
}
// Subscribe before scanning so a request arriving during startup cannot fall between them.
// Only signed records select work. Watch events and availability notifications are hints.
export async function observeDispatchRequests(data, host) {
    const dir = path.join(data, dispatchRequestsBucket);
    await mkdir(dir, { recursive: true });
    let closed = false, pending = false;
    let active;
    const inspect = async (file) => {
        const id = file.slice(0, -5);
        const key = await readAuthorizedReadOnly(data, dispatchRequestsBucket, id);
        if ((key.supplementId ?? key.sourceId) !== id)
            throw new Error("Dispatch request identity changed");
        const prompt = await signedMessage(data, key);
        if (!prompt || closed)
            return;
        const intentId = await host.resolve({ ...key, prompt });
        if (!intentId || closed || intentId === key.activeIntentId)
            return;
        await admitIndependentWork(data, { ...key, intentId }, host);
    };
    const scan = async () => {
        do {
            pending = false;
            for (const file of await readdir(dir)) {
                if (closed)
                    return;
                if (/^[a-f0-9]{64}\.json$/.test(file))
                    await inspect(file).catch(host.onError);
            }
        } while (pending && !closed);
    };
    const wake = () => {
        if (closed)
            return;
        if (active) {
            pending = true;
            return;
        }
        active = scan().catch(host.onError).finally(() => { active = undefined; });
    };
    const watcher = watch(dir, (_, name) => { if (!name || name.endsWith(".json"))
        wake(); });
    watcher.on("error", host.onError);
    const unsubscribe = host.subscribe?.(wake);
    wake();
    await active;
    return { async close() { closed = true; watcher.close(); unsubscribe?.(); await active; } };
}
