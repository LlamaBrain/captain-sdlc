import path from "node:path";
import { isDeepStrictEqual as equal, types } from "node:util";
import { putAuthorizedOnceExact as write, readAuthorizedReadOnly as read } from "./authority.js";
import { git } from "./workspace.js";

export type FreshPlan = {
  requestId: string; receiptId: string; scopeSha256: string; projectRoot: string; worktree: string;
  intentId: string; generation: string; role: "tester"; action: "record_red"; paths: string[]; head: string;
};
type ProcessIdentity = { processId: number; processStart: string };
type Open = ProcessIdentity & { threadId: string; worktree: string };
type Delivered = Open & { turnId: string; marker: string };
type Fence = () => Promise<void>;

// Supplied only by the authenticated embedding host. All Once operations must
// durably deduplicate across clients. Unknown history never means "not sent".
// The host must deny ALL worker actions until Captain checks the bound permit.
export type FreshConnection = {
  select(requestId: string): Promise<FreshPlan | undefined>;
  restricted(): Promise<boolean>;
  // Required even on replay. The authenticated host must serialize every
  // thread writer, including reconnects and queued input, through the action.
  // The callback's fence rejects loss of that exact generation. History alone
  // never supplies exclusion. Do not implement this on a shared writer.
  withExclusive<T>(id: string, action: (held: Fence) => Promise<T>): Promise<T>;
  reserveOnce(id: string, fence: Fence): Promise<"reserved" | "overlap" | "capacity">;
  // undefined = confirmed no thread. Open = confirmed no turn was submitted.
  observe(id: string): Promise<Open | Delivered | undefined | "unknown">;
  startOnce(id: string, args: { cwd: string; sandbox: "read-only"; approvalPolicy: "never" }, fence: Fence): Promise<Open>;
  turnOnce(id: string, args: { threadId: string; input: []; toolOutput: {
    name: "captain_assignment"; output: string; kind: "delegation" } }, fence: Fence): Promise<Delivered>;
  bindOnce(id: string, child: Delivered, fence: Fence): Promise<void>;
};

type Reader = {
  identity(): Promise<ProcessIdentity>;
  call(method: "thread/read" | "thread/turns/list" | "thread/items/list", args: Record<string, unknown>): Promise<any>;
};

// A fresh thread is dedicated to exactly one handoff. Absence, loss of the
// original process, unrelated activity or a second marker requires reconciliation.
export async function reconcileFreshDelivery(client: Reader, id: string, open: Open,
  ownsExclusive: (id: string, thread: Readonly<Open>) => boolean): Promise<Delivered | "unknown"> {
  const { threadId, processId, processStart } = open;
  const sameProcess = async () => equal(await client.identity(), { processId, processStart });
  // A persisted revision cannot detect every concurrent live append. Validate
  // both complete row sets and require exclusive control through the effect.
  const header = async () => {
    const page = await client.call("thread/turns/list", { threadId, itemsView: "notLoaded", sortDirection: "desc", limit: 2 });
    const { data, itemsRevision } = page;
    if (!Array.isArray(data) || data.length !== 1 || page.nextCursor != null ||
        typeof itemsRevision !== "string" || !itemsRevision.trim()) throw Error("Missing unique versioned turn");
    const { id: turnId, status } = data[0];
    if (typeof turnId !== "string" || !turnId || !["completed", "inProgress"].includes(status))
      throw Error("Unexpected fresh turn");
    return { turnId, status, itemsRevision };
  };
  const snapshot = async (turnId: string) => {
    const items = [], cursors = new Set<string>(), ids = new Set<string>();
    let cursor;
    do {
      const page = await client.call("thread/items/list", {
        threadId, turnId, sortDirection: "asc", limit: 32, ...(cursor ? { cursor } : {}),
      });
      if (!Array.isArray(page.data)) throw Error("Invalid item history");
      for (const row of page.data) {
        const item = row.item;
        if (row.turnId !== turnId || typeof item?.id !== "string" || !item.id || ids.has(item.id))
          throw Error("Unbound or repeated item");
        ids.add(item.id);
        items.push(structuredClone(item));
      }
      cursor = page.nextCursor;
      if (cursor == null) break;
      if (!cursor || typeof cursor !== "string" || cursors.has(cursor) || cursors.size >= 16) throw Error("Unbounded item history");
      cursors.add(cursor);
    } while (true);
    return items;
  };
  try {
    // A trusted host must still own exclusion synchronously at the return point.
    // Never treat a pending promise or a persisted revision as a writer lock.
    const held = () => {
      const result: unknown = ownsExclusive(id, open);
      if (types.isPromise(result)) void Promise.resolve(result).catch(() => undefined);
      return result === true;
    };
    if (!held() || !await sameProcess() || !/^[a-f0-9]{64}$/.test(id)) return "unknown";
    const { thread } = await client.call("thread/read", { threadId, includeTurns: false });
    if (thread.id !== threadId || path.relative(open.worktree, thread.cwd)) return "unknown";
    const first = await header();
    const items = await snapshot(first.turnId);
    const marker = items[0];
    if (marker?.type !== "functionCallOutput" || marker.namespace != null ||
        (marker.isSteer !== undefined && marker.isSteer !== false) ||
        marker.name !== "captain_assignment" || marker.output !== id || marker.kind !== "delegation" ||
        items.slice(1).some(item => !["agentMessage", "reasoning"].includes(item.type))) return "unknown";
    if (!equal(first, await header()) || !await sameProcess() ||
        !equal(items, await snapshot(first.turnId)) || !equal(first, await header()) || !await sameProcess() || !held()) return "unknown";
    return { ...open, turnId: first.turnId, marker: id };
  } catch { return "unknown"; }
}

