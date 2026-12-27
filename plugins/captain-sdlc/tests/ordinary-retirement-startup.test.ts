import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { access, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { acquireAuthorizedLease, readAuthorizedLeaseSnapshotReadOnly, readAuthorizedReadOnly, writeAuthorized } from "../src/authority.js";
import { finishOrdinaryActivity, markOrdinaryActive } from "../src/storage-activity.js";
import { runStorageCommand } from "../src/storage-cli.js";
import { readWorktreeRegistration, storageRegistrationId } from "../src/worktree-storage.js";
import { git, assertWorktreeBinding } from "../src/workspace.js";
import { stoppedOwnerPid } from "./fixtures/stopped-owner.js";

for (const scenario of ["released", "active", "replacement", "same task", "pending same task"] as const) {
test(`ordinary startup protects ownership and resumes signed retirement: ${scenario}`, async t => {
  const temp = path.resolve(os.tmpdir());
  const root = await mkdtemp(path.join(temp, "captain-ordinary-retirement-"));
  t.after(async () => {
    assert.equal(path.dirname(root), temp);
    assert.ok(path.basename(root).startsWith("captain-ordinary-retirement-"));
    await rm(root, { recursive: true });
  });
  const commit = (cwd: string, subject: string) =>
    git(["-c", "user.name=Captain Test", "-c", "user.email=captain@example.invalid", "commit", "-m", subject], cwd);
  await git(["init", "-b", "main"], root);
  await writeFile(path.join(root, ".gitignore"), "/.captain-sdlc/storage-authority/\n/.captain-sdlc/worktrees/\n");
  await git(["add", ".gitignore"], root);
  await commit(root, "base");
  const created = await runStorageCommand(["create", "--project", root, "--task", "completed"]);
  const source = String(created.worktree_path), dataRoot = String(created.storage_authority);
  const sourceBefore = await assertWorktreeBinding(source);
  const registration = (await readWorktreeRegistration(dataRoot, sourceBefore.commonGitDir, source))!;
  await writeFile(path.join(source, "task.txt"), "change\n");
  await git(["add", "task.txt"], source);
  await commit(source, "task change");
  const head = await git(["rev-parse", "HEAD"], source);
  await git(["merge", "--ff-only", head], root);
  const target = await assertWorktreeBinding(root);
  const registration_id = storageRegistrationId(registration.common_git_dir, source);
  const hash = (text: string) => createHash("sha256").update(text).digest("hex");
  const leaseId = hash(`${path.resolve(registration.common_git_dir)}\0refs/heads/${registration.branch}`.toLowerCase());
  const claim = await readAuthorizedLeaseSnapshotReadOnly(dataRoot, leaseId);
  assert.ok(claim?.state === "held" && claim.revision !== null);
  const generation = hash(JSON.stringify({ leaseId, revision: claim.revision, state: "held", payload: claim.payload }));
  await writeAuthorized(dataRoot, "ordinary-worktree-completions", registration_id, {
    schema_version: 1,
    registration_id,
    worktree_path: source,
    branch: registration.branch,
    git_dir: registration.git_dir,
    head,
    evidence_paths: [],
    retirement_target: target,
    activity_generation: { revision: claim.revision, generation }
  });
  if (scenario !== "active" && scenario !== "pending same task") await finishOrdinaryActivity(dataRoot, registration);
  if (scenario === "replacement") await markOrdinaryActive(dataRoot, registration);

  if (scenario === "pending same task") {
    await assert.rejects(runStorageCommand(["resume", "--worktree", source]), /pending.*retirement/i);
  } else if (scenario === "same task") {
    await assert.rejects(runStorageCommand(["create", "--project", root, "--task", "completed", "--base", sourceBefore.head]),
      /target branch ref binding diverged/);
    const resumed = await runStorageCommand(["resume", "--worktree", source]);
    assert.equal(resumed.worktree_path, source);
  } else {
    const unrelated = await runStorageCommand(["create", "--project", root, "--task", "unrelated"]);
    await access(String(unrelated.worktree_path));
  }
  if (scenario === "same task" || scenario === "pending same task" || scenario === "replacement") await access(source);
  else await assert.rejects(access(source), { code: "ENOENT" });
  assert.equal(await git(["rev-parse", "HEAD"], root), head);
  assert.equal(await git(["rev-parse", `refs/heads/${registration.branch}`], root), head);
});
}

async function pruningFixture(t: test.TestContext) {
  const temporary = path.resolve(os.tmpdir());
  const root = await mkdtemp(path.join(temporary, "captain-ordinary-pruning-"));
  t.after(async () => {
    assert.equal(path.dirname(root), temporary);
    assert.match(path.basename(root), /^captain-ordinary-pruning-/);
    await rm(root, { recursive: true });
  });
  const commit = (cwd: string, subject: string) =>
    git(["-c", "user.name=Captain Test", "-c", "user.email=captain@example.invalid", "commit", "-m", subject], cwd);
  await git(["init", "-b", "main"], root);
  await writeFile(path.join(root, ".gitignore"), "/.captain-sdlc/storage-authority/\n/.captain-sdlc/worktrees/\n");
  await git(["add", ".gitignore"], root);
  await commit(root, "base");
  const created = await runStorageCommand(["create", "--project", root, "--task", "completed"]);
  const source = String(created.worktree_path), dataRoot = String(created.storage_authority);
  await writeFile(path.join(source, "task.txt"), "change\n");
  await git(["add", "task.txt"], source);
  await commit(source, "task change");
  const head = await git(["rev-parse", "HEAD"], source);
  await git(["merge", "--ff-only", head], root);
  return { root, source, head, dataRoot, binding: await assertWorktreeBinding(source), ref: "refs/heads/captain/completed",
    cleanup: ["cleanup", "--source", source, "--target", root] };
}

test("ordinary cleanup preserves its source ref unless local pruning is explicitly approved", async t => {
  const f = await pruningFixture(t);
  await runStorageCommand(f.cleanup);
  await assert.rejects(access(f.source), { code: "ENOENT" });
  assert.equal(await git(["rev-parse", f.ref], f.root), f.head);
});

test("ordinary local prune journals and removes only its exact clean integrated source", async t => {
  const f = await pruningFixture(t);
  await git(["branch", "unrelated"], f.root);
  const result = await runStorageCommand([...f.cleanup, "--prune-local-topic"]);
  assert.deepEqual(result.ref_retirement, { location: "local", ref: f.ref, expectedHead: f.head, state: "retired" });
  await assert.rejects(access(f.source), { code: "ENOENT" });
  await assert.rejects(git(["show-ref", "--verify", "--quiet", f.ref], f.root));
  assert.equal(await git(["rev-parse", "refs/heads/main"], f.root), f.head);
  assert.equal(await git(["rev-parse", "refs/heads/unrelated"], f.root), f.head);
  await git(["branch", "captain/completed/unrelated"], f.root);
  const retry = await runStorageCommand(f.cleanup);
  assert.deepEqual(retry.ref_retirement, result.ref_retirement);
  assert.equal(await git(["rev-parse", f.ref + "/unrelated"], f.root), f.head);
});

test("ordinary prune retains a blocked ref with hosted uncertainty and retries signed intent at startup", async t => {
  const f = await pruningFixture(t);
  await git(["remote", "add", "origin", "https://example.invalid/never-contact"], f.root);
  const blocked = await runStorageCommand([...f.cleanup, "--prune-local-topic"]);
  assert.equal((blocked.ref_retirement as { state: string }).state, "blocked");
  assert.equal(await git(["rev-parse", f.ref], f.root), f.head);
  await git(["remote", "remove", "origin"], f.root);
  const unrelated = await runStorageCommand(["create", "--project", f.root, "--task", "unrelated"]);
  await access(String(unrelated.worktree_path));
  await assert.rejects(git(["show-ref", "--verify", "--quiet", f.ref], f.root));
});

test("ordinary prune preserves exact source refs with signed worktree dependents and later source advancement", async t => {
  const f = await pruningFixture(t);
  const dependent = await runStorageCommand(["create", "--project", f.source, "--task", "dependent"]);
  const blocked = await runStorageCommand([...f.cleanup, "--prune-local-topic"]);
  assert.equal((blocked.ref_retirement as { state: string }).state, "blocked");
  assert.equal(await git(["rev-parse", f.ref], f.root), f.head);
  await access(String(dependent.worktree_path));
  const initial = await git(["rev-parse", f.head + "^"], f.root);
  await git(["update-ref", f.ref, initial, f.head], f.root);
  const retried = await runStorageCommand(f.cleanup);
  assert.equal((retried.ref_retirement as { state: string }).state, "blocked");
  assert.equal(await git(["rev-parse", f.ref], f.root), initial);
});

test("ordinary prune reports a changed source head after a blocked attempt", async t => {
  const f = await pruningFixture(t);
  await git(["remote", "add", "origin", "https://example.invalid/never-contact"], f.root);
  await runStorageCommand([...f.cleanup, "--prune-local-topic"]);
  await git(["remote", "remove", "origin"], f.root);
  const earlier = await git(["rev-parse", f.head + "^"], f.root);
  await git(["update-ref", f.ref, earlier, f.head], f.root);
  const retry = await runStorageCommand(f.cleanup);
  assert.deepEqual(retry.ref_retirement, { location: "local", ref: f.ref, expectedHead: f.head,
    state: "blocked", reason: "head-changed", observedHead: earlier });
  assert.equal(await git(["rev-parse", f.ref], f.root), earlier);
});

test("ordinary startup releases its positively stopped pruning lease after the signed receipt", async t => {
  const f = await pruningFixture(t);
  const first = await runStorageCommand([...f.cleanup, "--prune-local-topic"]);
  assert.equal((first.ref_retirement as { state: string }).state, "retired");
  const registration_id = storageRegistrationId(f.binding.commonGitDir, f.source);
  const record = await readAuthorizedReadOnly<Record<string, unknown>>(f.dataRoot, "ordinary-worktree-completions", registration_id);
  const { local_ref_receipt: receipt, ...approvedBinding } = record;
  assert.deepEqual(receipt, first.ref_retirement);
  const hash = (value: string) => createHash("sha256").update(value).digest("hex");
  const leaseId = hash(`${path.resolve(f.binding.commonGitDir)}\0${f.ref}`.toLowerCase());
  const ownerPid = await stoppedOwnerPid(t);
  assert.ok(ownerPid);
  const payload = { intentId: "ordinary-" + registration_id, leaseToken: randomUUID(),
    operation: "ordinary-topic-retirement", registration_id, worktree_path: f.source,
    git_dir: f.binding.gitDir, approval: hash(JSON.stringify(approvedBinding)), ownerHost: os.hostname(), ownerPid };
  await acquireAuthorizedLease(f.dataRoot, leaseId, payload);
  const unrelated = await runStorageCommand(["create", "--project", f.root, "--task", "unrelated"]);
  await access(String(unrelated.worktree_path));
  assert.equal((await readAuthorizedLeaseSnapshotReadOnly(f.dataRoot, leaseId))?.state, "released",
    JSON.stringify(unrelated.retirement_recovery));
  assert.deepEqual(await readAuthorizedReadOnly(f.dataRoot, "ordinary-worktree-completions", registration_id), record);
});
