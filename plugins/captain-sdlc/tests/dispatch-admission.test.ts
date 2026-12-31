import assert from "node:assert/strict";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { acquireAuthorizedLease, readAuthorizedLeaseSnapshotReadOnly, readAuthorizedReadOnly } from "../src/authority.js";
import { LifecycleStore } from "../src/lifecycle.js";
import { recordUserRequest } from "../src/user-request.js";
import { recordPromptSubmission } from "../src/user-request-source.js";
import type { AdmissionHost, AdmissionView, DispatchHost } from "../src/dispatch-admission.js";

async function fixture(t: TestContext, capture = true) {
  const parent = await realpath(tmpdir());
  const dir = await mkdtemp(path.join(parent, "captain-admission-"));
  t.after(async () => {
    assert.equal(path.dirname(dir), parent);
    assert.ok(path.basename(dir).startsWith("captain-admission-"));
    await rm(dir, { recursive: true, force: true });
  });
  const data = path.join(dir, "data");
  const projectRoot = path.join(dir, "project");
  execFileSync("git", ["init", "--quiet", "--template=", projectRoot], { windowsHide: true });
  const event = { projectRoot, sessionId: "parent", turnId: "turn", source: "UserPromptSubmit" as const };
  const original = await recordPromptSubmission(data, { ...event, prompt: "Fix the launcher" });
  const prompt = "Add a smoke test for the build report";
  const addition = capture ? await recordPromptSubmission(data, { ...event, prompt }) : undefined;
  if (capture) assert.ok(addition?.supplementId);
  const request = { ...event, intentId: "B", sourceIntentId: "B", prompt };
  const selector = { projectRoot, sessionId: event.sessionId, turnId: event.turnId, intentId: "B",
    sourceId: original.source.id, supplementId: addition?.supplementId };
  const authorize = () => recordUserRequest(data, request);
  const withdraw = () => recordUserRequest(data, { ...request, turnId: "later", prompt: "Stop this task" });
  const view: AdmissionView = {
    activeIntentId: "A", activeRunId: "run-A", generation: "plan-1", disposition: "add", freeSlots: 1, remaining: 1,
    claims: [{ owner: "A", paths: ["src/launcher"] }],
    parts: [{ id: "test", paths: ["tests/build.test.ts"] }],
  };
  const effects = new Set<string>();
  const host: AdmissionHost = {
    inspect: async () => structuredClone(view),
    lookup: async id => effects.has(id) ? "started" : "absent",
    reserveOnce: async (job, fence) => {
      await fence();
      assert(!effects.has(job.operationId));
      assert.ok(view.freeSlots > 0 && view.remaining > 0);
      view.freeSlots--;
      view.remaining--;
      effects.add(job.operationId);
      return "started";
    },
  };
  const run = async () => {
    assert.ok(existsSync(path.resolve(import.meta.dirname, "../src/dispatch-admission.ts")),
      "Expected the Captain dispatch admission service to be implemented");
    const { admitIndependentWork } = await import("../src/dispatch-admission.js");
    return admitIndependentWork(data, selector, host);
  };
  return { data, view, run, effects, authorize, withdraw, host, selector };
}

test("an ordinary addition needs matching task consent and starts without delegation wording", async t => {
  const f = await fixture(t);
  assert.equal((await f.run()).state, "unverified");
  await f.authorize();
  const { supplementId } = f.selector;
  f.selector.supplementId = undefined;
  assert.equal((await f.run()).state, "unverified");
  f.selector.supplementId = supplementId;
  assert.equal((await f.run()).parts[0].state, "started");
  assert.equal(f.effects.size, 1);
});

test("one queue record survives exhaustion, replacement and repeated release", async t => {
  const f = await fixture(t);
  await f.authorize();
  f.view.freeSlots = 0;
  const first = await f.run();
  assert.equal(first.parts[0].state, "capacity");
  assert.deepEqual(await f.run(), first);
  assert.equal((await readdir(path.join(f.data, "dispatch-admissions"))).length, 1);
  assert.equal(f.effects.size, 0);
  f.view.freeSlots = 1;
  const released = await f.run();
  assert.equal(released.parts[0].operationId, first.parts[0].operationId);
  assert.equal(released.parts[0].state, "started");
  assert.equal((await f.run()).state, "budget");
  assert.equal(f.effects.size, 1);
});

test("only independent signed portions advance while the earlier writer holds a directory", async t => {
  const f = await fixture(t);
  await f.authorize();
  f.view.parts.unshift({ id: "blocked", paths: ["SRC/launcher/main.ts"] });
  const decision = await f.run();
  assert.deepEqual(decision.parts.map(p => p.state), ["overlap", "started"]);
  assert.equal(decision.parts[0].owner, "A");
  assert.equal(f.effects.size, 1);
  f.view.freeSlots = 1;
  f.view.remaining = 1;
  f.view.claims = [];
  assert.equal((await f.run()).parts[0].state, "started");
  assert.equal(f.effects.size, 2);
});

test("correction, redirect, stop, human gate and exhausted budget never start a second writer", async t => {
  const f = await fixture(t);
  await f.authorize();
  for (const disposition of ["correct", "redirect", "stop", "human"] as const) {
    f.view.disposition = disposition;
    assert.equal((await f.run()).state, disposition);
  }
  f.view.disposition = "add";
  f.view.activeIntentId = "B";
  assert.equal((await f.run()).state, "correct");
  f.view.activeIntentId = "A";
  f.view.remaining = 0;
  assert.equal((await f.run()).state, "budget");
  await f.withdraw();
  f.view.remaining = 1;
  assert.equal((await f.run()).state, "stop");
  assert.equal(f.effects.size, 0);
});

test("a queued decision cannot change its approved paths or generation on recovery", async t => {
  const f = await fixture(t);
  await f.authorize();
  f.view.freeSlots = 0;
  await f.run();
  f.view.freeSlots = 1;
  f.view.generation = "plan-2";
  await assert.rejects(f.run(), /checkpoint|changed/);
  f.view.generation = "plan-1";
  f.view.parts[0].paths = ["other.ts"];
  await assert.rejects(f.run(), /checkpoint|changed/);
  assert.equal(f.effects.size, 0);
});

