import { existsSync } from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

const head = "1".repeat(40), base = "2".repeat(40), tree = "3".repeat(40);
const input = {
  repository: { id: 101, fullName: "studio/game" },
  sourceRef: "refs/heads/captain/task", targetRef: "refs/heads/feat/game",
  sourceHead: head, targetHead: base, expectedRemoteHead: head, effect: "create" as const
};
const load = async () => {
  assert.ok(existsSync(new URL("../src/draft-actions.ts", import.meta.url)), "Expected the draft workflow inspection and run readback adapter");
  return import("../src/draft-actions.js");
};
function fixture() {
  const calls: string[] = [];
  const state = {
    yaml: "on: [pull_request, push]", message: "feat(game): checkpoint [skip ci]", rules: [] as unknown[],
    existing: true, second: false, opened: false, polls: 0, late: false, unknown: false, truncated: false, drift: false
  };
  const blob = () => createHash("sha1").update("blob " + Buffer.byteLength(state.yaml) + "\0" + state.yaml).digest("hex");
  const side = (ref: string, sha: string) => ({ ref, sha, repo: { id: 101, full_name: "studio/game" } });
  const pull = () => ({ number: 7, state: "open", draft: true, html_url: "https://github.com/studio/game/pull/7",
    head: side("captain/task", head), base: side("feat/game", base) });
  const deps = {
    async git(args: string[]) {
      const [cmd] = args;
      if (cmd === "ls-tree") assert.ok(args.includes("--full-tree"), "inspect root even from package directory");
      if (cmd === "ls-tree") return "100644 blob " + blob() + "\t.github/workflows/test.yml\0";
      if (cmd === "cat-file") return state.yaml;
      if (cmd === "rev-list") return head;
      if (cmd === "rev-parse") return tree;
      if (cmd === "show") return state.message;
      if (cmd === "merge-base") return base;
      throw Error("unexpected Git " + cmd);
    },
    async gh([cmd, path, ...extra]: string[]) {
      assert.equal(cmd, "api");
      assert.deepEqual(extra, []);
      assert.ok(path.startsWith("repos/studio/game"));
      calls.push(path);
      const api = path.slice("repos/studio/game".length).split("?")[0];
      const json = JSON.stringify;
      if (!api) return json({ id: 101, full_name: "studio/game", default_branch: "main" });
      if (api.startsWith("/branches/")) {
        const name = decodeURIComponent(api.slice(10));
        return json({ name, protected: false, commit: { sha: name === "captain/task" ? head : state.drift ? tree : base } });
      }
      if (api.startsWith("/rules/branches/")) return json(state.rules);
      if (api.startsWith("/git/matching-refs/")) return json(state.existing ? [{ ref: input.sourceRef, object: { sha: head } }] : []);
      if (api === "/pulls") return json([...(state.opened ? [pull()] : []),
        ...(state.second ? [{ ...pull(), number: 8, base: side("main", base) }] : [])]);
      if (api === "/actions/workflows") return json({ total_count: 1, workflows: [
        { path: ".github/workflows/test.yml", state: "active", id: 3 }] });
      if (api === "/actions/runs") {
        if (state.unknown) throw Error("offline");
        state.polls++;
        const rows = state.late && state.polls >= 3 ? [
          { id: 44, head_sha: tree, event: "pull_request", head_branch: "captain/task",
            pull_requests: [{ number: 7 }], status: "completed", conclusion: "skipped" }] : [];
        return json({ total_count: state.truncated ? 105 : rows.length, workflow_runs: rows });
      }
      if (api === "/git/commits/" + head) return json({ sha: head, tree: { sha: tree } });
      throw Error("unexpected REST " + api);
    },
    sleep: async (_ms: number) => {}
  };
  return { state, deps, calls };
}

test("draft actions inspect the final outgoing head, even on an upgraded repository", async () => {
  const { beforeDraftWrite } = await load();
  const { state, deps } = fixture();
  state.existing = false;
  const push = { ...input, expectedRemoteHead: null, effect: "push" };
  const receipt = await beforeDraftWrite(push, deps);
  assert.equal(receipt.marked, true);
  assert.equal(receipt.tree, tree);
  state.message = "feat(game): unmarked latest checkpoint";
  await assert.rejects(beforeDraftWrite(push, deps), /skip ci/i);
  state.yaml = "on:\n  push:\n    branches: [main]\n  pull_request:\n    branches: [release]";
  assert.equal((await beforeDraftWrite(push, deps)).marked, false);
});

test("new create and pull_request_target events cannot be suppressed by a marker", async () => {
  const { beforeDraftWrite } = await load();
  const { state, deps } = fixture();
  state.existing = false;
  state.yaml = "on: [create, push]";
  await assert.rejects(beforeDraftWrite({ ...input, expectedRemoteHead: null, effect: "push" }, deps), /test.yml.*create/);
  state.existing = true;
  state.yaml = "on:\n  pull_request_target:\n    types: [opened]";
  await assert.rejects(beforeDraftWrite(input, deps), /test.yml.*pull_request_target/);
  state.yaml = "on: [";
  await assert.rejects(beforeDraftWrite(input, deps));
});

