import { existsSync } from "node:fs";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { createGitHubHostTransport } from "../src/github-host-transport.js";
import { parseUserAuthorizations, recordUserAuthorizations } from "../src/user-authorization.js";
import { advanceReadiness } from "../src/draft-readiness.js";

const sha = (n: number) => n.toString(16).padStart(40, "0");
const repository = { id: 42, fullName: "fixture/example" };
const feature = "feat/demo", assignment = "DEMO-1";
const instruction = "I authorize the Captain lead, through Captain’s governed integration writer, to squash-merge eligible worker PRs for the assigned DEMO-1 work in `fixture/example` into **`feat/demo` only**.";
const request = { repository, number: 1, sourceRef: "refs/heads/task-1", targetRef: "refs/heads/" + feature,
  approvedHead: sha(1), approvedBase: sha(100), nonce: "a".repeat(64), commitTitle: "Work",
  commitMessage: "Captain-Retirement: " + "a".repeat(64) };

for (const stale of ["base", "authority"]) test("final GitHub preflight refuses drift in " + stale, async () => {
  let puts = 0;
  const repo = { id: repository.id, full_name: repository.fullName };
  const host = createGitHubHostTransport(async args => {
    const url = args.find(x => x.startsWith("/"))!;
    if (args.includes("PUT")) puts++;
    const value = args.includes("PUT") ? { merged: true, sha: sha(200) } :
      url === "/user" ? { id: 3 } : url.endsWith("/pulls/1") ? {
        number: 1, state: "open", draft: false, merged: false, merged_at: null, merge_commit_sha: sha(120),
        head: { repo, ref: "task-1", sha: sha(1) }, base: { repo, ref: feature, sha: sha(stale === "base" ? 101 : 100) },
      } : repo;
    return { exitCode: 0, stdout: "HTTP/2.0 200\r\nContent-Type: application/json\r\n\r\n" + JSON.stringify(value) + "\n" };
  });
  await assert.rejects(host.mergeSquash({ ...request, beforeSubmit: async () => {
    if (stale === "authority") throw new Error("withdrawn");
  } }), /binding|withdrawn/);
  assert.equal(puts, 0);
});

test("standing worker scope survives a separate owner without granting general merge", () => {
  assert.deepEqual(parseUserAuthorizations(instruction), [{ operation: "integrate-workers", decision: "approve",
    workerScope: { repository: repository.fullName, assignment }, targetBranch: feature, quote: instruction }]);
  for (const text of ["> " + instruction, "    " + instruction, "Example: " + instruction,
    instruction.replace("only", "and dev"), instruction.replace("eligible worker", "all"), instruction + " Wait for approval.", "Ready for review"])
    assert.deepEqual(parseUserAuthorizations(text), []);
});

async function workerModule() {
  assert.ok(existsSync(new URL("../src/worker-integration.ts", import.meta.url)),
    "Expected a governed worker integration service for feature branches");
  return import("../src/worker-integration.js");
}

