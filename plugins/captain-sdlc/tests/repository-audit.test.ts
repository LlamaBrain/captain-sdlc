import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, readdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import test, { type TestContext } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { acquireAuthorizedLease, putAuthorizedOnceExact } from "../src/authority.js";
import { BranchLeaseRecoveryStore } from "../src/branch-lease-recovery.js";
import { invalidateRepositoryContinuity, observeRepositoryContinuity } from "../src/continuity-summary.js";
import { LifecycleStore } from "../src/lifecycle.js";
import { auditRepository, continuityEvidenceDigest, type ContinuityEvidence, type RepositoryHostedSnapshot } from "../src/repository-audit.js";
import { captainBegin, captainIssueIntent } from "../src/server.js";
import { completeWorktreeCreation, reserveWorktreeCreation, storageRegistrationId } from "../src/worktree-storage.js";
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
  assert.equal(report.inventory_coverage.git, "partial");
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
  assert.equal(caller.repository, null);
  assert.equal(caller.local_git, null);
  assert.equal(caller.unmatched_git, null);
  assert.equal(caller.task_continuity, null);
  assert.equal(caller.hosted.pull_requests, null);
  assert.deepEqual(caller.inventory_coverage, { git: "unavailable", pending_tasks: "unavailable", hosted: "unavailable" });
  const operator = await auditRepository(f.data, { checkout: f.root, target_ref: f.target }, { operator: true });
  assert.equal(operator.coverage, "incomplete");
  assert.equal(operator.summary.counts, null);
  assert.ok(operator.coverage_gaps.some(item => item.code === "authority_unavailable"));
  assert.equal(operator.inventory_coverage.git, "complete");
  assert.equal(operator.inventory_coverage.pending_tasks, "unavailable");
  assert.equal(operator.task_continuity, null);
  assert.equal(operator.hosted.pull_requests, null);
  assert.deepEqual(operator.local_git.branches.map(branch => branch.ref), [f.target]);
  assert.equal(operator.local_git.worktrees.length, 1);
  const missing = await auditRepository(f.data, { checkout: path.join(f.folder, "missing") }, { operator: true });
  assert.equal(missing.coverage, "unavailable");
  assert.equal(missing.coverage_gaps[0].code, "git_inventory_unavailable");
  assert.equal(missing.local_git, null);
});

test("verified empty inventories are distinct from bounded or missing observations", async t => {
  const f = await fixture(t);
  await putAuthorizedOnceExact(f.data, "intents", "foreign", { intentId: "foreign", projectRoot: path.join(f.folder, "foreign") });
  const args = { checkout: f.root, target_ref: f.target };
  const repository = { id: 17, fullName: "fixtures/discovery" };
  const partial = await auditRepository(f.data, args, { operator: true, hostedSnapshot: { state: "partial", repository, pull_requests: [] } });
  assert.equal(partial.inventory_coverage.hosted, "partial");
  assert.deepEqual(partial.hosted.pull_requests, []);
  assert.equal(partial.reconciliation_counts.unassigned_pull_requests, null);
  const complete = await auditRepository(f.data, args, { operator: true, hostedSnapshot: { state: "verified", repository, pull_requests: [] } });
  assert.deepEqual(complete.inventory_coverage, { git: "complete", pending_tasks: "complete", hosted: "complete" });
  assert.deepEqual(complete.hosted.pull_requests, []);
  assert.deepEqual(complete.task_continuity, []);
  assert.equal(complete.reconciliation_counts.signed_tasks, 0);
  assert.equal(complete.reconciliation_counts.unassigned_pull_requests, 0);
});

