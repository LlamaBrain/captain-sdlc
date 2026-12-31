import { existsSync } from "node:fs";
import { strict as assert } from "node:assert";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";

const load = async () => {
  assert.ok(existsSync(new URL("../src/draft-commit.ts", import.meta.url)), "Expected a governed same-tree candidate for draft publication and qualification");
  return import("../src/draft-commit.js");
};
const parent = "a".repeat(40), child = "c".repeat(40), tree = "b".repeat(40);
const selection = {
  task: "intent-existing", repository: { id: 123, fullName: "Fixture/game" },
  owner: "same-owner", ref: "refs/heads/task", base: "d".repeat(40),
  parent, tree, purpose: "suppress" as const,
};
async function fixture(t: TestContext) {
  const data = await mkdtemp(path.join(os.tmpdir(), "draft-child-"));
  t.after(() => rm(data, { recursive: true, force: true }));
  const state = { allowed: true, signed: true, issue: "", calls: 0, message: "", parent, tree, local: parent, remote: parent };
  const host = {
    async inspect() {
      return { ...selection, local: state.local, remote: state.remote,
        authorization: state.allowed ? "signed-grant" : null, eligible: true };
    },
    async sign(message: string) {
      state.calls++;
      state.message = message;
      return child;
    },
    async verify(head: string) {
      assert.equal(head, child);
      if (state.issue === "lost") { state.issue = ""; throw Error("verification offline"); }
      return { head, parents: [state.parent], tree: state.tree, signed: state.signed, message: state.message };
    },
  };
  return { data, host, state };
}

test("signed draft child is unique across replay and concurrent attempts without inherited proof", async t => {
  const { prepareDraftChild } = await load();
  const { data, host, state } = await fixture(t);
  const start = () => prepareDraftChild(data, selection, host);
  await Promise.allSettled([start(), start()]);
  const record = await start();
  assert.equal(state.calls, 1);
  assert.deepEqual([record.parent, record.head, record.tree], [parent, child, tree]);
  assert.equal(record.requiresVerification, true);
  assert.match(state.message, /\[skip ci\]/i);
  assert.equal(state.local, parent);
  state.allowed = false;
  await assert.rejects(start, /authority|permission|approval/i);
});

test("signed draft child recovers the same candidate after late verification and refuses altered input", async t => {
  const { prepareDraftChild } = await load();
  const { data, host, state } = await fixture(t);
  const start = () => prepareDraftChild(data, selection, host);
  state.issue = "lost";
  await assert.rejects(start);
  const record = await start();
  assert.equal(record.head, child);
  state.local = "e".repeat(40);
  await assert.rejects(start, /head|pin|drift/i);
  assert.equal(state.calls, 1);
});

test("signed draft child cannot replace a different tree, mismatched parent or unsigned result", async t => {
  const { prepareDraftChild } = await load();
  for (const mutation of [{ tree: child }, { signed: false }, { parent: tree }]) {
    const { data, host, state } = await fixture(t);
    Object.assign(state, mutation);
    await assert.rejects(() => prepareDraftChild(data, selection, host), /signature|signed|tree|parent/i);
    assert.equal(state.local, parent);
  }
});

test("signed integration candidate strips draft suppression and requires a fresh authorized purpose", async t => {
  const { prepareDraftChild } = await load();
  const { data, host, state } = await fixture(t);
  const integration = { ...selection, purpose: "integration" };
  await assert.rejects(() => prepareDraftChild(data, integration, host));
  assert.equal(state.calls, 0);
  const scoped = { ...host, inspect: async () => ({ ...await host.inspect(), purpose: "integration" }) };
  await prepareDraftChild(data, integration, scoped);
  assert.equal(state.calls, 1);
  assert.doesNotMatch(state.message, /\[skip ci\]/i);
});