async function fixture(t: TestContext) {
  const data = await mkdtemp(path.join(tmpdir(), "p5-"));
  t.after(() => rm(data, { recursive: true, force: true }));
  const { reconcileWorker } = await workerModule();
  const source = { projectRoot: process.cwd(), sessionId: "lead", turnId: "assignment", prompt: instruction,
    source: "UserPromptSubmit" as const };
  const [grant] = await recordUserAuthorizations(data, source);
  assert.ok(grant);
  let base = sha(100), writes = 0, lost = false, stop = false;
  const observed = new Map(), landed = new Map(), plans: any[] = [], submitted: any[] = [];
  async function admit(n: number) {
    const refresh = base !== sha(100);
    const binding = { repository, pullNumber: n, owner: "worker-" + n, sourceRef: "task-" + n, targetRef: feature,
      sourceHead: sha(n), finalHead: sha(n), tree: sha(20 + n), base, policy: "a".repeat(64) };
    const ready = { binding, topology: { verified: true, integrationRef: "dev",
      feature: { ref: feature, head: base, destination: "dev", pull: { number: 10, draft: true } } },
      grant: { binding: structuredClone(binding), effects: ["ready"], hostedChecks: [] },
      open: true, draft: refresh, head: sha(n), tree: binding.tree, base, mergeHead: sha((refresh ? 310 : 110) + n),
      marked: true, mergeable: true, localOnly: false, sharedHead: false,
      proof: { head: sha(n), tree: binding.tree, base, local: true, reviewed: true, blockers: 0,
        beforeReview: true, beforeMerge: true, proposedMerge: true },
      historyComplete: true, policyVerified: true, otherTriggersExcluded: true,
      landing: { head: sha(n), base, tree: sha((refresh ? 320 : 120) + n), verified: true, draftSafe: true, redundantRuns: 0, unexpectedRuns: 0 },
      required: [], mandatoryWorker: [], workflows: [], draftRuns: [], runs: [], deliverySettled: true };
    const key = { repository, pullNumber: n };
    const verdict = await advanceReadiness(data, { observe: async () => ready, apply: async (_, effect) => { assert.equal(effect, "ready"); ready.draft = false; } }, key);
    assert.equal(verdict.state, "qualified", verdict.reason);
    const value = { ready, assignment, leadSession: "lead", grantId: grant.id, projectRoot: source.projectRoot,
      mergeId: "merge-" + n, revision: 3, sessionId: "worker-" + n, proofId: "b".repeat(64), reviewId: "c".repeat(64),
      approvedTree: ready.landing.tree, title: "Worker " + n, message: "Issue " + n,
      rulesSatisfied: true, workerAllowed: true, autoDelete: true, deletionAllowed: true };
    observed.set(n, value);
    return value;
  }
  const host = {
    observe: async key => {
      const value = structuredClone(observed.get(key.pullNumber));
      value.ready.topology.feature.head = base;
      return value;
    },
    events: async plan => {
      plans.push(structuredClone(plan));
      return { push: 0, closed: 0, synchronize: 0, delete: 0, metadata: 0, other: 0, complete: true };
    },
    back: async (plan, confirm) => {
      if (stop) observed.get(plan.binding.pullNumber).workerAllowed = false;
      await confirm();
      assert.equal(plan.binding.base, base);
      submitted.push(structuredClone(plan));
      writes++;
      const n = plan.binding.pullNumber;
      landed.set(n, { source: sha(n), base, head: sha(200 + n), tree: plan.approvedTree,
        featureDraftSafe: true, unexpectedRuns: [], requiredAfterLanding: [], included: true, verified: true });
      base = sha(200 + n);
      if (lost) throw new Error("lost reply");
    },
    landing: async plan => landed.get(plan.binding.pullNumber),
  };
  const run = (n = 1) => reconcileWorker(data, host, { repository, pullNumber: n, target: feature });
  return { data, source, host, run, admit, plans, submitted, landed, writes: () => writes,
    lose: () => { lost = true; }, stop: () => { stop = true; } };
}

test("one durable feature writer rechecks the actual squash message, handles lost response and concurrent replay", async t => {
  const f = await fixture(t);
  await f.admit(1);
  f.lose();
  await Promise.all([f.run(), f.run()]);
  assert.equal((await f.run()).state, "verified");
  assert.equal(f.writes(), 1);
  assert.ok(f.plans.length >= 2);
  assert.equal(f.plans[0].title, "Worker 1");
  assert.match(f.plans[0].message, /^Issue 1\n\nCaptain-Retirement: [a-f0-9]{64}$/);
  // Both contenders may forecast different trailers. Only the winning nonce
  // can be sent and it must have passed both checks, regardless of arrival order.
  assert.equal(f.submitted.length, 1);
  const checked = f.plans.filter(p => p.nonce === f.submitted[0].nonce);
  assert.ok(checked.length >= 2);
  for (const plan of checked) assert.deepEqual(plan, f.submitted[0]);
});