async function prior<T>(data: string, bucket: string, id: string) {
  try { return await read<T>(data, bucket, id); }
  catch (error: any) { if (error.code !== "ENOENT") throw error; }
}

export function pendingFresh(data: string, requestId: string) {
  return prior<{ plan: FreshPlan; operationId: string }>(data, "dispatch-fresh", requestId);
}

export async function checkFreshHead(plan: FreshPlan, commonGitDir: string) {
  const [root, common, head] = (await git(["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir", "HEAD"],
    plan.worktree)).split(/\r?\n/);
  if (head !== plan.head || path.relative(plan.worktree, root) || path.relative(commonGitDir, common))
    throw Error("Fresh worker worktree no longer matches the reserved repository and head");
}

export async function bindFresh(data: string, fresh: FreshConnection, plan: FreshPlan, parentSession: string,
  operationId: string, commonGitDir: string, guard: Fence) {
  const fence = async () => {
    if (!await fresh.restricted() || !equal(plan, await fresh.select(plan.requestId))) throw Error("Fresh assignment changed");
    await guard();
  };
  await fence();
  await write(data, "dispatch-fresh", plan.requestId, { plan, operationId });
  const held = await fresh.reserveOnce(operationId, fence);
  if (held !== "reserved") return held;
  const check = async () => { await checkFreshHead(plan, commonGitDir); await fence(); };
  await check();
  const observed = structuredClone(await fresh.observe(operationId));
  const known = await prior<Open>(data, "dispatch-fresh-threads", operationId);
  const sent = await prior<Delivered>(data, "dispatch-fresh-turns", operationId);
  if (observed === "unknown" || (known && !observed) || (sent && !equal(observed, sent)))
    throw Error("Original fresh worker or delivery is unresolved");
  const opened = observed ?? await fresh.startOnce(operationId,
    { cwd: plan.worktree, sandbox: "read-only", approvalPolicy: "never" }, check);
  const { threadId, processId, processStart, worktree } = opened;
  const thread = { threadId, processId, processStart, worktree };
  if (typeof threadId !== "string" || !threadId || parentSession === threadId || !Number.isSafeInteger(processId) || processId < 1 ||
      typeof processStart !== "string" || !processStart || worktree !== plan.worktree || ("turnId" in opened && !known))
    throw Error("Unbound fresh thread");
  await write(data, "dispatch-fresh-threads", operationId, thread);
  await check();
  const delivered = "turnId" in opened ? opened as Delivered : await fresh.turnOnce(operationId,
    { threadId, input: [], toolOutput: { name: "captain_assignment", output: operationId, kind: "delegation" } }, check);
  if (typeof delivered.turnId !== "string" || !delivered.turnId || !equal(delivered, { ...thread, turnId: delivered.turnId, marker: operationId }) ||
      !equal(delivered, await fresh.observe(operationId))) throw Error("Fresh turn not verified");
  await write(data, "dispatch-fresh-turns", operationId, delivered);
  await check();
  await fresh.bindOnce(operationId, structuredClone(delivered), check);
  return "reserved" as const;
}

export async function boundFresh(data: string, fresh: FreshConnection, plan: FreshPlan, operationId: string,
  grant: Omit<FreshPlan, "worktree"> & { sessionId: string; turnId: string }, worktree: string) {
  const thread = await read<Open>(data, "dispatch-fresh-threads", operationId);
  const delivered = await read<Delivered>(data, "dispatch-fresh-turns", operationId);
  if (!await fresh.restricted() || !equal(plan, await fresh.select(plan.requestId)) ||
      !equal(delivered, { ...thread, turnId: grant.turnId, marker: operationId }) ||
      !equal(delivered, await fresh.observe(operationId)) || thread.threadId !== grant.sessionId ||
      thread.worktree !== worktree || plan.worktree !== worktree || ("worktree" in grant && grant.worktree !== worktree) ||
      Object.entries(plan).some(([k, v]) => k !== "worktree" && !equal(v, Reflect.get(grant, k))))
    throw Error("Fresh grant no longer matches the verified handoff");
}
