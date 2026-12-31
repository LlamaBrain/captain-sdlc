import { createHash, randomUUID } from "node:crypto";
import { readdir } from "node:fs/promises";
import path from "node:path";
import type { HostedRepository } from "./hosted-squash.js";
import { putAuthorizedOnceExact, readAuthorizedReadOnly } from "./authority.js";

export type ReadyKey = { repository: HostedRepository; pullNumber: number };
export type ReadyEffect = "ready" | "push" | "restore" | "dispatch";
type Event = "push" | "pull_request" | "pull_request_target" | "workflow_dispatch";
type Activity = "ready_for_review" | "synchronize" | "converted_to_draft" | "push" | "workflow_dispatch";
type Match = "yes" | "no" | "unknown";
export type ReadyWorkflow = {
  workflow: string; provider: string; event: Event; types?: string[]; checks: string[];
  // Verified by the provider against the affected range, actual token and branch filters.
  branch: Match; paths: Match; token: Match; jobs: Match;
};
export type ReadyRun = {
  id: string; attempt: number; head: string; base: string; mergeHead: string | null;
  workflow: string; provider: string; event: Event; action: Activity;
  checks: Record<string, "queued" | "running" | "success" | "cancelled" | "skipped" | "failure">;
};
export type ReadyBinding = ReadyKey & {
  owner: string; sourceRef: string; targetRef: string; sourceHead: string; finalHead: string;
  tree: string; base: string; policy: string;
};
export type ReadyObservation = {
  binding: ReadyBinding;
  topology: {
    integrationRef: string; feature?: { ref: string; head: string; destination: string;
      pull: { number: number; draft: boolean } | null }; verified: boolean;
  };
  grant: { binding: ReadyBinding; effects: ReadyEffect[]; hostedChecks: string[] } | null;
  open: boolean; draft: boolean; head: string; tree: string; base: string; mergeHead: string | null;
  marked: boolean; mergeable: boolean; localOnly: boolean; sharedHead: boolean;
  child?: { parent: string; head: string; tree: string; signed: boolean; marked: boolean };
  proof: { head: string; tree: string; base: string; local: boolean; reviewed: boolean;
    blockers: number; beforeReview: boolean; beforeMerge: boolean; proposedMerge: boolean };
  // Includes conversion, merge, landing push and synchronization of an open feature draft.
  historyComplete: boolean; policyVerified: boolean; otherTriggersExcluded: boolean;
  landing: { head: string; base: string; tree: string; verified: boolean; draftSafe: boolean;
    redundantRuns: number; unexpectedRuns: number };
  requiredProviders?: Record<string, string>;
  required: string[]; mandatoryWorker: string[]; workflows: ReadyWorkflow[];
  draftRuns: string[]; runs: ReadyRun[]; deliverySettled: boolean;
};
export interface ReadyHost {
  observe(key: ReadyKey): Promise<ReadyObservation>;
  // Apply only the fenced operation bound to this exact candidate and recheck live refs.
  apply(binding: ReadyBinding, effect: ReadyEffect): Promise<void>;
}

type Route = "ready" | "synchronize" | "dispatch" | "none" | "adopt";
type Topology = "worker" | "feature" | "standalone";
type Assessment = {
  state: "pending" | "qualified" | "failed" | "blocked"; reason: string; merge: false;
  route?: Route; topology?: Topology; effect?: ReadyEffect;
};
type Plan = {
  route: Route; topology: Topology; expected: ReadyWorkflow[]; required: string[];
  binding: ReadyBinding; fingerprint: string; landingTree: string;
};
const digest = (x: unknown) => createHash("sha256").update(JSON.stringify(x)).digest("hex");
const equal = (a: unknown, b: unknown) => digest(a) === digest(b);
const blocked = (reason: string): Assessment => ({ state: "blocked", reason, merge: false });
const oid = (value: string) => /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value);
const unique = (items: string[]) => items.every(x => typeof x === "string" && x.trim()) && new Set(items).size === items.length;
const sameSet = (left: string[], right: string[]) =>
  unique(left) && unique(right) && left.length === right.length && left.every(item => right.includes(item));