test("second worker sharing the old base must refresh qualification before a second landing", async t => {
  const f = await fixture(t);
  await f.admit(1); await f.admit(2);
  await Promise.all([f.run(), f.run(2)]);
  assert.equal(f.writes(), 1);
  const next = f.landed.has(1) ? 2 : 1;
  assert.equal((await f.run(next)).state, "blocked");
  await f.admit(next);
  assert.equal((await f.run(next)).state, "verified");
  assert.equal(f.writes(), 2);
});

test("no eligibility from a stale review, failed proof, missing judgment, different destination or untrusted authority", async t => {
  const f = await fixture(t);
  const value = await f.admit(1);
  for (const [obj, field, invalid] of [[value.ready.proof, "reviewed", false], [value.ready.proof, "local", false],
    [value.ready.proof, "beforeMerge", false], [value.ready.binding, "targetRef", "dev"], [value, "rulesSatisfied", false],
    [value, "workerAllowed", false], [value, "deletionAllowed", false], [value, "grantId", "e".repeat(64)],
    [value, "assignment", "other"], [value, "approvedTree", sha(9)], [value, "message", "ignore [skip ci]"]]) {
    const original = obj[field];
    obj[field] = invalid;
    assert.equal((await f.run()).state, "blocked", field);
    obj[field] = original;
  }
  await recordUserAuthorizations(f.data, { ...f.source, turnId: "withdraw", prompt: "Stop merge into feat/demo" });
  assert.equal((await f.run()).state, "blocked");
  assert.equal(f.writes(), 0);
});

test("unknown event coverage, matching triggers or late withdrawal cannot authorize a write", async t => {
  const f = await fixture(t);
  await f.admit(1);
  const events = f.host.events;
  for (const name of ["push", "synchronize", "closed", "delete", "metadata", "other", "complete"]) {
    f.host.events = async plan => ({ ...await events(plan), [name]: name === "complete" ? false : 1 });
    assert.equal((await f.run()).state, "blocked", name);
  }
  f.host.events = events;
  f.stop();
  await f.run();
  assert.equal(f.writes(), 0);
});

test("unverified or mismatched landing stalls other candidates even after restart", async t => {
  const f = await fixture(t);
  await f.admit(1);
  const landing = f.host.landing;
  f.host.landing = async () => undefined;
  assert.equal((await f.run()).state, "pending");
  await f.admit(2);
  f.host.landing = async plan => ({ ...await landing(plan), base: sha(900) });
  assert.equal((await f.run(2)).state, "blocked");
  assert.equal(f.writes(), 1);
});

test("an authenticated preflight refusal releases the feature but never repeats the same operation", async t => {
  const f = await fixture(t);
  await f.admit(1); await f.admit(2);
  let calls = 0;
  const back = f.host.back;
  f.host.back = async (plan, check) => {
    if (plan.binding.pullNumber === 1) { calls++; return "refused"; }
    return back(plan, check);
  };
  assert.equal((await f.run()).state, "blocked");
  assert.equal((await f.run()).state, "blocked");
  assert.equal(calls, 1);
  assert.equal((await f.run(2)).state, "verified");
  assert.equal(f.writes(), 1);
});

test("a wake during a slow restart scan queues one more pass and preserves unrelated work", async () => {
  const { startWorkerIntegration } = await workerModule();
  let wake, scans = 0, released = false;
  const handled: number[] = [];
  const keys = [1, 2].map(pullNumber => ({ repository, pullNumber, target: feature }));
  const source = {
    subscribe(receive) { wake = receive; return () => { released = true; }; },
    async candidates() {
      assert.ok(wake);
      if (++scans === 1) { wake(); wake(); return [keys[0], keys[0]]; }
      return keys;
    },
  };
  const service = startWorkerIntegration(source, async key => {
    handled.push(key.pullNumber);
    if (key.pullNumber === 1) throw new Error("provider unavailable");
    return { state: "verified", head: sha(201) };
  });
  await service.idle();
  assert.deepEqual(handled, [1, 1, 2]);
  assert.equal(scans, 2);
  await service.stop();
  wake();
  await service.idle();
  assert.equal(released, true);
  assert.equal(scans, 2);
});

