import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { putAuthorizedOnceExact } from "../src/authority.js";
import type { ReadyObservation } from "../src/draft-readiness.js";

const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const digest = (value: unknown) => hash(JSON.stringify(value));
type SignedSelectors = { targetBranch?: string; repository?: { id: number; fullName: string }; prepTarget?: string };
async function fixture(t: TestContext, change: "ok" | "blocked" | "self" | "wrong-base" | "missing-grant" |
  "bad-gate" | "old-proof" | "missing-review" | "withdrawn" | "host" = "ok", selectors: SignedSelectors = {}) {
  assert.ok(existsSync(path.resolve(import.meta.dirname, "../src/draft-ready-policy.ts")),
    "Expected the trusted read-only Captain ready evidence bridge");
  const { loadReadyObservation, readyEvidenceId } = await import("../src/draft-ready-policy.js");
  const root = await mkdtemp(path.join(tmpdir(), "captain-ready-policy-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const key = { repository: { id: 9, fullName: "fixture/project" }, pullNumber: 7 };
  const run = { intentId: "intent-7", runId: "run-7", revision: 0, sessionId: "worker" };
  const sha = (n: string) => n.repeat(40);
  const head = sha("1"), tree = sha("2"), base = sha("3"), id = readyEvidenceId(run, key);
  const binding = { ...key, owner: run.sessionId, sourceRef: "refs/heads/work", targetRef: "refs/heads/group",
    sourceHead: head, finalHead: head, base, tree, policy: digest("active policy") };
  const current = { ...run, targetBranch: selectors.targetBranch, branch: "work", status: "green", phase: "complete", worktreePath: "/work",
    commonGitDir: "/project/.git", committedState: { head, tree, status: "" },
    evidence: [{ kind: "proof_passed", head: change === "old-proof" ? sha("5") : head, tree }] };
  await putAuthorizedOnceExact(root, "run-revisions", run.intentId + "-0", current);
  await putAuthorizedOnceExact(root, "run-watermarks", run.intentId + "-0",
    { schemaVersion: 1, ...run, runSha256: digest(current) });
  const prep = { merge_id: "merge-7", revision: 0, session_id: run.sessionId, source_worktree: current.worktreePath,
    state: "ready", source_binding: { branch: "work", commonGitDir: current.commonGitDir, head },
    hosted_repository: selectors.repository,
    target_binding: { branch: selectors.prepTarget, head: change === "wrong-base" ? sha("7") : base }, target_branch: "group",
    ready_inputs: { source: { head, tree, status: "" } },
    captured_policy: { commands: { build: "build" } }, scopes: ["build"],
    gates: [{ scope: "build", exitCode: change === "bad-gate" ? 1 : 0, commandSha256: hash("build") }] };
  await putAuthorizedOnceExact(root, "merge-revisions", "merge-7-0", prep);
  await putAuthorizedOnceExact(root, "merge-watermarks", "merge-7-0", { merge_id: prep.merge_id, revision: 0, sha256: digest(prep) });
  const view: Omit<ReadyObservation, "proof"> = {
    binding, topology: { integrationRef: "refs/heads/target", verified: true,
      feature: { ref: binding.targetRef, head: base, destination: "refs/heads/target", pull: null } },
    grant: change === "missing-grant" ? null : { binding, effects: ["ready"], hostedChecks: [] },
    open: true, draft: true, head, base, tree, mergeHead: sha("4"), marked: true,
    mergeable: true, localOnly: false, sharedHead: false, historyComplete: true, policyVerified: true,
    otherTriggersExcluded: true, required: [], mandatoryWorker: [], workflows: [], draftRuns: [], runs: [], deliverySettled: true,
    landing: { head, base, tree, verified: true, draftSafe: true, redundantRuns: 0, unexpectedRuns: 0 },
  };
  const policy = { schemaVersion: 1, run, key, mergeId: prep.merge_id, mergeRevision: prep.revision,
    reviewRequiredBeforeMerge: true, gatesBeforeReady: true, view };
  if (change !== "host") await putAuthorizedOnceExact(root, "ready-policy", id, policy);
  if (change !== "missing-review" && change !== "host") await putAuthorizedOnceExact(root, "ready-reviews", id,
    { schemaVersion: 1, run, binding, reviewer: change === "self" ? run.sessionId : "independent",
      approved: true, blockers: change === "blocked" ? 1 : 0, policyDigest: digest(policy) });
  if (change === "withdrawn") await putAuthorizedOnceExact(root, "ready-withdrawals", id, { id });
  return { root, key, run, current, policy, id, read: () => loadReadyObservation(root, run, key) };
}

test("ready observation derives local proof, pre-review gates and separate merge acceptance from exact signed records", async t => {
  const f = await fixture(t);
  const result = await f.read();
  assert.equal(result.status, "ready");
  if (result.status !== "ready") return;
  assert.equal(result.observation.proof.local, true);
  assert.equal(result.observation.proof.reviewed, true);
  assert.equal(result.observation.proof.beforeMerge, false);
  await putAuthorizedOnceExact(f.root, "run-revisions", f.run.intentId + "-1", { ...f.current, revision: 1, status: "paused" });
  assert.equal((await f.read()).status, "hold");
});

for (const change of ["blocked", "self", "wrong-base", "missing-grant", "bad-gate", "old-proof", "missing-review", "withdrawn"] as const) {
  test("ready evidence holds " + change, async t => {
    const f = await fixture(t, change);
    assert.equal((await f.read()).status, "hold");
  });
}

const observe = async (t: TestContext) => {
  const f = await fixture(t);
  const b = f.policy.view.binding;
  const snapshot = {
    head: b.sourceHead, base: b.base, tree: b.tree, mergeHead: f.policy.view.mergeHead,
    draft: false, marked: true, draftRuns: [], historyComplete: true, deliverySettled: true,
    runs: [{ id: "58", attempt: 1, event: "pull_request", action: "ready_for_review", checks: { win: "running" },
      workflow: "ci", provider: "checked-provider", head: b.sourceHead, base: b.base, mergeHead: f.policy.view.mergeHead }],
  };
  const first = { schemaVersion: 1, evidenceId: f.id, revision: 0, policyDigest: digest(f.policy), snapshot };
  const store = async (value: typeof first, mark = true) => {
    const slot = f.id + "-" + value.revision;
    await putAuthorizedOnceExact(f.root, "ready-observation-revisions", slot, value);
    if (mark) await putAuthorizedOnceExact(f.root, "ready-observation-watermarks", slot,
      { evidenceId: f.id, revision: value.revision, sha256: digest(value) });
  };
  return { ...f, store, first };
};

test("the latest signed provider observation advances run coverage without changing scope or review", async t => {
  const f = await observe(t);
  await f.store(f.first);
  const running = await f.read();
  assert.equal(running.status, "ready");
  if (running.status !== "ready") return;
  assert.equal(running.observation.draft, false);
  assert.equal(running.observation.runs[0].checks.win, "running");
  const next = { ...structuredClone(f.first), revision: 1, previousSha256: digest(f.first) };
  next.snapshot.runs[0].checks.win = "success";
  await f.store(next);
  const done = await f.read();
  assert.equal(done.status, "ready");
  if (done.status !== "ready") return;
  assert.equal(done.observation.runs[0].checks.win, "success");
  assert.deepEqual(done.observation.grant, running.observation.grant);
  assert.deepEqual(done.observation.proof, running.observation.proof);
});

for (const kind of ["missing-watermark", "missing-revision", "other-policy", "wrong-base", "changed-grant", "wrong-link"]) {
  test("provider observations hold " + kind + " and never fall back to stale history", async t => {
    const f = await observe(t);
    if (kind === "missing-revision") await f.store({ ...f.first, revision: 1 });
    else if (kind === "wrong-link") {
      await f.store(f.first);
      await f.store({ ...f.first, revision: 1 });
    } else {
      if (kind === "other-policy") f.first.policyDigest = digest("other");
      if (kind === "wrong-base") f.first.snapshot.base = "5".repeat(40);
      if (kind === "changed-grant") Object.assign(f.first.snapshot, { grant: { effects: ["push"] } });
      await f.store(f.first, kind !== "missing-watermark");
    }
    assert.equal((await f.read()).status, "hold");
  });
}

for (const history of ["draft", "ready"]) {
  test("provider revision cannot erase previously observed " + history + " runs", async t => {
    const f = await observe(t);
    if (history === "draft") Object.assign(f.first.snapshot, { draftRuns: ["100"], runs: [] });
    await f.store(f.first);
    const next = { ...structuredClone(f.first), revision: 1, previousSha256: digest(f.first) };
    next.snapshot.draftRuns = [];
    next.snapshot.runs = [];
    await f.store(next);
    assert.equal((await f.read()).status, "hold");
  });
}

for (const field of ["action", "mergeHead"] as const) {
  test("the same provider attempt cannot change its original " + field, async t => {
    const f = await observe(t);
    await f.store(f.first);
    const next = { ...structuredClone(f.first), revision: 1, previousSha256: digest(f.first) };
    next.snapshot.runs[0][field] = field === "action" ? "synchronize" : "7".repeat(40);
    await f.store(next);
    assert.equal((await f.read()).status, "hold");
  });
}

async function hosted(t: TestContext, change: Parameters<typeof fixture>[1] = "host", selectors: SignedSelectors = {}) {
  const f = await fixture(t, change, selectors);
  const { loadHostedReadyObservation } = await import("../src/draft-ready-policy.js");
  assert.equal(typeof loadHostedReadyObservation, "function", "Hosted transitions require a trusted evidence provider");
  const b = f.policy.view.binding;
  const snapshot = {
    head: b.sourceHead, base: b.base, tree: b.tree, mergeHead: f.policy.view.mergeHead,
    draft: true, marked: true, draftRuns: [] as string[], historyComplete: true, deliverySettled: true,
    runs: [] as ReadyObservation["runs"],
  };
  const grant = { sessionId: f.run.sessionId, policy: { ...f.policy, schemaVersion: 1 as const }, snapshot };
  const review = { sessionId: "independent", review: {
    schemaVersion: 1 as const, run: f.run, binding: b, reviewer: "independent", approved: true, blockers: 0,
    policyDigest: digest(grant.policy),
  } };
  const provider = {
    async grant(id: string) { assert.equal(id, f.id); return grant; },
    async review(id: string) { assert.equal(id, f.id); return review; },
  };
  return { ...f, grant, review, provider,
    hosted: (host?: Parameters<typeof loadHostedReadyObservation>[3]) => loadHostedReadyObservation(f.root, f.run, f.key, host) };
}

test("hosted admission requires fresh authenticated providers even with prior signed approval", async t => {
  const f = await hosted(t, "ok");
  assert.equal((await f.read()).status, "ready");
  for (const host of [undefined, { ...f.provider, grant: async () => undefined },
    { ...f.provider, review: async () => undefined }, { ...f.provider, review: async () => { throw new Error("offline"); } },
    JSON.parse(JSON.stringify({ grant: f.grant, review: f.review }))]) {
    const result = await f.hosted(host);
    assert.equal(result.status, "hold");
    if (result.status === "hold") assert.match(result.reason, /provider|independent|grant/);
  }
});

test("fresh host records current grant and independent approval once and persists remote revisions across restart", async t => {
  const f = await hosted(t);
  assert.equal((await f.read()).status, "hold");
  const first = await Promise.all([f.hosted(f.provider), f.hosted(f.provider)]);
  assert.ok(first.some(item => item.status === "ready"));
  assert.equal((await f.read()).status, "ready");
  f.grant.snapshot.draft = false;
  f.grant.snapshot.runs.push({ id: "202", attempt: 1, event: "pull_request", action: "ready_for_review",
    checks: { win: "queued" }, workflow: "win", provider: "ci", head: f.grant.snapshot.head,
    base: f.grant.snapshot.base, mergeHead: f.grant.snapshot.mergeHead });
  for (let i = 0; i < 2; i++) {
    const next = await f.hosted({ ...f.provider });
    assert.equal(next.status, "ready");
    if (next.status === "ready") {
      assert.equal(next.observation.draft, false);
      assert.deepEqual(next.observation.runs, f.grant.snapshot.runs);
    }
  }
  assert.ok(!existsSync(path.join(f.root, "ready-observation-revisions", f.id + "-2.json")));
  f.grant.snapshot.runs = [];
  assert.equal((await f.hosted(f.provider)).status, "hold");
  const saved = await f.read();
  assert.equal(saved.status, "ready");
  if (saved.status === "ready") assert.equal(saved.observation.runs.length, 1);
  assert.equal((await f.hosted()).status, "hold");
});

for (const kind of ["owner", "reviewer", "self", "blocked", "binding", "revision", "local-only",
  "withdrawn", "changed-review", "snapshot", "scope", "proof"]) {
  test("provider never records an approval from an invalid " + kind + " observation", async t => {
    const f = await hosted(t);
    if (kind === "owner") f.grant.sessionId = "other";
    if (kind === "reviewer") f.review.sessionId = "other";
    if (kind === "self") f.review.review.reviewer = f.review.sessionId = f.run.sessionId;
    if (kind === "blocked") f.review.review.blockers = 1;
    if (kind === "binding") f.review.review.policyDigest = digest("other");
    if (kind === "revision") f.review.review.run = { ...f.run, revision: 1 };
    if (kind === "local-only") f.grant.policy.view.localOnly = true;
    if (kind === "snapshot") Object.assign(f.grant.snapshot, { grant: f.grant.policy.view.grant });
    if (kind === "scope") Object.assign(f.grant.policy.view.grant!, { effects: ["merge"] });
    if (kind === "proof") await putAuthorizedOnceExact(f.root, "run-revisions", f.run.intentId + "-1",
      { ...f.current, revision: 1, status: "paused" });
    if (kind !== "binding") f.review.review.policyDigest = digest(f.grant.policy);
    let reads = 0;
    const provider = { ...f.provider, async review(id: string) {
      const evidence = await f.provider.review(id);
      if (++reads === 2 && kind === "changed-review") evidence.review.approved = false;
      if (reads === 2 && kind === "withdrawn")
        await putAuthorizedOnceExact(f.root, "ready-withdrawals", id, { id });
      return evidence;
    } };
    assert.equal((await f.hosted(provider)).status, "hold");
    for (const bucket of ["ready-reviews", "ready-policy"])
      assert.equal(existsSync(path.join(f.root, bucket, f.id + ".json")), false);
  });
}

test("hosted evidence cannot replace an existing signed policy or regrant withdrawal", async t => {
  const f = await hosted(t, "ok");
  f.grant.policy.view.grant!.effects = ["ready", "push"];
  f.review.review.policyDigest = digest(f.grant.policy);
  assert.equal((await f.hosted(f.provider)).status, "hold");
  const saved = await f.read();
  assert.equal(saved.status, "ready");
  if (saved.status === "ready") assert.deepEqual(saved.observation.grant!.effects, ["ready"]);
  f.grant.policy.view.grant!.effects = ["ready"];
  f.review.review.policyDigest = digest(f.grant.policy);
  await putAuthorizedOnceExact(f.root, "ready-withdrawals", f.id, { id: f.id });
  assert.equal((await f.hosted(f.provider)).status, "hold");
});

for (const scenario of ["identical", "advanced", "erased", "bad-link", "hole", "withdrawn"]) {
  test("authenticated restart after an interrupted observation write checks " + scenario + " history", async t => {
    const f = await hosted(t);
    assert.equal((await f.hosted(f.provider)).status, "ready");
    const first = { schemaVersion: 1, evidenceId: f.id, revision: 0,
      policyDigest: digest(f.grant.policy), snapshot: structuredClone(f.grant.snapshot) };
    f.grant.snapshot.draft = false;
    f.grant.snapshot.runs.push({ id: "202", attempt: 1, event: "pull_request", action: "ready_for_review",
      checks: { win: "queued" }, workflow: "win", provider: "ci", head: f.grant.snapshot.head,
      base: f.grant.snapshot.base, mergeHead: f.grant.snapshot.mergeHead });
    const second = { schemaVersion: 1, evidenceId: f.id, revision: 1,
      previousSha256: scenario === "bad-link" ? digest("other") : digest(first),
      policyDigest: digest(f.grant.policy), snapshot: f.grant.snapshot };
    await putAuthorizedOnceExact(f.root, "ready-observation-revisions", f.id + "-1", second);
    if (scenario === "hole")
      await putAuthorizedOnceExact(f.root, "ready-observation-revisions", f.id + "-2",
        { ...second, revision: 2, previousSha256: digest(second) });
    if (scenario === "erased") f.grant.snapshot.runs = [];
    if (scenario === "advanced") f.grant.snapshot.runs[0].checks.win = "running";
    if (scenario === "withdrawn") await putAuthorizedOnceExact(f.root, "ready-withdrawals", f.id, { id: f.id });
    assert.equal((await f.read()).status, "hold");
    assert.equal((await f.hosted()).status, "hold");
    const admit = ["identical", "advanced"].includes(scenario);
    assert.equal((await f.hosted({ ...f.provider })).status, admit ? "ready" : "hold");
    assert.equal(existsSync(path.join(f.root, "ready-observation-watermarks", f.id + "-1.json")), admit);
    const saved = await f.read();
    if (admit) {
      assert.equal(saved.status, "ready");
      if (saved.status === "ready") assert.deepEqual(saved.observation.runs, f.grant.snapshot.runs);
    }
  });
}

const expectedRepository = { fullName: "fixture/project", id: 9 };
for (const [label, selectors, shouldPass] of [
  ["an adopted implementation source", { targetBranch: "work", repository: expectedRepository, prepTarget: "group" }, true],
  ["a fully qualified implementation source", { targetBranch: "refs/heads/work" }, true],
  ["configured ID drift", { repository: { ...expectedRepository, id: 10 } }, false],
  ["configured name drift", { repository: { ...expectedRepository, fullName: "fixture/other" } }, false],
  ["an implementation branch changed to the PR destination", { targetBranch: "group" }, false],
  ["a different adopted implementation source", { targetBranch: "refs/heads/other" }, false],
  ["a mismatched signed destination", { prepTarget: "work" }, false],
] as const) {
  test("readiness checks " + label + " against signed run and Prep selectors", async t => {
    const status = shouldPass ? "ready" : "hold";
    const recorded = await fixture(t, "ok", selectors);
    assert.equal((await recorded.read()).status, status);
    const f = await hosted(t, "host", selectors);
    assert.equal((await f.hosted(f.provider)).status, status);
    for (const bucket of ["ready-policy", "ready-reviews"])
      assert.equal(existsSync(path.join(f.root, bucket, f.id + ".json")), shouldPass);
  });
}

test("prepared draft bridge checks independent provider, exact signed Prep and live authority for one transition", async t => {
  const f = await hosted(t);
  const { driveReadyDraft } = await import("../src/draft-publication-binding.js");
  assert.equal(typeof driveReadyDraft,"function");
  const effects:string[] = [];
  const b=f.policy.view.binding;
  const selected={key:f.key,run:f.run,mergeId:"merge-7",mergeRevision:0,sourceRef:b.sourceRef,targetRef:b.targetRef,
    publishedHead:b.sourceHead,base:b.base,finalHead:b.finalHead};
  const host={
    provider:f.provider,
    async inspectLocal(){return true;},
    async observeGitHub(trusted:ReadyObservation){return trusted;},
    async apply(_binding:unknown,effect:string) {effects.push(effect); f.grant.snapshot.draft=false;},
  };
  assert.match((await driveReadyDraft(f.root,selected,{...host,provider:undefined})).reason,/provider/);
  for (const drift of [{mergeRevision:1},{mergeId:"other"},{base:"4".repeat(40)},{publishedHead:"a".repeat(40)}]){
    assert.equal((await driveReadyDraft(f.root,{...selected,...drift},host)).state,"blocked");
  }
  assert.equal((await driveReadyDraft(f.root,selected,{...host,inspectLocal:async()=>false})).state,"blocked");
  assert.deepEqual(effects,[]);
  assert.equal((await driveReadyDraft(f.root,selected,host)).state,"qualified");
  assert.equal((await driveReadyDraft(f.root,selected,host)).state,"qualified");
  assert.deepEqual(effects,["ready"]);
});

test("an embedded worker rechecks the live independent principals and exact proof after readiness", async t => {
  const f = await hosted(t);
  f.grant.snapshot.draft = false;
  const verdict = await f.hosted(f.provider);
  assert.equal(verdict.status, "ready");
  if (verdict.status !== "ready") return;
  const { currentWorkerProof } = await import("../src/draft-ready-policy.js");
  const read = () => currentWorkerProof(f.root, f.run, f.key, f.provider, verdict.observation);
  const bound = await read();
  assert.equal(bound?.proofId, digest(f.current));
  assert.equal(bound?.reviewId, digest(f.review.review));
  assert.equal(bound?.mergeId, f.policy.mergeId);
  assert.equal(bound?.revision, f.policy.mergeRevision);
  f.review.sessionId = f.run.sessionId;
  assert.equal(await read(), undefined);
  f.review.sessionId = "independent";
  f.grant.snapshot.mergeHead = "8".repeat(40);
  assert.equal(await read(), undefined);
  f.grant.snapshot.mergeHead = f.policy.view.mergeHead;
  await putAuthorizedOnceExact(f.root, "ready-withdrawals", f.id, { id: f.id });
  assert.equal(await read(), undefined);
});
