import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import type { LifecycleStore, Run } from "../src/lifecycle.js";
import { archiveTaskEvidence } from "../src/task-evidence-archive.js";
import { git } from "../src/workspace.js";

test("the configured local archive verifies exact registered bytes without changing an authored dirty checkout", async t => {
  const scratch = path.resolve(import.meta.dirname, "..", "Temp", "automation-scratch");
  await mkdir(scratch, { recursive: true });
  const temporary = await realpath(scratch);
  const root = await mkdtemp(path.join(temporary, "captain-local-proof-archive-"));
  t.after(async () => {
    assert.equal(path.dirname(await realpath(root)), temporary);
    assert.match(path.basename(root), /^captain-local-proof-archive-[A-Za-z0-9]+$/);
    await rm(root, { recursive: true });
  });
  const repo = path.join(root, "repo"), checkout = path.join(root, "task"), data = path.join(root, "data");
  const archive = path.join(root, "reference");
  await mkdir(repo);
  await mkdir(data);
  await mkdir(archive);
  await git(["init", "--initial-branch=dev"], repo);
  await writeFile(path.join(repo, "AUTHORED.txt"), "original\n");
  await writeFile(path.join(repo, ".gitignore"), "proof/\n");
  await git(["add", "--", "AUTHORED.txt", ".gitignore"], repo);
  await git(["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid",
    "-c", "commit.gpgsign=false", "commit", "-m", "Synthetic archive fixture"], repo);
  const head = await git(["rev-parse", "HEAD"], repo);
  await git(["worktree", "add", "-b", "captain/local", checkout, head], repo);
  await writeFile(path.join(checkout, "AUTHORED.txt"), "unpublished user edit\n");
  await mkdir(path.join(checkout, "proof"));
  const payload = Buffer.from("required local proof\n");
  const original = path.join(checkout, "proof", "known.txt");
  await writeFile(original, payload);
  const run = { intentId: "intent-local", runId: "run-local", sessionId: "session-owner",
    baseHead: head, branch: "captain/local", projectRoot: repo, worktreePath: checkout,
    commonGitDir: await git(["rev-parse", "--path-format=absolute", "--git-common-dir"], checkout),
    gitDir: await git(["rev-parse", "--path-format=absolute", "--git-dir"], checkout),
    policy: { retainedStorage: { referencePaths: ["proof/known.txt"] } },
  } as unknown as Run;
  const store = { draftPublicationRun: async () => run } as unknown as LifecycleStore;
  const selected = { sourcePath: "proof/known.txt", sha256: createHash("sha256").update(payload).digest("hex"), byteLength: payload.length };
  const args = { intentId: run.intentId, sessionId: run.sessionId, captures: [selected] };
  const result = await archiveTaskEvidence(data, store, args, archive);
  assert.equal(result.state, "archive-verified");
  assert.ok("receipt" in result);
  assert.equal(result.archivedBytes, payload.length);
  assert.equal((await archiveTaskEvidence(data, store, args, archive)).state, "archive-verified");
  assert.equal((await readFile(path.join(checkout, "AUTHORED.txt"), "utf8")), "unpublished user edit\n");
  assert.deepEqual(await readFile(original), payload);
  await assert.rejects(() => archiveTaskEvidence(data, store, { ...args, captures: [{ ...selected, sourcePath: "AUTHORED.txt" }] }, archive),
    /captured archive policy/);
});