test("withdrawal at the reservation boundary blocks the effect", async t => {
  const f = await fixture(t);
  await f.authorize();
  const reserve = f.host.reserveOnce;
  f.host.reserveOnce = async (job, fence) => { await f.withdraw(); return reserve(job, fence); };
  await assert.rejects(f.run(), /changed|withdrawn/);
  assert.equal(f.effects.size, 0);
});

test("an uncertain receipt parks only that operation and aliases fail closed", async t => {
  const f = await fixture(t);
  await f.authorize();
  f.view.parts.push({ id: "other", paths: ["src/reports.ts"] });
  let calls = 0;
  f.host.lookup = async () => calls++ ? "absent" : "unknown";
  assert.deepEqual((await f.run()).parts.map(p => p.state), ["uncertain", "started"]);
  assert.equal(f.effects.size, 1);
  f.view.freeSlots = f.view.remaining = 1;
  f.view.claims = [{ owner: "A", paths: ["src/../tests"] }];
  await assert.rejects(f.run(), /path|scope/);
});

test("two parts cannot spend the last available reservation twice", async t => {
  const f = await fixture(t);
  await f.authorize();
  f.view.parts.push({ id: "other", paths: ["src/reports.ts"] });
  assert.deepEqual((await f.run()).parts.map(p => p.state), ["started", "budget"]);
  assert.equal(f.effects.size, 1);
});

async function occupied(t: TestContext) {
  const f = await fixture(t, false);
  const { data, selector } = f;
  const { projectRoot, sessionId, turnId } = selector;
  const worktreePath = path.join(projectRoot, ".captain-sdlc/worktrees/current");
  const commonGitDir = path.join(projectRoot, ".git"), gitDir = path.join(commonGitDir, "worktrees/current");
  const branch = "captain/current", head = "a".repeat(40), intentId = "active";
  await mkdir(worktreePath, { recursive: true });
  const store = new LifecycleStore(data, async () => ({ exitCode: 1, stdout: "ticket", stderr: "" }),
    async () => ({ head, tree: "b".repeat(40), branch, branchHead: head, commonGitDir, gitDir, topLevel: worktreePath, status: "" }));
  const objective = "Fix the launcher";
  await store.markIntent({ intentId, sessionId, turnId, projectRoot, prompt: objective });
  await store.begin({ intentId, projectRoot, worktreePath, objective, branch, baseHead: head, commonGitDir, gitDir,
    policy: { profile: "feature", visualRequired: false, commands: { ticket: "ticket" },
      redGate: { expectedExitCodes: [1], outputPattern: "ticket" } } });
  const active = await store.recordRed(intentId);
  const ask = (prompt: string, turn = turnId) => {
    const input = JSON.stringify({ session_id: sessionId, turn_id: turn, cwd: worktreePath, prompt });
    const stdout = execFileSync(process.execPath, [path.resolve(import.meta.dirname, "../scripts/user-prompt.mjs")],
      { input, env: { ...process.env, PLUGIN_DATA: data, CAPTAIN_PLUGIN_DATA: data }, encoding: "utf8", windowsHide: true });
    return JSON.parse(stdout).hookSpecificOutput.additionalContext as string;
  };
  const prompt = "Add a smoke test for the build report";
  const id = createHash("sha256").update("worktree-mutation\0" + active.runId).digest("hex");
  await acquireAuthorizedLease(data, id, { intentId, runId: active.runId, operation: "output-producer", leaseToken: "fixture" });
  const held = () => readAuthorizedLeaseSnapshotReadOnly(data, id);
  return { ...f, active, ask, prompt, store, held, intentId };
}

test("the installed prompt hook preserves A and queues ordinary B from the exact signed message", async t => {
  const { data, selector, active, ask, prompt, store, intentId } = await occupied(t);
  const first = ask(prompt);
  assert.match(first, /CAPTAIN DISPATCH REQUEST/);
  assert.equal(ask(prompt), first);
  const files = () => readdir(path.join(data, "dispatch-requests"));
  const names = await files();
  assert.equal(names.length, 1);
  const record = await readAuthorizedReadOnly<{ runId: string; supplementId: string; sourceId: string }>(
    data, "dispatch-requests", names[0].slice(0, -5));
  assert.equal(record.runId, active.runId);
  assert.equal(record.sourceId, selector.sourceId);
  const [supplement] = await readdir(path.join(data, "user-request-supplements"));
  assert.equal(record.supplementId, supplement.slice(0, -5));
  for (const message of ["Correct the launcher spelling", "Instead of that, fix the icon", "Do not add new work"]) {
    assert.doesNotMatch(ask(message), /CAPTAIN DISPATCH REQUEST/);
  }
  assert.equal((await files()).length, 1);
  const fresh = ask("Create a separate keyboard shortcut", "new-turn");
  assert.match(fresh, /CAPTAIN DISPATCH REQUEST/);
  assert.doesNotMatch(fresh, /captain_resume_implementation/);
  assert.equal((await files()).length, 2);
  assert.equal((await store.status(intentId)).revision, active.revision);
  assert.equal((await readdir(path.join(data, "intents"))).length, 1);
});

