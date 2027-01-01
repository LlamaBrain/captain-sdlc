import path from "node:path";
import { isDeepStrictEqual as equal, types } from "node:util";
import { reconcileFreshDelivery, type FreshConnection } from "./dispatch-fresh.js";
import type { ReceiverConnection } from "./dispatch-receiver.js";

type Readback = Parameters<typeof reconcileFreshDelivery>;
type Reader = Readback[0];
type Open = Readback[2];
type Observation = Awaited<ReturnType<FreshConnection["observe"]>>;

// Only the authenticated host's durable send log can prove no send. A failed
// opening, lost acknowledgment or incomplete history must stay unknown.
export type DeliveryRecord = { operationId: string } & (
  { phase: "absent" } |
  { phase: "unsent"; open: Open } |
  { phase: "submitted"; open: Open; turnId?: string }
);

export interface DeliverySource {
  restricted: FreshConnection["restricted"];
  record(id: string, signal: AbortSignal): Promise<DeliveryRecord | "unknown">;
  identity(signal: AbortSignal): ReturnType<Reader["identity"]>;
  request(method: Parameters<Reader["call"]>[0], args: Record<string, unknown>, signal: AbortSignal): Promise<unknown>;
  ownsExclusive: Readback[3];
}

export type ManagedHost = Required<Omit<ReceiverConnection, "fresh">> & {
  fresh: Omit<FreshConnection, "observe"> & DeliverySource;
};

export interface CapacitySource {
  subscribe(wake: () => void): () => void;
  // Publish committed changes only. This read never reserves or starts work.
  refresh(): void | Promise<void>;
}

const present = (value: unknown): value is string => typeof value === "string" && !!value.trim();
const reads = new Set(["thread/read", "thread/turns/list", "thread/items/list"]);