test("fresh operator MCP and CLI discover the same signed tasks and Git inventory without changing evidence", async t => {
  const f = await fixture(t), foreign = await fixture(t);
  const historical = await f.worktree("historical");
  const tree = await git(historical, "rev-parse", "HEAD^{tree}");
  const historicalId = await f.run("historical", historical, {
    policy: { commands: {}, repositoryNative: { repository: { id: 17, fullName: "fixtures/discovery" }, targetRef: f.target } },
    evidence: [{ kind: "checkpoint_verification", scope: "ticket", head: f.head, tree,
      commandSha256: digest("fixture check"), exitCode: 0, recordedAt: "2026-10-20T10:12:00.000Z" }],
  });
  await putAuthorizedOnceExact(f.data, "intents", "fixture-pending", { intentId: "fixture-pending", sessionId: "old-session",
    taskId: "pending", projectRoot: f.root, targetBranch: f.branch, createdAt: f.iso });
  await git(f.root, "branch", "branch-without-checkout");
  const before = await snapshot(f.folder);
  const plugin = path.resolve(import.meta.dirname, "..");
  const env = { ...process.env, CAPTAIN_PLUGIN_DATA: f.data, CAPTAIN_DIAGNOSTIC_SCOPE: "operator" };
  const args = { checkout: f.root, target_ref: f.target, session_id: "fresh-session" };
  async function connect(scope: string) {
    const client = new Client({ name: "fresh-discovery-fixture", version: "1" });
    t.after(() => client.close());
    await client.connect(new StdioClientTransport({ command: process.execPath, cwd: plugin, args: ["dist/server.js"],
      env: { ...env, CAPTAIN_DIAGNOSTIC_SCOPE: scope }, stderr: "pipe" }));
    return client;
  }
  async function call(client: Client, name: string, arguments_: Record<string, unknown>) {
    const result = await client.callTool({ name, arguments: arguments_ });
    assert.notEqual(result.isError, true, JSON.stringify(result));
    return result.structuredContent ?? JSON.parse(result.content[0].text);
  }
  const restricted = await connect("");
  const denied = await call(restricted, "captain_repository_audit", { ...args, checkout: foreign.root, hosted: true });
  assert.equal(denied.repository, null);
  assert.equal(denied.task_continuity, null);
  assert.equal(denied.hosted.pull_requests, null);
  assert.equal(denied.coverage, "restricted");
  const lookup = await call(restricted, "captain_intent_lookup", { checkout: foreign.root, query: historicalId });
  assert.equal(lookup.candidates, null);
  assert.equal(lookup.status, "access_restricted");

  const operator = await connect("operator");
  const report = await call(operator, "captain_repository_audit", args);
  const { stdout } = await exec(process.execPath, [path.join(plugin, "scripts", "repository-diagnostics.mjs"), "reconcile",
    "--checkout", f.root, "--target-ref", f.target, "--session-id", args.session_id], { env, windowsHide: true });
  const cli = JSON.parse(stdout);
  for (const field of ["repository", "target", "inventory_coverage", "local_git", "task_continuity", "hosted", "reconciliation_counts"])
    assert.deepEqual(cli[field], report[field], field);
  assert.equal(report.inventory_coverage.pending_tasks, "complete");
  assert.equal(report.local_git.worktrees.length, 2);
  assert.ok(report.local_git.branches.some(branch => branch.ref === "refs/heads/branch-without-checkout"));
  assert.ok(report.task_continuity.some(task => task.intent_id === "fixture-pending"));
  const proof = await call(operator, "captain_project_task_evidence", { checkout: historical, intent_id: historicalId, receipt_index: 0 });
  assert.equal(proof.revisions.testedTree, tree);
  assert.equal(proof.verification.outcome, "passed");
  const wrongRepository = await operator.callTool({ name: "captain_project_task_evidence",
    arguments: { checkout: foreign.root, intent_id: historicalId, receipt_index: 0 } });
  assert.equal(wrongRepository.isError, true);
  const mutation = await operator.callTool({ name: "captain_commit", arguments: {
    intent_id: "fresh-session", paths: ["base.txt"], subject: "fix(fixture): denied change" } });
  assert.equal(mutation.isError, true);
  const publication = await operator.callTool({ name: "captain_publish_draft", arguments: {
    preview: false, intent_id: "fresh-session", session_id: "fresh-session", repository: { id: 17, full_name: "fixtures/discovery" },
    target_ref: f.target, source_head: f.head, target_head: f.head, expected_remote_head: null,
    public_text: { title: "Synthetic draft", scope: "Fixture scope", acceptance: ["Fixture passes"], next_action: "Review" } } });
  assert.equal(publication.isError, true);
  assert.deepEqual(await snapshot(f.folder), before);
});