test("first-seen B reaches the authorized owner during A, survives lost reply and replacement", { timeout: 30_000 }, async t => {
  const f = await occupied(t);
  const before = await f.held();
  assert.equal(before?.state, "held");
  assert.ok(existsSync(path.resolve(import.meta.dirname, "../src/dispatch-admission.ts")),
    "Expected the event-driven admission service for the installed hook");
  f.view.activeIntentId = f.intentId;
  f.view.activeRunId = f.active.runId;
  const { observeDispatchRequests } = await import("../src/dispatch-admission.js");
  const effect = path.join(path.dirname(f.data), "B-effect");
  const ids: string[] = [];
  let notify!: () => void;
  let fail!: (e: unknown) => void;
  const done = new Promise<void>((resolve, reject) => { notify = resolve; fail = reject; });
  const host: DispatchHost = {
    ...f.host,
    async resolve(request) {
      // This fixture owner has a single pre-authorized scope. Unrelated text cannot select it.
      if (request.runId !== f.active.runId || request.prompt !== f.prompt) return undefined;
      await f.authorize();
      return "B";
    },
    onError: e => fail(e),
    async lookup(id) {
      return existsSync(effect) && readFileSync(effect, "utf8") === id ? "started" : "absent";
    },
    async reserveOnce(job, fence) {
      await fence();
      assert.equal(job.intentId, "B");
      ids.push(job.operationId);
      execFileSync(process.execPath, ["-e",
        "require('node:fs').writeFileSync(process.argv[1], process.argv[2], {flag:'wx'})", effect, job.operationId],
        { windowsHide: true });
      notify();
      throw new Error("lost start reply");
    },
  };
  const first = await observeDispatchRequests(f.data, host);
  try {
    assert.equal(existsSync(effect), false);
    f.ask(f.prompt);
    await done;
  } finally { await first.close(); }
  const next = await observeDispatchRequests(f.data, host);
  try { f.ask(f.prompt); } finally { await next.close(); }
  assert.deepEqual(ids, [readFileSync(effect, "utf8")]);
  assert.deepEqual(await f.held(), before);
  assert.equal((await f.store.status(f.intentId)).revision, f.active.revision);
});

test("concurrent replacement observers cannot both spend the final slot", async t => {
  const f = await fixture(t);
  await f.authorize();
  let calls = 0;
  const reserve = f.host.reserveOnce;
  f.host.reserveOnce = async (job, fence) => {
    calls++;
    return reserve(job, fence);
  };
  await Promise.all([f.run(), f.run()]);
  assert.equal(calls, 1);
  assert.equal(f.effects.size, 1);
  assert.equal(f.view.freeSlots, 0);
});

test("an atomic host can recover an absent delivery after the reserving process is lost", async t => {
  const f = await fixture(t);
  await f.authorize();
  const reserve = f.host.reserveOnce;
  let held = false;
  f.host.reserveOnce = async (job, fence) => {
    const key = createHash("sha256").update(JSON.stringify(["dispatch-admission", job.operationId])).digest("hex");
    held = (await readAuthorizedLeaseSnapshotReadOnly(f.data, key))?.state === "held";
    await fence();
    throw new Error("host disconnected before acceptance");
  };
  assert.equal((await f.run()).parts[0].state, "uncertain");
  assert.equal(held, false, "Do not take a second process lease that can outlive the host");
  f.host.reserveOnce = reserve;
  assert.equal((await f.run()).parts[0].state, "started");
  assert.equal(f.effects.size, 1);
});

test("an unconfirmed lookup exception parks just its own portion", async t => {
  const f = await fixture(t);
  await f.authorize();
  f.view.parts.push({ id: "second", paths: ["other.js"] });
  let first = true;
  f.host.lookup = async id => {
    if (first) { first = false; throw new Error("unavailable"); }
    return f.effects.has(id) ? "started" : "absent";
  };
  assert.deepEqual((await f.run()).parts.map(p => p.state), ["uncertain", "started"]);
  assert.equal(f.effects.size, 1);
});

test("a replaced parent cannot redirect the signed request to a new owner", async t => {
  const f = await occupied(t);
  const { observeDispatchRequests } = await import("../src/dispatch-admission.js");
  f.ask(f.prompt);
  await f.authorize();
  const errors: unknown[] = [];
  const host = { ...f.host, resolve: async () => "B", onError: (e: unknown) => errors.push(e) };
  f.view.activeIntentId = f.intentId;
  f.view.activeRunId = "new-run";
  const replacement = await observeDispatchRequests(f.data, host);
  await replacement.close();
  f.view.activeRunId = f.active.runId;
  f.view.activeIntentId = "unrelated";
  const foreign = await observeDispatchRequests(f.data, host);
  await foreign.close();
  assert.equal(f.effects.size, 0);
  assert.equal(errors.length, 2);
});

test("new fixes and updates reach assessment without losing corrections or supplemental restrictions", async t => {
  const f = await occupied(t);
  for (const prompt of ["Add more checks to that change", "Add a label but do not commit",
    "Stop this task and create another patch", "Instead, update the icon"]) {
    const output = f.ask(prompt);
    assert.match(output, /CAPTAIN SUPPLEMENTAL INSTRUCTION/);
    assert.doesNotMatch(output, /CAPTAIN DISPATCH REQUEST/);
  }
  for (const prompt of ["Fix the help label spelling", "Please update the build report",
    "Add a smoke test that verifies the build report", "Build a report that lists failures"]) {
    const output = f.ask(prompt);
    assert.match(output, /CAPTAIN SUPPLEMENTAL INSTRUCTION/);
    assert.match(output, /CAPTAIN DISPATCH REQUEST/);
    assert.match(output, /host|connected/i);
  }
});

test("fresh corrections stay with A and disconnected intake gives the supervisor an actionable fallback", async t => {
  const f = await occupied(t);
  for (const [i, prompt] of ["Fix it", "Update the wording in that dialog"].entries()) {
    const response = f.ask(prompt, "correction-" + i);
    assert.doesNotMatch(response, /CAPTAIN DISPATCH REQUEST/);
    assert.match(response, /captain_resume_implementation/);
  }
  const response = f.ask(f.prompt, "independent");
  assert.match(response, /CAPTAIN DISPATCH REQUEST/);
  assert.match(response, /supervisor/i);
  assert.match(response, /pending/i);
  assert.match(response, /no additional operation/i);
  assert.equal((await readdir(path.join(f.data, "dispatch-requests"))).length, 1);
  assert.equal((await readdir(path.join(f.data, "dispatch-admissions")).catch(() => [])).length, 0);
  assert.equal((await f.store.status(f.intentId)).revision, f.active.revision);
});

