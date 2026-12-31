import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { LifecycleStore } from "../src/lifecycle.js";
import { captureDispatchRequest } from "../src/dispatch-admission.js";
import { connectDispatchReceiver, type ReceiverConnection } from "../src/dispatch-receiver.js";
import { recordPromptSubmission } from "../src/user-request-source.js";

type Offer = Parameters<ReceiverConnection["accept"]>[0];
type Effect = Offer & { revision: number; outputSha256: string };
type Fence = () => Promise<void>;
type Open = { threadId: string; processId: number; processStart: string; worktree: string };
type Delivered = Open & { turnId: string; marker: string };
type Stage = "before" | "sent" | "reply" | "withdraw" | "none";

async function harness(t: TestContext) {
  const scratch = await realpath(tmpdir());
  const dir = await mkdtemp(path.join(scratch, "fresh-host-"));
  t.after(async () => {
    assert.equal(path.dirname(dir), scratch);
    assert.match(path.basename(dir), /^fresh-host-/);
    await rm(dir, { recursive: true, force: true });
  });
  const data = path.join(dir, "data"), projectRoot = path.join(dir, "repo");
  const git = (...args: string[]) => execFileSync("git", args, { windowsHide: true, encoding: "utf8" }).trim();
  git("init", "--quiet", "--template=", projectRoot);
  git("-C", projectRoot, "-c", "user.name=Tester", "-c", "user.email=t@example.invalid", "commit", "--quiet", "--allow-empty", "-m", "fixture");
  const head = git("-C", projectRoot, "rev-parse", "HEAD");
  const commonGitDir = path.join(projectRoot, ".git");
  const worktree = path.join(projectRoot, ".captain-sdlc", "worktrees", "B");
  const tickets: number[] = [], attempts: string[] = [], turns: string[] = [];
  const store = new LifecycleStore(data, async (command, cwd) => {
    assert.equal(command, "node --test --test-reporter=tap report.test.cjs");
    assert.equal(cwd, worktree);
    const result = spawnSync(process.execPath, ["--test", "--test-reporter=tap", "report.test.cjs"], {
      cwd, windowsHide: true, encoding: "utf8", env: { ...process.env, NODE_TEST_CONTEXT: undefined },
    });
    tickets.push(result.pid);
    assert.match(result.stdout, /not ok 1 - build report/);
    return { exitCode: result.status!, stdout: result.stdout, stderr: result.stderr };
  }, async topLevel => {
    const branch = "captain/" + path.basename(topLevel);
    return { topLevel, commonGitDir, gitDir: git("-C", topLevel, "rev-parse", "--absolute-git-dir"),
      branch, branchHead: head, head, tree: git("-C", topLevel, "rev-parse", "HEAD^{tree}"), status: "" };
  });
  const begin = async (intentId: string, objective: string) => {
    const worktreePath = path.join(projectRoot, ".captain-sdlc", "worktrees", intentId);
    if (intentId === "A") git("-C", projectRoot, "worktree", "add", "--quiet", "-b", "captain/A", worktreePath, head);
    return store.begin({ projectRoot, intentId, objective, worktreePath, baseHead: head, commonGitDir,
      gitDir: git("-C", worktreePath, "rev-parse", "--absolute-git-dir"), branch: "captain/" + intentId,
      policy: { profile: "feature", visualRequired: false, commands: { ticket: "node --test --test-reporter=tap report.test.cjs" },
        redGate: { expectedExitCodes: [1], outputPattern: "not ok 1 - build report" } } });
  };
  const promptA = "Fix the launcher";
  await store.markIntent({ intentId: "A", sessionId: "parent", turnId: "work-A", projectRoot, prompt: promptA });
  const a = await begin("A", promptA);
  const source = { projectRoot, sessionId: a.sessionId, turnId: "request-B", source: "UserPromptSubmit" as const,
    prompt: "Add a smoke test for the build report" };
  const { source: receipt } = await recordPromptSubmission(data, source);
  const requestId = (await captureDispatchRequest(data, { projectRoot, sourceId: receipt.id, sessionId: source.sessionId,
    turnId: source.turnId, activeIntentId: a.intentId, runId: a.runId }))!;
  assert.equal(requestId, receipt.id);
  const permit = await store.recordUserRequest({ ...source, sourceIntentId: "B", intentId: "B" });
  const plan = { requestId, receiptId: permit.id, scopeSha256: permit.scopeSha256, intentId: "B", projectRoot, worktree,
    generation: "fresh-1", head, paths: ["report.test.cjs"], action: "record_red" as const, role: "tester" as const };
  const view = { activeIntentId: a.intentId, activeRunId: a.runId, generation: plan.generation, disposition: "add" as const,
    freeSlots: 1, remaining: 1, claims: [{ owner: "A", paths: ["src/launcher"] }], parts: [{ id: "report", paths: plan.paths }] };
  const query = { project_root: projectRoot, session_id: source.sessionId, request_id: requestId };
  const control = { barrier: true, fault: "none" as Stage, uncertain: false, replaced: false, loseAt: "", locked: false, generation: 1 };
  let grant: Awaited<ReturnType<ReceiverConnection["grant"]>>, effect: Effect | undefined;
  let opened: Open | undefined, delivered: Delivered | undefined, wake = () => {};
  const reservations = new Set<string>();
  const withdraw = () => recordPromptSubmission(data, { ...source, turnId: "stop-B", prompt: "Cancel the build report smoke test." });
  const fresh = {
    async withExclusive<T>(id: string, action: (fence: Fence) => Promise<T>) {
      assert(!control.locked);
      control.locked = true;
      const generation = control.generation;
      try {
        return await action(async () => {
          assert(control.locked && generation === control.generation, "host writer changed");
        });
      } finally { control.locked = false; }
    },
    async select(id: string) { assert.equal(id, requestId); return structuredClone(plan); },
    async restricted() { return control.barrier; },
    async reserveOnce(id: string, fence: Fence) {
      await fence();
      if (!reservations.size) {
        git("-C", projectRoot, "worktree", "add", "--quiet", "-b", "captain/B", worktree, head);
        await writeFile(path.join(worktree, "report.test.cjs"), "require('node:test')('build report',()=>require('node:assert').fail('missing report'))");
      }
      reservations.add(id);
      return "reserved" as const;
    },
    async observe(id: string) {
      assert.ok(reservations.has(id));
      if (control.replaced && delivered) return { ...delivered, processId: delivered.processId + 1 };
      return control.uncertain ? "unknown" as const : delivered ?? opened;
    },
    async startOnce(id: string, args: object, fence: Fence) {
      await fence();
      assert.ok(reservations.has(id));
      assert.deepEqual(args, { cwd: worktree, sandbox: "read-only", approvalPolicy: "never" });
      attempts.push(id);
      opened = { threadId: "fresh-child", processId: process.pid, processStart: "fixture-process", worktree };
      return opened;
    },
    async turnOnce(id: string, args: object, fence: Fence) {
      await fence();
      assert.deepEqual(args, { threadId: opened!.threadId, input: [], toolOutput: { name: "captain_assignment", output: id, kind: "delegation" } });
      assert.equal(await store.intentRecord("B"), undefined, "no early B identity");
      assert.equal(tickets.length, 0);
      if (control.fault === "before") throw Error("before send");
      turns.push(id);
      delivered = { ...opened!, turnId: "actual-first-turn", marker: id };
      if (control.fault === "sent") { control.uncertain = true; throw Error("lost reply"); }
      return delivered;
    },
    async bindOnce(id: string, child: Delivered, fence: Fence) {
      assert.deepEqual(child, delivered);
      assert.equal(id, child.marker);
      if (control.fault === "reply") throw Error("reply before binding");
      if (control.fault === "withdraw") await withdraw();
      if (control.loseAt === "binding") control.generation++;
      await fence();
      if (grant) return;
      await store.markIntent({ intentId: "B", projectRoot, sessionId: child.threadId, turnId: child.turnId, prompt: id });
      const b = await begin("B", id);
      grant = { ...plan, scopeSha256: plan.scopeSha256!, sessionId: b.sessionId, turnId: b.turnId, runId: b.runId, revision: b.revision };
    },
  };
  const host = {
    fresh, async grant() { return grant; }, async inspect() { return structuredClone(view); },
    async reserveOnce(): Promise<never> { throw Error("double charge"); },
    async accept(o: Offer, fence: Fence) { await fence(); assert.ok(reservations.has(o.operationId)); return o; },
    async lookup() { return effect; },
    async performOnce(o: Offer, fence: Fence) {
      if (control.loseAt === "effect") control.generation++;
      await fence();
      assert.ok((await store.permitFor(a.sessionId, a.turnId))?.activated);
      const b = await store.recordRed(o.intentId);
      return effect = { ...o, revision: b.revision, outputSha256: String(b.evidence.at(-1)?.outputSha256) };
    },
    subscribe(fn: () => void) { wake = fn; return () => { wake = () => {}; }; },
    onError(err: unknown) { t.diagnostic(String(err)); },
  };
  const connect = () => connectDispatchReceiver(data, store, host);
  const replay = async () => {
    const r = await connect();
    try { return await r.status(query); } finally { await r.close(); }
  };
  return { data, a, store, fresh, query, view, plan, connect, replay, tickets, turns, attempts, reservations, control, withdraw, wake: () => wake() };
}

