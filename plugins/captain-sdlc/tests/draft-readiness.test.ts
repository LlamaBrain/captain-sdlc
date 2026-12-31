import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import type { ReadyEffect, ReadyHost, ReadyKey, ReadyObservation, ReadyWorkflow } from "../src/draft-readiness.js";

const sha = (n: number) => n.toString(16).padStart(40, "0");
async function engine() {
  assert.ok(existsSync(path.resolve(import.meta.dirname, "../src/draft-readiness.ts")),
    "Expected topology-aware, signed Captain readiness");
  return import("../src/draft-readiness.js");
}
function observation(n = 1): ReadyObservation {
  const binding = { repository: { id: 1, fullName: "fixture/example" }, pullNumber: n, owner: "owner-" + n,
    sourceRef: "topic-" + n, targetRef: "landing", sourceHead: sha(n), finalHead: sha(n), tree: sha(n + 20),
    base: sha(100), policy: "a".repeat(64) };
  const workflow: ReadyWorkflow = { workflow: "ci", provider: "trusted", event: "pull_request",
    types: ["ready_for_review"], checks: ["windows", "linux"], branch: "yes", paths: "yes", token: "yes", jobs: "yes" };
  return {
    binding, topology: { integrationRef: "landing", verified: true },
    grant: { binding: structuredClone(binding), effects: ["ready", "push", "restore"], hostedChecks: workflow.checks.slice() },
    open: true, draft: true, head: binding.sourceHead, tree: binding.tree, base: binding.base, mergeHead: sha(110 + n),
    marked: false, mergeable: true, localOnly: false, sharedHead: false, proof: {
      head: binding.finalHead, tree: binding.tree, base: binding.base, local: true, reviewed: true, blockers: 0,
      beforeReview: true, beforeMerge: false, proposedMerge: true },
    historyComplete: true, policyVerified: true, otherTriggersExcluded: true,
    landing: { head: binding.finalHead, base: binding.base, tree: sha(120 + n), verified: true, draftSafe: true,
      redundantRuns: 0, unexpectedRuns: 0 },
    required: workflow.checks.slice(), mandatoryWorker: [], workflows: [workflow],
    draftRuns: [], runs: [], deliverySettled: true,
  };
}
function bind(s: ReadyObservation) {
  s.grant!.binding = structuredClone(s.binding);
  s.proof.base = s.base = s.landing.base = s.binding.base;
  s.proof.head = s.landing.head = s.binding.finalHead;
}
function worker(n = 1, base = sha(100), open = true) {
  const s = observation(n);
  s.topology.feature = { ref: "topic-9", head: base, destination: "landing", pull: open ? { number: 9, draft: true } : null };
  s.binding.targetRef = s.topology.feature.ref;
  s.binding.base = base;
  bind(s);
  s.marked = true;
  return s;
}
function sync(s: ReadyObservation) {
  s.marked = true;
  delete s.workflows[0].types;
  s.binding.finalHead = sha(77);
  s.child = { parent: s.head, head: s.binding.finalHead, tree: s.tree, signed: true, marked: false };
  bind(s);
  return s;
}
async function fixture(t: TestContext) {
  const root = await mkdtemp(path.join(tmpdir(), "captain-ready-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { advanceReadiness } = await engine();
  const actions: ReadyEffect[] = [];
  let lost: ReadyEffect | undefined;
  const run = async (s: ReadyObservation, change?: (host: ReadyHost) => void) => {
    const key: ReadyKey = { repository: s.binding.repository, pullNumber: s.binding.pullNumber };
    const host: ReadyHost = {
      async observe() { return structuredClone(s); },
      async apply(binding, effect) {
        assert.deepEqual(binding, s.binding);
        actions.push(effect);
        if (effect === "ready") s.draft = false;
        if (effect === "restore") s.draft = true;
        if (effect === "push") {
          assert.equal(s.draft, false);
          s.head = binding.finalHead;
          s.marked = false;
        }
        if (lost === effect) { lost = undefined; throw new Error("reply lost"); }
      },
    };
    change?.(host);
    const result = await advanceReadiness(root, host, key);
    assert.equal(result.merge, false);
    return result;
  };
  return { data: root, actions, run, lose(effect: ReadyEffect) { lost = effect; } };
}
function coverage(s: ReadyObservation, action: "ready_for_review" | "synchronize" = "ready_for_review") {
  s.runs = [{ id: "run-" + s.head, attempt: 1, head: s.head, base: s.base, mergeHead: s.mergeHead,
    workflow: "ci", provider: "trusted", event: "pull_request", action, checks: { windows: "success", linux: "success" } }];
}

for (const project of ["fresh", "upgraded"]) {
  test(project + " three worker landings keep one feature draft quiet and qualify its integrated change once", async t => {
    const f = await fixture(t);
    let base = sha(100);
    const { reconcileReadyLanding } = await engine();
    for (let i = 1; i <= 3; i++) {
      const s = worker(i, base, project === "upgraded" || i !== 1);
      if (project === "upgraded") s.binding.sourceRef = "legacy-" + i;
      bind(s);
      s.grant!.hostedChecks = [];
      assert.equal((await f.run(s)).state, "qualified");
      assert.equal((await f.run(s)).state, "qualified");
      assert.equal(s.runs.length + s.draftRuns.length, 0);
      assert.equal(s.topology.feature!.pull?.draft ?? true, true);
      const observed = { source: s.head, base, head: sha(210 + i), tree: s.landing.tree, featureDraftSafe: true,
        unexpectedRuns: [], requiredAfterLanding: [] };
      assert.equal((await reconcileReadyLanding(f.data, s.binding, observed)).verified, true);
      assert.equal((await reconcileReadyLanding(f.data, s.binding, { ...observed, tree: sha(99) })).verified, false);
      assert.equal((await reconcileReadyLanding(f.data, s.binding, { ...observed, featureDraftSafe: false })).verified, false);
      base = observed.head;
    }
    const integrated = observation(9);
    integrated.binding.sourceHead = integrated.binding.finalHead = integrated.head = base;
    integrated.topology.feature = { ref: "topic-9", head: base, destination: "landing", pull: { number: 9, draft: true } };
    bind(integrated);
    // Either change works alone. The larger producer and fixed-width consumer conflict.
    const render = (larger: boolean, fixed: boolean) => (larger ? 96 : 48) <= (fixed ? 64 : 128);
    assert.ok(render(true, false) && render(false, true));
    integrated.proof.proposedMerge = render(true, true);
    assert.equal((await f.run(integrated)).state, "blocked");
    assert.deepEqual(f.actions, ["ready", "ready", "ready"]);
    integrated.binding.sourceHead = integrated.binding.finalHead = integrated.head = sha(250);
    integrated.binding.tree = integrated.tree = integrated.proof.tree = sha(251);
    integrated.topology.feature!.head = integrated.head;
    integrated.landing.tree = sha(252);
    integrated.proof.proposedMerge = render(true, false);
    bind(integrated);
    await Promise.all([f.run(integrated), f.run(integrated)]);
    coverage(integrated);
    assert.equal((await f.run(integrated)).state, "qualified");
    assert.deepEqual(f.actions, ["ready", "ready", "ready", "ready"]);
  });
}

test("standalone ready event adopts delayed runs and never retries a lost transition", async t => {
  const f = await fixture(t), s = observation();
  f.lose("ready");
  await f.run(s);
  s.deliverySettled = false;
  assert.equal((await f.run(s)).state, "pending");
  coverage(s);
  s.runs[0].checks.linux = "running";
  assert.equal((await f.run(s)).state, "pending");
  s.deliverySettled = true;
  s.runs[0].checks.linux = "success";
  assert.equal((await f.run(s)).state, "qualified");
  assert.deepEqual(f.actions, ["ready"]);
});

test("marked synchronize route resumes after lost ready and lost push with the identical child", async t => {
  const f = await fixture(t), s = sync(observation());
  f.lose("ready");
  await f.run(s);
  assert.deepEqual(f.actions, ["ready"]);
  f.lose("push");
  await f.run(s);
  await f.run(s);
  assert.deepEqual(f.actions, ["ready", "push"]);
  coverage(s, "synchronize");
  assert.equal((await f.run(s)).state, "qualified");
  assert.deepEqual(f.actions, ["ready", "push"]);
});

test("required worker platform checks remain mandatory while no-check tasks launch no cycle", async t => {
  const f = await fixture(t), s = worker();
  s.mandatoryWorker = ["windows"];
  assert.equal((await f.run(s)).state, "blocked");
  s.marked = false;
  s.workflows[0].checks = ["windows"];
  await f.run(s);
  coverage(s);
  delete s.runs[0].checks.linux;
  assert.equal((await f.run(s)).state, "qualified");
  const plain = observation(3);
  plain.required = [];
  plain.workflows[0].paths = "no";
  assert.equal((await f.run(plain)).state, "qualified");
  assert.deepEqual(f.actions, ["ready", "ready"]);
});

test("unsafe triggers, missing authority, stale proposed merges and ambiguous coverage block before writes", async t => {
  const f = await fixture(t);
  const cases: ((s: ReadyObservation) => void)[] = [
    s => { s.workflows.push({ ...s.workflows[0], workflow: "duplicate" }); },
    s => { s.grant = null; }, s => { s.grant!.binding.policy = "foreign"; }, s => { s.localOnly = true; },
    s => { s.sharedHead = true; }, s => { s.proof.reviewed = false; }, s => { s.proof.beforeReview = false; },
    s => { s.proof.blockers = 1; }, s => { s.base = sha(8); }, s => { s.head = sha(5); },
    s => { s.landing.draftSafe = false; }, s => { s.landing.redundantRuns = 1; }, s => { s.draftRuns.push("unexpected"); },
    s => { s.workflows[0].jobs = "no"; }, s => { s.workflows[0].token = "unknown"; },
    s => { s.topology.verified = false; }, s => { s.otherTriggersExcluded = false; },
    s => { sync(s).child!.marked = true; }, s => { sync(s).child!.tree = sha(19); },
  ];
  for (const update of cases) {
    const s = observation();
    update(s);
    assert.equal((await f.run(s)).state, "blocked");
  }
  const target = worker();
  target.workflows[0].event = "pull_request_target";
  assert.equal((await f.run(target)).state, "blocked");
  assert.deepEqual(f.actions, []);
});

test("withdrawal before a write or between ready and push prevents further effects", async t => {
  const f = await fixture(t), s = observation();
  let reads = 0;
  await f.run(s, host => {
    host.observe = async () => {
      if (++reads === 2) s.grant = null;
      return structuredClone(s);
    };
  });
  assert.deepEqual(f.actions, []);
  const next = sync(observation(3));
  f.lose("ready");
  await f.run(next);
  next.grant = null;
  assert.equal((await f.run(next)).state, "blocked");
  assert.deepEqual(f.actions, ["ready"]);
});

test("manual ready and a trusted existing result are adopted, never relaunched", async t => {
  const f = await fixture(t), s = observation();
  s.draft = false;
  coverage(s);
  assert.equal((await f.run(s)).state, "qualified");
  assert.deepEqual(f.actions, []);
  for (const mutate of [(x: ReadyObservation) => { x.runs[0].provider = "other"; },
    (x: ReadyObservation) => { x.runs[0].attempt++; }, (x: ReadyObservation) => { x.runs[0].base = sha(88); },
    (x: ReadyObservation) => { x.runs.push({ ...x.runs[0], id: "duplicate" }); }]) {
    const copy = structuredClone(s);
    mutate(copy);
    assert.notEqual((await f.run(copy)).state, "qualified");
  }
});

test("a failed cycle stays failed, returns to a safe draft and requires a material repair", async t => {
  const f = await fixture(t), s = observation();
  await f.run(s);
  coverage(s);
  s.runs[0].checks.linux = "cancelled";
  f.lose("restore");
  await f.run(s);
  assert.equal((await f.run(s)).state, "failed");
  assert.deepEqual(f.actions, ["ready", "restore"]);
  const repair = observation();
  repair.binding.sourceHead = repair.binding.finalHead = repair.head = sha(44);
  bind(repair);
  assert.equal((await f.run(repair)).state, "blocked");
  repair.binding.tree = repair.tree = repair.proof.tree = sha(45);
  bind(repair);
  await f.run(repair);
  coverage(repair);
  assert.equal((await f.run(repair)).state, "qualified");
  assert.deepEqual(f.actions, ["ready", "restore", "ready"]);
});

test("a repository-specific dispatch must be exact and remain unique after a lost reply", async t => {
  const f = await fixture(t), s = observation();
  s.workflows[0].event = "workflow_dispatch";
  delete s.workflows[0].types;
  assert.equal((await f.run(s)).state, "blocked");
  s.grant!.effects.push("dispatch");
  f.lose("dispatch");
  await f.run(s);
  await f.run(s);
  assert.deepEqual(f.actions, ["ready", "dispatch"]);
  coverage(s);
  s.runs[0].event = "workflow_dispatch";
  s.runs[0].action = "workflow_dispatch";
  assert.equal((await f.run(s)).state, "qualified");
});

test("distinct workflows qualify once, duplicate, missing or skipped checks cannot pass", async t => {
  const f = await fixture(t), s = observation();
  s.workflows[0].checks = ["windows"];
  s.workflows.push({ ...s.workflows[0], workflow: "other", checks: ["linux"] });
  await f.run(s);
  coverage(s);
  delete s.runs[0].checks.linux;
  assert.notEqual((await f.run(s)).state, "qualified");
  s.runs.push({ ...s.runs[0], id: "second", workflow: "other", checks: { linux: "success" } });
  assert.equal((await f.run(s)).state, "qualified");
  s.runs[1].checks.linux = "skipped";
  assert.notEqual((await f.run(s)).state, "qualified");
  assert.deepEqual(f.actions, ["ready"]);
});

test("manual readiness adopts a prior synchronize run without publishing another head or dispatching", async t => {
  const f = await fixture(t), s = observation();
  s.draft = false;
  delete s.workflows[0].types;
  coverage(s, "synchronize");
  s.runs[0].checks.linux = "running";
  assert.equal((await f.run(s)).state, "pending");
  s.runs[0].checks.linux = "success";
  assert.equal((await f.run(s)).state, "qualified");
  assert.deepEqual(f.actions, []);
});

test("a stale base during the final coverage read cannot establish success", async t => {
  const f = await fixture(t), s = observation();
  s.draft = false;
  coverage(s);
  let reads = 0;
  const verdict = await f.run(s, host => {
    host.observe = async () => {
      if (++reads === 2) s.base = sha(35);
      return structuredClone(s);
    };
  });
  assert.equal(verdict.state, "blocked");
  assert.deepEqual(f.actions, []);
});

test("a replacement cannot substitute another workflow run after pending work was observed", async t => {
  const f = await fixture(t), s = observation();
  await f.run(s);
  coverage(s);
  s.runs[0].checks.windows = "running";
  assert.equal((await f.run(s)).state, "pending");
  s.runs[0].id = "substitute";
  s.runs[0].checks.windows = "success";
  assert.equal((await f.run(s)).state, "blocked");
  assert.deepEqual(f.actions, ["ready"]);
});

test("a second run of the same workflow cannot impersonate a separate matrix leg", async t => {
  const f = await fixture(t), s = observation();
  s.draft = false;
  coverage(s);
  delete s.runs[0].checks.linux;
  s.runs.push({ ...s.runs[0], id: "duplicate", checks: { linux: "success" } });
  assert.equal((await f.run(s)).state, "blocked");
  assert.deepEqual(f.actions, []);
});

test("an integrated feature using an authorized same-tree child reconciles its signed original topology", async t => {
  const f = await fixture(t), s = sync(observation(9));
  s.topology.feature = { ref: s.binding.sourceRef, head: s.head, destination: s.binding.targetRef,
    pull: { number: s.binding.pullNumber, draft: true } };
  await f.run(s);
  coverage(s, "synchronize");
  assert.equal((await f.run(s)).state, "qualified");
  assert.deepEqual(f.actions, ["ready", "push"]);
  s.topology.feature.head = sha(97);
  assert.equal((await f.run(s)).state, "blocked");
});

test("draft event delivery must settle before any ready transition", async t => {
  const f = await fixture(t), s = observation();
  s.deliverySettled = false;
  assert.equal((await f.run(s)).state, "pending");
  assert.deepEqual(f.actions, []);
});

test("adopt an existing synchronize even if ready could also have triggered", async t => {
  const f = await fixture(t), s = observation();
  s.draft = false;
  s.workflows[0].types = ["ready_for_review", "synchronize"];
  coverage(s, "synchronize");
  assert.equal((await f.run(s)).state, "qualified");
  assert.deepEqual(f.actions, []);
});

test("an explicitly requalified revised merge tree on a moved base is a new candidate", async t => {
  const f = await fixture(t), s = observation();
  await f.run(s);
  coverage(s);
  assert.equal((await f.run(s)).state, "qualified");
  const next = observation();
  next.binding.base = sha(88);
  next.landing.tree = sha(89);
  next.mergeHead = sha(90);
  bind(next);
  await f.run(next);
  assert.deepEqual(f.actions, ["ready", "ready"]);
});

test("only a selected trigger with the required app can supply a mandatory context", async t => {
  const f = await fixture(t), s = observation();
  s.workflows.push({ ...s.workflows[0], event: "workflow_dispatch", provider: "other" });
  Object.assign(s, { requiredProviders: { windows: "other" } });
  assert.equal((await f.run(s)).state, "blocked");
  assert.deepEqual(f.actions, []);
});

test("signed observation loss cannot duplicate a manually started dispatch after restart", async t => {
  const f = await fixture(t), s = observation();
  s.draft = false;
  s.grant!.effects.push("dispatch");
  s.workflows[0].event = "workflow_dispatch";
  delete s.workflows[0].types;
  coverage(s);
  s.runs[0].event = "workflow_dispatch";
  s.runs[0].action = "workflow_dispatch";
  s.runs[0].checks.windows = "queued";
  assert.equal((await f.run(s)).state, "pending");
  s.runs = [];
  assert.equal((await f.run(s)).state, "blocked");
  assert.deepEqual(f.actions, []);
});
