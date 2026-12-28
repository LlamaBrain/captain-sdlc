import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { writeAuthorized } from "../src/authority.js";
import { LifecycleStore } from "../src/lifecycle.js";
import { MergeWorkflowStore } from "../src/merge-workflow.js";
import { commit, fixture, git, ok } from "./fixtures/merge-workflow.js";

const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

// November 15 DG format. Keep the v2 scope and nested hydration contract, not consumer data.
async function historicalTask(f: Awaited<ReturnType<typeof fixture>>) {
  const intentId = "completed-documentation", runId = "old-run", commonGitDir = path.join(f.target, ".git");
  const policy = { profile: "low", commands: { build: "trusted build" } };
  const baseHead = await git(f.target, "rev-parse", "HEAD");
  const sessionId = "historical-session", turnId = "historical-turn", recordedAt = "2026-11-15T00:00:00Z";
  const root = "Assets/Plugins";
  const scope = {
    expectedHead: baseHead, paths: ["README.md"], pathDigests: { "README.md": digest("readme") },
    recordedAt, sessionId, turnId, policySha256: digest(policy), captureMode: "existing_changes", schemaVersion: 2,
    verifiedUnityHydration: {
      schemaVersion: 1, provenance: "classification_time", capturedAt: recordedAt, primaryRoot: f.target,
      primaryHead: baseHead, commonGitDir, ignoreRevision: baseHead, roots: [root],
      ignoreSources: [{ root, path: ".gitignore", sha256: digest("ignore") }],
      entries: [{ path: root, kind: "directory", mode: 16877, size: 0 },
        { path: root + "/a.bin", kind: "file", mode: 33188, size: 1, sha256: digest("x"), trackedGitOid: "a".repeat(40) }],
    },
  };
  const start = {
    intentId, runId, revision: 0, schemaVersion: 1, operationToken: "operation", activationToken: "activation",
    sessionId, turnId, sessionLeaseId: "session", sessionLeaseToken: "token", taskId: "old-docs",
    objective: "Document Unity assets", projectRoot: f.target, commonGitDir, baseHead,
    worktreePath: path.join(f.target, ".captain-sdlc/worktrees/historical"), gitDir: path.join(commonGitDir, "worktrees/historical"),
    branch: "historical", profile: "low", visualRequired: false, policy, startedAt: recordedAt,
    phase: "tdd_red", status: "running", evidence: [],
  };
  const docs = { ...start, revision: 1, previousRevisionSha256: digest(start), phase: "implement",
    schemaVersion: 2, documentationScope: scope, evidence: [{ kind: "documentation_scope", ...scope }] };
  const done = { ...docs, revision: 2, previousRevisionSha256: digest(docs), phase: "complete", status: "green",
    sessionLeaseId: undefined, sessionLeaseToken: undefined };
  async function append<T extends { revision: number; previousRevisionSha256?: string }>(run: T) {
    const id = intentId + "-" + run.revision;
    await writeAuthorized(f.data, "run-revisions", id, run);
    await writeAuthorized(f.data, "run-watermarks", id, {
      schemaVersion: 1, intentId, runId, revision: run.revision, runSha256: digest(run),
      previousRevisionSha256: run.previousRevisionSha256,
    });
  }
  await append(start);
  await append(docs);
  return { intentId, commonGitDir, done, append };
}

test("supervisor accepts completed DG documentation for ownership without blocking another worker", async t => {
  const f = await fixture();
  t.after(() => rm(f.container, { recursive: true, force: true }));
  const h = await historicalTask(f);
  const script = "../skills/captain-supervisor/scripts/supervisor.mjs";
  const { refresh } = await import(script);
  const scope = { id: "historical", repositories: [f.target] };
  const reader = new LifecycleStore(f.data, async () => ok);
  assert.equal((await refresh(f.data, scope)).gaps, 1, "an active historical scope cannot be trusted");
  await h.append(h.done);
  await assert.rejects(reader.readHistoricalRun(h.intentId), /schema|unsupported/i);
  const peer = { ...h.done, intentId: "peer", runId: "peer-run", sessionId: "peer-session",
    revision: 0, schemaVersion: 1, previousRevisionSha256: undefined, documentationScope: undefined,
    status: "running", phase: "implement", branch: "peer", taskId: "peer", evidence: [] };
  await writeAuthorized(f.data, "run-revisions", "peer-0", peer);
  await writeAuthorized(f.data, "run-watermarks", "peer-0", {
    schemaVersion: 1, intentId: peer.intentId, runId: peer.runId, revision: 0, runSha256: digest(peer),
  });
  const report = await refresh(f.data, scope);
  assert.equal(report.gaps, 0);
  assert.equal(report.workers.find((w: any) => w.intentId === h.intentId).state, "completed");
  assert.equal(report.workers.find((w: any) => w.intentId === peer.intentId).dispatchBlocked, false);
  assert.deepEqual((await refresh(f.data, scope)).changed, []);
});

