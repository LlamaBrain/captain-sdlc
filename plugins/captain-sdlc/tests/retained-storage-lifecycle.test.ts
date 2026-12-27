import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { access, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { promisify } from "node:util";
import { acquireAuthorizedLease, readAuthorizedLease, readAuthorizedReadOnly, releaseAuthorizedLease } from "../src/authority.js";
import { LifecycleStore, type GateRunner, type LifecycleHooks, type ProjectPolicy } from "../src/lifecycle.js";
import { captainBegin, captainResume } from "../src/server.js";
import { commitEvidence, ensureWorktree, loadPolicy, repositoryIdentity, sourceState } from "../src/workspace.js";
import type { RetainedLifecycleStorage } from "../src/lifecycle-storage.js";
import { createRetainedLifecycleStorage } from "../src/worktree-compaction-driver.js";
import { WorktreeCompaction } from "../src/worktree-compaction.js";
import { cleanupRegisteredWorktrees } from "../src/worktree-cleanup.js";
import { cloneRegistrationNamespace, measureManagedClone } from "../src/temporary-clone-inventory.js";
import { readWorktreeRegistration } from "../src/worktree-storage.js";

const exec = promisify(execFile);
const git = async (cwd: string, ...args: string[]) =>
  (await exec("git", ["--no-optional-locks", ...args], { cwd, windowsHide: true, encoding: "buffer" })).stdout;
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const status = (cwd: string) => git(cwd, "status", "--porcelain=v2", "-z", "--untracked-files=all");

async function fixture(testContext: TestContext, publish?: (cwd: string) => Promise<void>) {
  const temp = await realpath(tmpdir());
  const directory = await mkdtemp(path.join(temp, "captain-retained-"));
  const repo = path.join(directory, "repo"), dataRoot = path.join(directory, "authority");
  testContext.after(async () => {
    assert.equal(path.dirname(directory), temp);
    assert.match(path.basename(directory), /^captain-retained-/);
    await rm(directory, { recursive: true });
  });
  await mkdir(path.join(repo, ".captain-sdlc"), { recursive: true });
  await git(repo, "init", "-b", "main");
  await git(repo, "config", "user.name", "Captain Fixture");
  await git(repo, "config", "user.email", "captain@example.invalid");
  await git(repo, "config", "core.autocrlf", "false");
  const policy: ProjectPolicy = {
    profile: "low", visualRequired: false, commands: { ticket: "fixture ticket", build: "fixture build",
      "feature-smoke": "fixture smoke", "affected-regression": "fixture affected" },
    redGate: { expectedExitCodes: [1], outputPattern: "fixture ticket" },
    artifactPaths: { build: "build/active/current-proof.json" },
    outputRetention: { schema_version: 1, roots: { build: ["build/active"], ...(publish ? { ticket: ["build/ticket"] } : {}) } },
    retainedStorage: { schema_version: 1, budgetBytes: 12, producerManifests: publish ? { ticket: "build/ticket/manifest.json" } : {},
      protectedPaths: ["build/active/current-proof.json"] },
  };
  await writeFile(path.join(repo, ".captain-sdlc", "codex-policy.json"), JSON.stringify(policy));
  await writeFile(path.join(repo, ".gitignore"), "build/\n.captain-sdlc/worktrees/\n");
  await writeFile(path.join(repo, "notes.txt"), "base content\n");
  await writeFile(path.join(repo, "VERSION"), "1.0.0\n");
  await writeFile(path.join(repo, "CHANGELOG.md"), "# Changelog\n");
  await git(repo, "add", ".");
  await git(repo, "commit", "-m", "fixture base");
  const head = (await git(repo, "rev-parse", "HEAD")).toString().trim();
  const workspace = await ensureWorktree(repo, head, "retained-task", undefined, undefined, dataRoot);
  const worktree = workspace.worktreePath;
  let ticketCalls = 0;
  const runner: GateRunner = async (command, cwd) => {
    const exitCode = command === "fixture ticket" && ticketCalls++ === 0 ? 1 : 0;
    if (!exitCode && command === "fixture ticket") await publish?.(cwd);
    if (command === "fixture build") await writeFile(path.join(cwd, "build/active/current-proof.json"), "{\"fixture\":true}\n");
    return { exitCode, stdout: command, stderr: "" };
  };
  const setup = async (storage?: RetainedLifecycleStorage, hooks?: LifecycleHooks) => {
    const store = new LifecycleStore(dataRoot, runner, sourceState, { ...hooks, retainedStorage: storage });
    await store.markIntent({ intentId: "retained-task", sessionId: "original", turnId: "turn1", projectRoot: repo, prompt: "Implement retained task" });
    const run = await store.begin({ intentId: "retained-task", objective: "Implement retained task", policy, ...workspace });
    await store.recordRed(run.intentId);
    return { store, run };
  };
  return { setup, repo, dataRoot, worktree, workspace, runner };
}

test("checkpoint, pause and resume compact under the worktree fence while preserving exact dirty state", async t => {
  const f = await fixture(t);
  const calls: string[] = [];
  const adapter: RetainedLifecycleStorage = {
    pendingOwners: async () => [],
    compact: async ({ run, checkpoint, options, assertOwner }) => {
      await assertOwner();
      const lease = await readAuthorizedLease<{ intentId: string }>(f.dataRoot, digest(`worktree-mutation\0${run.runId}`));
      assert.equal(lease.intentId, run.intentId);
      assert.ok(options.protectedPaths.includes("build/active/current-proof.json"));
      assert.equal(options.budgetBytes, 12);
      calls.push(checkpoint);
      return { retainedBytes: 20, reclaimableBytes: 400, recoveredBytes: 2, budgetBytes: 12, overBudgetBytes: 8 };
    },
  };
  const { store, run } = await f.setup(adapter);
  calls.length = 0;
  await writeFile(path.join(f.worktree, "notes.txt"), "staged value\n");
  await git(f.worktree, "add", "notes.txt");
  await writeFile(path.join(f.worktree, "notes.txt"), "dirty value\r\n");
  await writeFile(path.join(f.worktree, "untracked.txt"), "local author work\n");
  const binding = path.join(f.workspace.gitDir, "index");
  const before = await Promise.all([readFile(binding), readFile(path.join(f.worktree, "notes.txt")), readFile(path.join(f.worktree, "untracked.txt")), status(f.worktree)]);
  const checkpoint = await store.runCheck(run.intentId, "ticket");
  assert.equal(checkpoint.storage_compaction?.recoveredBytes, 2);
  const paused = await store.pause(run.intentId, { summary: "Keeping local edits", nextSteps: ["Resume same worktree"] });
  assert.equal(paused.storage_compaction?.retainedBytes, 20);
  await store.markIntent({ intentId: "resume-retained", sessionId: "next", turnId: "turn2", projectRoot: f.repo, prompt: "Resume retained task", resumeOf: run.intentId });
  const resumed = await store.resume("resume-retained");
  assert.equal(resumed.storage_compaction?.reclaimableBytes, 400);
  assert.equal(resumed.worktreePath, f.worktree);
  assert.equal(resumed.phase, "implement");
  assert.deepEqual(calls, ["checkpoint", "pause", "resume"]);
  assert.deepEqual(await Promise.all([readFile(binding), readFile(path.join(f.worktree, "notes.txt")), readFile(path.join(f.worktree, "untracked.txt")), status(f.worktree)]), before);
});

test("automatic startup preserves a live client but can retry the same active worktree after exact stopped proof", async t => {
  const f = await fixture(t);
  let stopped = false, deliveries = 0;
  const adapter: RetainedLifecycleStorage = {
    pendingOwners: async () => [{ ownerId: "retained-task", worktreePath: f.worktree }],
    compact: async ({ assertOwner }) => {
      await assertOwner();
      deliveries++;
      return { retainedBytes: 1, reclaimableBytes: 0, recoveredBytes: 1 };
    },
  };
  const { store, run } = await f.setup(adapter, {
    sessionOwner: async () => ({ pid: process.pid, host: hostname(), startedAt: "fixture-client" }),
    probeSessionOwner: async () => ({ state: stopped ? "stopped" : "live" }),
  });
  const [blocked] = await store.resumeRepositoryCompactions(run.commonGitDir);
  assert.match(blocked.report.blocker ?? "", /active owner|live/i);
  assert.equal(deliveries, 0);
  stopped = true;
  const [recovered] = await store.resumeRepositoryCompactions(run.commonGitDir);
  assert.equal(recovered.report.recoveredBytes, 1, JSON.stringify(recovered.report));
  assert.equal(deliveries, 1);
  const preserved = await store.status(run.intentId);
  assert.equal(preserved.status, "running");
  assert.equal(preserved.sessionId, run.sessionId);
  assert.equal(preserved.worktreePath, run.worktreePath);
});

test("blocking storage cannot turn pause into failure and unrelated Begin resumes only committed pending owner", async t => {
  const f = await fixture(t);
  let selected: string | undefined;
  const calls: string[] = [];
  const adapter: RetainedLifecycleStorage = {
    pendingOwners: async common => common === f.workspace.commonGitDir && selected ? [{ ownerId: selected, worktreePath: f.worktree }] : [],
    compact: async ({ run, checkpoint, assertOwner }) => {
      await assertOwner();
      calls.push(`${checkpoint}:${run.intentId}`);
      if (checkpoint === "pause") throw new Error("fixture archive requires operator input");
      return { retainedBytes: 21, reclaimableBytes: 8, recoveredBytes: 0 };
    },
  };
  const { store, run } = await f.setup(adapter);
  calls.length = 0;
  selected = run.intentId;
  const paused = await store.pause(run.intentId, { summary: "Retain authored work", nextSteps: ["Resume after request"] });
  assert.equal(paused.status, "paused");
  assert.match(paused.storage_compaction?.blocker ?? "", /archive requires operator input/);
  await store.markIntent({ intentId: "new-unrelated", sessionId: "another", turnId: "turn2", projectRoot: f.repo, prompt: "Implement unrelated feature" });
  const next = await captainBegin(store, { intent_id: "new-unrelated", objective: "Implement unrelated feature", project_root: f.repo },
    { repositoryIdentity, loadPolicy, ensureWorktree, storageDataRoot: f.dataRoot });
  assert.equal(next.status, "running");
  assert.deepEqual("compaction_recovery" in next ? next.compaction_recovery : undefined,
    { operations: [{ intentId: run.intentId, report: { retainedBytes: 21, reclaimableBytes: 8, recoveredBytes: 0 } }] });
  assert.deepEqual(calls, [`pause:${run.intentId}`, `startup:${run.intentId}`]);
  await access(f.worktree);
});

test("a concurrent worktree mutation blocks the checkpoint compactor and keeps its lease intact", async t => {
  const f = await fixture(t);
  let deliveries = 0;
  const adapter: RetainedLifecycleStorage = {
    pendingOwners: async () => [],
    compact: async () => { deliveries++; return { retainedBytes: 0, reclaimableBytes: 0, recoveredBytes: 0 }; },
  };
  const { store, run } = await f.setup(adapter);
  deliveries = 0;
  const id = digest(`worktree-mutation\0${run.runId}`), leaseToken = "fixture-foreign-generation";
  await acquireAuthorizedLease(f.dataRoot, id, { intentId: "other-owner", leaseToken, operation: "integration-worktree" });
  const paused = await store.pause(run.intentId, { summary: "Preserve active work", nextSteps: ["Retry after dependency exits"] });
  assert.match(paused.storage_compaction?.blocker ?? "", /active|leased|owned/i);
  assert.equal(deliveries, 0);
  assert.equal((await readAuthorizedLease<{ leaseToken: string }>(f.dataRoot, id)).leaseToken, leaseToken);
  await releaseAuthorizedLease(f.dataRoot, id, "other-owner", leaseToken);
});

test("a trusted producer registers only fresh Manifest files in its fixed slot and leaves older untracked bytes", async t => {
  const output = "build/ticket/payload.txt", local = "build/ticket/local.txt", manifest = "build/ticket/manifest.json";
  const f = await fixture(t, async cwd => {
    await writeFile(path.join(cwd, output), "generated\n");
    await writeFile(path.join(cwd, manifest), JSON.stringify({ schema_version: 1, files: [output, local] }));
  });
  const produced: unknown[] = [];
  const adapter: RetainedLifecycleStorage = {
    pendingOwners: async () => [],
    compact: async () => ({ retainedBytes: 0, reclaimableBytes: 0, recoveredBytes: 0 }),
    recordProduced: async ({ generation, assertOwner }) => { await assertOwner(); produced.push(generation); },
  };
  const { store, run } = await f.setup(adapter);
  await mkdir(path.dirname(path.join(f.worktree, local)), { recursive: true });
  await writeFile(path.join(f.worktree, local), "authored keep\n");
  const revision = (await store.status(run.intentId)).revision;
  await store.runCheck(run.intentId, "ticket");
  assert.equal(await readFile(path.join(f.worktree, local), "utf8"), "authored keep\n");
  assert.deepEqual(produced, [{ generationId: `${run.runId}-${revision}-ticket`, revision, scope: "ticket",
    files: [{ path: output, bytes: 10, sha256: digest("generated\n") }], producerSha256: digest("fixture ticket") }]);
});

test("real retained lifecycle reclaims only superseded output and resumes the dirty checkout", async t => {
  let next = 0;
  const f = await fixture(t, async cwd => {
    const output = `build/ticket/generated-${++next}.txt`;
    await mkdir(path.join(cwd, "build/ticket"), { recursive: true });
    await writeFile(path.join(cwd, output), "a".repeat(35));
    await writeFile(path.join(cwd, "build/ticket/manifest.json"), JSON.stringify({ schema_version: 1, files: [output] }));
  });
  const { store, run } = await f.setup(createRetainedLifecycleStorage(f.dataRoot));
  await writeFile(path.join(f.worktree, "notes.txt"), "staged preserved\n");
  await git(f.worktree, "add", "notes.txt");
  await writeFile(path.join(f.worktree, "notes.txt"), "unstaged exact\r\n");
  await writeFile(path.join(f.worktree, "author-note.txt"), "untracked note\n");
  const gitIndex = path.join(f.workspace.gitDir, "index");
  const before = await Promise.all([readFile(gitIndex), readFile(path.join(f.worktree, "notes.txt")), readFile(path.join(f.worktree, "author-note.txt")), status(f.worktree)]);
  const first = await store.runCheck(run.intentId, "ticket");
  assert.equal(first.storage_compaction?.recoveredBytes, 0, JSON.stringify(first.storage_compaction));
  const second = await store.runCheck(run.intentId, "ticket");
  assert.equal(second.storage_compaction?.recoveredBytes, 35, JSON.stringify(second.storage_compaction));
  assert.equal(second.storage_compaction?.allocatedBytes, null);
  assert.ok((second.storage_compaction?.retainedBytes ?? 0) >= 35);
  await assert.rejects(access(path.join(f.worktree, "build/ticket/generated-1.txt")), { code: "ENOENT" });
  await access(path.join(f.worktree, "build/ticket/generated-2.txt"));
  await store.pause(run.intentId, { summary: "Retain dirty state", nextSteps: ["Continue same task"] });
  await store.markIntent({ intentId: "resume-retained", sessionId: "next", turnId: "turn2", projectRoot: f.repo, prompt: "Resume retained task", resumeOf: run.intentId });
  const resumed = await captainResume(store, "resume-retained");
  assert.equal(resumed.worktreePath, f.worktree);
  assert.equal(resumed.storage_compaction?.recoveredBytes, 0);
  assert.deepEqual(await Promise.all([readFile(gitIndex), readFile(path.join(f.worktree, "notes.txt")), readFile(path.join(f.worktree, "author-note.txt")), status(f.worktree)]), before);
});

test("terminal compaction observes signed proof and protects current artifact paths", async t => {
  const f = await fixture(t);
  const adapter: RetainedLifecycleStorage = {
    pendingOwners: async () => [],
    compact: async ({ run, checkpoint, options, assertOwner }) => {
      assert.equal(checkpoint, "terminal");
      assert.equal(run.phase, "complete");
      assert.equal(run.status, "green");
      assert.ok(run.evidence.some(item => item.kind === "proof_passed"));
      assert.ok(options.protectedPaths.includes("build/active/current-proof.json"));
      await assertOwner();
      return { retainedBytes: 17, reclaimableBytes: 0, recoveredBytes: 0 };
    },
  };
  const { store, run } = await f.setup(adapter);
  await writeFile(path.join(f.worktree, "VERSION"), "1.0.1\n");
  await writeFile(path.join(f.worktree, "CHANGELOG.md"), "# Changelog\n\n- Fixture fix (v1.0.1)\n");
  await git(f.worktree, "add", "VERSION", "CHANGELOG.md");
  await git(f.worktree, "commit", "-m", "fix(test): qualify fixture (v1.0.1)");
  await store.recordCommit(run.intentId, await commitEvidence(f.worktree, run.baseHead, run.policy, run.taskId));
  const complete = await store.prove(run.intentId);
  assert.equal(complete.phase, "complete");
  assert.equal(complete.storage_compaction?.retainedBytes, 17, JSON.stringify(complete.storage_compaction));
  assert.equal(await readFile(path.join(f.worktree, "build/active/current-proof.json"), "utf8"), "{\"fixture\":true}\n");
});

test("enrolled terminal retirement preserves pending compaction custody until signed recovery", async t => {
  let generation = 0;
  const f = await fixture(t, async cwd => {
    const relative = `build/ticket/retirement-${++generation}.txt`;
    await mkdir(path.join(cwd, "build/ticket"), { recursive: true });
    await writeFile(path.join(cwd, relative), "g".repeat(32));
    await writeFile(path.join(cwd, "build/ticket/manifest.json"), JSON.stringify({ schema_version: 1, files: [relative] }));
  });
  const interrupted = new WorktreeCompaction(f.dataRoot, {
    afterQuarantine: async () => { throw new Error("terminal moved output before receipt"); },
  });
  const adapter = createRetainedLifecycleStorage(f.dataRoot, interrupted);
  const { store, run } = await f.setup({
    ...adapter,
    compact: input => input.checkpoint === "terminal" ? adapter.compact(input) : Promise.resolve({}),
  });
  await store.runCheck(run.intentId, "ticket");
  await store.runCheck(run.intentId, "ticket");
  await writeFile(path.join(f.worktree, "VERSION"), "1.0.1\n");
  await writeFile(path.join(f.worktree, "CHANGELOG.md"), "# Changelog\n\n- Fixture fix (v1.0.1)\n");
  await git(f.worktree, "add", "VERSION", "CHANGELOG.md");
  await git(f.worktree, "commit", "-m", "fix(test): qualify fixture (v1.0.1)");
  await store.recordCommit(run.intentId, await commitEvidence(f.worktree, run.baseHead, run.policy, run.taskId));
  const complete = await store.prove(run.intentId);
  assert.equal(complete.phase, "complete");
  assert.match(complete.storage_compaction?.blocker ?? "", /terminal moved output before receipt/);
  const registration = await readWorktreeRegistration(f.dataRoot, run.commonGitDir, f.worktree);
  assert.ok(registration);
  const head = (await git(f.worktree, "rev-parse", "HEAD")).toString().trim();
  await git(f.repo, "merge", "--ff-only", run.branch);
  const candidate = { registration, head };
  assert.deepEqual(await interrupted.pendingOwners(run.commonGitDir), [{ ownerId: run.intentId, worktreePath: f.worktree }]);

  const blocked = await cleanupRegisteredWorktrees(f.dataRoot, f.repo, [candidate]);
  assert.deepEqual(blocked.removed_worktrees, [], "enrolled terminal removal consumed unresolved compaction custody");
  assert.match(blocked.retained_worktrees[0]?.reason ?? "", /pending.*compaction/i);
  await access(path.join(registration.git_dir, "captain-compaction"));

  const fresh = new LifecycleStore(f.dataRoot, f.runner, sourceState, {
    retainedStorage: createRetainedLifecycleStorage(f.dataRoot),
  });
  const [recovered] = await fresh.resumeRepositoryCompactions(run.commonGitDir);
  assert.equal(recovered.report.recoveredBytes, 32, JSON.stringify(recovered.report));
  assert.deepEqual(await interrupted.pendingOwners(run.commonGitDir), []);
  const removed = await cleanupRegisteredWorktrees(f.dataRoot, f.repo, [candidate]);
  assert.deepEqual(removed.removed_worktrees, [f.worktree], JSON.stringify(removed.retained_worktrees));
});

test("unrelated Begin completes the signed interrupted compaction once from a fresh lifecycle store", async t => {
  let successive = 0;
  const f = await fixture(t, async cwd => {
    const relative = `build/ticket/iteration-${++successive}.txt`;
    await mkdir(path.join(cwd, "build/ticket"), { recursive: true });
    await writeFile(path.join(cwd, relative), "g".repeat(32));
    await writeFile(path.join(cwd, "build/ticket/manifest.json"), JSON.stringify({ schema_version: 1, files: [relative] }));
  });
  const interrupted = new WorktreeCompaction(f.dataRoot, { afterUnlink: async () => { throw new Error("interrupted after unlink before receipt"); } });
  const { store, run } = await f.setup(createRetainedLifecycleStorage(f.dataRoot, interrupted));
  await writeFile(path.join(f.worktree, "notes.txt"), "dirty source remains\n");
  await store.runCheck(run.intentId, "ticket");
  const split = await store.runCheck(run.intentId, "ticket");
  assert.match(split.storage_compaction?.blocker ?? "", /interrupted after unlink/);
  await assert.rejects(access(path.join(f.worktree, "build/ticket/iteration-1.txt")), { code: "ENOENT" });
  assert.deepEqual(await interrupted.pendingOwners(run.commonGitDir), [{ ownerId: run.intentId, worktreePath: f.worktree }]);

  const lease = digest(`worktree-mutation\0${run.runId}`), token = "fixture-busy-writer";
  await acquireAuthorizedLease(f.dataRoot, lease, { intentId: "another-writer", leaseToken: token, operation: "integration-worktree" });
  const handoff = await store.pause(run.intentId, { summary: "Keep dirty source", nextSteps: ["Resume after compaction is verified"] });
  assert.match(handoff.storage_compaction?.blocker ?? "", /leased/);
  await releaseAuthorizedLease(f.dataRoot, lease, "another-writer", token);
  const fresh = new LifecycleStore(f.dataRoot, f.runner, sourceState, { retainedStorage: createRetainedLifecycleStorage(f.dataRoot) });
  await fresh.markIntent({ intentId: "unrelated-recovery", sessionId: "fresh", turnId: "turn2", projectRoot: f.repo, prompt: "Implement unrelated feature" });
  const next = await captainBegin(fresh, { intent_id: "unrelated-recovery", objective: "Implement unrelated feature", project_root: f.repo },
    { repositoryIdentity, loadPolicy, ensureWorktree, storageDataRoot: f.dataRoot });
  assert.equal(next.status, "running");
  const recovery = "compaction_recovery" in next ? next.compaction_recovery : undefined;
  assert.ok(recovery && "operations" in recovery);
  assert.equal(recovery.operations[0].intentId, run.intentId);
  const result = recovery.operations[0].report;
  assert.equal(result.recoveredBytes, 32, JSON.stringify(result));
  assert.equal(result.operations?.length, 1);
  assert.equal(result.operations?.[0].state, "complete");
  assert.equal(await readFile(path.join(f.worktree, "notes.txt"), "utf8"), "dirty source remains\n");
  await access(path.join(f.worktree, "build/ticket/iteration-2.txt"));
  assert.deepEqual(await fresh.resumeRepositoryCompactions(run.commonGitDir), []);
});

for (const scenario of ["fresh", "preexisting", "wrong head", "tracked", "reparse point"] as const) {
  test(`producer clone enrollment preserves retained-only authority: ${scenario}`, async t => {
    const id = "ab".repeat(16), relative = `build/ticket/${id}`;
    let expectedHead = "";
    const createClone = async (source: string, cwd: string) => {
      await mkdir(path.join(cwd, "build/ticket"), { recursive: true });
      await git(cwd, "clone", "--no-local", "--", source, path.join(cwd, relative));
      return (await git(path.join(cwd, relative), "rev-parse", "HEAD")).toString().trim();
    };
    const f = await fixture(t, async cwd => {
      if (scenario === "reparse point") {
        const separate = path.join(path.dirname(f.repo), "separate");
        expectedHead = await createClone(f.repo, separate);
        await mkdir(path.join(cwd, "build/ticket"), { recursive: true });
        await symlink(path.join(separate, relative), path.join(cwd, relative), process.platform === "win32" ? "junction" : "dir");
      } else if (scenario !== "preexisting") {
        expectedHead = await createClone(f.repo, cwd);
        if (scenario === "tracked") await git(cwd, "add", "-f", "--", relative);
      }
      await writeFile(path.join(cwd, "build/ticket/manifest.json"), JSON.stringify({ schema_version: 1, files: [],
        clones: [{ path: relative, head: scenario === "wrong head" ? "a".repeat(40) : expectedHead }] }));
    });
    const { store, run } = await f.setup(createRetainedLifecycleStorage(f.dataRoot));
    const root = path.join(f.worktree, relative);
    if (scenario === "preexisting") expectedHead = await createClone(f.repo, f.worktree);
    const registration = await readWorktreeRegistration(f.dataRoot, run.commonGitDir, f.worktree);
    assert.ok(registration);
    const revision = (await store.status(run.intentId)).revision;
    const checked = await store.runCheck(run.intentId, "ticket");
    const report = checked.storage_compaction;
    await access(path.join(root, ".git"));
    if (scenario !== "fresh") {
      const blocker = { preexisting: /absent|existed/i, "wrong head": /head.*differ/i,
        tracked: /tracked outer worktree/i, "reparse point": /real directory|reparse/i };
      assert.match(report?.blocker ?? "", blocker[scenario]);
      assert.equal(await measureManagedClone(f.dataRoot, registration, root), undefined);
      assert.equal((await git(root, "rev-parse", "HEAD")).toString().trim(), expectedHead);
      return;
    }
    assert.equal(report?.blocker, undefined);
    assert.equal(report?.recoveredBytes, 0);
    assert.ok(report?.items?.some(item => item.path === relative && item.disposition === "retained" && item.bytes > 0 &&
      /reverse Git dependencies/i.test(item.reason)), JSON.stringify(report));
    const signed = await readAuthorizedReadOnly<{ head: string; producer: { scope: string; revision: number; sha256: string } }>(
      f.dataRoot, cloneRegistrationNamespace(registration), id);
    assert.equal(signed.head, expectedHead);
    assert.deepEqual(signed.producer, { scope: "ticket", revision, sha256: digest("fixture ticket") });
    const later = new LifecycleStore(f.dataRoot, f.runner, sourceState, { retainedStorage: createRetainedLifecycleStorage(f.dataRoot) });
    const paused = await later.pause(run.intentId, { summary: "Retain clone and checkpoint", nextSteps: ["Use retained clone"] });
    assert.ok(paused.storage_compaction?.items?.some(item => item.path === relative && item.disposition === "retained" && item.bytes > 0));
    assert.equal(paused.storage_compaction?.recoveredBytes, 0);
    await access(path.join(root, ".git"));
  });
}
