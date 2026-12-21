import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, readdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import test, { type TestContext } from "node:test";
import { acquireAuthorizedLease, putAuthorizedOnceExact } from "../src/authority.js";
import { BranchLeaseRecoveryStore } from "../src/branch-lease-recovery.js";
import { LifecycleStore } from "../src/lifecycle.js";
import { auditRepository } from "../src/repository-audit.js";
import { captainBegin, captainIssueIntent } from "../src/server.js";
import { repositoryIdentity } from "../src/workspace.js";

const exec = promisify(execFile);
const digest = (input: string | Buffer) => createHash("sha256").update(input).digest("hex");
const git = async (cwd: string, ...args: string[]) => (await exec("git", ["--no-optional-locks", ...args], { cwd, windowsHide: true })).stdout.trim();

async function snapshot(root: string): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  async function read(dir: string) {
    for (const item of await readdir(dir, { withFileTypes: true })) {
      const file = path.join(dir, item.name);
      if (item.isDirectory()) await read(file);
      else if (item.isFile()) result[path.relative(root, file)] = digest(await readFile(file));
    }
  }
  await read(root);
  return result;
}

async function fixture(t: TestContext) {
  const folder = await realpath(await mkdtemp(path.join(tmpdir(), "captain-audit-")));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const root = path.join(folder, "repo"), data = path.join(folder, "authority"), hooks = path.join(folder, "empty-hooks");
  await Promise.all([mkdir(root), mkdir(hooks)]);
  const branch = "mt/feat/material-design", target = "refs/heads/" + branch;
  await git(root, "init", "-b", branch);
  await git(root, "config", "core.hooksPath", hooks);
  await git(root, "config", "core.autocrlf", "false");
  await git(root, "config", "user.name", "Captain Test");
  await git(root, "config", "user.email", "captain@example.invalid");
  await writeFile(path.join(root, "base.txt"), "base\n");
  await git(root, "add", ".");
  await git(root, "commit", "-m", "fixture base");
  const head = await git(root, "rev-parse", "HEAD");
  const common = path.resolve(await git(root, "rev-parse", "--path-format=absolute", "--git-common-dir"));
  const branchLease = (ref: string) => digest(`${common}\0${ref}`.toLowerCase());
  const iso = "2026-10-20T10:12:00.000Z";
  async function worktree(name: string, detached = false) {
    const loc = path.join(folder, name);
    await git(root, "worktree", "add", ...(detached ? ["--detach", loc, head] : ["-b", name, loc, head]));
    return loc;
  }
  async function run(name: string, loc: string, values: Record<string, unknown> = {}) {
    const id = "intent-" + name;
    await putAuthorizedOnceExact(data, "runs", id, {
      schemaVersion: 1, revision: 0, runId: "run-" + name, operationToken: "op-" + name,
      intentId: id, sessionId: "session-" + name, turnId: "turn-" + name, objective: "private-raw-objective",
      taskId: name, taskTitle: "Fixture " + name, projectRoot: root, worktreePath: loc,
      baseHead: head, targetBranch: branch, branch: name, commonGitDir: common, startedAt: iso,
      gitDir: await git(loc, "rev-parse", "--path-format=absolute", "--git-dir"),
      phase: "complete", status: "green", evidence: [], ...values,
    });
    return id;
  }
  return { folder, root, data, head, common, branch, target, branchLease, iso, worktree, run };
}