test("an overlapping queued addition wakes once after the bound writer completes", { timeout: 30_000 }, async t => {
  const f = await occupied(t);
  const { observeDispatchRequests } = await import("../src/dispatch-admission.js");
  f.view.activeIntentId = f.intentId;
  f.view.activeRunId = f.active.runId;
  f.view.claims = [{ owner: f.intentId, paths: ["tests"] }];
  f.ask(f.prompt);
  await f.authorize();
  let wake!: () => void, done!: () => void, fail!: (e: unknown) => void;
  const ready = new Promise<void>((resolve, reject) => { done = resolve; fail = reject; });
  const host: DispatchHost = {
    ...f.host,
    resolve: async () => "B",
    onError: fail,
    subscribe(notify) { wake = notify; return () => {}; },
    async reserveOnce(job, fence) {
      const result = await f.host.reserveOnce(job, fence);
      done();
      return result;
    },
  };
  const observer = await observeDispatchRequests(f.data, host);
  try {
    assert.equal(f.effects.size, 0);
    assert.equal((await readdir(path.join(f.data, "dispatch-admissions"))).length, 1);
    // A completed. The host retains the signed parent identity and drops its live writer claim.
    f.view.claims = [];
    wake();
    wake();
    await ready;
  } finally { await observer.close(); }
  assert.equal(f.effects.size, 1);
});

test("the same provider cannot coalesce operations from distinct authority roots", async t => {
  const f = await fixture(t, false);
  const { admitIndependentWork } = await import("../src/dispatch-admission.js");
  const other = path.join(path.dirname(f.data), "other");
  const request = { projectRoot: f.selector.projectRoot, sessionId: "parent", turnId: "new",
    source: "UserPromptSubmit" as const, prompt: "Add a test for the build report" };
  const sources = await Promise.all([f.data, other].map(async data => {
    const { source } = await recordPromptSubmission(data, request);
    await recordUserRequest(data, { ...request, intentId: "B", sourceIntentId: "B" });
    return source.id;
  }));
  assert.equal(sources[0], sources[1]);
  const key = { ...f.selector, turnId: "new", sourceId: sources[0] };
  let release!: () => void, entered!: () => void;
  const firstEntered = new Promise<void>(resolve => { entered = resolve; });
  const resumed = new Promise<void>(resolve => { release = resolve; });
  let calls = 0;
  f.host.reserveOnce = async (_, fence) => {
    await fence();
    if (++calls === 1) { entered(); await resumed; return "capacity"; }
    return "started";
  };
  const first = admitIndependentWork(f.data, key, f.host);
  await firstEntered;
  const timeout = setTimeout(release, 5_000);
  try {
    const second = await admitIndependentWork(other, key, f.host);
    assert.equal(second.parts[0].state, "started");
  } finally { clearTimeout(timeout); release(); await first; }
  assert.equal(calls, 2);
});

test("repeated wake during a scan rechecks the same request, reporting each distinct refusal once", async t => {
  const f = await occupied(t);
  const { observeDispatchRequests } = await import("../src/dispatch-admission.js");
  f.ask(f.prompt);
  await f.authorize();
  let checks = 0;
  const errors: string[] = [];
  const host: DispatchHost = {
    ...f.host,
    async resolve() { checks++; return "B"; },
    subscribe(wake) { wake(); wake(); return () => {}; },
    onError(error) { errors.push(String(error)); },
  };
  f.view.activeIntentId = f.intentId;
  f.view.activeRunId = "changed";
  const first = await observeDispatchRequests(f.data, host);
  await first.close();
  assert.ok(checks >= 2, "Each pending scan must inspect authenticated ownership again");
  assert.deepEqual(errors, ["Error: Dispatch owner changed"]);
  assert.equal(f.effects.size, 0);

  checks = 0;
  host.resolve = async () => { throw new Error(++checks === 1 ? "offline" : "other"); };
  const second = await observeDispatchRequests(f.data, host);
  await second.close();
  assert.deepEqual(errors, ["Error: Dispatch owner changed", "Error: offline", "Error: other"]);
  assert.equal(f.effects.size, 0);
});

test("same-turn and fresh-turn steering retain the current scope without creating a second writer", async t => {
  const f = await occupied(t);
  const authority = await f.held();
  const messages = [
    "Keep going", "Carry on", "Do that", "Approved", "I authorize it", "Perform the task again",
    "Implement the linked receipt reader",
  ];
  const misdirected: string[] = [];
  for (const [i, message] of messages.entries()) {
    const supplement = f.ask(message);
    assert.match(supplement, /CAPTAIN SUPPLEMENTAL INSTRUCTION/);
    if (/CAPTAIN DISPATCH REQUEST/.test(supplement)) misdirected.push("supplement " + message);
    const fresh = f.ask(message, "continue-" + i);
    if (/CAPTAIN DISPATCH REQUEST/.test(fresh)) misdirected.push("fresh " + message);
  }
  assert.deepEqual(misdirected, []);
  assert.deepEqual(await f.held(), authority);
  assert.equal((await f.store.status(f.intentId)).revision, f.active.revision);
});

test("a linked list is a feature, while a list request remains informational", async t => {
  const f = await occupied(t);
  const before = await f.held();
  for (const prompt of ["List the build failures", "Please show a list of the failures", "Review the list"])
    assert.doesNotMatch(f.ask(prompt), /CAPTAIN DISPATCH REQUEST/);
  const prompt = "Add a linked list for build failures";
  assert.match(f.ask(prompt), /CAPTAIN DISPATCH REQUEST/);
  assert.match(f.ask(prompt, "separate"), /CAPTAIN DISPATCH REQUEST/);
  assert.equal((await readdir(path.join(f.data, "dispatch-requests"))).length, 2);
  assert.equal((await readdir(path.join(f.data, "dispatch-admissions")).catch(() => [])).length, 0);
  assert.equal((await readdir(path.join(f.data, "intents"))).length, 1);
  assert.deepEqual(await f.held(), before);
});

