import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { putAuthorizedOnceExact } from "../src/authority.js";
import { createGitHubHostTransport } from "../src/github-host-transport.js";
import { MergeWorkflowStore, type MergeRecord } from "../src/merge-workflow.js";
import { projectTaskEvidenceIntegration, type TaskEvidenceIntegrationSelection } from "../src/task-evidence-integration.js";
import { completeWorktreeCreation, reserveWorktreeCreation, storageRegistrationId } from "../src/worktree-storage.js";

const mergeId = "merge-fixture-cap003";
const repository = { id: 180, fullName: "Fixture/Captain" };
const sourceBranch = "captain/fixture-source";
const sourceRef = `refs/heads/${sourceBranch}`;
const targetRef = "refs/heads/dev";
const command = "fixture gate already verified";
const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const digest = (value: unknown) => hash(JSON.stringify(value));

function git(root: string, args: string[]) {
  return execFileSync("git", args, { cwd: root, encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "pipe"] }).trim();
}

async function fixture(t: TestContext, options: {
  change?: (record: MergeRecord) => MergeRecord;
  skipTerminalWatermark?: boolean;
  completedCleanup?: boolean;
} = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "captain-integration-evidence-"));
  t.after(() => rm(root, { force: true, recursive: true }));
  const target = path.join(root, "target");
  const data = path.join(root, "authority");
  await mkdir(target);
  git(target, ["init", "--initial-branch=dev"]);
  for (const [name, value] of [["user.name", "Captain Fixture"], ["user.email", "fixture@invalid.example"],
    ["commit.gpgsign", "false"], ["core.autocrlf", "false"]]) git(target, ["config", "--local", name, value]);
  await writeFile(path.join(target, "baseline.txt"), "baseline\n");
  git(target, ["add", "baseline.txt"]);
  git(target, ["commit", "-m", "Synthetic target base"]);
  const targetBase = git(target, ["rev-parse", "HEAD"]);
  git(target, ["switch", "-c", sourceBranch]);
  await writeFile(path.join(target, "change.txt"), "change\n");
  git(target, ["add", "change.txt"]);
  git(target, ["commit", "-m", "Synthetic tested source"]);
  const testedHead = git(target, ["rev-parse", "HEAD"]);
  const testedTree = git(target, ["rev-parse", "HEAD^{tree}"]);
  git(target, ["switch", "dev"]);
  git(target, ["merge", "--squash", sourceBranch]);
  git(target, ["commit", "-m", "Synthetic hosted squash"]);
  const landed = git(target, ["rev-parse", "HEAD"]);
  assert.notEqual(testedHead, landed);
  const commonGitDir = path.resolve(git(target, ["rev-parse", "--path-format=absolute", "--git-common-dir"]));
  const source = path.join(target, ".captain-sdlc", "worktrees", "intent-fixture-source");
  const sourceGitDir = path.join(commonGitDir, "worktrees", "intent-fixture-source");
  const selection: TaskEvidenceIntegrationSelection = { mergeId, repository, commonGitDir, sourceRef, testedHead, testedTree, targetRef, targetBase };
  const selected = { repository, approvedHead: testedHead, approvedBase: targetBase, sourceBase: targetBase, sourceRef, targetRef, number: 29 };
  const policy: MergeRecord["captured_policy"] = { profile: "feature", visualRequired: false, commands: { ticket: command } };
  const ready: MergeRecord = { schema_version: 1, merge_id: mergeId, revision: 0, session_id: "synthetic-session", state: "ready",
    captured_policy: policy, policy_sha256: digest(policy), strictness: "standard", scopes: ["ticket"], conflicts: [],
    source_worktree: source, target_worktree: target, target_branch: "dev", hosted_repository: repository, hosted_automation: true,
    source_binding: { topLevel: source, branch: sourceBranch, head: targetBase, commonGitDir, gitDir: sourceGitDir },
    target_binding: { topLevel: target, branch: "dev", head: targetBase, commonGitDir, gitDir: commonGitDir },
    ready_inputs: { source: { topLevel: source, branch: sourceBranch, branchHead: testedHead, head: testedHead,
      tree: testedTree, commonGitDir, gitDir: sourceGitDir, status: "", manifest: hash("fixture source manifest") }, metadata: hash("fixture metadata"), dependencies: [] },
    gates: [{ scope: "ticket", commandSha256: hash(command), exitCode: 0, stdoutSha256: hash("pass"), stderrSha256: hash("") }] };
  const merged: MergeRecord = { ...ready, state: "merged", revision: 1, previous_sha256: digest(ready), integrated_head: landed,
    retirement_authorization: { schema_version: 1, kind: "merge-back", approved_revision: 0, source_head: testedHead, target_head: targetBase,
      hosted: { ...selected, approvedPaths: ["change.txt"], approvalId: "synthetic-approval", checks: [],
        mergeAttempt: { method: "squash", repository, pullRequest: selected.number, sourceHead: testedHead, nonce: "c".repeat(64) } } },
    hosted_integration: { ...selected, kind: "hosted-squash", landed, landedParent: targetBase, targetHead: landed, paths: ["change.txt"] } };

  if (options.completedCleanup) {
    const creation = await reserveWorktreeCreation(data, { schema_version: 1, intent_id: "intent-fixture-source", project_root: target,
      common_git_dir: commonGitDir, worktree_path: source, branch: sourceBranch, base_head: targetBase });
    const registration = await completeWorktreeCreation(data, creation, sourceGitDir);
    const cleanupId = hash(`${storageRegistrationId(commonGitDir, source)}\0${testedHead}`);
    const cleanup = { schema_version: 1, cleanup_id: cleanupId, registration, head: testedHead, target_worktree: target,
      target_branch: "dev", target_common_git_dir: commonGitDir, target_head: landed, evidence: [] };
    await putAuthorizedOnceExact(data, "worktree-cleanup-plans", cleanupId, cleanup);
    await putAuthorizedOnceExact(data, "worktree-cleanup-completions", cleanupId, { schema_version: 1, cleanup_id: cleanupId,
      plan_sha256: digest(cleanup), worktree: source, head: testedHead });
    merged.cleanup = { removed_worktrees: [source], removed_heads: { [source]: testedHead }, retained_worktrees: [] };
  }

  const terminal = options.change ? options.change(merged) : merged;
  for (const record of [ready, terminal]) {
    const key = `${mergeId}-${record.revision}`;
    await putAuthorizedOnceExact(data, "merge-revisions", key, record);
    if (record.revision === 1 && options.skipTerminalWatermark) continue;
    await putAuthorizedOnceExact(data, "merge-watermarks", key, { merge_id: mergeId, revision: record.revision, sha256: digest(record) });
  }
  let providerCalls = 0;
  let gateCalls = 0;
  const host = createGitHubHostTransport(async () => { providerCalls++; throw new Error("unexpected provider call"); });
  const store = new MergeWorkflowStore(data, async () => { gateCalls++; throw new Error("unexpected verification re-execution"); }, host);
  return { data, target, landed, selection, store, countGates: () => gateCalls, countProvider: () => providerCalls };
}

