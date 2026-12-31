import { existsSync } from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

const load = async () => {
  assert.ok(existsSync(new URL("../src/draft-ready-github.ts", import.meta.url)), "Expected GitHub readiness reconciliation against verified candidate inputs");
  return import("../src/draft-ready-github.js");
};
const head = "1".repeat(40), base = "2".repeat(40), tree = "3".repeat(40), merge = "4".repeat(40);
const fullName = "studio/game", workflow = ".github/workflows/windows.yml";
const repo = { full_name: fullName, id: 23, default_branch: "main" };
const binding = { repository: { id: 23, fullName }, pullNumber: 8, owner: "client", sourceHead: head, finalHead: head,
  sourceRef: "refs/heads/work", targetRef: "refs/heads/target", base, tree, policy: "p1" };
const side = (sha: string, ref: string) => ({ repo, sha, ref });
const definition = "on: [pull_request]\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps: [{run: echo testing}]\n";
const digest = (text: string) => createHash("sha1").update("blob " + Buffer.byteLength(text) + "\0" + text).digest("hex");
function fixture() {
  const view = { binding, open: true, draft: true, head, tree, base, landing: { tree }, mergeHead: merge, mergeable: true, marked: true,
    topology: { integrationRef: "refs/heads/dev", verified: true, feature: { ref: binding.targetRef, head: base,
      destination: "refs/heads/dev", pull: null } },
    required: [], mandatoryWorker: [], draftRuns: [], runs: [] as unknown[], sharedHead: false,
    policyVerified: true, historyComplete: true, otherTriggersExcluded: true, deliverySettled: true,
    workflows: [{ workflow, event: "pull_request", provider: "123", checks: ["build"],
      branch: "yes", paths: "yes", jobs: "yes", token: "yes" }] };
  const state = { yaml: definition, extra: false, provider: 123, mergeable: true as boolean | null, moved: false,
    draft: true, shared: false, downstream: false, autoMerge: null as unknown, rules: [] as unknown[], status: "success", observed: false, attempt: 1 };
  const pull = () => ({ number: 8, base: side(state.moved ? tree : base, "target"), head: side(head, "work"),
    state: "open", auto_merge: state.autoMerge, draft: state.draft, merge_commit_sha: merge, mergeable: state.mergeable });
  const deps = {
    async git([cmd]: string[]) {
      if (cmd === "ls-tree") return "100644 blob " + digest(state.yaml) + "\t" + workflow + "\0";
      if (cmd === "cat-file") return state.yaml;
      throw Error(cmd);
    },
    async gh([cmd, path, ...extra]: string[]) {
      assert.equal(cmd, "api");
      assert.equal(extra.length, 0);
      assert.ok(path.startsWith("repos/studio/game"));
      const api = path.slice(17).split("?")[0];
      const json = JSON.stringify;
      if (!api) return json(repo);
      if (api === "/pulls/8") return json(pull());
      if (api === "/pulls" && state.downstream) return json([pull(), { ...pull(), number:9, head:side(head,"topic"), base:side(head,"work") }]);
      if (api === "/pulls") return json(state.shared ? [pull(), { ...pull(), number: 9 }] : [pull()]);
      if (api.startsWith("/branches/")) return json({ name: api.slice(10), protected: false, commit: { sha: api.endsWith("/work") ? head : base } });
      if (api === "/git/commits/" + merge) return json({ sha: merge, parents: [{ sha: base }, { sha: head }], tree: { sha: tree } });
      if (api === "/git/commits/" + head) return json({ sha: head, tree: { sha: tree }, message: "fix: scope [skip ci]" });
      if (api.startsWith("/rules/branches/")) return json(state.rules);
      if (api === "/actions/workflows") return json({ total_count: 1, workflows: [{ id: 5, path: workflow, state: "active" }] });
      if (api === "/actions/runs") return json({ total_count: state.observed ? 1 : 0, workflow_runs: state.observed ?
        [{ id: 52, path: workflow, workflow_id: 5, event: "pull_request", head_sha: head, run_attempt: state.attempt,
          pull_requests: [{ number: 8, base: { sha: base }, head: { sha: head } }], status: "completed", conclusion: state.status }] : [] });
      if (api === "/actions/runs/52/attempts/1/jobs") return json({ total_count: 1, jobs: [{ name: "build", run_id: 52, run_attempt: 1, head_sha: head,
        check_run_url: "https://api.github.com/repos/studio/game/check-runs/76", status: "completed", conclusion: state.status }] });
      if (api === "/check-runs/76") return json({ id: 76, app: { id: state.provider }, name: "build", head_sha: head,
        status: "completed", conclusion: state.status });
      throw Error("unexpected API " + api);
    }
  };
  return { view, state, deps };
}