async function queuedSteering(t: TestContext, sibling = false, before?: string, second?: string) {
  const f = await occupied(t);
  if (before) f.ask(before);
  const lease = await f.held();
  assert.equal(lease?.state, "held");
  const { observeDispatchRequests, admitIndependentWork } = await import("../src/dispatch-admission.js");
  const prompts = new Map([["B", f.prompt]]);
  if (sibling) prompts.set("C", second ?? "Add a smoke test for the settings panel");
  const offers: (typeof f.selector & { activeIntentId: string; runId: string; supplementId: string })[] = [];
  // Independent, disposable fixture grants. Submitting the messages never grants assignment.
  for (const [intentId, prompt] of prompts) {
    const { projectRoot, sessionId, turnId } = f.selector;
    await recordUserRequest(f.data, { projectRoot, sessionId, turnId, prompt, source: "UserPromptSubmit",
      sourceIntentId: intentId, intentId });
    const context = f.ask(prompt);
    const supplementId = /CAPTAIN DISPATCH REQUEST: ([a-f0-9]{64})/.exec(context)?.[1];
    assert.ok(supplementId);
    offers.push({ ...f.selector, intentId, supplementId, activeIntentId: f.intentId, runId: f.active.runId });
  }

  const disclosed: string[] = [], claims: string[] = [], effects: string[] = [], errors: string[] = [];
  f.view.freeSlots = 0;
  f.view.remaining = prompts.size;
  const host: DispatchHost = {
    ...f.host,
    async resolve(request) {
      const offer = offers.find(item => item.supplementId === request.supplementId);
      if (!offer) return;
      disclosed.push(offer.intentId);
      assert.equal(request.prompt, prompts.get(offer.intentId));
      return offer.intentId;
    },
    async inspect(receipt) {
      return { ...f.view, activeIntentId: f.intentId, activeRunId: f.active.runId,
        parts: [{ id: "smoke", paths: ["tests/" + receipt.intentId + ".test.ts"] }] };
    },
    async reserveOnce(job, fence) {
      await fence();
      claims.push(job.intentId);
      const result = await f.host.reserveOnce(job, fence);
      effects.push(job.intentId);
      return result;
    },
    onError(error) { errors.push(String(error)); },
  };
  const replace = async () => {
    const observer = await observeDispatchRequests(f.data, host);
    await observer.close();
  };
  await replace();
  assert.deepEqual(errors, []);
  assert.equal((await readdir(path.join(f.data, "dispatch-admissions"))).length, prompts.size);
  assert.equal(claims.length, 0);
  assert.equal(effects.length, 0);
  disclosed.length = 0;
  f.view.freeSlots = prompts.size;

  const replay = async () => {
    // A stale wake can bypass the observer and try the original selection directly.
    for (const offer of offers) await admitIndependentWork(f.data, offer, host);
    await replace();
    assert.deepEqual(await f.held(), lease);
    const active = await f.store.status(f.intentId);
    assert.deepEqual([active.runId, active.revision, active.sessionId],
      [f.active.runId, f.active.revision, f.active.sessionId]);
    assert.equal((await readdir(path.join(f.data, "intents"))).length, 1);
  };
  return { f, host, replace, replay, disclosed, claims, effects, errors };
}

for (const [kind, amendment] of [
  ["stop", "Cancel the build report smoke test."],
  ["redirect", "Instead of the build report smoke test, check the release report."],
  ["correction", "Correction: the smoke test should cover the release report, not the build report."],
]) {
  test("queued steering keeps a fresh-turn " + kind + " in force on duplicate delivery", async t => {
    const { f, replace, replay, disclosed, claims, effects, errors } = await queuedSteering(t);
    assert.doesNotMatch(f.ask(amendment, "later-turn"), /CAPTAIN DISPATCH REQUEST/);
    f.ask(f.prompt);
    await replace();
    await replay();
    assert.deepEqual({ disclosed, claims, effects, errors }, { disclosed: [], claims: [], effects: [], errors: [] });
  });
  test("queued steering prevents stale disclosure and work after a same-turn " + kind, async t => {
    const trial = await queuedSteering(t);
    const { f, replace, replay, disclosed, claims, effects, errors } = trial;
    assert.match(f.ask(amendment), /CAPTAIN SUPPLEMENTAL INSTRUCTION/);
    f.ask(f.prompt); // Duplicate original event cannot reverse the newer instruction.
    await replace();
    await replay();
    assert.deepEqual({ disclosed, claims, effects, errors }, { disclosed: [], claims: [], effects: [], errors: [] });
  });
}

test("queued steering stops the quoted proposal while an independent sibling remains eligible", async t => {
  const { f, replace, replay, disclosed, claims, effects, errors } = await queuedSteering(t, true);
  assert.match(f.ask('Cancel only this request: "' + f.prompt + '".'), /CAPTAIN SUPPLEMENTAL INSTRUCTION/);
  await replace();
  await replay();
  assert.deepEqual({ disclosed: [...new Set(disclosed)], claims, effects, errors },
    { disclosed: ["C"], claims: ["C"], effects: ["C"], errors: [] });
});

test("queued steering holds both plausible targets when the later instruction is ambiguous", async t => {
  const { f, replace, replay, disclosed, claims, effects, errors } = await queuedSteering(t, true);
  assert.match(f.ask("Cancel one of those smoke tests."), /CAPTAIN SUPPLEMENTAL INSTRUCTION/);
  await replace();
  await replay();
  assert.deepEqual({ disclosed, claims, effects, errors }, { disclosed: [], claims: [], effects: [], errors: [] });
});

test("queued steering rechecks same-turn withdrawal after reservation at the receiver effect", async t => {
  const { f, host, replace, replay, disclosed, claims, effects, errors } = await queuedSteering(t);
  let withdrawal: string | undefined;
  host.reserveOnce = async (job, fence) => {
    await fence();
    claims.push(job.intentId);
    withdrawal = f.ask("Cancel the build report smoke test.");
    // A receiver must fence again after accepting and before reading the target.
    await fence();
    effects.push(job.intentId);
    f.effects.add(job.operationId);
    return "started";
  };
  await replace();
  assert.match(withdrawal ?? "", /CAPTAIN SUPPLEMENTAL INSTRUCTION/);
  disclosed.length = 0;
  await replay();
  assert.deepEqual({ disclosed, claims, effects }, { disclosed: [], claims: ["B"], effects: [] });
  assert.equal(errors.length, 1);
  assert.match(errors[0], /withdrawn|superseded/);
});