test("invalid integration selectors cannot touch the signed journal", async () => {
  let reads = 0;
  const result = await projectTaskEvidenceIntegration({ mergeId: "../foreign", repository, commonGitDir: "relative",
    sourceRef, testedHead: "a".repeat(40), testedTree: "b".repeat(40), targetRef, targetBase: "c".repeat(40) }, async () => {
    reads++;
    throw new Error("unexpected journal read");
  });

  assert.deepEqual(result, { state: "blocked", reason: "invalid_selection" });
  assert.equal(reads, 0);
});

test("exact signed hosted proof projects only landed SHA, PR and disposition without cleanup or writes", async t => {
  const { data, target, landed, selection, store, countGates, countProvider } = await fixture(t);
  const before = await readdir(data, { recursive: true });
  const worktrees = git(target, ["worktree", "list", "--porcelain"]);

  const result = await store.readTaskEvidenceIntegration(selection);

  assert.deepEqual(result, { state: "integrated", integrated: landed, pullRequest: 29, disposition: "pending" });
  assert.deepEqual(await readdir(data, { recursive: true }), before);
  assert.equal(git(target, ["worktree", "list", "--porcelain"]), worktrees);
  assert.equal(countGates(), 0);
  assert.equal(countProvider(), 0);
});

test("verified completed cleanup and a blocked cleanup expose only a disposition", async t => {
  const completed = await fixture(t, { completedCleanup: true });
  const withheld = await fixture(t, { change: record => ({ ...record,
    cleanup: { removed_worktrees: [], retained_worktrees: [{ worktree: record.source_worktree, reason: "Private path and owner detail" }] } }) });

  assert.deepEqual(await completed.store.readTaskEvidenceIntegration(completed.selection),
    { state: "integrated", integrated: completed.landed, pullRequest: 29, disposition: "complete" });
  const blocked = await withheld.store.readTaskEvidenceIntegration(withheld.selection);
  assert.deepEqual(blocked, { state: "integrated", integrated: withheld.landed, pullRequest: 29, disposition: "blocked" });
  assert.ok(!JSON.stringify(blocked).includes("Private path"));
});