test("operator audit reconciles multiple sessions, all Git work, and one target blocking four integrations", async t => {
  const f = await fixture(t);
  const clean = await f.worktree("clean");
  const dirty = await f.worktree("dirty");
  const prepared = await f.worktree("prepared");
  const active = await f.worktree("active");
  const missing = await f.worktree("missing");
  const squash = await f.worktree("squash");
  const detached = await f.worktree("detached", true);
  const ids = {
    clean: await f.run("clean", clean),
    dirty: await f.run("dirty", dirty),
    prepared: await f.run("prepared", prepared, { phase: "implement", status: "paused", preparedCommit: { candidate: f.head } }),
    active: await f.run("active", active, { phase: "implement", status: "running" }),
    missing: await f.run("missing", missing),
    squash: await f.run("squash", squash),
  };
  await putAuthorizedOnceExact(f.data, "intents", "intent-idle", { intentId: "intent-idle", sessionId: "session-idle", projectRoot: f.root, targetBranch: f.branch, createdAt: f.iso });
  await writeFile(path.join(dirty, "unsaved.prefab"), "private Unity asset\n");
  await writeFile(path.join(squash, "equivalent.txt"), "equivalent\n");
  await git(squash, "add", ".");
  await git(squash, "commit", "-m", "fixture equivalent content");
  await writeFile(path.join(squash, "remaining.txt"), "remaining\n");
  await git(squash, "add", ".");
  await git(squash, "commit", "-m", "fixture remaining delta");
  await writeFile(path.join(detached, "detached.txt"), "private detached contents\n");
  await git(detached, "add", ".");
  await git(detached, "commit", "-m", "private detached subject");
  const detachedHead = await git(detached, "rev-parse", "HEAD");
  await writeFile(path.join(f.root, "equivalent.txt"), "equivalent\n");
  await git(f.root, "add", ".");
  await git(f.root, "commit", "-m", "equivalent change delivered separately");
  const targetHead = await git(f.root, "rev-parse", "HEAD");
  await writeFile(path.join(f.root, "base.txt"), "private stash content");
  await git(f.root, "stash", "push", "-m", "private stash subject");
  await rename(missing, path.join(f.folder, "moved-and-unregistered"));
  const leaseId = f.branchLease(f.target);
  await acquireAuthorizedLease(f.data, leaseId, {
    intentId: "intent-owner-unreadable", leaseToken: "private-lease-token",
    commonGitDir: f.common, targetBranch: f.branch, targetOid: f.head,
  });
  const mergeIds = ["merge-fixture-a", "merge-fixture-b", "merge-fixture-c", "merge-fixture-d"];
  for (const merge_id of mergeIds) {
    const source = await f.worktree(merge_id);
    const record = {
      schema_version: 1, revision: 0, merge_id, session_id: "private-" + merge_id, state: "preparing",
      source_worktree: source, target_worktree: f.root, target_branch: f.branch,
      source_binding: { branch: merge_id, topLevel: source, commonGitDir: f.common, head: f.head },
      target_binding: { branch: f.branch, topLevel: f.root, commonGitDir: f.common, head: targetHead },
    };
    await putAuthorizedOnceExact(f.data, "merge-revisions", merge_id + "-0", record);
    await putAuthorizedOnceExact(f.data, "merge-watermarks", merge_id + "-0", { merge_id, revision: 0, sha256: digest(JSON.stringify(record)) });
  }
  const before = await snapshot(f.folder);
  const report = await auditRepository(f.data, { checkout: clean, target_ref: f.target }, { operator: true });
  assert.equal(report.read_only, true);
  assert.equal(report.target?.oid, targetHead);
  assert.equal(report.repository.common_git_dir, f.common);
  assert.deepEqual(report.summary.counts, { safe_to_retire: 1, preserve_work_first: 2, recover_first: 1, keep_active: 1, unknown: 2 },
    JSON.stringify(report.intents.map(row => [row.intent_id, row.verdict, row.blockers.map(item => item.code), row.work?.unstaged, row.work?.ignored])));
  const rows = new Map(report.intents.map(row => [row.intent_id, row]));
  assert.equal(rows.get(ids.clean)?.verdict, "safe_to_retire");
  assert.equal(rows.get(ids.dirty)?.verdict, "preserve_work_first");
  assert.deepEqual(rows.get(ids.dirty)?.work?.untracked, ["unsaved.prefab"]);
  assert.equal(rows.get(ids.squash)?.verdict, "preserve_work_first");
  assert.deepEqual(rows.get(ids.squash)?.work?.remaining_paths, ["remaining.txt"]);
  assert.equal(rows.get(ids.prepared)?.verdict, "recover_first");
  assert.equal(rows.get(ids.missing)?.verdict, "unknown");
  assert.equal(rows.get(ids.active)?.verdict, "keep_active");
  assert.equal(rows.get("intent-idle")?.holdings.length, 0);
  assert.deepEqual(report.shared_blockers.map(item => [item.ref, item.dependents]), [[f.target, mergeIds]]);
  assert.equal(report.resources.find(item => item.resource_id === leaseId)?.owner_resolution, "missing_record");
  assert.equal(report.target_diagnostics.length, 1);
  assert.equal(report.target_diagnostics[0].lease.ownership_evidence, "missing_record");
  assert.deepEqual(report.target_diagnostics[0].affected_sources, mergeIds.map(id => "refs/heads/" + id));
  assert.ok(report.unmatched_git.worktrees.some(item => item.head === detachedHead && item.detached && item.unique_commits.includes(detachedHead)));
  assert.equal(report.unmatched_git.stashes.length, 1);
  assert.doesNotMatch(JSON.stringify(report), /private-(?:lease|raw|detached|stash|merge-fixture)|private Unity/);
  assert.deepEqual(await snapshot(f.folder), before);
});