test("GitHub readiness rechecks signed inputs and adopts a manual readiness transition", async () => {
  const { observeReadyGitHub } = await load();
  const { view, state, deps } = fixture();
  assert.equal((await observeReadyGitHub(view, deps)).draft, true);
  state.draft = false;
  assert.equal((await observeReadyGitHub(view, deps)).draft, false);
  assert.equal(view.draft, true);
});

test("GitHub readiness blocks changed definitions, stale base, unknown merge, new requirements and shared heads", async () => {
  const { observeReadyGitHub } = await load();
  for (const change of [{ yaml: definition.replace("[pull_request]", "[pull_request_target]") },
    { yaml: definition.replace("[pull_request]", "{pull_request: {types: [ready_for_review]}}") },
    { moved: true }, { mergeable: null }, { shared: true }, { rules: [{ type: "required_status_checks",
      parameters: { required_status_checks: [{ context: "integration", integration_id: 45 }] } }] }]) {
    const { view, state, deps } = fixture();
    Object.assign(state, change);
    await assert.rejects(observeReadyGitHub(view, deps));
  }
});

test("GitHub readiness rejects unknown runs, duplicate attempts, provider drift and stale success", async () => {
  const { observeReadyGitHub } = await load();
  const { view, state, deps } = fixture();
  state.observed = true;
  state.draft = false;
  await assert.rejects(observeReadyGitHub(view, deps));
  view.runs = [{ id: "52", head, base, mergeHead: merge, provider: "123", attempt: 1,
    workflow, event: "pull_request", action: "ready_for_review", checks: { build: "success" } }];
  assert.equal((await observeReadyGitHub(view, deps)).runs.length, 1);
  state.provider = 456;
  await assert.rejects(observeReadyGitHub(view, deps));
  state.provider = 123;
  state.attempt = 2;
  await assert.rejects(observeReadyGitHub(view, deps));
  state.attempt = 1;
  state.status = "skipped";
  await assert.rejects(observeReadyGitHub(view, deps));
});

test("previous failed SHA on the same PR is retained separately and cannot block a repaired head", async () => {
  const { observeReadyGitHub } = await load();
  const { view, deps } = fixture();
  const send = deps.gh;
  const previous = "9".repeat(40);
  let linked = previous;
  deps.gh = async args => args[1].includes("/actions/runs?") ?
    JSON.stringify({ total_count: 1, workflow_runs: [{ id: 17, head_sha: previous,
      pull_requests: [{ number: 8, head: { sha: linked }, base: { sha: base } }], event: "pull_request",
      run_attempt: 1, status: "completed", conclusion: "failure" }] }) : send(args);
  assert.deepEqual((await observeReadyGitHub(view, deps)).runs, []);
  linked = head;
  await assert.rejects(observeReadyGitHub(view, deps), /17/);
});

test("a required app cannot be replaced by a same-named check on the chosen route", async () => {
  const { observeReadyGitHub } = await load();
  const { view, state, deps } = fixture();
  state.yaml = definition.replace("[pull_request]", "[pull_request, workflow_dispatch]");
  state.rules = [{ type: "required_status_checks",
    parameters: { required_status_checks: [{ context: "build", integration_id: 456 }] } }];
  (view.mandatoryWorker as string[]).push("build");
  view.workflows.push({ ...view.workflows[0], provider: "456", event: "workflow_dispatch" });
  const read = deps.gh;
  deps.gh = async args => args[1].includes("/rules/branches/work") ? "[]" : read(args);
  await assert.rejects(observeReadyGitHub(view, deps), /required check/);
});

test("requalification retains earlier PR runs without adopting the previous base", async () => {
  const { observeReadyGitHub } = await load();
  const { view, deps } = fixture();
  const send = deps.gh;
  let prior = "8".repeat(40);
  deps.gh = async args => args[1].includes("/actions/runs?") ?
    JSON.stringify({ total_count: 1, workflow_runs: [{ id: 18, head_sha: head,
      pull_requests: [{ number: 8, head: { sha: head }, base: { sha: prior } }], event: "pull_request",
      run_attempt: 1, status: "completed", conclusion: "failure" }] }) : send(args);
  assert.deepEqual((await observeReadyGitHub(view, deps)).runs, []);
  prior = base;
  await assert.rejects(observeReadyGitHub(view, deps), /18/);
});