test("an ordinary request starts one restricted fresh tester while the parent permit survives", async t => {
  const f = await harness(t);
  assert.equal((await f.replay()).state, "started");
  assert.equal((await f.replay()).state, "started");
  assert.equal(f.reservations.size, 1);
  assert.equal(f.attempts.length, 1);
  assert.equal(f.turns.length, 1);
  assert.equal(f.tickets.length, 1);
  assert.ok((await f.store.permitFor(f.a.sessionId, f.a.turnId))?.activated);
  t.diagnostic(JSON.stringify({ pid: f.tickets[0], reservation: [...f.reservations], turns: f.turns }));
});

test("capacity release admits a queued fresh tester once on duplicate notifications", async t => {
  const f = await harness(t);
  f.view.freeSlots = 0;
  assert.equal((await f.replay()).reason, "capacity");
  const r = await f.connect();
  try {
    assert.equal(f.attempts.length, 0);
    f.view.freeSlots = 1;
    f.wake();
    f.wake();
    const until = Date.now() + 30_000;
    while (!f.tickets.length && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 50));
  } finally { await r.close(); }
  assert.equal(f.tickets.length, 1);
  assert.equal((await f.replay()).state, "started");
  assert.equal(f.reservations.size, 1);
  assert.equal(f.turns.length, 1);
});