test("draft writes hold unknown workflow coverage, stale refs, rules, shared PRs and incomplete history", async () => {
  const { beforeDraftWrite } = await load();
  for (const change of [{ unknown: true }, { drift: true }, { rules: [{ type: "update" }] },
    { second: true }, { truncated: true }, { opened: true }]) {
    const { state, deps } = fixture();
    Object.assign(state, change);
    await assert.rejects(beforeDraftWrite(input, deps));
  }
});

test("draft readback reconciles a lost reply and catches delayed skipped runs even at a different SHA", async () => {
  const { beforeDraftWrite, afterDraftWrite } = await load();
  for (const late of [false, true]) {
    const { state, deps } = fixture();
    const baseline = await beforeDraftWrite(input, deps);
    state.opened = true;
    state.late = late;
    const result = afterDraftWrite(input, deps, JSON.parse(JSON.stringify(baseline)));
    if (late) await assert.rejects(result, /44/);
    else {
      const receipt = await result;
      assert.equal(receipt.verified, true);
      assert.equal(receipt.draft, true);
      assert.equal(receipt.sourceHead, head);
      assert.equal(receipt.targetHead, base);
      assert.equal(receipt.pullNumber, 7);
      assert.deepEqual(receipt.runIds, []);
      assert.ok(state.polls >= 3);
    }
  }
});

test("metadata operations check edited and issue_comment triggers independently", async () => {
  const { beforeDraftWrite } = await load();
  const { state, deps } = fixture();
  state.opened = true;
  state.yaml = "on: {pull_request_target: {types: [edited]}, issue_comment: {types: [created]}}";
  await assert.rejects(beforeDraftWrite({ ...input, pullNumber: 7, effect: "edit" }, deps), /pull_request_target/);
  await assert.rejects(beforeDraftWrite({ ...input, pullNumber: 7, effect: "comment" }, deps), /issue_comment/);
  state.yaml = "on: {pull_request_target: {types: [ready_for_review]}}";
  await beforeDraftWrite({ ...input, pullNumber: 7, effect: "edit" }, deps);
});

test("creating a missing feature ref at the verified base has no outgoing commit or draft synchronization", async () => {
  const { beforeDraftWrite } = await load();
  const { state, deps } = fixture();
  state.existing = false;
  state.message = "original target";
  state.yaml = "on: [pull_request_target]";
  const git = deps.git;
  deps.git = async args => args[0] === "rev-list" ? "" : git(args);
  const create = { ...input, sourceHead: base, expectedRemoteHead: null, effect: "push" };
  assert.equal((await beforeDraftWrite(create, deps)).marked, false);
  state.yaml = "on: [create]";
  await assert.rejects(beforeDraftWrite(create, deps), /test.yml.*create/);
});

test("push readback cannot lose an existing draft even without a caller-supplied PR number", async () => {
  const { beforeDraftWrite, afterDraftWrite } = await load();
  const { state, deps } = fixture();
  const push = { ...input, effect: "push", expectedRemoteHead: base };
  state.opened = true;
  const read = deps.gh;
  deps.gh = async args => {
    const result = await read(args);
    if (args[1].includes("/git/matching-refs/")) return result.replace(head, base);
    if (args[1].includes("/branches/captain") || args[1].includes("/pulls?")) return result.replace(head, base);
    return result;
  };
  const baseline = await beforeDraftWrite(push, deps);
  state.opened = false;
  deps.gh = read;
  await assert.rejects(afterDraftWrite(push, deps, baseline), /draft/i);
});

test("an unsuppressible opening holds the draft without blocking its independent task ref", async () => {
  const { beforeDraftWrite } = await load();
  const { state, deps } = fixture();
  state.existing = false;
  state.yaml = "on: {pull_request_target: {types: [opened]}}";
  await beforeDraftWrite({ ...input, effect: "push", expectedRemoteHead: null }, deps);
  state.existing = true;
  await assert.rejects(beforeDraftWrite(input, deps), /pull_request_target/);
});

test("draft observation rejects a new attempt behind an existing run ID", async () => {
  const { beforeDraftWrite, afterDraftWrite } = await load();
  const { state, deps } = fixture();
  const send = deps.gh;
  deps.gh = async args => args[1].includes("/actions/runs?") ?
    JSON.stringify({ total_count: 1, workflow_runs: [{ id: 37, event: "pull_request", head_sha: head,
      pull_requests: [{number: 7}], head_branch: "captain/task", status: "completed", run_attempt: state.opened ? 2 : 1 }] }) :
    send(args);
  const baseline = await beforeDraftWrite(input, deps);
  state.opened = true;
  await assert.rejects(afterDraftWrite(input, deps, baseline), /37/);
});

test("draft creation rejects an unsuppressible create trigger with branch filters it cannot honor", async () => {
  const { beforeDraftWrite } = await load();
  const { state, deps } = fixture();
  state.existing = false;
  state.yaml = "on: {create: {branches: [elsewhere]}}";
  await assert.rejects(beforeDraftWrite({ ...input, expectedRemoteHead: null, effect: "push" }, deps), /create/);
});
