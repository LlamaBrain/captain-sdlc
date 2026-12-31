import path from "node:path";
import { isDeepStrictEqual as equal } from "node:util";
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
export async function reconcileFreshDelivery(client: Reader, id: string, open: Open): Promise<Delivered | "unknown"> {
  const { threadId, processId, processStart } = open;
  const sameProcess = async () => equal(await client.identity(), { processId, processStart });
  const pages = async (method: "thread/turns/list" | "thread/items/list", args: Record<string, unknown>) => {
    const rows = [], seen = new Set<string>();
    let cursor;
    do {
      const page = await client.call(method, { ...args, threadId, limit: 32, ...(cursor ? { cursor } : {}) });
      if (!Array.isArray(page.data)) throw Error("Invalid thread history");
      rows.push(...page.data);
      cursor = page.nextCursor;
      if (cursor == null) break;
      if (!cursor || typeof cursor !== "string" || seen.has(cursor) || seen.size >= 16) throw Error("Unbounded thread history");
      seen.add(cursor);
    } while (true);
    return rows;
  };
  try {
    if (!await sameProcess() || !/^[a-f0-9]{64}$/.test(id)) return "unknown";
    const { thread } = await client.call("thread/read", { threadId, includeTurns: false });
    if (thread.id !== threadId || path.relative(open.worktree, thread.cwd)) return "unknown";
    const turns = await pages("thread/turns/list", { itemsView: "notLoaded", sortDirection: "desc" });
    if (turns.length !== 1 || !turns[0].id || !["completed", "inProgress"].includes(turns[0].status)) return "unknown";
    const turnId = turns[0].id;
    const rows = await pages("thread/items/list", { turnId, sortDirection: "asc" });
    if (rows.some(row => row.turnId !== turnId)) return "unknown";
    const items = rows.map(row => row.item);
    const markers = items.filter(item => item.type === "functionCallOutput");
    if (markers.length !== 1 || items[0] !== markers[0] || markers[0].namespace != null ||
        (markers[0].isSteer !== undefined && markers[0].isSteer !== false) ||
        markers[0].name !== "captain_assignment" || markers[0].output !== id ||
        markers[0].kind !== "delegation" || items.some(item => !["agentMessage", "functionCallOutput", "reasoning"].includes(item.type))) return "unknown";
    const final = await pages("thread/turns/list", { itemsView: "notLoaded", sortDirection: "desc" });
    if (final.length !== 1 || final[0].id !== turnId || !["completed", "inProgress"].includes(final[0].status) ||
        !await sameProcess()) return "unknown";
    return { ...open, turnId, marker: id };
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