test("restricted scope and uninitialized authority produce explicit coverage gaps", async t => {
  const f = await fixture(t);
  const caller = await auditRepository(f.data, { checkout: f.root, session_id: "other", target_ref: f.target }, { operator: false });
  assert.equal(caller.coverage, "restricted");
  assert.equal(caller.summary.counts, null);
  assert.ok(caller.coverage_gaps.some(item => item.code === "operator_access_required"));
  const operator = await auditRepository(f.data, { checkout: f.root, target_ref: f.target }, { operator: true });
  assert.equal(operator.coverage, "incomplete");
  assert.equal(operator.summary.counts, null);
  assert.ok(operator.coverage_gaps.some(item => item.code === "authority_unavailable"));
});

test("the existing failed Begin revocation proves safe retirement after a replacement lease", async t => {
  const f = await fixture(t);
  const store = new LifecycleStore(f.data, async () => { throw new Error("Fixture never runs a gate"); });
  const issued = await captainIssueIntent(store, { session_id: "fixture-original", turn_id: "fixture-turn",
    project_root: f.root, prompt: "Fixture empty reservation", task_title: "Fixture empty reservation",
    action: "start", target_branch: f.branch });
  await assert.rejects(() => captainBegin(store, { intent_id: issued.intent_id, objective: "Fixture empty reservation", project_root: f.root }, {
    repositoryIdentity,
    loadPolicy: async () => ({ profile: "low", visualRequired: false, commands: { build: "fixture", ticket: "fixture" } }),
    ensureWorktree: async () => { throw new Error("Fixture failed before checkout creation"); },
  }), /Fixture failed before checkout creation/);
  const operatorArgs = { project_root: f.root, target_worktree: f.root, target_branch: f.branch, session_id: "fixture-operator" };
  const recovery = new BranchLeaseRecoveryStore(f.data);
  const diagnosed = await recovery.diagnoseFailedBegin(operatorArgs);
  assert.equal(diagnosed.eligible, true);
  assert.ok(diagnosed.recovery);
  const available = { checkout: f.root, target_ref: f.target };
  const beforeRevocation = await auditRepository(f.data, available, { operator: true });
  assert.equal(beforeRevocation.intents[0].holdings.length, 1);
  assert.notEqual(beforeRevocation.intents[0].verdict, "safe_to_retire");
  await recovery.repossessFailedBegin({ ...diagnosed.recovery.args, reason: "Fixture verifies intentionally ending this abandoned pre-workspace reservation.", user_authorization: "Fixture operator revokes exactly this reservation." });
  const leaseId = f.branchLease(f.target);
  await acquireAuthorizedLease(f.data, leaseId, { intentId: "intent-replacement", leaseToken: "fixture-private-replacement", commonGitDir: f.common, targetBranch: f.branch, targetOid: f.head });
  const before = await snapshot(f.folder);
  const report = await auditRepository(f.data, available, { operator: true });
  assert.deepEqual(report.summary.counts, { safe_to_retire: 1, preserve_work_first: 0, recover_first: 0, keep_active: 0, unknown: 0 },
    JSON.stringify(report.intents.map(row => row.blockers)));
  assert.equal(report.safe_to_retire[0].intent_id, issued.intent_id);
  assert.equal(report.safe_to_retire[0].holdings.length, 0);
  assert.equal(report.resources.find(resource => resource.resource_id === leaseId)?.owner_id, "intent-replacement");
  assert.deepEqual(await snapshot(f.folder), before);
});

test("concurrent ref or lease movement invalidates every positive assessment", async t => {
  const f = await fixture(t), clean = await f.worktree("clean");
  await f.run("clean", clean);
  const report = await auditRepository(f.data, { checkout: clean, target_ref: f.target }, {
    operator: true,
    afterSnapshot: async () => {
      await acquireAuthorizedLease(f.data, f.branchLease(f.target), { intentId: "intent-after-snapshot", leaseToken: "private-late-lease" });
      await git(f.root, "branch", "new-after-snapshot", f.head);
    },
  });
  assert.equal(report.changed_during_inspection, true);
  assert.equal(report.coverage, "incomplete");
  assert.equal(report.safe_to_retire.length, 0);
  assert.equal(report.summary.counts?.unknown, 1);
  assert.ok(report.coverage_gaps.some(item => item.code === "snapshot_changed"));
});