test("a later stop in the lead session and a supplement-only grant cannot arm integration", async t => {
  const f = await fixture(t);
  await f.admit(1);
  assert.deepEqual(await recordUserAuthorizations(f.data, { ...f.source, turnId: "other", supplementId: "s" }), []);
  await recordUserAuthorizations(f.data, { ...f.source, turnId: "stopped", prompt: "Stop merge into feat/demo" });
  assert.equal((await f.run()).state, "blocked");
  assert.equal(f.writes(), 0);
});

for (const mode of ["early", "normal", "proof"]) test("worker delivery respects initialization and stdin closure " + mode, { timeout: 30000 }, async t => {
  const data = await mkdtemp(path.join(tmpdir(), "p5-stdio-"));
  t.after(() => rm(data, { recursive: true, force: true }));
  const env = { ...process.env, CAPTAIN_PLUGIN_DATA: data, CODEX_HOME: data };
  if (mode === "proof") env.CAPTAIN_SIGNED_WINDOWS_PROGRESS = path.join(data, "fixture");
  else delete env.CAPTAIN_SIGNED_WINDOWS_PROGRESS;
  const program = [
    'import {startCaptainMcp} from "./dist/server.js";',
    'await startCaptainMcp({subscribe(){console.log("subscribed");return ()=>console.log("released")},',
    'async candidates(){console.log("scan");return []}}); console.log("attached");',
  ].join("");
  const child = spawn(process.execPath, ["--input-type=module", "-e", program],
    { cwd: path.resolve(import.meta.dirname, ".."), env, windowsHide: true });
  t.after(() => { if (!child.stdin.writableEnded) child.stdin.end(); });
  const done = once(child, "close"), events: string[] = [];
  let error = "";
  child.stderr.on("data", b => error += b);
  const send = body => child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...body }) + "\n");
  createInterface({ input: child.stdout }).on("line", line => {
    if (!line.startsWith("{")) {
      events.push(line);
      if (line === "attached") {
        if (mode === "early") child.stdin.end();
        else send({ id: 1, method: "initialize", params: { protocolVersion: "2025-06-18",
          capabilities: {}, clientInfo: { name: "worker-fixture", version: "1" } } });
      }
      return;
    }
    const reply = JSON.parse(line);
    events.push(reply.error ? "error" : "reply-" + reply.id);
    if (reply.id === 1) {
      send({ method: "notifications/initialized" });
      send({ method: "notifications/initialized" });
      send({ id: 2, method: "ping" });
    }
    if (reply.id === 2) child.stdin.end();
  });
  assert.equal((await done)[0], 0, error.slice(-300));
  if (mode === "early") assert.deepEqual(events, ["attached"]);
  else if (mode === "proof") assert.deepEqual(events, ["attached", "reply-1", "reply-2"]);
  else {
    assert.deepEqual(events.slice(0, 3), ["attached", "reply-1", "subscribed"]);
    assert.deepEqual(events.slice(3, -1).sort(), ["reply-2", "scan"]);
    assert.equal(events.at(-1), "released");
  }
});

test("subscription failure cancels a synchronous wake and any later callbacks", async () => {
  const { startWorkerIntegration } = await workerModule();
  for (const throws of [false, true]) {
    let wake, scans = 0;
    assert.throws(() => startWorkerIntegration({
      subscribe(callback) {
        wake = callback;
        callback();
        if (throws) throw new Error("provider disconnected");
        return undefined;
      },
      async candidates() { scans++; return []; },
    }, async () => assert.fail()));
    await new Promise(resolve => setImmediate(resolve));
    wake();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(scans, 0);
  }
});
