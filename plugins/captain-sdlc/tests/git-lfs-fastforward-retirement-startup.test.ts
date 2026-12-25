import assert from "node:assert/strict";
import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { recordExternalRetirement } from "../src/external-retirement.js";
import { LifecycleStore } from "../src/lifecycle.js";
import { captainBegin, captainIssueIntent } from "../src/server.js";
import { recordUserAuthorizations } from "../src/user-authorization.js";
import { ensureWorktree, loadPolicy, repositoryIdentity } from "../src/workspace.js";
import { git, newAsset, ok, fixture, interruptOnce } from "./fixtures/git-lfs-fastforward.js";

// Native Git and signed recovery checks can take several minutes on hosted Windows workers.
for (const scenario of ["a shared archive scope", "distinct external proof", "disjoint approved proof"] as const) test(`paired startup preserves the source and reconciles signed LFS retirement with ${scenario}`, { timeout: 420_000 }, async t => {
  const managedProof = scenario === "disjoint approved proof" ? "artifacts/managed-proof.json" : undefined;
  const f = await fixture(t, false, false, true, managedProof, "single-asset");
  assert.equal(await git(f.source, "diff", "--name-only", f.oldHead, f.newHead), "assets/changed.uasset",
    "paired startup should isolate recovery of one hydrated LFS change");
  const externalEvidence = scenario !== "a shared archive scope";
  const externalProof = "artifacts/external-proof.json", proofBytes = "distinct signed external proof\n";
  if (externalEvidence) {
    await mkdir(path.dirname(path.join(f.source, externalProof)));
    await writeFile(path.join(f.source, externalProof), proofBytes);
  }
  if (managedProof) await writeFile(path.join(f.source, managedProof), "distinct signed managed proof\n");
  const ready = await f.store.prep(f.args);
  const back = { merge_id: ready.merge_id, session_id: f.args.session_id };
  const interrupted = interruptOnce(f.store, "ref");
  await assert.rejects(f.store.back(back), /simulated interruption: ref/);
  assert.equal(interrupted(), true);
  const pending = await f.store.status(back);
  assert.equal(pending.state, "integrating");
  assert.ok(pending.lfs_fast_forward);
  assert.equal(await git(f.target, "rev-parse", "HEAD"), f.newHead);
  assert.deepEqual(await readFile(path.join(f.source, "assets", "changed.uasset")), newAsset);

  const scope = { source_worktree: f.source, source_head: f.newHead, target_worktree: f.target, target_branch: "main", integrated_head: f.newHead,
    ...(externalEvidence ? { evidence_paths: [externalProof] } : {}) };
  const [approval] = await recordUserAuthorizations(f.data, { projectRoot: f.target, sessionId: "operator", turnId: "approve-external-retirement",
    source: "UserPromptSubmit", prompt: `Approve external worktree retirement ${JSON.stringify(scope)}` });
  assert.ok(approval);
  const externalRequest = { ...scope, authorization_id: approval.id };
  const recorded = await recordExternalRetirement(f.data, externalRequest);
  const start = async (tag: string) => {
    const lifecycle = new LifecycleStore(f.data, async () => ok);
    const objective = "Implement an independent fixture task";
    const intent = await captainIssueIntent(lifecycle, { session_id: `new-lfs-task-${tag}`, turn_id: "start", project_root: f.target, prompt: objective });
    return captainBegin(lifecycle, { intent_id: intent.intent_id, objective, project_root: f.target },
      { ensureWorktree, repositoryIdentity, loadPolicy, storageDataRoot: f.data });
  };
  const first = await start("first");
  assert.equal(first.status, "running");
  const managed = await f.store.status(back);
  assert.equal(managed.state, "merged", "external retirement removed the source needed to reconcile the signed LFS journal");
  const blocked = (first as Record<string, unknown>).external_retirement_recovery as Array<{ operation_id: string; state: string; reason: string }>;
  assert.equal(blocked[0].operation_id, recorded.operation_id);
  assert.equal(blocked[0].state, "blocked");
  assert.match(blocked[0].reason, /still needs this checkout/);
  assert.deepEqual(await readFile(path.join(f.target, "assets", "changed.uasset")), newAsset);
  assert.equal(await git(f.target, "rev-parse", "HEAD"), f.newHead);
  if (externalEvidence) assert.equal(await readFile(path.join(f.source, externalProof), "utf8"), proofBytes,
    "managed integration retired the distinct proof before external cleanup could archive it");
  const recovered = await start("later");
  const results = (recovered as Record<string, unknown>).external_retirement_recovery as Array<{ operation_id: string; state: string; reason?: string }>;
  assert.equal(results[0].operation_id, recorded.operation_id);
  if (managedProof) {
    assert.equal(results[0].state, "blocked");
    assert.match(results[0].reason ?? "", /managed-proof\.json outside the external retirement approval/);
    assert.match((await f.store.status(back)).cleanup?.retained_worktrees[0]?.reason ?? "", /signed external retirement .* exact destination and evidence/i);
    assert.equal(await git(f.source, "rev-parse", "HEAD"), f.newHead);
    assert.equal(await readFile(path.join(f.source, managedProof), "utf8"), "distinct signed managed proof\n");
    assert.equal(await readFile(path.join(f.source, externalProof), "utf8"), proofBytes);
    return;
  }
  assert.equal(results[0].state, "complete", results[0].reason);
  const closed = await recordExternalRetirement(f.data, externalRequest);
  assert.deepEqual(closed, { operation_id: recorded.operation_id, state: "complete" });
  if (externalEvidence) {
    const evidenceRoot = path.join(f.data, "worktree-evidence");
    const [archive] = await readdir(evidenceRoot);
    assert.equal(await readFile(path.join(evidenceRoot, archive, externalProof), "utf8"), proofBytes);
  }
  await assert.rejects(stat(f.source), { code: "ENOENT" });
  const idle = await start("idle");
  assert.equal((idle as Record<string, unknown>).external_retirement_recovery, undefined);
});