function classify(s: ReadyObservation): Topology | undefined {
  const { feature, integrationRef, verified } = s.topology, b = s.binding;
  if (!verified || !integrationRef || b.sourceRef === b.targetRef) return;
  if (!feature) return b.targetRef === integrationRef ? "standalone" : undefined;
  if (feature.destination !== integrationRef || feature.ref === integrationRef) return;
  if (feature.ref === b.targetRef && feature.head === s.base &&
      (!feature.pull || (feature.pull.draft && feature.pull.number !== b.pullNumber))) return "worker";
  const promoted = feature.head === b.sourceHead && s.head === b.finalHead &&
    s.child?.signed && s.child.parent === b.sourceHead && s.child.head === b.finalHead;
  if (feature.ref === b.sourceRef && (feature.head === s.head || promoted) && b.targetRef === integrationRef &&
      feature.pull?.number === b.pullNumber) return "feature";
}

function validate(s: ReadyObservation) {
  const { binding: b, proof: p, landing: l, grant } = s;
  if (!s.open || !s.mergeable || s.sharedHead || s.localOnly) return "PR unavailable, conflicting, shared or local only";
  if (!b.owner || !b.repository.fullName || !b.sourceRef || !b.targetRef || !Number.isSafeInteger(b.repository.id) ||
      b.repository.id < 1 || !Number.isSafeInteger(b.pullNumber) || b.pullNumber < 1 ||
      !grant || !equal(grant.binding, b)) return "missing or changed owner grant";
  if (![b.sourceHead, b.finalHead, b.base, b.tree, l.tree].every(oid) || !/^[a-f0-9]{64}$/.test(b.policy) ||
      (s.head !== b.sourceHead && s.head !== b.finalHead) || s.tree !== b.tree || s.base !== b.base ||
      !s.mergeHead || !oid(s.mergeHead)) return "missing or stale candidate, tree, base or test merge";
  if (p.head !== b.finalHead || p.tree !== b.tree || p.base !== b.base || !p.local || !p.reviewed ||
      p.blockers !== 0 || !p.beforeReview || !p.proposedMerge) return "local proof, interaction check or review is incomplete";
  if (!s.historyComplete || !s.policyVerified || !s.otherTriggersExcluded || s.draftRuns.length)
    return "workflow history, policy or zero-run draft evidence is incomplete";
  if (l.head !== b.finalHead || l.base !== b.base || !l.verified || !l.draftSafe || l.redundantRuns !== 0 ||
      l.unexpectedRuns !== 0) return "landing or downstream draft would trigger unapproved work";
}

function triggered(s: ReadyObservation, action: Activity, marked: boolean): ReadyWorkflow[] | string {
  const result: ReadyWorkflow[] = [];
  for (const w of s.workflows) {
    if (w.event === "push" || w.event === "workflow_dispatch") {
      if (w.event !== action) continue;
    } else if (w.event === "pull_request" || w.event === "pull_request_target") {
      if (!(w.types ?? ["opened", "reopened", "synchronize"]).includes(action)) continue;
    } else return "unrecognized trigger";
    if (marked && (w.event === "push" || w.event === "pull_request")) continue;
    const filters = [w.branch, w.paths, w.token];
    if (filters.includes("no")) continue;
    if (filters.some(match => match !== "yes") || w.jobs !== "yes" || !w.workflow || !w.provider || !w.checks.length)
      return "unknown trigger or skipped job in " + w.workflow;
    result.push(w);
  }
  return result;
}

function planCycle(s: ReadyObservation): Plan | string {
  const error = validate(s);
  if (error) return error;
  const topology = classify(s), b = s.binding;
  if (!topology) return "unknown destination topology";
  const required = topology === "worker" ? s.mandatoryWorker : s.required;
  if (!unique(required) || required.some(check => !s.grant!.hostedChecks.includes(check)))
    return "unapproved or duplicate mandatory check";
  const child = b.sourceHead !== b.finalHead;
  const ready = triggered(s, "ready_for_review", s.head === b.sourceHead ? s.marked : true);
  if (typeof ready === "string") return ready;
  let route: Route = "none", expected = ready;
  if (child) {
    if (topology === "worker" || !required.length || ready.length || !s.child?.signed || s.child.marked ||
        s.child.parent !== b.sourceHead || s.child.tree !== b.tree || s.child.head !== b.finalHead ||
        (s.head === b.finalHead && (s.marked || s.draft))) return "unsafe, unverified or redundant synchronize child";
    const push = triggered(s, "push", false), sync = triggered(s, "synchronize", false);
    if (typeof push === "string") return push;
    if (typeof sync === "string") return sync;
    route = "synchronize";
    expected = [...push, ...sync];
  } else if (required.length && !s.draft && s.runs.some(run => run.action === "synchronize" || run.action === "push")) {
    // Already-ready candidates may have been tested by a previous, verified PR update.
    // Adopt exactly that coverage. Never use it to authorize a second head change.
    const push = triggered(s, "push", s.marked), sync = triggered(s, "synchronize", s.marked);
    if (typeof push === "string") return push;
    if (typeof sync === "string") return sync;
    route = "adopt";
    expected = [...push, ...sync];
  } else if (ready.length) route = "ready";
  else if (required.length) {
    const dispatch = triggered(s, "workflow_dispatch", false);
    if (typeof dispatch === "string") return dispatch;
    if (!dispatch.length || !s.grant!.effects.includes("dispatch")) return "no authorized route for required checks";
    expected = dispatch;
    route = "dispatch";
  }
  if (!sameSet(expected.flatMap(x => x.checks), required) ||
      !unique(expected.map(w => JSON.stringify([w.provider, w.workflow]))))
    return "workflow effects omit or duplicate checks, or exceed applicable scope";
  for (const [name, provider] of Object.entries(s.requiredProviders ?? {})) {
    if (!provider || !expected.some(w => w.checks.includes(name) && w.provider === provider))
      return "selected trigger lacks required check provider for " + name;
  }
  const fingerprint = digest({ providers: s.requiredProviders, target: s.topology.integrationRef, policy: b.policy, topology,
    workflows: s.workflows, required, landing: s.landing });
  return { route, topology, expected, required, binding: b, fingerprint, landingTree: s.landing.tree };
}