test("an operator can discover unpublished Git work without an authority store", async t => {
  const f = await fixture(t), legacy = await f.worktree("legacy-unpublished");
  await writeFile(path.join(legacy, "unfinished.txt"), "An unpublished implementation\n");
  await git(legacy, "add", "unfinished.txt");
  await git(legacy, "commit", "-m", "preserve unfinished implementation");
  const head = await git(legacy, "rev-parse", "HEAD");
  await git(f.root, "worktree", "remove", legacy);
  const before = await snapshot(f.folder);

  const report = await auditRepository(f.data, { checkout: f.root, target_ref: f.target }, { operator: true });
  assert.equal(report.coverage, "incomplete");
  assert.ok(report.coverage_gaps.some(item => item.code === "authority_unavailable"));
  const observed = report.unmatched_git.branches.find(item => item.ref === "refs/heads/legacy-unpublished");
  assert.ok(observed, "The branch survives its checkout and belongs in the local report");
  assert.equal(observed.oid, head);
  assert.deepEqual(observed.work.unique_commits, [head]);
  assert.equal(report.safe_to_retire, null);
  const restricted = await auditRepository(f.data, { checkout: f.root, target_ref: f.target }, { operator: false });
  assert.equal(restricted.unmatched_git, null);
  assert.deepEqual(await snapshot(f.folder), before);
});

test("an explicit tracking ref provides cached comparison without granting retirement eligibility", async t => {
  const f = await fixture(t), source = await f.worktree("source");
  await writeFile(path.join(source, "task.txt"), "A locally committed change\n");
  await git(source, "add", "task.txt");
  await git(source, "commit", "-m", "commit source change");
  const head = await git(source, "rev-parse", "HEAD");
  const intentId = await f.run("source", source);
  const targetRef = "refs/remotes/origin/integration";
  await git(f.root, "update-ref", targetRef, head);
  const before = await snapshot(f.folder);

  const report = await auditRepository(f.data, { checkout: f.root, target_ref: targetRef }, { operator: true });
  assert.equal(report.target?.ref, targetRef);
  assert.equal(report.target?.oid, head);
  const observed = report.intents.find(item => item.intent_id === intentId);
  assert.equal(observed?.work?.integration, "ancestral");
  assert.notEqual(observed?.verdict, "safe_to_retire");
  assert.deepEqual(await snapshot(f.folder), before);
});

test("host observations distinguish changed pull heads from a signed draft and cached tracking refs", async t => {
  const f = await fixture(t), source = await f.worktree("draft-source");
  const intentId = await f.run("draft-source", source);
  await writeFile(path.join(source, "changes.txt"), "New local commit\n");
  await git(source, "add", "changes.txt");
  await git(source, "commit", "-m", "preserve follow-up changes");
  const localHead = await git(source, "rev-parse", "HEAD");
  const sourceRef = "refs/heads/draft-source", tracking = "refs/remotes/origin/draft-source";
  const repository = { id: 37, fullName: "fixtures/continuity" };
  const scope = { intentId, commonGitDir: process.platform === "win32" ? f.common.toLowerCase() : f.common,
    repository, sourceRef, targetRef: f.target };
  await git(f.root, "update-ref", tracking, f.head);
  await putAuthorizedOnceExact(f.data, "draft-publication-states", digest(JSON.stringify([repository.id, intentId])) + "-0", {
    schemaVersion: 1, revision: 0, previousDigest: null, pullNumber: 5, publishedHead: f.head,
    targetHead: f.head, state: "draft", authority: "fixture-private-publication", observedAt: f.iso, scope,
  });
  const attemptId = "push-" + digest(JSON.stringify([scope, localHead, f.head]));
  await putAuthorizedOnceExact(f.data, "draft-publication-attempts", attemptId, { schemaVersion: 1, id: attemptId, scope,
    effect: "push", sourceHead: localHead, targetHead: f.head, expectedRemoteHead: f.head, authorization: "fixture-private-publication",
    correlation: digest(attemptId), pullNumber: 5 });
  const before = await snapshot(f.folder);
  const report = await auditRepository(f.data, { checkout: f.root, target_ref: f.target }, { operator: true,
    hostedSnapshot: { state: "verified", observed_at: f.iso, repository,
      branches: [{ ref: sourceRef, head: localHead }], pull_requests: [
        { number: 5, state: "open", draft: true, source_repository_id: repository.id, source_ref: sourceRef,
          source_head: localHead, target_ref: f.target, target_head: f.head },
        { number: 6, state: "closed", draft: false, source_repository_id: 99, source_ref: sourceRef,
          source_head: localHead, target_ref: f.target, target_head: f.head, integrated_head: f.head },
      ],
    } });
  assert.deepEqual(report.cached_tracking_refs, [{ ref: tracking, oid: f.head, cache_only: true }]);
  assert.equal(report.hosted.pull_requests[0].binding?.kind, "signed_draft");
  assert.equal(report.hosted.pull_requests[0].binding?.source_changed, true);
  assert.deepEqual(report.hosted.unmatched_pull_requests, [6]);
  assert.equal(report.hosted.pull_requests[1].state, "closed");
  assert.equal(report.hosted.pull_requests[1].integrated_head, f.head);
  const task = report.task_continuity.find(item => item.intent_id === intentId);
  assert.equal(task?.last_published_head, f.head);
  assert.equal(task?.live_pull_head, localHead);
  assert.equal(task?.state, "blocked");
  assert.equal(task?.publication_state, "uncertain");
  assert.deepEqual(task?.pending_publication_attempts, [attemptId]);
  const offline = await auditRepository(f.data, { checkout: f.root, target_ref: f.target }, { operator: true, hostedSnapshot: { state: "offline" } });
  assert.equal(offline.hosted.state, "offline");
  assert.equal(offline.task_continuity.find(item => item.intent_id === intentId)?.last_published_head, f.head);
  assert.equal(offline.task_continuity.find(item => item.intent_id === intentId)?.publication_state, "uncertain");
  assert.doesNotMatch(JSON.stringify(report), /fixture-private-publication/);
  assert.deepEqual(await snapshot(f.folder), before);
});