for (const fault of ["before", "sent", "reply"] as const) test("fresh handoff reconciles interruption: " + fault, async t => {
  const f = await harness(t);
  f.control.fault = fault;
  assert.equal((await f.replay()).state, "uncertain");
  assert.equal(f.tickets.length, 0);
  if (fault === "sent") {
    assert.equal((await f.replay()).state, "uncertain");
    assert.equal(f.turns.length, 1);
    f.control.uncertain = false;
  }
  f.control.fault = "none";
  assert.equal((await f.replay()).state, "started");
  assert.equal(f.turns.length, 1);
  assert.equal(f.attempts.length, 1);
  assert.equal(f.tickets.length, 1);
});

test("a fresh recipient cannot start without a host barrier or with overlapping scope", async t => {
  const f = await harness(t);
  f.control.barrier = false;
  assert.equal((await f.replay()).reason, "restricted_host_required");
  f.control.barrier = true;
  f.view.claims.push({ owner: "A", paths: ["REPORT.TEST.CJS"] });
  assert.equal((await f.replay()).reason, "overlap");
  assert.equal(f.attempts.length, 0);
  assert.equal(f.tickets.length, 0);
});

test("withdrawal during fresh binding revokes the queued handoff across replacement", async t => {
  const f = await harness(t);
  f.control.fault = "withdraw";
  await f.replay();
  assert.equal(f.turns.length, 1);
  assert.equal(await f.store.intentRecord("B"), undefined);
  f.control.fault = "none";
  assert.notEqual((await f.replay()).state, "started");
  assert.equal(f.turns.length, 1);
  assert.equal(f.tickets.length, 0);
});

test("fresh host refuses a stale pinned head before opening a thread", async t => {
  const f = await harness(t);
  f.plan.head = "0".repeat(40);
  assert.notEqual((await f.replay()).state, "started");
  assert.equal(f.attempts.length, 0);
  assert.equal(f.tickets.length, 0);
});

test("replacement process cannot inherit the first host's unbound delivery", async t => {
  const f = await harness(t);
  f.control.fault = "reply";
  await f.replay();
  assert.equal(f.turns.length, 1);
  f.control.replaced = true;
  f.control.fault = "none";
  assert.equal((await f.replay()).state, "uncertain");
  assert.equal(await f.store.intentRecord("B"), undefined);
  assert.equal(f.turns.length, 1);
  assert.equal(f.tickets.length, 0);
});

