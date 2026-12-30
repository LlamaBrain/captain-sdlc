import assert from "node:assert/strict";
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