test("an authorized ordinary retirement stays pending after its source checkout disappears without a completion receipt", async t => {
  const f = await fixture(t), intentId = "ordinary-retirement";
  const source = path.join(f.root, ".captain-sdlc", "worktrees", intentId), branch = "captain/" + intentId;
  const creation = await reserveWorktreeCreation(f.data, { schema_version: 1, intent_id: intentId, project_root: f.root,
    common_git_dir: f.common, worktree_path: source, branch, base_head: f.head });
  await git(f.root, "worktree", "add", "-b", branch, source, f.head);
  const registration = await completeWorktreeCreation(f.data, creation,
    path.resolve(await git(source, "rev-parse", "--path-format=absolute", "--git-dir")));
  const registrationId = storageRegistrationId(f.common, source);
  await putAuthorizedOnceExact(f.data, "ordinary-worktree-completions", registrationId, { schema_version: 1,
    registration_id: registrationId, worktree_path: source, branch, git_dir: registration.git_dir, head: f.head,
    evidence_paths: [], retirement_target: { topLevel: f.root, commonGitDir: f.common, gitDir: f.common, branch: f.branch, head: f.head },
    prune_local_topic: true,
  });
  const cleanupId = digest(`${registrationId}\0${f.head}`);
  await putAuthorizedOnceExact(f.data, "worktree-cleanup-attempts", cleanupId, { schema_version: 1, cleanup_id: cleanupId, registration, head: f.head });
  await putAuthorizedOnceExact(f.data, "worktree-cleanup-plans", cleanupId, { schema_version: 1, cleanup_id: cleanupId, registration, head: f.head,
    target_worktree: f.root, target_branch: f.branch, target_common_git_dir: f.common, target_head: f.head, evidence: [] });
  await git(f.root, "worktree", "remove", source);
  const before = await snapshot(f.folder);

  const report = await auditRepository(f.data, { checkout: f.root, target_ref: f.target }, { operator: true });
  const pending = report.retirement_obligations.find(obligation => obligation.id === registrationId);
  assert.deepEqual([pending?.kind, pending?.state, pending?.owner_id, pending?.source_checkout, pending?.source_head,
    pending?.target_ref, pending?.target_head], ["ordinary", "pending", intentId, source, f.head, f.target, f.head]);
  assert.ok(pending?.evidence.some(entry => entry.bucket === "ordinary-worktree-completions"));
  assert.deepEqual(await snapshot(f.folder), before);
});