// Read only the operation already bound by the original host. Returning an
// empty observation on a timeout could cause bindFresh to repeat a send.
export async function observeOperation(host: DeliverySource, id: string, timeoutMs = 12000): Promise<Observation> {
  if (typeof id !== "string" || !/^[a-f0-9]{64}$/.test(id) ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30000) return "unknown";
  const controller = new AbortController(), { signal } = controller;
  const deadline = performance.now() + timeoutMs;
  const timely = () => !signal.aborted && performance.now() < deadline;
  const attempt = async (): Promise<Observation> => {
    if (await host.restricted() !== true || !timely()) return "unknown";
    const record = structuredClone(await host.record(id, signal));
    if (!timely() || !record || record === "unknown" || record.operationId !== id) return "unknown";
    const current = async () => timely() && await host.restricted() === true && timely() &&
      equal(record, await host.record(id, signal)) && timely();
    if (record.phase === "absent")
      return equal(record, { phase: "absent", operationId: id }) && await current() ? undefined : "unknown";
    if (record.phase !== "unsent" && record.phase !== "submitted") return "unknown";
    const open = Object.freeze(record.open);
    const { threadId, worktree, processId, processStart } = open;
    if (!Number.isSafeInteger(processId) || processId < 1 || !present(processStart) || !present(threadId) ||
        !present(worktree) || !path.isAbsolute(worktree) ||
        !equal(open, { threadId, worktree, processId, processStart })) return "unknown";
    const identity = () => { signal.throwIfAborted(); return host.identity(signal); };
    const sameProcess = async () => timely() && equal(await identity(), { processId, processStart });
    let observed: Observation;
    if (record.phase === "unsent") {
      if (!equal(record, { phase: "unsent", operationId: id, open }) || !await sameProcess()) return "unknown";
      observed = open;
    } else {
      const { turnId } = record;
      if ((turnId !== undefined && !present(turnId)) ||
          !equal(record, { phase: "submitted", operationId: id, open, ...(turnId === undefined ? {} : { turnId }) }))
        return "unknown";
      const reader: Reader = {
        identity,
        async call(method, args) {
          if (!timely() || !reads.has(method) || args.threadId !== threadId) throw Error("Unbound delivery read");
          const response = await host.request(method, args, signal);
          signal.throwIfAborted();
          return response;
        },
      };
      const delivered = await reconcileFreshDelivery(reader, id, open, host.ownsExclusive.bind(host));
      if (delivered === "unknown" || (turnId !== undefined && turnId !== delivered.turnId)) return "unknown";
      observed = delivered;
    }
    if (!await current() || !await sameProcess()) return "unknown";
    const held: unknown = host.ownsExclusive(id, open);
    if (types.isPromise(held)) void Promise.resolve(held).catch(() => undefined);
    return held === true && timely() ? observed : "unknown";
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<"unknown">(resolve => {
    timer = setTimeout(() => { controller.abort(); resolve("unknown"); }, timeoutMs);
  });
  try {
    const result = await Promise.race([attempt(), expired]);
    return timely() ? result : "unknown";
  } catch {
    return "unknown";
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

// Capture data methods without running accessors during setup. The trusted
// embedding application supplies these capabilities in process, never over MCP.
function member<T extends object, K extends keyof T>(object: T, name: K): T[K] {
  for (let p: object | null = object; p && p !== Object.prototype; p = Object.getPrototypeOf(p)) {
    if (types.isProxy(p)) break;
    const d = Object.getOwnPropertyDescriptor(p, name);
    if (!d) continue;
    if (Object.hasOwn(d, "value") && !types.isProxy(d.value)) return d.value;
    break;
  }
  throw Error("Ordinary managed host member required: " + String(name));
}

function bound<T extends object, K extends keyof T>(object: T, name: K): T[K] {
  const method = member(object, name);
  if (typeof method !== "function") throw Error("Managed host method required: " + String(name));
  return Function.prototype.bind.call(method, object);
}

function availability(host: ManagedHost, capacity: CapacitySource, interval: number,
  onError: ManagedHost["onError"]): ManagedHost["subscribe"] {
  if (Object.is(host, capacity) || !Number.isSafeInteger(interval) || interval < 25 || interval > 60000)
    throw Error("Independent capacity source and bounded refresh interval required");
  const listen = bound(host, "subscribe"), changes = bound(capacity, "subscribe"), refresh = bound(capacity, "refresh");
  return wake => {
    let closed = false, attached = false, pending = false;
    const cleanup: Array<() => void> = [];
    const hint = () => {
      if (closed) return;
      if (attached) wake();
      else pending = true;
    };
    const close = () => {
      if (closed) return;
      closed = true;
      const errors: unknown[] = [];
      for (const stop of cleanup.reverse()) {
        try { stop(); } catch (error) { errors.push(error); }
      }
      if (errors.length) throw new AggregateError(errors, "Managed observer teardown");
    };
    try {
      for (const register of [listen, changes]) {
        const stop = register(hint);
        if (typeof stop !== "function") throw Error("Managed unsubscribe required");
        cleanup.push(stop);
      }
      let refreshing = false;
      const timer = setInterval(async () => {
        if (closed || refreshing) return;
        refreshing = true;
        try { await refresh(); }
        catch (error) {
          if (!closed) {
            try { await onError(error); } catch { clearInterval(timer); }
          }
        } finally { refreshing = false; }
      }, interval);
      timer.unref();
      cleanup.push(() => clearInterval(timer));
      attached = true;
      if (pending) hint();
      return close;
    } catch (error) {
      try { close(); } catch (other) { throw new AggregateError([error, other], "Managed observer setup"); }
      throw error;
    }
  };
}

export function managedReceiver(host: ManagedHost, capacity: CapacitySource, intervalMs = 500): Required<ReceiverConnection> {
  const original = member(host, "fresh");
  const source: DeliverySource = Object.freeze({
    restricted: bound(original, "restricted"), record: bound(original, "record"),
    identity: bound(original, "identity"), request: bound(original, "request"),
    ownsExclusive: bound(original, "ownsExclusive"),
  });
  const fresh: FreshConnection = Object.freeze({
    restricted: source.restricted, select: bound(original, "select"), withExclusive: bound(original, "withExclusive"),
    reserveOnce: bound(original, "reserveOnce"), startOnce: bound(original, "startOnce"),
    turnOnce: bound(original, "turnOnce"), bindOnce: bound(original, "bindOnce"),
    observe: (id: string) => observeOperation(source, id),
  });
  const onError = bound(host, "onError");
  return Object.freeze({
    fresh, onError, subscribe: availability(host, capacity, intervalMs, onError),
    grant: bound(host, "grant"), inspect: bound(host, "inspect"), reserveOnce: bound(host, "reserveOnce"),
    accept: bound(host, "accept"), lookup: bound(host, "lookup"), performOnce: bound(host, "performOnce"),
  });
}

export async function startManagedCaptain(host: ManagedHost, capacity: CapacitySource): Promise<void> {
  const receiver = managedReceiver(host, capacity);
  if (await receiver.fresh.restricted() !== true) throw Error("A restricted host is required");
  const { startCaptainMcp } = await import("./server.js");
  await startCaptainMcp(receiver);
}