function qualification(s: ReadyObservation, p: Plan): Assessment {
  const outcome = (state: Assessment["state"], reason: string, effect?: ReadyEffect): Assessment =>
    ({ state, reason, merge: false, topology: p.topology, route: p.route, ...(effect ? { effect } : {}) });
  const effect = (value: ReadyEffect) => s.grant!.effects.includes(value)
    ? outcome("pending", "verified " + value + " transition required", value) : blocked("missing authority for " + value);
  if (s.draft) {
    if (!s.deliverySettled) return outcome("pending", "reconcile delayed draft events before promotion");
    if (s.runs.length) return blocked("existing hosted work must be reconciled before promotion");
    if (p.route === "synchronize" && !s.grant!.effects.includes("push")) return blocked("unapproved follow-up push");
    return effect("ready");
  }
  if (p.route === "synchronize" && s.head === s.binding.sourceHead) {
    if (s.runs.length) return blocked("unexpected work at marked source revision");
    return s.deliverySettled ? effect("push") : outcome("pending", "confirm ready event delivery before push");
  }
  if (p.route === "dispatch" && !s.runs.length)
    return s.deliverySettled ? effect("dispatch") : outcome("pending", "confirm ready event delivery before dispatch");
  const observed = new Set<string>();
  let pending = !s.deliverySettled;
  if (!unique(s.runs.map(run => run.id)) || !unique(s.runs.map(run => JSON.stringify([run.provider, run.workflow])))) return blocked("duplicate run identity");
  for (const run of s.runs) {
    const w = p.expected.find(item => item.provider === run.provider && item.workflow === run.workflow && item.event === run.event);
    const action = run.event === "push" ? "push" : run.event === "workflow_dispatch" ? "workflow_dispatch" :
      (p.route === "synchronize" || p.route === "adopt") ? "synchronize" : "ready_for_review";
    if (!w || run.action !== action || run.attempt !== 1 || run.head !== p.binding.finalHead || run.base !== p.binding.base ||
        (run.event === "pull_request" && run.mergeHead !== s.mergeHead)) return blocked("stale or untrusted run, event or test merge");
    for (const name of Object.keys(run.checks)) {
      if (observed.has(name) || !w.checks.includes(name)) return blocked("duplicate or unexpected check " + name);
      observed.add(name);
      if (["queued", "running"].includes(run.checks[name])) pending = true;
      else if (run.checks[name] !== "success") return outcome("failed", "check did not succeed: " + name);
    }
  }
  if (pending || observed.size !== p.required.length) return outcome("pending", "reconcile missing or pending hosted checks");
  return outcome("qualified", p.required.length ? "verified hosted coverage" : "no hosted checks apply");
}

export function evaluateReadiness(s: ReadyObservation): Assessment {
  const plan = planCycle(s);
  return typeof plan === "string" ? blocked(plan) : qualification(s, plan);
}

type Intent = { generation: number; previous: string | null; plan: Plan; baseline: ReadyRun[] };
type Receipt = { intent: string; verdict: "qualified" | "failed"; runs: ReadyRun[]; mergeHead: string | null };
const intents = "ready-transitions", results = "ready-results";
const keyOf = (b: ReadyBinding): ReadyKey => ({ repository: b.repository, pullNumber: b.pullNumber });
const prId = (key: ReadyKey) => digest([key.repository.id, key.pullNumber]);