test("a different repo, common Git directory, source, target, tested tree, or base never borrows a signed result", async t => {
  const { store, selection } = await fixture(t);
  for (const drift of [{ repository: { ...repository, id: 181 } }, { repository: { ...repository, fullName: "Fixture/Other" } },
    { commonGitDir: path.join(selection.commonGitDir, "elsewhere") }, { sourceRef: "refs/heads/captain/other" },
    { targetRef: "refs/heads/main" }, { testedHead: "e".repeat(40) }, { testedTree: "e".repeat(40) }, { targetBase: "e".repeat(40) }]) {
    assert.deepEqual(await store.readTaskEvidenceIntegration({ ...selection, ...drift }), { state: "blocked", reason: "binding_mismatch" });
  }
});

test("a delivered bookkeeping successor cannot inherit an exact tested-revision claim", async t => {
  const { store, selection } = await fixture(t, { change: record => {
    const delivered = record.ready_inputs!;
    return { ...record, integration_inputs: delivered,
      ready_inputs: { ...delivered, source: { ...delivered.source, head: record.target_binding.head, branchHead: record.target_binding.head } } };
  } });

  assert.deepEqual(await store.readTaskEvidenceIntegration(selection), { state: "blocked", reason: "binding_mismatch" });
});

test("unrecorded or integrating proof leaves verification unavailable", async t => {
  const { selection, store } = await fixture(t, { change: record => ({ ...record, state: "integrating", hosted_integration: undefined, integrated_head: undefined }) });

  assert.deepEqual(await store.readTaskEvidenceIntegration({ ...selection, mergeId: "merge-absent" }),
    { state: "unavailable", reason: "merge_not_found" });
  assert.deepEqual(await store.readTaskEvidenceIntegration(selection), { state: "unavailable", reason: "integration_not_recorded" });
});

test("a missing watermark blocks reuse without repairing the signed chain", async t => {
  const { data, selection, store } = await fixture(t, { skipTerminalWatermark: true });
  const watermark = path.join(data, "merge-watermarks", `${mergeId}-1.json`);

  assert.deepEqual(await store.readTaskEvidenceIntegration(selection), { state: "blocked", reason: "signed_record_unverified" });
  await assert.rejects(readFile(watermark), { code: "ENOENT" });
});

test("a signed hosted observation cannot replace historical gate and ancestry verification", async t => {
  const gate = await fixture(t, { change: record => ({ ...record, gates: [{ ...record.gates[0], exitCode: 1 }] }) });
  const ancestor = await fixture(t, { change: record => ({ ...record,
    hosted_integration: { ...record.hosted_integration!, targetHead: record.target_binding.head } }) });
  for (const subject of [gate, ancestor]) {
    assert.deepEqual(await subject.store.readTaskEvidenceIntegration(subject.selection), { state: "blocked", reason: "historical_proof_unverified" });
  }
});

test("a legacy predecessor cleanup without a signed removed head never invokes cleanup inventory", async t => {
  const { store, selection } = await fixture(t, { change: record => ({ ...record,
    cleanup: { removed_worktrees: [path.join(record.source_worktree, "other-worktree")], retained_worktrees: [] } }) });

  assert.deepEqual(await store.readTaskEvidenceIntegration(selection), { state: "blocked", reason: "legacy_retirement_unverified" });
});