test("a fresh repository scan and full audit retain the same exact continuity manifest", async t => {
  const f = await fixture(t);
  const draft = await f.worktree("prior-draft"), qa = await f.worktree("awaiting-qa"), retirement = await f.worktree("pending-retirement");
  async function commit(cwd: string, file: string, text: string) {
    await writeFile(path.join(cwd, file), text + "\n");
    await git(cwd, "add", file);
    await git(cwd, "commit", "-m", text);
    return git(cwd, "rev-parse", "HEAD");
  }
  const published = await commit(draft, "draft.txt", "previous authorized draft revision");
  const local = await commit(draft, "draft.txt", "newer unpublished draft work");
  const qaHead = await commit(qa, "qa.txt", "integrated foundation awaiting QA");
  await git(f.root, "merge", "--ff-only", qaHead);
  const draftId = await f.run("prior-draft", draft, { phase: "implement", status: "paused", committedState: { head: published } });
  const qaId = await f.run("awaiting-qa", qa, { phase: "hitl", status: "green", committedState: { head: qaHead },
    evidence: [{ kind: "proof_passed", head: qaHead }] });
  const retirementId = await f.run("pending-retirement", retirement, { committedState: { head: f.head },
    evidence: [{ kind: "proof_passed", head: f.head }] });
  for (const intentId of [draftId, qaId, retirementId]) {
    await putAuthorizedOnceExact(f.data, "intents", intentId, { intentId, consumed: true, projectRoot: f.root,
      targetBranch: f.branch, sessionId: "original-session", createdAt: f.iso });
  }
  const repository = { id: 810, fullName: "fixtures/fresh-session" };
  const publicationId = digest(JSON.stringify([repository.id, draftId])) + "-0";
  await putAuthorizedOnceExact(f.data, "draft-publication-states", publicationId, {
    schemaVersion: 1, revision: 0, previousDigest: null, pullNumber: 73, publishedHead: published, targetHead: f.head,
    state: "draft", authority: "fixture-authorization", observedAt: f.iso,
    scope: { intentId: draftId, commonGitDir: process.platform === "win32" ? f.common.toLowerCase() : f.common,
      repository, sourceRef: "refs/heads/prior-draft", targetRef: f.target },
  });
  for (const [merge_id, source, branch, head] of [
    ["merge-qa", qa, "awaiting-qa", qaHead], ["merge-retirement", retirement, "pending-retirement", f.head],
  ]) {
    const record = { schema_version: 1, revision: 0, merge_id, session_id: "original-session", state: "merged",
      source_worktree: source, target_worktree: f.root, target_branch: f.branch,
      source_binding: { branch, topLevel: source, commonGitDir: f.common, head },
      target_binding: { branch: f.branch, topLevel: f.root, commonGitDir: f.common, head: qaHead },
      integrated_head: head, ...(merge_id === "merge-qa" ? { cleanup: { removed_worktrees: [qa], retained_worktrees: [] } } : {}),
    };
    await putAuthorizedOnceExact(f.data, "merge-revisions", merge_id + "-0", record);
    await putAuthorizedOnceExact(f.data, "merge-watermarks", merge_id + "-0", { merge_id, revision: 0, sha256: digest(JSON.stringify(record)) });
  }
  await git(f.root, "worktree", "remove", qa);
  await git(f.root, "worktree", "remove", retirement);

  const manifest: { state: string; evidence: ContinuityEvidence }[] = [
    { state: "draft", evidence: { intent_id: draftId, local_ref: "refs/heads/prior-draft", local_head: local, last_published_head: published } },
    { state: "integrated_with_open_requirements", evidence: { intent_id: qaId, local_ref: "refs/heads/awaiting-qa", local_head: qaHead,
      last_verified_head: qaHead, integrated_head: qaHead, acceptance_pending: true } },
    { state: "retirement_pending", evidence: { intent_id: retirementId, local_ref: "refs/heads/pending-retirement", local_head: f.head,
      last_verified_head: f.head, integrated_head: f.head, pending_retirements: ["merge-retirement"] } },
  ];
  const before = await snapshot(f.folder);
  const startup = await observeRepositoryContinuity(f.data, f.root);
  assert.equal(startup.coverage, "verified");
  const audit = await auditRepository(f.data, { checkout: f.root, target_ref: f.target }, { operator: true });
  for (const { state, evidence } of manifest) {
    const detailed = audit.task_continuity.find(item => item.intent_id === evidence.intent_id);
    assert.ok(detailed, "The full audit accounts for each independently seeded identity");
    assert.equal(detailed.state, state);
    assert.equal(detailed.evidence_digest, continuityEvidenceDigest(evidence));
  }
  for (const { state, evidence } of manifest) {
    const compact = startup.tasks.find(item => item.intent_id === evidence.intent_id);
    assert.ok(compact, "The fresh scan keeps each recorded scope visible after checkout removal");
    assert.equal(compact.state, state);
    assert.equal(compact.evidence_digest, continuityEvidenceDigest(evidence));
  }
  assert.equal(audit.task_continuity.filter(item => item.intent_id === draftId)[0]?.published_comparison, "local_ahead");
  assert.deepEqual(await snapshot(f.folder), before);

  const hosted: RepositoryHostedSnapshot = { state: "verified", repository, observed_at: f.iso,
    branches: [{ ref: "refs/heads/prior-draft", head: local }], pull_requests: [{ number: 73,
      state: "open", draft: true, source_repository_id: repository.id, source_ref: "refs/heads/prior-draft",
      source_head: local, target_ref: f.target, target_head: qaHead }] };
  const draftFrom = <T extends { intent_id: string }>(tasks: T[]) => tasks.find(item => item.intent_id === draftId);
  const args = { checkout: f.root, target_ref: f.target };
  const detailed = draftFrom((await auditRepository(f.data, args, { operator: true, hostedSnapshot: hosted })).task_continuity);
  const projected = draftFrom((await observeRepositoryContinuity(f.data, f.root, hosted)).tasks);
  assert.equal(detailed?.state, "blocked");
  assert.deepEqual([projected?.state, projected?.live_pull_head, projected?.live_branch_head, projected?.publication_receipt],
    [detailed?.state, local, local, detailed?.publication_receipt]);
  assert.equal(projected?.last_published_head, published);

  const staleHosted = { ...hosted, state: "stale" } as const;
  const staleFull = draftFrom((await auditRepository(f.data, args, { operator: true, hostedSnapshot: staleHosted })).task_continuity);
  const staleStartup = draftFrom((await observeRepositoryContinuity(f.data, f.root, staleHosted)).tasks);
  assert.deepEqual([staleStartup?.state, staleFull?.state, staleStartup?.live_pull_head, staleFull?.live_pull_head],
    ["blocked", "blocked", undefined, undefined]);
  assert.equal(staleStartup?.last_published_head, published);

  const foreign = { ...hosted, repository: { ...repository, id: 99 } };
  const foreignFull = draftFrom((await auditRepository(f.data, args, { operator: true, hostedSnapshot: foreign })).task_continuity);
  const foreignStartup = draftFrom((await observeRepositoryContinuity(f.data, f.root, foreign)).tasks);
  assert.deepEqual([foreignStartup?.state, foreignFull?.state, foreignStartup?.live_branch_head, foreignFull?.live_branch_head],
    ["draft", "draft", undefined, undefined]);
  const lastVerified = await observeRepositoryContinuity(f.data, f.root, { state: "offline" });
  const offline = draftFrom(lastVerified.tasks);
  assert.equal(offline?.state, "draft");
  assert.equal(offline?.last_published_head, published);
  assert.equal(offline?.live_pull_head, undefined);
  assert.deepEqual(await snapshot(f.folder), before);

  const receiptPath = path.join(f.data, "draft-publication-states", publicationId + ".json");
  const receiptBytes = await readFile(receiptPath);
  try {
    await writeFile(receiptPath, "{}");
    invalidateRepositoryContinuity(f.data, f.common);
    const incomplete = await observeRepositoryContinuity(f.data, f.root);
    assert.equal(incomplete.coverage, "incomplete");
    assert.equal(incomplete.last_verified_snapshot?.observed_at, lastVerified.observed_at);
    assert.equal(incomplete.last_verified_snapshot?.tasks.find(item => item.intent_id === draftId)?.last_published_head, published);
  } finally {
    await writeFile(receiptPath, receiptBytes);
    invalidateRepositoryContinuity(f.data, f.common);
  }
  assert.deepEqual(await snapshot(f.folder), before);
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
