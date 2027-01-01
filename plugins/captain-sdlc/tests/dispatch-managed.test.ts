import assert from "node:assert/strict";
import path from "node:path";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { syncBuiltinESMExports } from "node:module";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";

// Exercise only the observation and wake path. No reservations, turns or grants.
const api = await import("../src/dispatch-managed.js").catch(error => {
  if (error.code !== "ERR_MODULE_NOT_FOUND" || !error.message.includes("dispatch-managed")) throw error;
  return undefined;
});
const id = "a".repeat(64);
const open = { threadId: "worker", worktree: path.resolve("fixture"), processId: 21, processStart: "initial" };
const submitted = { phase: "submitted", operationId: id, open, turnId: "turn" };
function inputs() {
  const calls: string[] = [];
  const host = {
    async restricted() { return true; },
    async record(): Promise<unknown> { return structuredClone(submitted); },
    ownsExclusive() { return true; },
    async identity() { return { processId: open.processId, processStart: open.processStart }; },
    async request(method: string, args: Record<string, unknown>, signal: AbortSignal): Promise<any> {
      calls.push(method);
      assert.equal(args.threadId, open.threadId);
      assert(!signal.aborted);
      if (method === "thread/read") return { thread: { id: open.threadId, cwd: open.worktree } };
      if (method === "thread/turns/list") return { itemsRevision: "stable", data: [{ id: "turn", status: "completed" }] };
      assert.equal(method, "thread/items/list");
      assert.equal(args.turnId, "turn");
      if (args.cursor === "next") return { data: [{ turnId: "turn", item: { id: "next", type: "agentMessage" } }] };
      return { data: [{ turnId: "turn", item: { id: "first", type: "functionCallOutput",
        name: "captain_assignment", kind: "delegation", output: id } }], nextCursor: "next" };
    },
  };
  return { host, calls };
}

test("managed delivery requires both complete item scans and the exact sender process", async () => {
  assert(api, "Missing managed dispatch provider");
  const { host, calls } = inputs();
  assert.deepEqual(await api.observeOperation(host, id), { ...open, turnId: "turn", marker: id });
  assert.deepEqual(calls, ["thread/read", "thread/turns/list", "thread/items/list", "thread/items/list",
    "thread/turns/list", "thread/items/list", "thread/items/list", "thread/turns/list"]);
});

test("missing, contradictory and unbound records never permit another send", async () => {
  assert(api, "Missing managed dispatch provider");
  for (const record of [undefined, null, {}, "unknown", { ...submitted, phase: "opening" }, { ...submitted, withdrawn: true },
    { ...submitted, operationId: "b".repeat(64) }, { ...submitted, turnId: "other" }, { ...submitted, phase: "absent" }]) {
    const { host } = inputs();
    host.record = async () => record;
    assert.equal(await api.observeOperation(host, id), "unknown");
  }
  const { host, calls } = inputs();
  host.record = async () => ({ phase: "absent", operationId: id });
  assert.equal(await api.observeOperation(host, id), undefined);
  host.record = async () => ({ phase: "unsent", operationId: id, open });
  assert.deepEqual(await api.observeOperation(host, id), open);
  assert.deepEqual(calls, []);
});

test("managed readback holds stale history, lost responses and process changes during final read", async () => {
  assert(api, "Missing managed dispatch provider");
  for (const failure of ["version", "disconnect", "revoked", "timeout", "changed", "unsent", "submitted", "late"]) {
    const { host } = inputs();
    const request = host.request;
    let records = 0, firstPages = 0;
    host.record = async () => {
      records++;
      if (failure === "timeout") return new Promise(() => {});
      if (failure === "changed" && records > 1) return "unknown";
      if (failure === "unsent") return { phase: "unsent", operationId: id, open };
      return submitted;
    };
    host.identity = async () => ({ processId: open.processId, processStart:
      ["submitted", "unsent"].includes(failure) && records > 1 ? "restarted" : open.processStart });
    host.restricted = async () => failure !== "revoked";
    host.request = async (...args) => {
      if (failure === "disconnect") throw Error("closed");
      const r = await request(...args);
      if (failure === "version") delete r.itemsRevision;
      if (failure === "late" && r.nextCursor && ++firstPages === 2) r.data[0].item.id = "changed";
      return r;
    };
    assert.equal(await api.observeOperation(host, id, 100), "unknown", failure);
    if (failure === "revoked") assert.equal(records, 0);
  }
});

function denied() {
  const fail = () => assert.fail("unexpected operation");
  return {
    grant: fail, inspect: fail, reserveOnce: fail, accept: fail, lookup: fail, performOnce: fail, onError: fail,
    fresh: { ...inputs().host, select: fail, reserveOnce: fail, startOnce: fail, turnOnce: fail, bindOnce: fail,
      withExclusive: fail, restricted: async () => false },
    subscribe(_wake: () => void) { return () => {}; },
  };
}