test("fresh B and a later withdrawal retain the original order across replacement and replay", async t => {
  const f = await occupied(t);
  const { admitIndependentWork } = await import("../src/dispatch-admission.js");
  const { projectRoot, sessionId } = f.selector;
  const turnId = "independent";
  const response = f.ask(f.prompt, turnId);
  const sourceId = /CAPTAIN DISPATCH REQUEST: ([a-f0-9]{64})/.exec(response)?.[1];
  assert.ok(sourceId);
  await recordUserRequest(f.data, { projectRoot, sessionId, turnId, prompt: f.prompt, source: "UserPromptSubmit",
    intentId: "B", sourceIntentId: "B" });
  const run = () => admitIndependentWork(f.data, { projectRoot, sessionId, turnId, sourceId, intentId: "B" }, f.host);
  f.view.freeSlots = 0;
  assert.equal((await run()).parts[0].state, "capacity");
  f.ask("Cancel the build report smoke test.", "withdrawal");
  f.ask(f.prompt, turnId);
  f.view.freeSlots = 1;
  assert.equal((await run()).parts.length, 0);
  assert.equal(f.effects.size, 0);
});

for (const position of [2, 3]) {
  test("queued steering holds a missing receipt or order gap at slot " + position, async t => {
    const { f, replace, disclosed, claims, effects } = await queuedSteering(t);
    const { putAuthorizedOnceExact } = await import("../src/authority.js");
    const parent = f.selector.sourceId;
    await putAuthorizedOnceExact(f.data, "instruction-order", parent + "-" + position,
      { id: "a".repeat(64), parent, instructionSequence: position });
    await replace();
    assert.deepEqual({ disclosed, claims, effects }, { disclosed: [], claims: [], effects: [] });
  });
}

test("linked list updates are ordinary additions even with a definite article", async t => {
  const f = await occupied(t);
  assert.match(f.ask("Update the linked list implementation"), /CAPTAIN DISPATCH REQUEST/);
});

test("queued steering fences fresh withdrawal appended while reading the signed history", async t => {
  const { f, replace, disclosed, claims, effects } = await queuedSteering(t);
  const read = fs.promises.readFile;
  let appended = false;
  fs.promises.readFile = (async (...args: Parameters<typeof read>) => {
    const bytes = await read(...args);
    if (!appended && path.dirname(String(args[0])) === path.join(f.data, "dispatch-instruction-order")) {
      appended = true;
      f.ask("Cancel the build report smoke test.", "later");
    }
    return bytes;
  }) as typeof read;
  syncBuiltinESMExports();
  try { await replace(); }
  finally { fs.promises.readFile = read; syncBuiltinESMExports(); }
  assert.ok(appended);
  assert.deepEqual({ disclosed, claims, effects }, { disclosed: [], claims: [], effects: [] });
});

test("queued steering holds after losing the last fresh-turn order slot", async t => {
  const { f, replace, disclosed, claims, effects } = await queuedSteering(t);
  f.ask("Cancel the build report smoke test.", "later");
  const dir = path.join(f.data, "dispatch-instruction-order");
  const last = (await readdir(dir)).find(file => file.endsWith("-3.json"));
  assert.ok(last);
  await fs.promises.rename(path.join(dir, last), path.join(dir, last + ".unavailable"));
  await replace();
  assert.deepEqual({ disclosed, claims, effects }, { disclosed: [], claims: [], effects: [] });
  f.ask("Cancel the build report smoke test.", "later");
  assert.ok((await readdir(dir)).includes(last), "An exact replay repairs its own lost slot");
  await replace();
  assert.deepEqual({ disclosed, claims, effects }, { disclosed: [], claims: [], effects: [] });
});

test("queued steering checks withdrawal during the receiver's final owner inspection", async t => {
  const { f, host, replace, claims, effects, errors } = await queuedSteering(t);
  host.reserveOnce = async (job, fence) => {
    await fence();
    claims.push(job.intentId);
    const inspect = host.inspect;
    host.inspect = async receipt => {
      const view = await inspect(receipt);
      f.ask("Cancel the build report smoke test.", "withdraw");
      return view;
    };
    await fence();
    effects.push(job.intentId);
    return "started";
  };
  await replace();
  assert.deepEqual(claims, ["B"]);
  assert.deepEqual(effects, []);
  assert.match(errors[0], /withdrawn|superseded/);
});

for (const control of ["Never mind the build report smoke test", "Don’t do that", "Stop."]) {
  test("queued steering honors a later control even without a unique client event ID " + control, async t => {
    const { f, replace, replay, disclosed, claims, effects } =
      await queuedSteering(t, false, control === "Stop." ? control : undefined);
    f.ask(control);
    await replace();
    await replay();
    assert.deepEqual({ disclosed, claims, effects }, { disclosed: [], claims: [], effects: [] });
  });
}

test("queued steering keeps stop nouns distinct from a cancellation", async t => {
  const { f, replace, effects } = await queuedSteering(t);
  const question = f.ask("Show the stop logs");
  const addition = f.ask("Add a stop button");
  await replace();
  assert.deepEqual(effects, ["B"]);
  assert.doesNotMatch(question, /CAPTAIN DISPATCH REQUEST/);
  assert.match(addition, /CAPTAIN DISPATCH REQUEST/);
});

test("queued steering binds new supplements under a legacy parent without assigning the parent a new order", async t => {
  const f = await fixture(t, false);
  const { recordUserRequestSource } = await import("../src/user-request-source.js");
  const { readCurrentDispatchPrompt } = await import("../src/dispatch-admission.js");
  const { projectRoot, sessionId } = f.selector;
  const event = { projectRoot, sessionId, turnId: "legacy", source: "UserPromptSubmit" as const };
  const parent = await recordUserRequestSource(f.data, { ...event, prompt: "Fix the launcher" });
  const key = { ...event, sourceId: parent.id };
  assert.equal(await readCurrentDispatchPrompt(f.data, key), undefined);
  const message = "Add a new task";
  const { supplementId } = await recordPromptSubmission(f.data, { ...event, prompt: message });
  assert.equal(await readCurrentDispatchPrompt(f.data, { ...key, supplementId }), message);
  assert.equal(await readCurrentDispatchPrompt(f.data, key), undefined);
});

test("queued steering refuses a parent substituted for a signed supplement", async t => {
  const f = await fixture(t, false);
  const { readCurrentDispatchPrompt } = await import("../src/dispatch-admission.js");
  assert.equal(await readCurrentDispatchPrompt(f.data, { ...f.selector, supplementId: f.selector.sourceId }), undefined);
});