test("GitHub readiness confirms the test merge tree and both parents independently", async () => {
  const { observeReadyGitHub } = await load();
  for (const changed of [{ tree: { sha: base } }, { parents: [{ sha: head }, { sha: base }] }, { sha: base }]) {
    const { view, deps } = fixture();
    const send = deps.gh;
    deps.gh = async args => args[1].endsWith("/git/commits/" + merge) ?
      JSON.stringify({ ...JSON.parse(await send(args)), ...changed }) : send(args);
    await assert.rejects(observeReadyGitHub(view, deps), /proposed merge/);
  }
});
test("GitHub readiness holds unseen branch protections or branch movement after PR inspection", async () => {
  const { observeReadyGitHub } = await load();
  for (const changed of [{ protected: true }, { commit: { sha: tree } }]) {
    const { view, deps } = fixture();
    const send = deps.gh;
    deps.gh = async args => args[1].endsWith("/game/branches/target") ?
      JSON.stringify({ ...JSON.parse(await send(args)), ...changed }) : send(args);
    await assert.rejects(observeReadyGitHub(view, deps), /branch/);
  }
});
test("GitHub readiness holds an unmapped secondary workflow chain", async () => {
  const { observeReadyGitHub } = await load();
  const { view, state, deps } = fixture();
  state.yaml = "on: {pull_request: {}, workflow_run: {workflows: [other], types: [completed]}}";
  await assert.rejects(observeReadyGitHub(view, deps), /workflow_run/);
});

test("GitHub readiness accounts for classic protection and pins its required app", async () => {
  const { observeReadyGitHub } = await load();
  const { view, deps } = fixture();
  const send = deps.gh;
  let provider = 123;
  deps.gh = async args => {
    if (args[1].endsWith("/game/branches/target")) return JSON.stringify({ ...JSON.parse(await send(args)), protected: true });
    if (args[1].endsWith("/game/branches/target/protection")) return JSON.stringify({
      required_status_checks: { contexts: ["build"], checks: [{context: "build", app_id: provider}] }
    });
    return send(args);
  };
  (view.mandatoryWorker as string[]).push("build");
  assert.equal((await observeReadyGitHub(view, deps)).requiredProviders?.build, "123");
  provider = 321;
  await assert.rejects(observeReadyGitHub(view, deps), /required check/);
});

test("GitHub readiness cannot reuse a settled draft observation after manual transition", async () => {
  const { observeReadyGitHub } = await load();
  const { view, state, deps } = fixture();
  state.draft = false;
  const changed = await observeReadyGitHub(view, deps);
  assert.equal(changed.draft, false);
  assert.equal(changed.deliverySettled, false);
  view.draft = false;
  assert.equal((await observeReadyGitHub(view, deps)).deliverySettled, true);
});

test("GitHub readiness requires push and dispatch coverage on the exact source branch", async () => {
  const { observeReadyGitHub } = await load();
  for (const event of ["push", "workflow_dispatch"]) {
    const { view, state, deps } = fixture();
    state.observed = true;
    view.draft = state.draft = false;
    view.workflows[0].event = event;
    state.yaml = definition.replace("[pull_request]", "[" + event + "]");
    view.runs = [{ id: "52", head, base, mergeHead: merge, provider: "123", attempt: 1,
      workflow, event, action: event, checks: { build: "success" } }];
    const send = deps.gh;
    let source = "another";
    deps.gh = async args => {
      const reply = await send(args);
      if (!args[1].includes("/actions/runs?")) return reply;
      const data = JSON.parse(reply);
      Object.assign(data.workflow_runs[0], { event, head_branch: source, pull_requests: [] });
      return JSON.stringify(data);
    };
    await assert.rejects(observeReadyGitHub(view, deps), /source branch/);
    source = "work";
    assert.equal((await observeReadyGitHub(view, deps)).runs.length, 1);
  }
});

test("GitHub readiness distinguishes a protected ruleset-only branch from incomplete classic visibility", async () => {
  const { observeReadyGitHub } = await load();
  const { view, deps } = fixture();
  let checks: unknown[] = [];
  let rules = [{type:"deletion"}, {type:"non_fast_forward"}];
  const send = deps.gh;
  deps.gh = async args => {
    if (args[1].endsWith("/game/branches/target")) return JSON.stringify({ ...JSON.parse(await send(args)), protected: true,
      protection: { enabled: false, required_status_checks: { checks, contexts: [], enforcement_level: "off" } } });
    if (args[1].endsWith("/rules/branches/target")) return JSON.stringify(rules);
    if (args[1].endsWith("/game/branches/target/protection")) throw Error("Branch not protected");
    return send(args);
  };
  assert.equal((await observeReadyGitHub(view, deps)).draft,true);
  checks = [{context: "other", app_id: 123}];
  await assert.rejects(observeReadyGitHub(view, deps), /branch protection/);
  checks = [];
  rules = [];
  await assert.rejects(observeReadyGitHub(view, deps), /branch protection/);
});

for (const change of [{autoMerge:undefined},{autoMerge:{enabled_by:"other"}},{downstream:true}]) {
  test("readiness refuses auto-merge or additional synchronized PR "+JSON.stringify(change), async()=>{
    const {observeReadyGitHub}=await load();
    const {view,state,deps}=fixture();
    Object.assign(state,change);
    await assert.rejects(observeReadyGitHub(view,deps));
  });
}