test("the managed entry requires the original host and keeps startup fail closed", async () => {
  assert(api, "Missing managed dispatch provider");
  const pool = { refresh() {}, subscribe() { return () => {}; } };
  await assert.rejects(api.startManagedCaptain(denied(), pool), /restricted/);
  const bad = denied();
  let calls = 0;
  Object.defineProperty(bad.fresh, "record", { get() { calls++; } });
  assert.throws(() => api.managedReceiver(bad, pool), /required/);
  assert.equal(calls, 0);
  assert.throws(() => api.managedReceiver({}, pool), /required/);
  const proxy = denied();
  proxy.fresh.request = new Proxy(proxy.fresh.request, {});
  assert.throws(() => api.managedReceiver(proxy, pool), /required/);
});

test("a committed capacity change wakes the managed receiver without input and cleanup ends polling", async () => {
  assert(api, "Missing managed dispatch provider");
  let hint = () => {}, late = () => {}, ticks = 0, released = false, wakes = 0, detached = 0;
  const host = denied();
  host.subscribe = function(callback) {
    assert.equal(this, host);
    late = callback;
    return () => { detached++; };
  };
  const pool = {
    subscribe(callback: () => void) { hint = callback; return () => { detached++; }; },
    refresh() { ticks++; if (!released) { released = true; hint(); } },
  };
  const receiver = api.managedReceiver(host, pool, 35);
  const off = receiver.subscribe(() => { wakes++; });
  try {
    for (let i = 0; i < 60 && !wakes; i++) await delay(40);
    assert.equal(wakes, 1);
  } finally { off(); off(); }
  const count = ticks;
  hint(); late();
  await delay(120);
  assert.equal(ticks, count);
  assert.equal(detached, 2);
  assert.equal(wakes, 1);
});

test("failed provider setup releases the request watcher and earlier subscription", async () => {
  assert(api);
  const { observeDispatchRequests } = await import("../src/dispatch-admission.js");
  const dir = fs.mkdtempSync(path.join(tmpdir(), "managed-setup-"));
  let first = 0, closed = 0;
  const watchers: fs.FSWatcher[] = [];
  const watch = fs.watch;
  fs.watch = ((...args: Parameters<typeof watch>) => {
    const watcher = watch(...args);
    watchers.push(watcher);
    const close = watcher.close.bind(watcher);
    watcher.close = () => { closed++; close(); };
    return watcher;
  }) as typeof watch;
  syncBuiltinESMExports();
  try {
    const host = denied();
    host.subscribe = () => () => { first++; };
    const receiver = api.managedReceiver(host, { refresh() {}, subscribe() { throw Error("cannot subscribe"); } });
    const deny = async () => assert.fail("unexpected work");
    await assert.rejects(observeDispatchRequests(dir, {
      subscribe: receiver.subscribe, resolve: deny, lookup: deny, inspect: deny, reserveOnce: deny, onError: deny,
    }), /cannot subscribe/);
    assert.equal(first, 1);
    assert.equal(closed, watchers.length);
  } finally {
    fs.watch = watch;
    syncBuiltinESMExports();
    for (const watcher of watchers) watcher.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a failing capacity disposer is reported once without rejecting receiver disconnect", async () => {
  assert(api);
  const { observeDispatchRequests } = await import("../src/dispatch-admission.js");
  const dir = fs.mkdtempSync(path.join(tmpdir(), "managed-close-"));
  let detached = 0;
  const errors: unknown[] = [], host = denied();
  host.subscribe = () => () => { detached++; };
  const receiver = api.managedReceiver(host, {
    refresh() {}, subscribe() { return () => { throw Error("capacity closed"); }; },
  });
  const deny = async () => assert.fail("unexpected work");
  try {
    const observer = await observeDispatchRequests(dir, {
      subscribe: receiver.subscribe, resolve: deny, lookup: deny, inspect: deny, reserveOnce: deny,
      onError(error) { errors.push(error); },
    });
    await observer.close();
    await observer.close();
    assert.equal(errors.length, 1);
    assert(errors[0] instanceof AggregateError);
    assert.equal(detached, 1);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("a slow refresh cannot overlap another poll, and async faults reach the host", async () => {
  assert(api);
  const host = denied(), errors: unknown[] = [];
  let release!: () => void, count = 0;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  const receiver = api.managedReceiver({ ...host, onError: (error: unknown) => errors.push(error) }, {
    subscribe: () => () => {},
    async refresh() {
      if (++count === 1) await blocked;
      else if (count === 2) throw Error("remote read failed");
    },
  }, 30);
  const stop = receiver.subscribe(() => assert.fail("unexpected wake"));
  try {
    for (let i = 0; i < 40 && !count; i++) await delay(40);
    await delay(120);
    assert.equal(count, 1);
    release();
    for (let i = 0; i < 40 && !errors.length; i++) await delay(40);
    assert.equal(errors.length, 1);
    assert.match(String(errors[0]), /remote read failed/);
  } finally { stop(); release(); }
});