test("queued steering keeps a distinct sibling when a cancellation names a unique smoke test", async t => {
  const { f, replace, replay, disclosed, claims, effects, errors } = await queuedSteering(t, true);
  f.ask("Cancel the build report smoke test.");
  await replace();
  await replay();
  assert.deepEqual({ disclosed: [...new Set(disclosed)], claims, effects, errors },
    { disclosed: ["C"], claims: ["C"], effects: ["C"], errors: [] });
});

test("queued steering keeps a continuation question and a quoted example out of cancellation", async t => {
  const { f, replace, effects } = await queuedSteering(t);
  const response = f.ask("Can you do that?");
  const label = f.ask('Add a label reading "Don’t stop"');
  await replace();
  assert.doesNotMatch(response, /CAPTAIN DISPATCH REQUEST/);
  assert.match(label, /CAPTAIN DISPATCH REQUEST/);
  assert.deepEqual(effects, ["B"]);
});

test("historical order keeps unsequenced supplements pending without poisoning new work", async t => {
  const f = await fixture(t, false);
  const { putAuthorizedOnceExact } = await import("../src/authority.js");
  const { readCurrentDispatchPrompt } = await import("../src/dispatch-admission.js");
  const { recordUserRequestSource } = await import("../src/user-request-source.js");
  const { projectRoot, sessionId } = f.selector;
  const event = { projectRoot, sessionId, turnId: "historical", source: "UserPromptSubmit" as const };
  const parent = await recordUserRequestSource(f.data, { ...event, prompt: "Fix the launcher" });
  const key = { ...event, sourceId: parent.id };
  const hash = (x: unknown) => createHash("sha256").update(JSON.stringify(x)).digest("hex");
  const legacy = async (originalText: string) => {
    const binding = { schemaVersion: 1, sourceId: parent.id, sourceSha256: hash(parent), source: parent.source,
      commonGitDir: parent.commonGitDir, sessionId: parent.sessionId, turnId: parent.turnId, originalText };
    const id = hash(binding);
    const record = { id, ...binding, recordedAt: new Date().toISOString() };
    await putAuthorizedOnceExact(f.data, "user-request-supplements", id, record);
    return async () => {
      const submitted = await recordPromptSubmission(f.data, { ...event, prompt: originalText });
      assert.equal(submitted.supplementId, id);
      assert.deepEqual(await readAuthorizedReadOnly(f.data, "user-request-supplements", id), record);
      assert.equal(await readCurrentDispatchPrompt(f.data, { ...key, supplementId: id }), undefined);
    };
  };
  const replay = await legacy("Add a legacy panel");
  const stop = await legacy("Stop.");
  await replay();
  const prompt = "Build a settings dialog";
  const { supplementId } = await recordPromptSubmission(f.data, { ...event, prompt });
  await replay();
  assert.equal(await readCurrentDispatchPrompt(f.data, { ...key, supplementId }), prompt);
  await stop();
  assert.equal(await readCurrentDispatchPrompt(f.data, { ...key, supplementId }), undefined);
  const next = await recordPromptSubmission(f.data, { ...event, turnId: "next", prompt });
  assert.equal(await readCurrentDispatchPrompt(f.data, { ...key, turnId: "next", sourceId: next.source.id }), prompt);
});

test("historical order treats a repeated unsequenced parent stop as a hold only", async t => {
  const f = await fixture(t, false);
  const { readCurrentDispatchPrompt } = await import("../src/dispatch-admission.js");
  const { recordUserRequestSource } = await import("../src/user-request-source.js");
  const { projectRoot, sessionId } = f.selector;
  const event = { projectRoot, sessionId, turnId: "historical", source: "UserPromptSubmit" as const };
  const parent = await recordUserRequestSource(f.data, { ...event, prompt: "Stop." });
  const key = { ...event, sourceId: parent.id };
  const prompt = "Build a settings dialog";
  const { supplementId } = await recordPromptSubmission(f.data, { ...event, prompt });
  assert.equal(await readCurrentDispatchPrompt(f.data, { ...key, supplementId }), prompt);
  await recordPromptSubmission(f.data, { ...event, prompt: parent.originalText });
  assert.equal(await readCurrentDispatchPrompt(f.data, { ...key, supplementId }), undefined);
  assert.equal(await readCurrentDispatchPrompt(f.data, key), undefined);
});

test("historical order respects Markdown cancellation on replay", async t => {
  const { f, replace, replay, disclosed, claims, effects } = await queuedSteering(t);
  f.ask("- Cancel the build report smoke test.");
  await replace();
  await replay();
  assert.deepEqual({ disclosed, claims, effects }, { disclosed: [], claims: [], effects: [] });
});

test("historical order allows only matching replay to repair a missing watermark", async t => {
  const f = await fixture(t, false);
  const { projectRoot, sessionId, turnId } = f.selector;
  const event = { projectRoot, sessionId, turnId, source: "UserPromptSubmit" as const };
  const dir = path.join(f.data, "dispatch-instruction-marks");
  const [name] = await readdir(dir);
  await fs.promises.rename(path.join(dir, name), path.join(dir, name + ".unavailable"));
  await assert.rejects(recordPromptSubmission(f.data, { ...event, prompt: "Build a settings dialog" }), /order/);
  assert.equal((await readdir(dir)).includes(name), false);
  await recordPromptSubmission(f.data, { ...event, prompt: "Fix the launcher" });
  assert.ok((await readdir(dir)).includes(name));
});

test("historical order rechecks independent permission after asynchronous host inspection", async t => {
  const f = await fixture(t);
  await f.authorize();
  const inspect = f.host.inspect;
  const reserve = f.host.reserveOnce;
  f.host.reserveOnce = async (job, fence) => {
    f.host.inspect = async receipt => {
      const view = await inspect(receipt);
      await f.withdraw();
      return view;
    };
    return reserve(job, fence);
  };
  await assert.rejects(f.run(), /withdrawn|changed|superseded/);
  assert.equal(f.effects.size, 0);
});

