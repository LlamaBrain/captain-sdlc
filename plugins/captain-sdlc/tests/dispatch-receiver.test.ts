import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import test, { type TestContext } from "node:test";
import { readAuthorizedReadOnly } from "../src/authority.js";
import { captureDispatchRequest, type AdmissionView } from "../src/dispatch-admission.js";
import { LifecycleStore } from "../src/lifecycle.js";
import * as captain from "../src/server.js";
import { recordPromptSubmission } from "../src/user-request-source.js";

type Offer = Parameters<import("../src/dispatch-receiver.js").ReceiverConnection["accept"]>[0];
type Effect = Offer & { revision: number; outputSha256: string };
type Status = { state: string; reason?: string; operationId?: string };

async function fixture(t: TestContext) {
  const parent = await realpath(tmpdir());
  const root = await mkdtemp(path.join(parent, "captain-receiver-"));
  t.after(async () => {
    assert.equal(path.dirname(root), parent);
    assert.match(path.basename(root), /^captain-receiver-/);
    await rm(root, { recursive: true, force: true });
  });
  const projectRoot = path.join(root, "repo"), data = path.join(root, "data");
  execFileSync("git", ["init", "--quiet", "--template=", projectRoot], { windowsHide: true });
  const commonGitDir = path.join(projectRoot, ".git"), head = "a".repeat(40);
  const tickets: string[] = [];
  const store = new LifecycleStore(data, async (command, cwd) => {
    assert.equal(command, "fixture-ticket");
    tickets.push(path.basename(cwd));
    return { exitCode: 1, stdout: "fixture assertion red", stderr: "" };
  }, async topLevel => {
    const name = path.basename(topLevel), branch = "captain/" + name;
    return { topLevel, commonGitDir, gitDir: path.join(commonGitDir, "worktrees", name),
      branch, branchHead: head, head, tree: "b".repeat(40), status: "" };
  });
  const begin = async (intentId: string, objective: string, name: string) => {
    const worktreePath = path.join(projectRoot, ".captain-sdlc", "worktrees", name);
    await mkdir(worktreePath, { recursive: true });
    return store.begin({ projectRoot, intentId, objective, worktreePath, baseHead: head,
      commonGitDir, gitDir: path.join(commonGitDir, "worktrees", name), branch: "captain/" + name,
      policy: { profile: "feature", visualRequired: false, commands: { ticket: "fixture-ticket" },
        redGate: { expectedExitCodes: [1], outputPattern: "fixture assertion red" } } });
  };

  // Replay previously authorized B after an explicit handoff. The inbox cannot create its grant.
  const source = { projectRoot, sessionId: "parent", turnId: "request-B", source: "UserPromptSubmit" as const,
    prompt: "Add a smoke test for the build report" };
  const { source: receipt } = await recordPromptSubmission(data, source);
  const { intent_id: intentId } = await captain.captainIssueIntent(store, { project_root: projectRoot,
    session_id: source.sessionId, turn_id: source.turnId, prompt: source.prompt,
    action: "start", source_request_id: receipt.id, task_title: "Add build report test" }, data);
  await begin(intentId, source.prompt, "B");
  await store.pause(intentId, { summary: "Prepared B", nextSteps: ["Record the failing ticket"] });
  await store.markIntent({ intentId: "handoff-B", sessionId: "recipient", turnId: "work-B",
    projectRoot, prompt: "Continue B", resumeOf: intentId });
  const b = await store.resume("handoff-B");
  const objective = "Fix the launcher";
  await store.markIntent({ intentId: "A", sessionId: "parent", turnId: "work-A", projectRoot, prompt: objective });
  const a = await begin("A", objective, "A");
  const request = { projectRoot, sourceId: receipt.id, sessionId: source.sessionId, turnId: source.turnId,
    activeIntentId: a.intentId, runId: a.runId };
  const requestId = await captureDispatchRequest(data, request);
  assert.equal(requestId, receipt.id);
  const query = { project_root: projectRoot, session_id: request.sessionId, request_id: receipt.id };
  const expressed = await store.userRequests({ projectRoot, intentId });
  assert.equal(expressed.status, "expressed");
  assert.ok(await store.permitFor(b.sessionId, b.turnId));
  const grant = { requestId: receipt.id, receiptId: expressed.receipts[0].id, scopeSha256: expressed.scopeSha256!,
    projectRoot, intentId, runId: b.runId, sessionId: b.sessionId, turnId: b.turnId, revision: b.revision,
    role: "tester" as const, action: "record_red" as const, head, generation: "worker-1", paths: ["tests/report.test.ts"] };
  const view: AdmissionView = { activeIntentId: a.intentId, activeRunId: a.runId, generation: grant.generation,
    disposition: "add", freeSlots: 1, remaining: 1, claims: [{ owner: "A", paths: ["src/launcher"] }],
    parts: [{ id: "report", paths: grant.paths }] };
  const withdraw = () => store.recordUserRequest({ ...source, turnId: "withdraw", prompt: "Stop this task",
    sourceIntentId: intentId, intentId });
  const reserved = new Set<string>(), attempts: string[] = [], accepted: string[] = [];
  let effect: Effect | undefined;
  const connection = {
    async grant() { return structuredClone(grant); },
    async inspect() { return structuredClone(view); },
    async reserveOnce(offer: Offer, fence: () => Promise<void>) {
      await fence();
      reserved.add(offer.operationId);
      return "reserved" as const;
    },
    async accept(offer: Offer): Promise<Offer | undefined> {
      assert.ok(reserved.has(offer.operationId));
      accepted.push(offer.operationId);
      return structuredClone(offer);
    },
    async lookup(_id: string) { return effect; },
    async performOnce(offer: Offer, fence: () => Promise<void>): Promise<Effect | undefined> {
      await fence();
      attempts.push(offer.operationId);
      const run = await store.recordRed(intentId);
      effect = { ...offer, revision: run.revision, outputSha256: String(run.evidence.at(-1)?.outputSha256) };
      return effect;
    },
  };
  const reconnect = async () => {
    const connect = Reflect.get(captain, "connectDispatchReceiver");
    assert.equal(typeof connect, "function", "Expected a connected preauthorized receiver on the Captain entry point");
    const start = Date.now();
    const receiver = await connect(data, store, connection);
    try {
      const status: Status = await receiver.status(query);
      const elapsed = Date.now() - start;
      t.diagnostic(JSON.stringify({ elapsed, status, reserved: reserved.size, accepted, attempts, tickets }));
      assert.ok(elapsed <= 30_000);
      return status;
    } finally { await receiver.close(); }
  };
  return { data, query, store, a, b, grant, view, connection, withdraw, reserved, accepted, attempts, tickets, reconnect };
}

