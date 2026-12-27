import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { reserveTaskEvidenceBytes } from "../src/task-evidence-budget.js";

test("concurrent staging cannot exceed a task budget, and a fresh process reuses the authorized reservation", async t => {
  const temporary = await realpath(tmpdir());
  const root = await mkdtemp(path.join(temporary, "captain-evidence-budget-"));
  t.after(async () => {
    assert.equal(path.dirname(await realpath(root)), temporary);
    assert.match(path.basename(root), /^captain-evidence-budget-[A-Za-z0-9]+$/);
    await rm(root, { recursive: true });
  });
  const task = "a".repeat(64), left = "b".repeat(64), right = "c".repeat(64);
  const requests = await Promise.all([left, right].map(id =>
    reserveTaskEvidenceBytes(root, { task, selection: id, bytes: 60, limit: 100 })));
  const winner = requests.find(request => request.state === "reserved");
  assert.ok(winner);
  assert.equal(requests.filter(request => request.state === "reserved").length, 1);
  assert.equal(requests.filter(request => request.state === "blocked").length, 1);
  const reused = await reserveTaskEvidenceBytes(root, { task, selection: winner.selection, bytes: 60, limit: 100 });
  assert.equal(reused.state, "reserved");
  assert.equal(reused.retainedBytes, 60);
  assert.equal(reused.selection, winner.selection);
  await assert.rejects(() => reserveTaskEvidenceBytes(root, { task, selection: winner.selection, bytes: 50, limit: 100 }), /changed its bytes/);
  const added = await reserveTaskEvidenceBytes(root, { task, selection: "d".repeat(64), bytes: 30, limit: 100 });
  assert.equal(added.state, "reserved");
  assert.equal((await reserveTaskEvidenceBytes(root, { task, selection: winner.selection, bytes: 60, limit: 100 })).retainedBytes, 90);
});