test("reconcile only the exact opaque marker against paged host history and pinned process", async () => {
  const { reconcileFreshDelivery } = await import("../src/dispatch-fresh.js");
  const op = "1".repeat(64);
  const opened: Open = { threadId: "worker", processId: 100, processStart: "time-A", worktree: tmpdir() };
  let duplicate = false, missing = false;
  const processIdentity = { processId: 100, processStart: "time-A" };
  const client = {
    async identity() { return processIdentity; },
    async call(method: string, args: { cursor?: string }) {
      if (method === "thread/read") return { thread: { id: "worker", cwd: opened.worktree } };
      if (method === "thread/turns/list") return { itemsRevision: "one", data: [{ id: "t", status: "completed" }] };
      assert.equal(method, "thread/items/list");
      const item = { id: "delivery", type: "functionCallOutput", name: "captain_assignment", kind: "delegation", output: op };
      if (!args.cursor) return { data: [{ turnId: "t", item: missing ? { type: "agentMessage" } : item }], nextCursor: "second" };
      return { data: [{ turnId: "t", item: duplicate ? item : { type: "agentMessage", id: "reply" } }] };
    },
  };
  assert.deepEqual(await reconcileFreshDelivery(client, op, opened, () => true), { ...opened, turnId: "t", marker: op });
  duplicate = true;
  assert.equal(await reconcileFreshDelivery(client, op, opened, () => true), "unknown");
  duplicate = false;
  missing = true;
  assert.equal(await reconcileFreshDelivery(client, op, opened, () => true), "unknown");
  missing = false;
  processIdentity.processStart = "time-B";
  assert.equal(await reconcileFreshDelivery(client, op, opened, () => true), "unknown");
});

async function embedded(t: TestContext, data: string, host: string, hold: string) {
  const entry = 'import { startCaptainMcp } from "./src/server.ts"; await startCaptainMcp(' + host + ');';
  const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", entry], {
    env: { ...process.env, CAPTAIN_PLUGIN_DATA: data, NODE_TEST_CONTEXT: undefined }, windowsHide: true,
  });
  const rpc = (message: object) => child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
  let result = "", initialized = false;
  child.stdout.on("data", text => {
    result += String(text);
    if (!initialized && result.includes("protocolVersion")) {
      initialized = true;
      rpc({ method: "notifications/initialized" });
    }
    if (!child.stdin.writableEnded && result.includes(hold)) child.stdin.end();
  });
  child.stderr.on("data", text => t.diagnostic(String(text)));
  rpc({ id: 1, method: "initialize", params: {
    protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1.0" },
  } });
  const timeout = setTimeout(() => child.kill(), 15_000);
  try {
    const code = await new Promise(resolve => child.once("close", resolve));
    assert.ok(result.includes(hold), result);
    assert.doesNotMatch(result, /charged/);
    assert.match(result, /closed/);
    assert.ok(initialized);
    assert.equal(code, 0);
  } finally { clearTimeout(timeout); }
}

test("embedded receiver releases its observer when the controller closes stdin", async t => {
  const data = await mkdtemp(path.join(await realpath(tmpdir()), "fresh-eof-"));
  t.after(() => rm(data, { recursive: true, force: true }));
  await embedded(t, data, '{ grant: async () => undefined, subscribe() { console.log("ready"); return () => console.log("closed"); } }', "ready");
});

test("controller EOF during the first queued admission cannot charge a reservation", async t => {
  const f = await harness(t);
  await embedded(t, f.data, [
    '{ grant: async () => undefined, subscribe: () => () => console.log("closed"),',
    'async inspect() { console.log("inspecting"); await new Promise(r => setTimeout(r, 500)); return ' + JSON.stringify(f.view) + '; },',
    'fresh: { withExclusive: (id, run) => run(async () => {}), async select() { return ' + JSON.stringify(f.plan) + '; }, async restricted() { return true; },',
    'async reserveOnce(id, fence) { await fence(); console.log("charged"); return "capacity"; } } }',
  ].join("\n"), "inspecting");
  assert.equal(f.tickets.length, 0);
  assert.equal(await f.store.intentRecord("B"), undefined);
});

for (const invalid of ["steered", "foreign namespace", "preceding output", "foreign item turn", "late second turn"] as const)
  test("fresh history rejects " + invalid, async () => {
    const { reconcileFreshDelivery } = await import("../src/dispatch-fresh.js");
    const open = { threadId: "worker", processId: 100, processStart: "A", worktree: tmpdir() };
    const id = "1".repeat(64);
    let listings = 0;
    const marker = { type: "functionCallOutput", name: "captain_assignment", kind: "delegation", output: id,
      isSteer: invalid === "steered", id: "message", namespace: invalid === "foreign namespace" ? "external" : null };
    const client = {
      async identity() { return { processId: 100, processStart: "A" }; },
      async call(method: string) {
        if (method === "thread/read") return { thread: { id: "worker", cwd: open.worktree } };
        if (method === "thread/turns/list" && ++listings > 1 && invalid === "late second turn")
          return { data: [{ id: "new", status: "completed" }, { id: "t", status: "completed" }] };
        if (method === "thread/turns/list") return { itemsRevision: "one", data: [{ id: "t", status: "completed" }] };
        return { data: [
          ...(invalid === "preceding output" ? [{ turnId: "t", item: { id: "reply", type: "agentMessage" } }] : []),
          { turnId: invalid === "foreign item turn" ? "other" : "t", item: marker },
        ] };
      },
    };
    assert.equal(await reconcileFreshDelivery(client, id, open, () => true), "unknown");
  });