async function latest(data: string, key: ReadyKey) {
  const prefix = prId(key) + "-";
  const files = await readdir(path.join(data, intents)).catch(error => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  const count = files.filter(file => file.startsWith(prefix) && file.endsWith(".json")).length;
  let previous: Intent | undefined;
  for (let generation = 1; generation <= count; generation++) {
    const item: Intent = await readAuthorizedReadOnly<Intent>(data, intents, prefix + generation);
    if (item.generation !== generation || !equal(keyOf(item.plan.binding), key) ||
        item.previous !== (previous ? digest(previous) : null)) throw new Error("Readiness intent binding changed");
    previous = item;
  }
  return previous;
}
async function receipt(data: string, intent: Intent) {
  const id = digest(intent);
  const existing = await readAuthorizedReadOnly<Receipt>(data, results, id).catch(error => {
    if (error.code === "ENOENT") return;
    throw error;
  });
  if (existing && existing.intent !== id) throw new Error("Readiness result binding changed");
  return existing;
}

async function enroll(data: string, key: ReadyKey, s: ReadyObservation, plan: Plan): Promise<Intent | undefined> {
  const previous = await latest(data, key);
  if (previous && equal(previous.plan, plan)) return previous;
  if (previous) {
    const result = await receipt(data, previous);
    const prior = previous.plan.binding;
    if (!result || !s.draft || s.runs.length ||
        (prior.tree === plan.binding.tree && (prior.base === plan.binding.base ||
          previous.plan.landingTree === plan.landingTree))) return;
  }
  const generation = (previous?.generation ?? 0) + 1;
  const item = { generation, previous: previous ? digest(previous) : null, plan, baseline: s.runs };
  const slot = prId(key) + "-" + generation;
  try { return await putAuthorizedOnceExact(data, intents, slot, item); }
  catch (error) {
    const current = await readAuthorizedReadOnly<Intent>(data, intents, slot);
    if (current.generation !== generation || current.previous !== item.previous) throw error;
    if (equal(current.plan, plan)) return current;
  }
}

// Immutable per-effect claims serialize independent workers. A missing reply never
// authorizes a second write. Only an observed state change permits the next step.
async function claim(data: string, intent: Intent, effect: ReadyEffect) {
  const operation = { intent: digest(intent), effect }, id = digest(operation);
  try {
    await putAuthorizedOnceExact(data, "ready-claims", id, { ...operation, claimant: randomUUID() });
    return true;
  } catch (error) {
    const prior = await readAuthorizedReadOnly<typeof operation>(data, "ready-claims", id);
    if (prior.intent !== operation.intent || prior.effect !== effect) throw error;
    return false;
  }
}
function restoreAllowed(s: ReadyObservation) {
  const matches = triggered(s, "converted_to_draft", s.marked);
  return !s.draft && s.grant?.effects.includes("restore") && Array.isArray(matches) && !matches.length;
}

export async function advanceReadiness(data: string, host: ReadyHost, key: ReadyKey): Promise<Assessment> {
  let current: Intent | undefined;
  for (let step = 0; step < 4; step++) {
    const s = await host.observe(key);
    if (!equal(keyOf(s.binding), key)) return blocked("repository or PR changed");
    const plan = planCycle(s);
    if (typeof plan === "string") return blocked(plan);
    if (current && !equal(current.plan, plan)) return blocked("candidate or workflow changed after effect");
    const decision = qualification(s, plan);
    if (decision.state === "blocked" && !current) {
      const previous = await latest(data, key);
      if (!previous || !equal(plan, previous.plan) || (await receipt(data, previous))?.verdict !== "failed") return decision;
    }
    current ??= await enroll(data, key, s, plan);
    if (!current) return blocked("prior transition unresolved or no material repair");
    const id = digest(current), prior = await receipt(data, current);
    const progress = { intent: id, draft: s.draft, head: s.head, base: s.base, mergeHead: s.mergeHead,
      runs: s.runs, settled: s.deliverySettled };
    await putAuthorizedOnceExact(data, "ready-observations", digest(progress), progress);
    let effect = decision.effect;
    for (const w of plan.expected) {
      const slot = digest([id, w.workflow, w.provider]);
      const known = await readAuthorizedReadOnly<{ intent: string; run: string }>(data, "ready-workflow-runs", slot)
        .catch(error => {
          if (error.code === "ENOENT" && path.resolve(error.path) === path.resolve(data, "ready-workflow-runs", slot + ".json")) return;
          throw error;
        });
      if (known && (known.intent !== id || !s.runs.some(item => item.id === known.run &&
          item.workflow === w.workflow && item.provider === w.provider))) return blocked("observed run no longer visible");
    }
    // A workflow can acquire additional jobs, but a different run is a second cycle.
    if (decision.state !== "blocked") {
      for (const run of s.runs) {
        const slot = digest([id, run.workflow, run.provider]);
        const identity = { intent: id, workflow: run.workflow, provider: run.provider, run: run.id };
        try { await putAuthorizedOnceExact(data, "ready-workflow-runs", slot, identity); }
        catch (error) {
          const recorded = await readAuthorizedReadOnly<typeof identity>(data, "ready-workflow-runs", slot);
          if (recorded.intent !== id || recorded.workflow !== run.workflow || recorded.provider !== run.provider) throw error;
          return blocked("observed workflow run identity changed");
        }
      }
    }
    if (decision.state === "qualified" || decision.state === "failed") {
      const observed = await host.observe(key);
      const checked = planCycle(observed);
      if (typeof checked === "string" || !equal(checked, plan) || observed.mergeHead !== s.mergeHead ||
          !equal(observed.runs, s.runs) || qualification(observed, checked).state !== decision.state)
        return blocked("tested revisions or coverage changed before recording the outcome");
    }
    if (prior?.verdict === "qualified") {
      if (decision.state !== "qualified" || !equal(prior.runs, s.runs) || prior.mergeHead !== s.mergeHead)
        return blocked("previous success no longer matches observed check evidence");
      return decision;
    }
    if (decision.state === "blocked" && !prior) return decision;
    if (!prior && (decision.state === "qualified" || decision.state === "failed")) {
      const outcome: Receipt = { intent: id, verdict: decision.state, runs: s.runs, mergeHead: s.mergeHead };
      await putAuthorizedOnceExact(data, results, id, outcome);
    }
    const failed = prior?.verdict === "failed" || decision.state === "failed";
    if (failed) {
      if (!restoreAllowed(s)) return { state: "failed", reason: "failed cycle retained; repair requires safe draft", merge: false };
      effect = "restore";
    }
    if (!effect) return decision;
    const next = await host.observe(key);
    const recheck = planCycle(next);
    if (typeof recheck === "string" || !equal(recheck, plan) ||
        !(failed ? restoreAllowed(next) : qualification(next, recheck).effect === effect))
      return blocked("authority, coverage or candidate changed before " + effect);
    if (!await claim(data, current, effect)) {
      return { state: failed ? "failed" : "pending", reason: "reconcile previously claimed " + effect, merge: false };
    }
    const final = await host.observe(key);
    const checked = planCycle(final);
    if (typeof checked === "string" || !equal(checked, plan) ||
        !(failed ? restoreAllowed(final) : qualification(final, checked).effect === effect))
      return blocked("authority or candidate changed at " + effect);
    try { await host.apply(plan.binding, effect); }
    catch { return { state: "pending", reason: "unconfirmed " + effect + " response", merge: false }; }
  }
  return blocked("reconcile observed state before further effects");
}

/** Never create a qualification during integration. Match the signed plan and
 * final coverage, including the exact test merge of this worker. */
export async function qualifiedWorker(data: string, observation: ReadyObservation) {
  const plan = planCycle(observation);
  if (typeof plan === "string" || plan.topology !== "worker" || !observation.proof.beforeMerge ||
      qualification(observation, plan).state !== "qualified") return false;
  const intent = await latest(data, keyOf(plan.binding));
  if (!intent || !equal(plan, intent.plan)) return false;
  const result = await receipt(data, intent);
  return result?.verdict === "qualified" && result.mergeHead === observation.mergeHead &&
    equal(result.runs, observation.runs);
}

// This inspects a separately authorized landing. Readiness never grants a merge.
export async function reconcileReadyLanding(data: string, binding: ReadyBinding, observed: {
  source: string; base: string; head: string; tree: string; featureDraftSafe: boolean;
  unexpectedRuns: string[]; requiredAfterLanding: string[];
}) {
  const intent = await latest(data, keyOf(binding));
  const verified = !!intent && equal(intent.plan.binding, binding) && (await receipt(data, intent))?.verdict === "qualified" &&
    observed.source === binding.finalHead && observed.base === binding.base && oid(observed.head) &&
    observed.tree === intent.plan.landingTree && observed.featureDraftSafe && !observed.unexpectedRuns.length;
  return { verified, remaining: observed.requiredAfterLanding, merge: false as const };
}
