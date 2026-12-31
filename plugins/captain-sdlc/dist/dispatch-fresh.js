import path from "node:path";
import { isDeepStrictEqual as equal, types } from "node:util";
import { putAuthorizedOnceExact as write, readAuthorizedReadOnly as read } from "./authority.js";
import { git } from "./workspace.js";
// A fresh thread is dedicated to exactly one handoff. Absence, loss of the
// original process, unrelated activity or a second marker requires reconciliation.
export async function reconcileFreshDelivery(client, id, open, ownsExclusive) {
    const { threadId, processId, processStart } = open;
    const sameProcess = async () => equal(await client.identity(), { processId, processStart });
    // A persisted revision cannot detect every concurrent live append. Validate
    // both complete row sets and require exclusive control through the effect.
    const header = async () => {
        const page = await client.call("thread/turns/list", { threadId, itemsView: "notLoaded", sortDirection: "desc", limit: 2 });
        const { data, itemsRevision } = page;
        if (!Array.isArray(data) || data.length !== 1 || page.nextCursor != null ||
            typeof itemsRevision !== "string" || !itemsRevision.trim())
            throw Error("Missing unique versioned turn");
        const { id: turnId, status } = data[0];
        if (typeof turnId !== "string" || !turnId || !["completed", "inProgress"].includes(status))
            throw Error("Unexpected fresh turn");
        return { turnId, status, itemsRevision };
    };
    const snapshot = async (turnId) => {
        const items = [], cursors = new Set(), ids = new Set();
        let cursor;
        do {
            const page = await client.call("thread/items/list", {
                threadId, turnId, sortDirection: "asc", limit: 32, ...(cursor ? { cursor } : {}),
            });
            if (!Array.isArray(page.data))
                throw Error("Invalid item history");
            for (const row of page.data) {
                const item = row.item;
                if (row.turnId !== turnId || typeof item?.id !== "string" || !item.id || ids.has(item.id))
                    throw Error("Unbound or repeated item");
                ids.add(item.id);
                items.push(structuredClone(item));
            }
            cursor = page.nextCursor;
            if (cursor == null)
                break;
            if (!cursor || typeof cursor !== "string" || cursors.has(cursor) || cursors.size >= 16)
                throw Error("Unbounded item history");
            cursors.add(cursor);
        } while (true);
        return items;
    };
    try {
        // A trusted host must still own exclusion synchronously at the return point.
        // Never treat a pending promise or a persisted revision as a writer lock.
        const held = () => {
            const result = ownsExclusive(id, open);
            if (types.isPromise(result))
                void Promise.resolve(result).catch(() => undefined);
            return result === true;
        };
        if (!held() || !await sameProcess() || !/^[a-f0-9]{64}$/.test(id))
            return "unknown";
        const { thread } = await client.call("thread/read", { threadId, includeTurns: false });
        if (thread.id !== threadId || path.relative(open.worktree, thread.cwd))
            return "unknown";
        const first = await header();
        const items = await snapshot(first.turnId);
        const marker = items[0];
        if (marker?.type !== "functionCallOutput" || marker.namespace != null ||
            (marker.isSteer !== undefined && marker.isSteer !== false) ||
            marker.name !== "captain_assignment" || marker.output !== id || marker.kind !== "delegation" ||
            items.slice(1).some(item => !["agentMessage", "reasoning"].includes(item.type)))
            return "unknown";
        if (!equal(first, await header()) || !await sameProcess() ||
            !equal(items, await snapshot(first.turnId)) || !equal(first, await header()) || !await sameProcess() || !held())
            return "unknown";
        return { ...open, turnId: first.turnId, marker: id };
    }
    catch {
        return "unknown";
    }
}
async function prior(data, bucket, id) {
    try {
        return await read(data, bucket, id);
    }
    catch (error) {
        if (error.code !== "ENOENT")
            throw error;
    }
}
export function pendingFresh(data, requestId) {
    return prior(data, "dispatch-fresh", requestId);
}
export async function checkFreshHead(plan, commonGitDir) {
    const [root, common, head] = (await git(["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir", "HEAD"], plan.worktree)).split(/\r?\n/);
    if (head !== plan.head || path.relative(plan.worktree, root) || path.relative(commonGitDir, common))
        throw Error("Fresh worker worktree no longer matches the reserved repository and head");
}
export async function bindFresh(data, fresh, plan, parentSession, operationId, commonGitDir, guard) {
    const fence = async () => {
        if (!await fresh.restricted() || !equal(plan, await fresh.select(plan.requestId)))
            throw Error("Fresh assignment changed");
        await guard();
    };
    await fence();
    await write(data, "dispatch-fresh", plan.requestId, { plan, operationId });
    const held = await fresh.reserveOnce(operationId, fence);
    if (held !== "reserved")
        return held;
    const check = async () => { await checkFreshHead(plan, commonGitDir); await fence(); };
    await check();
    const observed = structuredClone(await fresh.observe(operationId));
    const known = await prior(data, "dispatch-fresh-threads", operationId);
    const sent = await prior(data, "dispatch-fresh-turns", operationId);
    if (observed === "unknown" || (known && !observed) || (sent && !equal(observed, sent)))
        throw Error("Original fresh worker or delivery is unresolved");
    const opened = observed ?? await fresh.startOnce(operationId, { cwd: plan.worktree, sandbox: "read-only", approvalPolicy: "never" }, check);
    const { threadId, processId, processStart, worktree } = opened;
    const thread = { threadId, processId, processStart, worktree };
    if (typeof threadId !== "string" || !threadId || parentSession === threadId || !Number.isSafeInteger(processId) || processId < 1 ||
        typeof processStart !== "string" || !processStart || worktree !== plan.worktree || ("turnId" in opened && !known))
        throw Error("Unbound fresh thread");
    await write(data, "dispatch-fresh-threads", operationId, thread);
    await check();
    const delivered = "turnId" in opened ? opened : await fresh.turnOnce(operationId, { threadId, input: [], toolOutput: { name: "captain_assignment", output: operationId, kind: "delegation" } }, check);
    if (typeof delivered.turnId !== "string" || !delivered.turnId || !equal(delivered, { ...thread, turnId: delivered.turnId, marker: operationId }) ||
        !equal(delivered, await fresh.observe(operationId)))
        throw Error("Fresh turn not verified");
    await write(data, "dispatch-fresh-turns", operationId, delivered);
    await check();
    await fresh.bindOnce(operationId, structuredClone(delivered), check);
    return "reserved";
}
export async function boundFresh(data, fresh, plan, operationId, grant, worktree) {
    const thread = await read(data, "dispatch-fresh-threads", operationId);
    const delivered = await read(data, "dispatch-fresh-turns", operationId);
    if (!await fresh.restricted() || !equal(plan, await fresh.select(plan.requestId)) ||
        !equal(delivered, { ...thread, turnId: grant.turnId, marker: operationId }) ||
        !equal(delivered, await fresh.observe(operationId)) || thread.threadId !== grant.sessionId ||
        thread.worktree !== worktree || plan.worktree !== worktree || ("worktree" in grant && grant.worktree !== worktree) ||
        Object.entries(plan).some(([k, v]) => k !== "worktree" && !equal(v, Reflect.get(grant, k))))
        throw Error("Fresh grant no longer matches the verified handoff");
}