test("upgrade order keeps a signed DELIV prefix and starts new children after it", async t => {
  const f = await fixture(t, false);
  const { putAuthorizedOnceExact } = await import("../src/authority.js");
  const { readCurrentDispatchPrompt } = await import("../src/dispatch-admission.js");
  const { recordUserRequestSource } = await import("../src/user-request-source.js");
  const { projectRoot, sessionId } = f.selector;
  const event = { projectRoot, sessionId, turnId: "pre-stream", source: "UserPromptSubmit" as const };
  const parent = await recordUserRequestSource(f.data, { ...event, prompt: "Fix the launcher" });
  const key = { ...event, sourceId: parent.id };
  const hash = (x: unknown) => createHash("sha256").update(JSON.stringify(x)).digest("hex");
  const binding = { schemaVersion: 1, sourceId: parent.id, sourceSha256: hash(parent), source: parent.source,
    commonGitDir: parent.commonGitDir, sessionId: parent.sessionId, turnId: parent.turnId, originalText: "Stop." };
  const id = hash(binding);
  const order = { id, parent: parent.id, instructionSequence: 1 };
  const note = { id, ...binding, instructionSequence: 1, recordedAt: new Date().toISOString() };
  await putAuthorizedOnceExact(f.data, "instruction-order", parent.id + "-1", order);
  await putAuthorizedOnceExact(f.data, "user-request-supplements", id, note);
  const prompt = "Build a settings dialog";
  const { supplementId } = await recordPromptSubmission(f.data, { ...event, prompt });
  assert.equal(await readCurrentDispatchPrompt(f.data, { ...key, supplementId }), prompt);
  assert.deepEqual(await readAuthorizedReadOnly(f.data, "instruction-order", parent.id + "-2"),
    { id: supplementId, parent: parent.id, instructionSequence: 2 });
  await recordPromptSubmission(f.data, { ...event, prompt: "Stop." });
  assert.deepEqual(await readAuthorizedReadOnly(f.data, "instruction-order", parent.id + "-1"), order);
  assert.deepEqual(await readAuthorizedReadOnly(f.data, "user-request-supplements", id), note);
  assert.equal(await readCurrentDispatchPrompt(f.data, { ...key, supplementId }), undefined);
});

test("upgrade order preserves a correction in ordinary language", async t => {
  const { f, replace, replay, disclosed, claims, effects } = await queuedSteering(t);
  f.ask("Actually, use the release report.");
  await replace();
  await replay();
  assert.deepEqual({ disclosed, claims, effects }, { disclosed: [], claims: [], effects: [] });
});

test("upgrade order refuses an ambiguous name across different implementation verbs", async t => {
  const { f, replace, replay, disclosed, claims, effects } =
    await queuedSteering(t, true, undefined, "Implement a smoke test for the build report");
  f.ask("Cancel the build report smoke test.");
  await replace();
  await replay();
  assert.deepEqual({ disclosed, claims, effects }, { disclosed: [], claims: [], effects: [] });
});

for (const gap of ["watermark", "receipt"]) {
  test("simultaneous signed submissions survive the publication gap before " + gap, async t => {
    const f = await fixture(t, false);
    const { readCurrentDispatchPrompt, captureDispatchRequest } = await import("../src/dispatch-admission.js");
    const { projectRoot, sessionId, turnId } = f.selector;
    const event = { projectRoot, sessionId, turnId, source: "UserPromptSubmit" as const };
    const marks = path.join(f.data, "dispatch-instruction-marks");
    const notes = path.join(f.data, "user-request-supplements");
    let blocked = "";
    const { link, readFile } = fs.promises;
    let observe!: () => void, release!: () => void;
    const waiting = new Promise<void>(resolve => { observe = resolve; });
    const resumed = new Promise<void>(resolve => { release = resolve; });
    let observed = 0;
    fs.promises.link = async (from, to) => {
      if (!blocked && (gap === "receipt" ? path.dirname(String(to)) === notes :
          path.dirname(String(to)) === marks && String(to).endsWith("-2.json"))) {
        blocked = String(to);
        observe();
        await resumed;
      }
      await link(from, to);
    };
    fs.promises.readFile = (async (...args: Parameters<typeof readFile>) => {
      try { return await readFile(...args); }
      catch (error) {
        if (String(args[0]) === blocked) {
          observed++;
          setTimeout(release, 10);
        }
        throw error;
      }
    }) as typeof readFile;
    const submit = async (prompt: string) => {
      const { source, supplementId } = await recordPromptSubmission(f.data, { ...event, prompt });
      const key = { projectRoot, sourceId: source.id, sessionId, turnId, supplementId };
      const id = await captureDispatchRequest(f.data, { ...key, activeIntentId: "A", runId: "run-A" });
      assert.ok(id);
      assert.equal(await readCurrentDispatchPrompt(f.data, key), prompt);
      return id;
    };
    syncBuiltinESMExports();
    const guard = setTimeout(release, 5000);
    let outcomes;
    try {
      const first = submit("Add a first task");
      await Promise.race([waiting, first]);
      outcomes = await Promise.allSettled([first, submit("Add a second task")]);
    } finally {
      clearTimeout(guard);
      release();
      fs.promises.link = link;
      fs.promises.readFile = readFile;
      syncBuiltinESMExports();
    }
    assert.ok(observed > 0);
    for (const item of outcomes) if (item.status === "rejected") throw item.reason;
    assert.equal((await readdir(path.join(f.data, "dispatch-requests"))).length, 2);
  });
}

for (const other of ["Can you implement a smoke test for the build report?",
  "Please create a smoke test for the build report (including warnings)"]) {
  test("normalized steering keeps ambiguous task names pending with " + other, async t => {
    const { f, replace, replay, disclosed, claims, effects } = await queuedSteering(t, true, undefined, other);
    f.ask("Cancel the build report smoke test.");
    await replace();
    await replay();
    assert.deepEqual({ disclosed, claims, effects }, { disclosed: [], claims: [], effects: [] });
  });
}

test("normalized steering applies a Markdown cancellation only to its unique target", async t => {
  const { f, replace, replay, disclosed, claims, effects } =
    await queuedSteering(t, true, undefined, "Can you add a smoke test for the settings panel?");
  f.ask("- Cancel the build report smoke test!");
  await replace();
  await replay();
  assert.deepEqual({ disclosed: [...new Set(disclosed)], claims, effects },
    { disclosed: ["C"], claims: ["C"], effects: ["C"] });
});