for (const stage of ["binding", "effect"] as const)
  test("fresh exclusive host loss at " + stage + " leaves no test effect", async t => {
    const f = await harness(t);
    f.control.loseAt = stage;
    assert.notEqual((await f.replay()).state, "started");
    assert.equal(f.tickets.length, 0);
    assert.equal(f.turns.length, 1);
    if (stage === "binding") assert.equal(await f.store.intentRecord("B"), undefined);
    assert.equal(f.control.locked, false);
  });

test("fresh host without writer exclusion cannot reserve a tester", async t => {
  const f = await harness(t);
  Reflect.deleteProperty(f.fresh, "withExclusive");
  assert.equal((await f.replay()).reason, "restricted_host_required");
  assert.equal(f.reservations.size, 0);
  assert.equal(f.tickets.length, 0);
});

for (const fault of ["none", "missing revision", "revision drift", "tail", "header", "page", "identity", "turn status", "replaced",
  "terminal page", "terminal header", "terminal identity", "absent guard", "async guard", "rejected guard", "thrown guard"] as const)
  test("fresh paged observation " + fault, async () => {
    const { reconcileFreshDelivery } = await import("../src/dispatch-fresh.js");
    const proc = { processId: 100, processStart: "time-A" };
    const open = { ...proc, threadId: "B", worktree: tmpdir() };
    const op = "c".repeat(64);
    const marker = (id: string) => ({ turnId: "turn", item: {
      id, type: "functionCallOutput", name: "captain_assignment", kind: "delegation", output: op,
    } });
    const rows: { turnId: string; item: { id: string; type: string } }[] = [marker("first")];
    if (fault === "page" || fault === "none") {
      for (let n = 0; n < 32; n++) rows.push({ turnId: "turn", item: { id: "r" + n, type: "reasoning" } });
    }
    let identities = 0, turns = 0, pages = 0, generation = 1;
    const interfere = () => { rows.push(marker("intruder")); generation++; };
    const guard = fault === "rejected guard" ? async () => { throw Error("lost writer"); } :
      fault === "absent guard" ? undefined : fault === "async guard" ? async () => true :
      (id: string, thread: Readonly<Open>) => {
        if (fault === "thrown guard") throw Error("lost owner");
        return generation === 1 && id === op && thread.threadId === open.threadId;
      };
    const seen = await reconcileFreshDelivery({
      async identity() {
        identities++;
        if (identities === 3 && fault === "terminal identity") interfere();
        if (identities === 2 && fault === "identity") rows.push(marker("extra"));
        if (identities === 2 && fault === "replaced") return { ...proc, processStart: "time-B" };
        return proc;
      },
      async call(method, args) {
        if (method === "thread/read") return { thread: { id: open.threadId, cwd: open.worktree } };
        if (method === "thread/turns/list") {
          if (++turns === 2 && fault === "header") rows.push(marker("extra"));
          if (turns === 3 && fault === "terminal header") interfere();
          const itemsRevision = fault === "missing revision" ? null : turns > 1 && fault === "revision drift" ? "two" : "one";
          return { itemsRevision, data: [{ id: "turn", status: turns > 1 && fault === "turn status" ? "completed" : "inProgress" }] };
        }
        const start = Number(args.cursor ?? 0), end = start + Number(args.limit);
        const snapshot = structuredClone({ data: rows.slice(start, end), nextCursor: end < rows.length ? String(end) : null });
        pages++;
        if (pages === 2 && fault === "terminal page") interfere();
        if ((fault === "tail" && pages === 1) || (fault === "page" && pages === 2)) rows.push(marker("extra"));
        return snapshot;
      },
    }, op, open, guard as (id: string, thread: Readonly<Open>) => boolean);
    if (fault.startsWith("terminal")) assert.equal(generation, 2);
    if (fault === "none") {
      assert.deepEqual(seen, { ...open, turnId: "turn", marker: op });
      assert.ok(pages >= 4);
    } else assert.equal(seen, "unknown");
  });
