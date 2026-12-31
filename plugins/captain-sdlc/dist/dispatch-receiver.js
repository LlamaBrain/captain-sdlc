import { createHash } from "node:crypto";
import { readdir } from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual as equal } from "node:util";
import { putAuthorizedOnceExact, readAuthorizedLeaseSnapshotReadOnly, readAuthorizedReadOnly as read } from "./authority.js";
import { bindFresh, boundFresh, checkFreshHead, pendingFresh } from "./dispatch-fresh.js";
import * as admission from "./dispatch-admission.js";
import { readUserRequestSource } from "./user-request-source.js";
const hash = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const sameRoot = (a, b) => path.relative(path.resolve(a), path.resolve(b)) === "";
const orderedReader = Reflect.get(admission, "readCurrentDispatchPrompt");
const unverified = { state: "unverified" };
const uncertain = { state: "uncertain" };
const disconnected = { state: "waiting", reason: "authenticated_receiver_required" };
const idOf = (key) => key.supplementId ?? key.sourceId;
async function optional(data, bucket, id) {
    try {
        return await read(data, bucket, id);
    }
    catch (e) {
        if (e.code !== "ENOENT")
            throw e;
    }
}
async function current(data, key) {
    // STEERING owns the ordered reader on integrated builds. Older packages have no order:
    // accept only an isolated original event, never infer chronology from mtimes.
    if (typeof orderedReader === "function")
        return orderedReader(data, key);
    if (key.supplementId)
        return;
    const source = await readUserRequestSource(data, key);
    if (!source)
        return;
    for (const bucket of ["user-request-sources", "user-request-supplements"]) {
        const files = await readdir(path.join(data, bucket)).catch(e => {
            if (e.code !== "ENOENT")
                throw e;
            return [];
        });
        for (const file of files) {
            if (!file.endsWith(".json") || (bucket === "user-request-sources" && file === source.id + ".json"))
                continue;
            const other = await read(data, bucket, file.slice(0, -5));
            if (other.sessionId === source.sessionId && sameRoot(other.commonGitDir, source.commonGitDir))
                return;
        }
    }
    return source.originalText;
}
async function owns(data, run) {
    if (!run.sessionLeaseId || !run.sessionLeaseToken || run.status === "paused" || run.status === "green")
        return false;
    const lease = await readAuthorizedLeaseSnapshotReadOnly(data, run.sessionLeaseId);
    const token = run.activationToken ?? run.operationToken;
    return !!lease && !lease.legacy && lease.state === "held" && lease.payload.operation === "session-active" &&
        lease.payload.sessionId === run.sessionId && lease.payload.intentId === run.intentId && lease.payload.runId === run.runId &&
        lease.payload.leaseToken === run.sessionLeaseToken && lease.payload.operationToken === token;
}
async function parentMatches(data, store, key) {
    const run = await store.readRuntimeCompatibleRun(key.activeIntentId);
    return run.runId === key.runId && run.sessionId === key.sessionId &&
        sameRoot(run.projectRoot, key.projectRoot) && await owns(data, run);
}
async function authorized(data, store, key, grant, prompt) {
    if (grant.requestId !== idOf(key) || !grant.generation || grant.action !== "record_red" || grant.role !== "tester" ||
        grant.sessionId === key.sessionId || grant.intentId === key.activeIntentId || !sameRoot(grant.projectRoot, key.projectRoot) ||
        !await parentMatches(data, store, key))
        return false;
    const b = await store.readRuntimeCompatibleRun(grant.intentId);
    if (b.sessionId !== grant.sessionId || b.turnId !== grant.turnId || b.runId !== grant.runId || b.baseHead !== grant.head ||
        !sameRoot(b.projectRoot, grant.projectRoot) || !await owns(data, b))
        return false;
    const request = await store.userRequests({ projectRoot: key.projectRoot, intentId: grant.intentId, sessionId: key.sessionId });
    const source = request.receipts.find(r => r.objectiveLines.length);
    return request.status === "expressed" && request.scopeSha256 === grant.scopeSha256 && source?.id === grant.receiptId &&
        source.decision === "expressed" && source.basis === "direct_instruction" && source.source === "UserPromptSubmit" &&
        source.sessionId === key.sessionId && source.turnId === key.turnId && source.originalText === prompt &&
        source.scopeSha256 === grant.scopeSha256 && await current(data, key) === prompt;
}
// Read the contiguous signed run chain, including its watermark, before trusting an
// archived successor. A claimed revision or output hash from the recipient is insufficient.
async function verified(data, store, offer, effect) {
    const { revision, outputSha256, ...identity } = effect;
    if (!equal(offer, identity) || revision !== offer.expectedRevision + 1 || !/^[a-f0-9]{64}$/.test(outputSha256))
        return false;
    const latest = await store.readRuntimeCompatibleRun(offer.intentId);
    if (latest.revision < revision || latest.runId !== offer.runId)
        return false;
    const after = await read(data, "run-revisions", offer.intentId + "-" + revision);
    const before = await read(data, "run-revisions", offer.intentId + "-" + offer.expectedRevision);
    const red = after.evidence.at(-1);
    return before.phase === "tdd_red" && after.phase === "implement" &&
        [before, after].every(r => r.runId === offer.runId && r.sessionId === offer.sessionId && r.turnId === offer.turnId) &&
        after.evidence.length === before.evidence.length + 1 && red?.kind === "tdd_red" && red.outputSha256 === outputSha256;
}
async function journal(data, store, key) {
    const requestId = idOf(key);
    const plan = await optional(data, "dispatch-admissions", requestId);
    if (!plan || plan.parts.length !== 1)
        return;
    if (plan.activeIntentId !== key.activeIntentId || plan.activeRunId !== key.runId)
        throw Error("Dispatch parent changed");
    const operationId = hash([requestId, hash(plan), plan.parts[0].id]);
    const offer = await optional(data, "dispatch-offers", operationId);
    const ack = await optional(data, "dispatch-acceptances", operationId);
    const effect = await optional(data, "dispatch-effects", operationId);
    if (!offer && !ack && !effect)
        return;
    if (!offer || offer.operationId !== operationId || offer.requestId !== requestId || offer.intentId !== plan.intentId ||
        (ack && !equal(ack, acceptance(offer))) || (effect && (!ack || !await verified(data, store, offer, effect))))
        throw Error("Unbound receiver receipt");
    return { offer, ack, effect };
}
const acceptance = (offer) => ({ kind: "recipient_accepted", offer, sessionId: offer.sessionId });
export async function dispatchStatus(data, store, query, live) {
    try {
        const key = await read(data, "dispatch-requests", query.request_id);
        if (idOf(key) !== query.request_id || key.sessionId !== query.session_id || !sameRoot(key.projectRoot, query.project_root))
            return unverified;
        const source = await readUserRequestSource(data, key);
        if (!source)
            return unverified;
        if (key.supplementId) {
            const { id, recordedAt, instructionSequence, ...binding } = await read(data, "user-request-supplements", key.supplementId);
            if (id !== key.supplementId || binding.sourceId !== source.id || binding.sourceSha256 !== hash(source) ||
                hash(binding) !== id)
                return unverified;
        }
        const prior = await journal(data, store, key);
        // A completed parent cannot authorize any new claim. Preserve an already proven
        // historical result under the original request selectors after the parent drains.
        if (!prior?.effect && !await parentMatches(data, store, key))
            return unverified;
        if (prior) {
            const { offer, effect } = prior;
            const consent = await store.userRequests({ projectRoot: key.projectRoot, intentId: offer.intentId });
            if (consent.status === "revoked")
                return { state: "stopped" };
            if (effect)
                return { state: "started", operationId: offer.operationId };
        }
        if ((typeof orderedReader === "function" || !key.supplementId || prior) && !await current(data, key))
            return { state: "waiting", reason: "superseded_or_unordered" };
        if (prior && !live)
            return { state: prior.ack ? "accepted" : "offered", operationId: prior.offer.operationId };
        return live ?? disconnected;
    }
    catch {
        return unverified;
    }
}
// observeDispatchRequests serializes selection and admission. Keep the active selection
// connection-local. Neither the originating text nor a caller-supplied session is a grant.
export async function connectDispatchReceiver(data, store, connection, signal) {
    const live = new Map();
    let closed = false;
    const disconnected = () => closed || signal?.aborted;
    let selected;
    const guard = async () => {
        const { key, grant, prompt } = selected;
        if (disconnected() || !grant || !equal(grant, await connection.grant(grant.requestId)) ||
            !await authorized(data, store, key, grant, prompt))
            throw Error("Receiver assignment changed");
        const b = await store.readRuntimeCompatibleRun(grant.intentId);
        const pending = await pendingFresh(data, grant.requestId);
        if (pending) {
            if (!connection.fresh)
                throw Error("Original receiver required");
            await boundFresh(data, connection.fresh, pending.plan, pending.operationId, grant, b.worktreePath);
            await checkFreshHead(pending.plan, b.commonGitDir);
        }
        const permit = await store.permitFor(grant.sessionId, grant.turnId);
        if (b.revision !== grant.revision || b.phase !== "tdd_red" || b.status !== "running" || b.mutationOperation ||
            !permit?.activated || permit.runRevision !== grant.revision || permit.intentId !== grant.intentId ||
            permit.runId !== grant.runId || permit.sessionId !== grant.sessionId || permit.turnId !== grant.turnId ||
            permit.operationToken !== b.operationToken || permit.activationToken !== (b.activationToken ?? b.operationToken) ||
            permit.sessionLeaseId !== b.sessionLeaseId || permit.sessionLeaseToken !== b.sessionLeaseToken ||
            permit.phase !== b.phase || !sameRoot(permit.worktreePath, b.worktreePath))
            throw Error("Receiver no longer owns the exact ticket");
        if (await current(data, key) !== prompt || disconnected())
            throw Error("Instruction changed before dispatch");
    };
    const prove = async (offer, effect) => {
        if (!await verified(data, store, offer, effect)) {
            live.set(offer.requestId, uncertain);
            throw Error("Receiver effect lacks exact signed successor");
        }
        await putAuthorizedOnceExact(data, "dispatch-effects", offer.operationId, effect);
        live.delete(offer.requestId);
    };
    const reserve = async (job, check, held) => {
        const { key, scope, prompt } = selected;
        const { requestId, intentId, generation } = scope;
        if (job.intentId !== intentId || job.generation !== generation || !equal(job.paths, scope.paths))
            throw Error("Admission no longer matches receiver scope");
        live.set(requestId, uncertain);
        if (!selected.grant) {
            const fresh = connection.fresh;
            if (!fresh || !held || !("worktree" in scope))
                throw Error("Missing fresh receiver");
            const parent = await store.readRuntimeCompatibleRun(key.activeIntentId);
            const reserved = await bindFresh(data, fresh, scope, key.sessionId, job.operationId, parent.commonGitDir, async () => {
                await check();
                if (!await parentMatches(data, store, key) || await current(data, key) !== prompt || disconnected())
                    throw Error("Parent or instruction changed before fresh delivery");
                await held();
            });
            if (reserved !== "reserved") {
                live.set(requestId, { state: "waiting", reason: reserved });
                return reserved;
            }
            selected.grant = structuredClone(await connection.grant(requestId));
        }
        const { grant } = selected;
        if (!grant || grant.requestId !== requestId)
            throw Error("Missing receiver grant");
        const { runId, sessionId, turnId } = grant;
        if (grant.intentId !== intentId || grant.generation !== generation || !equal(job.paths, grant.paths))
            throw Error("Admission no longer matches receiver grant");
        const operationId = job.operationId;
        const offer = { operationId, requestId, intentId, runId, sessionId, turnId,
            expectedRevision: grant.revision, generation, binding: hash(grant) };
        const fence = async () => { await check(); await guard(); if (held)
            await held(); };
        live.set(requestId, uncertain);
        await guard();
        const fresh = await pendingFresh(data, requestId);
        if (disconnected())
            throw Error("Controller disconnected");
        if (Boolean(held) !== Boolean(fresh) || (fresh && fresh.operationId !== operationId))
            throw Error("Unrelated reservation");
        const reserved = fresh ? "reserved" : await connection.reserveOnce(structuredClone(offer), fence);
        if (reserved !== "reserved") {
            live.set(requestId, { state: "waiting", reason: reserved });
            return reserved;
        }
        await fence();
        await putAuthorizedOnceExact(data, "dispatch-offers", operationId, offer);
        const prior = await journal(data, store, key);
        if (!prior || !equal(prior.offer, offer))
            throw Error("Receiver reservation changed");
        if (!prior.ack) {
            await fence();
            live.set(requestId, { state: "offered", operationId });
            const response = await connection.accept(structuredClone(offer), fence);
            if (!response)
                throw Error("Offer awaiting recipient");
            if (!equal(response, offer)) {
                live.set(requestId, uncertain);
                throw Error("Unbound acceptance");
            }
            await fence();
            await putAuthorizedOnceExact(data, "dispatch-acceptances", operationId, acceptance(offer));
        }
        await fence();
        live.set(requestId, uncertain);
        let checked = false;
        const effect = await connection.performOnce(structuredClone(offer), async () => { await fence(); checked = true; });
        if (!effect) {
            live.set(requestId, { state: "accepted", operationId });
            throw Error("Awaiting first work");
        }
        if (!checked)
            throw Error("Receiver skipped the final fence");
        await prove(offer, effect);
        return "started";
    };
    const host = {
        subscribe: wake => connection.subscribe?.(wake) ?? (() => { }),
        onError: error => connection.onError?.(error),
        async resolve({ prompt, ...key }) {
            const id = idOf(key);
            live.set(id, unverified);
            if (!prompt || await current(data, key) !== prompt || !await parentMatches(data, store, key) || disconnected())
                return;
            const grant = structuredClone(await connection.grant(id));
            if (grant) {
                if (!await authorized(data, store, key, grant, prompt))
                    return;
                selected = { key, prompt, scope: grant, grant };
                return grant.intentId;
            }
            const fresh = connection.fresh;
            const scope = structuredClone(await fresh?.select(id));
            if (!fresh || !scope) {
                live.set(id, { state: "waiting", reason: "assignment_required" });
                return;
            }
            const parent = await store.readRuntimeCompatibleRun(key.activeIntentId);
            if (scope.requestId !== id || scope.action !== "record_red" || scope.role !== "tester" ||
                !scope.intentId || scope.intentId === key.activeIntentId || !scope.generation ||
                !/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(scope.head) || !sameRoot(scope.projectRoot, key.projectRoot) ||
                !path.isAbsolute(scope.worktree) || sameRoot(scope.worktree, parent.worktreePath) ||
                !sameRoot(path.dirname(scope.worktree), path.join(path.dirname(parent.commonGitDir), ".captain-sdlc", "worktrees")))
                return;
            if (!fresh.withExclusive || !await fresh.restricted()) {
                live.set(id, { state: "waiting", reason: "restricted_host_required" });
                return;
            }
            selected = { key, prompt, scope };
            return scope.intentId;
        },
        async inspect(receipt) {
            const { scope: grant } = selected;
            if (receipt.id !== grant.receiptId || receipt.scopeSha256 !== grant.scopeSha256)
                throw Error("Receiver receipt mismatch");
            const view = structuredClone(await connection.inspect(grant.requestId));
            if (disconnected() || view.generation !== grant.generation || view.activeIntentId !== selected.key.activeIntentId ||
                view.activeRunId !== selected.key.runId || view.parts.length !== 1 ||
                !equal(view.parts[0].paths, grant.paths) || view.disposition !== "add")
                throw Error("Reservation outside approved receiver scope");
            // Admission performs the canonical path and current-capacity checks. This is the
            // pending reason when it withholds a reservation and does not call reserveOnce.
            const canonical = (name) => name.normalize("NFC").toLowerCase() + "/";
            const overlap = view.claims.some(c => c.paths.some(x => grant.paths.some(y => canonical(x).startsWith(canonical(y)) || canonical(y).startsWith(canonical(x)))));
            const reason = view.remaining < 1 ? "budget" : overlap ? "overlap" : view.freeSlots < 1 ? "capacity" : undefined;
            if (reason)
                live.set(grant.requestId, { state: "waiting", reason });
            return view;
        },
        async lookup(id) {
            const { key, grant } = selected;
            const prior = await journal(data, store, key);
            if (!prior)
                return "absent";
            const { offer, ack, effect } = prior;
            if (!grant || offer.operationId !== id || hash(grant) !== offer.binding) {
                live.set(idOf(key), unverified);
                return "unknown";
            }
            if (effect)
                return "started";
            if (!ack)
                return "absent";
            let observed;
            try {
                observed = await connection.lookup(id);
            }
            catch {
                observed = "unknown";
            }
            if (observed === undefined)
                return "absent";
            if (observed === "unknown") {
                live.set(grant.requestId, uncertain);
                return "unknown";
            }
            await prove(offer, observed);
            return "started";
        },
        async reserveOnce(job, check) {
            const { scope, grant } = selected;
            if (grant && !await pendingFresh(data, scope.requestId))
                return reserve(job, check);
            const fresh = connection.fresh;
            if (!fresh?.withExclusive)
                throw Error("Fresh host writer exclusion required");
            return fresh.withExclusive(job.operationId, async (held) => {
                const fence = async () => {
                    await held();
                    if (disconnected())
                        throw Error("Fresh host disconnected");
                };
                await fence();
                return reserve(job, check, fence);
            });
        },
    };
    const observer = await admission.observeDispatchRequests(data, host);
    return {
        status: (query) => dispatchStatus(data, store, query, live.get(query.request_id)),
        async close() { closed = true; await observer.close(); },
    };
}