test("DG Merge Prep keeps the original operation and verifies historical hydration only for completed ownership", async t => {
  const f = await fixture();
  t.after(() => rm(f.container, { recursive: true, force: true }));
  await commit(f.source, "task.txt", "Stage 2\n");
  const h = await historicalTask(f), runner = async () => ok;
  const lifecycle = new LifecycleStore(f.data, runner);
  const merge = new MergeWorkflowStore(f.data, runner);
  await assert.rejects(merge.prep(f.args), /schema|unsupported/i);
  await assert.rejects(lifecycle.doctor(h.commonGitDir), /unsupported active run schema/i);
  const revisions = await readdir(path.join(f.data, "merge-revisions"));
  assert.equal(revisions.length, 1);
  const merge_id = revisions[0].replace(/-0\.json$/, "");
  const retained = { ...f.args, merge_id };
  const pending = await merge.status(retained);
  assert.equal(pending.state, "preparing");
  assert.equal(pending.operation_lease?.state, "released");
  await h.append(h.done);
  const snapshot = () => Promise.all(["run-revisions", "run-watermarks"].map(async bucket => {
    const dir = path.join(f.data, bucket);
    return Promise.all((await readdir(dir)).sort().map(async file => [file, await readFile(path.join(dir, file), "utf8")]));
  }));
  const before = await snapshot();
  const inventory = await lifecycle.doctor(h.commonGitDir);
  assert.deepEqual(inventory.activeRuns, []);
  assert.equal(inventory.coverage_gaps, undefined);
  await assert.rejects(lifecycle.readRuntimeCompatibleRun(h.intentId), /schema transition/);
  const target = await git(f.target, "rev-parse", "HEAD");
  const ready = await merge.prep(retained);
  assert.equal(ready.merge_id, merge_id);
  assert.equal(ready.state, "ready");
  assert.equal(await git(f.target, "rev-parse", "HEAD"), target);
  assert.deepEqual(await snapshot(), before);
  assert.equal((await merge.back(retained)).state, "merged");
});

test("historical ownership fails closed on an unrelated broken revision link", async t => {
  const f = await fixture();
  t.after(() => rm(f.container, { recursive: true, force: true }));
  const h = await historicalTask(f);
  await h.append({ ...h.done, previousRevisionSha256: "0".repeat(64) });
  await assert.rejects(new MergeWorkflowStore(f.data, async () => ok).prep(f.args), /revision binding|chain/);
});

test("historical inventory never repairs an absent watermark or accepts a damaged signature", async t => {
  const f = await fixture();
  t.after(() => rm(f.container, { recursive: true, force: true }));
  const h = await historicalTask(f), lifecycle = new LifecycleStore(f.data, async () => ok);
  await h.append(h.done);
  const mark = path.join(f.data, "run-watermarks", h.intentId + "-2.json");
  await rm(mark);
  await assert.rejects(lifecycle.doctor(h.commonGitDir), /ENOENT|watermark/);
  await assert.rejects(readFile(mark), { code: "ENOENT" });
  const diagnostic = await lifecycle.doctor(h.commonGitDir, "diagnostic");
  assert.equal(diagnostic.coverage_gaps?.[0].intent_id, h.intentId);
  const revision = path.join(f.data, "run-revisions", h.intentId + "-1.json");
  const damaged = (await readFile(revision, "utf8")).replace("Document Unity assets", "Changed objective");
  await writeFile(revision, damaged);
  await assert.rejects(lifecycle.doctor(h.commonGitDir), /signature|authentication|authority|integrity/i);
  assert.equal(await readFile(revision, "utf8"), damaged);
});