test("stock stdio reconstructs a scoped wait without a host, writes or any automatic check", async t => {
  const f = await fixture(t);
  const before = await readdir(f.data, { recursive: true });
  const child = spawn(process.execPath, ["--import", "tsx", "src/server.ts"], {
    cwd: path.resolve(import.meta.dirname, ".."), windowsHide: true, stdio: ["pipe", "pipe", "inherit"],
    env: { ...process.env, CAPTAIN_PLUGIN_DATA: f.data, CODEX_PLUGIN_DATA: f.data, PLUGIN_DATA: f.data },
  });
  const closed = once(child, "close"), lines = createInterface({ input: child.stdout });
  t.after(async () => { lines.close(); child.stdin.end(); if (child.exitCode === null) child.kill(); await closed; });
  const rpc = async (id: number, method: string, params: object) => {
    const pending = once(lines, "line", { signal: AbortSignal.timeout(15_000) });
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    const [line] = await pending;
    const response = JSON.parse(line);
    assert.equal(response.id, id);
    assert.equal(response.error, undefined, JSON.stringify(response.error));
    return response.result;
  };
  await rpc(1, "initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "fixture", version: "1" } });
  child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
  const tool = "captain_dispatch_status";
  const reply = await rpc(2, "tools/call", { name: tool, arguments: f.query });
  assert.equal(reply.structuredContent?.state, "waiting", JSON.stringify(reply));
  assert.equal(reply.structuredContent.reason, "authenticated_receiver_required");
  assert.doesNotMatch(JSON.stringify(reply), /build report|leaseToken|originalText/);
  const foreign = await rpc(3, "tools/call", { name: tool, arguments: { ...f.query, session_id: "foreign" } });
  assert.equal(foreign.structuredContent?.state, "unverified");
  assert.deepEqual((await readdir(f.data, { recursive: true })).sort(), before.sort());
  assert.deepEqual(f.tickets, []);
});

test("a lost offer stays offered until recipient acceptance, then waits for verified work", async t => {
  const f = await fixture(t);
  const { accept, performOnce } = f.connection;
  f.connection.accept = async () => { throw Error("recipient disappeared before ACK"); };
  const offered = await f.reconnect();
  assert.equal(offered.state, "offered");
  assert.ok(offered.operationId);
  assert.equal(f.reserved.size, 1);
  assert.deepEqual(f.accepted, []);
  const read = (bucket: string) => readAuthorizedReadOnly<Offer>(f.data, bucket, offered.operationId!);
  assert.equal((await read("dispatch-offers")).operationId, offered.operationId);
  f.connection.accept = accept;
  f.connection.performOnce = async () => undefined;
  const pending = await f.reconnect();
  assert.equal(pending.state, "accepted");
  assert.equal(pending.operationId, offered.operationId);
  assert.equal((await read("dispatch-acceptances")).sessionId, f.b.sessionId);
  assert.deepEqual(f.tickets, []);
  f.connection.performOnce = performOnce;
  const started = await f.reconnect();
  assert.equal(started.state, "started");
  assert.equal(started.operationId, offered.operationId);
  assert.equal((await read("dispatch-effects")).operationId, offered.operationId);
  assert.deepEqual(f.accepted, [offered.operationId]);
  assert.deepEqual(f.attempts, [offered.operationId]);
  assert.deepEqual(f.tickets, ["B"]);
  assert.equal((await f.store.readRuntimeCompatibleRun("A")).revision, f.a.revision);
});

test("lost first-work reply is reconciled by signed ticket evidence without repeating B", async t => {
  const f = await fixture(t);
  const { performOnce } = f.connection;
  f.connection.performOnce = async (...args) => { await performOnce(...args); throw Error("reply lost"); };
  await f.reconnect();
  const result = await f.reconnect();
  assert.equal(result.state, "started");
  assert.equal((await f.reconnect()).operationId, result.operationId);
  assert.deepEqual(f.attempts, [result.operationId]);
  assert.deepEqual(f.tickets, ["B"]);
  const signed = await f.store.readRuntimeCompatibleRun(f.b.intentId);
  assert.equal(signed.evidence.at(-1)?.kind, "tdd_red");
});

test("replay cannot treat a claim of success without a signed successor as first work", async t => {
  const f = await fixture(t);
  f.connection.performOnce = async offer => ({ ...offer, revision: f.b.revision + 1, outputSha256: "0".repeat(64) });
  const status = await f.reconnect();
  assert.equal(status.state, "uncertain");
  assert.deepEqual(f.tickets, []);
});

test("recipient checks withdrawal again after reservation and immediately before the effect", async t => {
  const f = await fixture(t);
  const { performOnce } = f.connection;
  f.connection.performOnce = async (...args) => { await f.withdraw(); return performOnce(...args); };
  await f.reconnect();
  assert.equal(f.reserved.size, 1);
  assert.equal(f.accepted.length, 1);
  assert.equal((await f.reconnect()).state, "stopped");
  assert.deepEqual(f.attempts, []);
  assert.deepEqual(f.tickets, []);
});

test("new writer after restart blocks the old offer until release without consuming a second slot", async t => {
  const f = await fixture(t);
  const { accept } = f.connection;
  f.connection.accept = async () => undefined;
  const first = await f.reconnect();
  assert.equal(first.state, "offered");
  f.connection.accept = accept;
  f.view.claims.push({ owner: "C", paths: ["TESTS"] });
  const conflict = await f.reconnect();
  assert.equal(conflict.reason, "overlap");
  assert.deepEqual(f.accepted, []);
  assert.deepEqual(f.tickets, []);
  f.view.claims.pop();
  const resumed = await f.reconnect();
  assert.equal(resumed.state, "started");
  assert.equal(resumed.operationId, first.operationId);
  assert.equal(f.reserved.size, 1);
  assert.deepEqual(f.tickets, ["B"]);
});

test("an old recipient generation cannot acknowledge a current offer", async t => {
  const f = await fixture(t);
  f.connection.accept = async offer => ({ ...offer, generation: "other-worker" });
  const result = await f.reconnect();
  assert.equal(result.state, "uncertain");
  assert.deepEqual(f.attempts, []);
  assert.deepEqual(f.tickets, []);
});

test("a different task owner cannot enroll by presenting the originating session", async t => {
  const f = await fixture(t);
  f.grant.sessionId = f.a.sessionId;
  const status = await f.reconnect();
  assert.equal(status.state, "unverified");
  assert.equal(f.reserved.size, 0);
  assert.deepEqual(f.tickets, []);
});

test("same-session correction blocks disclosure on restart before any grant lookup", async t => {
  const f = await fixture(t);
  f.view.freeSlots = 0;
  assert.equal((await f.reconnect()).reason, "capacity");
  f.view.freeSlots = 1;
  await recordPromptSubmission(f.data, { projectRoot: f.query.project_root, sessionId: f.query.session_id,
    source: "UserPromptSubmit", turnId: "later-instruction", prompt: "Cancel the build report smoke test." });
  let disclosed = 0;
  f.connection.grant = async () => { disclosed++; return f.grant; };
  const status = await f.reconnect();
  assert.notEqual(status.state, "started");
  assert.equal(disclosed, 0);
  assert.equal(f.reserved.size, 0);
  assert.deepEqual(f.tickets, []);
});

test("same-turn cancellation between acceptance and final fence prevents an otherwise authorized ticket", async t => {
  const f = await fixture(t);
  const { performOnce } = f.connection;
  f.connection.performOnce = async (...args) => {
    await recordPromptSubmission(f.data, { projectRoot: f.query.project_root, sessionId: f.query.session_id,
      source: "UserPromptSubmit", turnId: "request-B", prompt: "Cancel the build report smoke test." });
    return performOnce(...args);
  };
  const status = await f.reconnect();
  assert.notEqual(status.state, "started");
  assert.equal(f.accepted.length, 1);
  assert.deepEqual(f.attempts, []);
  assert.deepEqual(f.tickets, []);
});

test("unavailable lookup after acceptance precludes a second send across restart", async t => {
  const f = await fixture(t);
  let calls = 0;
  f.connection.performOnce = async () => { calls++; throw Error("uncertain effect"); };
  f.connection.lookup = async () => { throw Error("recipient unavailable"); };
  assert.equal((await f.reconnect()).state, "uncertain");
  assert.equal((await f.reconnect()).state, "uncertain");
  assert.equal(calls, 1);
  assert.deepEqual(f.tickets, []);
});

test("a mismatched admission generation cannot publish an offer to this recipient", async t => {
  const f = await fixture(t);
  f.view.generation = "stale-worker";
  const status = await f.reconnect();
  assert.equal(status.state, "unverified");
  assert.equal(f.reserved.size, 0);
  assert.deepEqual(f.accepted, []);
  assert.deepEqual(f.tickets, []);
});

test("a valid permit for a different run cannot acknowledge or start this assignment", async t => {
  const f = await fixture(t);
  const other = await f.store.permitFor(f.a.sessionId, f.a.turnId);
  assert.ok(other);
  f.store.permitFor = async () => other;
  const result = await f.reconnect();
  assert.notEqual(result.state, "started");
  assert.equal(f.reserved.size, 0);
  assert.deepEqual(f.tickets, []);
});
