import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { writeAuthorized } from "../src/authority.js";
import { BookkeepingFinalizationStore } from "../src/bookkeeping-finalization.js";
import { inspectTargetDirt } from "../src/target-dirt.js";
import { assertWorktreeBinding, git, loadPolicy } from "../src/workspace.js";

const branch = "mt/feat/material-design";
const notes = ".captain-sdlc/notebook/notes.json";
const history = ".captain-sdlc/notebook/history.jsonl";
const rules = ".captain-sdlc/captain.ignore";
const namedNote = {
  id: "fixture-navigation-coverage", status: "open", body: "private fixture content",
  links: [{ title: "UI", url: "https://example.invalid/private" }], source: { transport: "mcp", agent: "unverified-fixture-writer" },
};
const notesContent = (values: unknown[]) => `${JSON.stringify({ schemaVersion: 1, notes: values })}\n`;
const historyContent = `${JSON.stringify({ at: "2026-10-10T01:02:03.000Z", note: namedNote })}\n`;
const sha256 = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");

async function fixture(t: TestContext, committedRules = `/${notes}\n/${history}\n`, branchDriven = false) {
  const root = await mkdtemp(path.join(tmpdir(), "captain-target-dirt-"));
  t.after(async () => {
    assert.equal(path.dirname(root), path.resolve(tmpdir()));
    assert.match(path.basename(root), /^captain-target-dirt-/);
    await rm(root, { recursive: true, force: true });
  });
  await git(["init", "--template=", "-b", branch], root);
  await git(["config", "user.name", "Captain fixture"], root);
  await git(["config", "user.email", "captain@example.invalid"], root);
  await git(["config", "core.autocrlf", "false"], root);
  const put = async (relative: string, content: string | Buffer) => {
    await mkdir(path.dirname(path.join(root, relative)), { recursive: true });
    await writeFile(path.join(root, relative), content);
  };
  await put(".captain-sdlc/codex-policy.json", JSON.stringify({
    profile: "low", visualRequired: false, commands: {
      build: "node fixture-gate.cjs", ticket: "node fixture-gate.cjs", "feature-smoke": "node fixture-gate.cjs", "affected-regression": "node fixture-gate.cjs",
    }, ...(branchDriven ? { releaseIntentChecker: { path: path.join(root, "uninstalled-checker.js"), sha256: "0".repeat(64) } } : {}), commit: {
      ...(branchDriven ? { mode: "branch_driven" } : {}),
      version_file: "VERSION", changelog_files: ["CHANGELOG.md"], bookkeeping: { path_file: rules },
      version_surfaces: [{ path: "VERSION", pattern: "^(?<version>\\d+\\.\\d+\\.\\d+)" }],
    },
  }));
  await put(rules, committedRules);
  await put("VERSION", "1.0.0\n");
  await put("CHANGELOG.md", "# Changelog\n");
  await put("fixture-gate.cjs", "process.exit(0);\n");
  await put(".captain-sdlc/merge-policy.json", JSON.stringify({ schema_version: 1, strictness: "low" }));
  await put(notes, notesContent([]));
  await put(history, "");
  await put(".gitignore", `/${notes}\n/${history}\n/.captain-sdlc/worktrees/\n`);
  await git(["add", "."], root);
  await git(["add", "-f", "--", notes, history], root);
  await git(["commit", "-m", "test: baseline"], root);
  return { root, put, binding: await assertWorktreeBinding(root, branch) };
}

test("reports both tracked notebook changes and committed policy without approving an unverified writer", async t => {
  const { root, put, binding } = await fixture(t);
  await put(notes, notesContent([namedNote]));
  await put(history, historyContent);
  const indexPath = path.join(binding.gitDir, "index");
  const [indexBefore, refsBefore] = await Promise.all([readFile(indexPath), git(["show-ref"], root)]);
  const result = await inspectTargetDirt(binding);
  assert.equal(result.clean, false);
  assert.equal(result.changed_during_inspection, false);
  assert.deepEqual(result.changes.map(item => item.path), [history, notes]);
  assert.deepEqual(result.notebook_changes.map(item => ({
    path: item.path, staged: item.staged, unstaged: item.unstaged, hash: item.working_sha256,
    eligibility: item.bookkeeping_eligibility, ids: item.note_ids,
  })), [
    { path: history, staged: false, unstaged: true, hash: sha256(historyContent), eligibility: "eligible", ids: [namedNote.id] },
    { path: notes, staged: false, unstaged: true, hash: sha256(notesContent([namedNote])), eligibility: "eligible", ids: [namedNote.id] },
  ]);
  assert.equal(result.policy.path_file, rules);
  assert.equal(result.policy.head, binding.head);
  assert.equal(result.policy.rules_sha256, sha256(`/${notes}\n/${history}\n`));
  assert.equal(result.notebook_changes[0].provenance.writer, "unverified");
  assert.equal(result.notebook_changes[0].provenance.write_checkout, "unverified");
  assert.deepEqual(result.notebook_changes[0].provenance.recorded_transports, ["mcp"]);
  assert.deepEqual(result.notebook_changes[0].provenance.recorded_event_times, ["2026-10-10T01:02:03.000Z"]);
  assert.equal(result.notebook_disposition?.state, "operator_decision_required");
  assert.equal(result.notebook_disposition?.tool, "captain_finalize_bookkeeping");
  assert.equal(result.notebook_disposition?.expected_files.length, 2);
  assert.doesNotMatch(JSON.stringify(result), /private fixture content|example\.invalid|unverified-fixture-writer/);
  assert.deepEqual(await readFile(indexPath), indexBefore);
  assert.equal(await git(["show-ref"], root), refsBefore);
  assert.equal(await readFile(path.join(root, notes), "utf8"), notesContent([namedNote]));
  assert.equal(await readFile(path.join(root, history), "utf8"), historyContent);
});

test("keeps index and worktree observations distinct and refuses a notebook-only disposition with other dirt", async t => {
  const { root, put, binding } = await fixture(t, `/${notes}\n`);
  const stagedNote = { ...namedNote, id: "staged-fixture-note" };
  await put(notes, notesContent([stagedNote]));
  await git(["add", "--", notes], root);
  await put(notes, notesContent([namedNote, stagedNote]));
  await put(history, historyContent);
  await put(rules, `/${notes}\n/${history}\n`);
  await put("unrelated.txt", "outside authorized scope\n");
  const first = await inspectTargetDirt(binding);
  const selected = first.notebook_changes.find(item => item.path === notes);
  assert.equal(selected?.staged, true);
  assert.equal(selected?.unstaged, true);
  assert.notEqual(selected?.index_oid, selected?.head_oid);
  assert.deepEqual(selected?.note_ids, [namedNote.id, stagedNote.id]);
  assert.equal(first.notebook_changes.find(item => item.path === history)?.bookkeeping_eligibility, "outside_rules");
  assert.deepEqual(first.changes.filter(item => item.untracked).map(item => item.path), ["unrelated.txt"]);
  assert.equal(first.notebook_disposition?.state, "blocked");
  assert.equal(first.notebook_disposition?.tool, null);
  const newer = notesContent([{ ...namedNote, status: "closed" }, stagedNote]);
  await put(notes, newer);
  const second = await inspectTargetDirt(binding);
  assert.equal(second.notebook_changes.find(item => item.path === notes)?.working_sha256, sha256(newer));
  assert.notDeepEqual(first.notebook_disposition?.expected_files, second.notebook_disposition?.expected_files);
});

test("bookkeeping refuses stale diagnostic hashes and pins the reviewed destination before preserving the open note", async t => {
  const { root, put, binding } = await fixture(t);
  const dataRoot = path.join(binding.gitDir, "captain-fixture-state");
  const files = [notes, history];
  const original = notesContent([namedNote]);
  await put(notes, original);
  await put(history, historyContent);
  const expected_snapshot = (await inspectTargetDirt(binding)).notebook_disposition!.expected_snapshot;
  const store = new BookkeepingFinalizationStore(dataRoot);
  const request = {
    worktree: root, session_id: "approved-fixture-operator", task_id: "TASK", paths: files,
    disposition: "commit" as const, subject: "docs(captain): retain open notebook note",
    finalization_id: "finalization-approved-fixture", expected_snapshot,
  };
  await put(notes, notesContent([{ ...namedNote, body: "A later change" }]));
  await assert.rejects(() => store.finalize(request), /reviewed snapshot.*changed/);
  assert.equal(await git(["rev-parse", "HEAD"], root), binding.head);
  await assert.rejects(() => readdir(dataRoot), { code: "ENOENT" });

  await git(["switch", "-c", "other-at-same-head"], root);
  await assert.rejects(() => store.finalize(request), /reviewed snapshot destination binding changed/);
  assert.equal(await git(["symbolic-ref", "--short", "HEAD"], root), "other-at-same-head");
  await git(["switch", branch], root);

  await put(notes, notesContent([{ ...namedNote, id: "staged-later-fixture-note" }]));
  await git(["add", "--", notes], root);
  await put(notes, original);
  const indexBefore = await readFile(path.join(binding.gitDir, "index"));
  await assert.rejects(() => store.finalize(request), /reviewed snapshot.*changed/);
  assert.deepEqual(await readFile(path.join(binding.gitDir, "index")), indexBefore);
  await assert.rejects(() => readdir(dataRoot), { code: "ENOENT" });

  const refreshed = (await inspectTargetDirt(binding)).notebook_disposition!.expected_snapshot;
  const approved = { ...request, expected_snapshot: refreshed };
  const receipt = await store.finalize(approved);
  assert.equal(receipt.state, "committed");
  assert.equal(await git(["show", `HEAD:${notes}`], root), original.trim());
  assert.equal(await git(["show", `HEAD:${history}`], root), historyContent.trim());
  const target = await assertWorktreeBinding(root, branch, binding.commonGitDir, receipt.commit_oid, true, binding.gitDir);
  assert.notEqual(target.head, binding.head);
  assert.equal((await inspectTargetDirt(target)).clean, true);
  assert.equal((await store.finalize(approved)).commit_oid, receipt.commit_oid);
});

test("reports a destination index lock separately from file cleanliness", async t => {
  const { binding } = await fixture(t);
  const lock = path.join(binding.gitDir, "index.lock");
  await writeFile(lock, "fixture index lock\n");
  const result = await inspectTargetDirt(binding);
  assert.equal(result.clean, true);
  assert.deepEqual(result.git_operations, ["index.lock"]);
  assert.equal(result.git_operation_coverage, "observed");
  assert.equal(await readFile(lock, "utf8"), "fixture index lock\n");
});

test("reports committed branch-driven notebook eligibility when the release checker is unavailable", async t => {
  const { root, put, binding } = await fixture(t, undefined, true);
  await put(notes, notesContent([namedNote]));
  await assert.rejects(() => loadPolicy(root, binding.head), /ENOENT|installed checker/);
  const result = await inspectTargetDirt(binding);
  assert.equal(result.policy.state, "opted_in");
  assert.equal(result.notebook_changes[0].bookkeeping_eligibility, "eligible");
});

test("diagnosis reports the modified notebook without executing its configured clean filter", async t => {
  const { root, put, binding } = await fixture(t);
  const count = path.join(binding.gitDir, "captain-filter-count");
  await writeFile(path.join(binding.gitDir, "captain-count-filter.cjs"),
    "require('node:fs').appendFileSync('.git/captain-filter-count', 'called\\n'); process.stdin.pipe(process.stdout);\n");
  await put(".gitattributes", `${notes} filter=captain-fixture\n`);
  await git(["config", "filter.captain-fixture.clean", "node .git/captain-count-filter.cjs"], root);
  const changed = notesContent([]).replace('"schemaVersion":1', '"schemaVersion":2');
  await put(notes, changed);
  const later = new Date(2_000_000_000_000);
  await utimes(path.join(root, notes), later, later);
  const result = await inspectTargetDirt(binding);
  assert.equal(result.clean, false);
  assert.equal(result.notebook_changes.find(item => item.path === notes)?.working_sha256, sha256(changed));
  await assert.rejects(() => readFile(count), { code: "ENOENT" });
});

test("Git index flags that hide checkout changes produce a coverage gap", async t => {
  const { root, put, binding } = await fixture(t);
  await git(["update-index", "--assume-unchanged", "--", notes], root);
  await git(["update-index", "--skip-worktree", "--", history], root);
  await put(notes, notesContent([namedNote]));
  await put(history, historyContent);
  const indexPath = path.join(binding.gitDir, "index");
  const indexBefore = await readFile(indexPath);
  const result = await inspectTargetDirt(binding);
  assert.equal(result.clean, false);
  assert.deepEqual(result.uninspected_paths, [history, notes]);
  assert.deepEqual(await readFile(indexPath), indexBefore);
});

test("MCP CV1 fixture releases its exact orphan, preserves notebook records in a scoped commit, and preps without changing the target", async t => {
  const { root, put, binding } = await fixture(t);
  const data = path.join(binding.gitDir, "captain-mcp-fixture-state");
  const source = path.join(root, ".captain-sdlc", "worktrees", "first-source");
  await mkdir(path.dirname(source), { recursive: true });
  await git(["worktree", "add", "-b", "first-source", source], root);
  await put(".captain-sdlc/worktrees/first-source/product.txt", "fixture feature\n");
  await git(["add", "--", "product.txt"], source);
  await git(["commit", "-m", "fix(test): retain a source change"], source);
  const sourceHead = await git(["rev-parse", "HEAD"], source);
  const waitingRefs = ["first-source", "second-source", "third-source", "fourth-source"];
  for (const waiting of waitingRefs.slice(1)) await git(["branch", waiting, sourceHead], root);
  const targetRef = `refs/heads/${branch}`;
  const leaseId = sha256(`${binding.commonGitDir}\0${targetRef}`.toLowerCase());
  await writeAuthorized(data, "leases", leaseId, {
    intentId: "intent-00000000-0000-4000-8000-000000000001", leaseToken: "isolated-fixture-lease-token",
    commonGitDir: binding.commonGitDir, targetBranch: branch, targetOid: binding.head,
  });
  const original = notesContent([namedNote]);
  await put(notes, original);
  await put(history, historyContent);
  const pluginRoot = path.resolve(import.meta.dirname, "..");
  const client = new Client({ name: "captain-cv1-fixture", version: "1" });
  const transport = new StdioClientTransport({
    command: process.execPath, args: [path.join(pluginRoot, "dist", "server.js")],
    cwd: pluginRoot, env: { CAPTAIN_PLUGIN_DATA: data, CAPTAIN_DIAGNOSTIC_SCOPE: "operator" }, stderr: "pipe",
  });
  await client.connect(transport);
  try {
    const call = async (name: string, args: Record<string, unknown>, error = false) => {
      const response = await client.callTool({ name, arguments: args }, undefined, { timeout: 120_000 });
      assert.equal(response.isError === true, error, `${name}: ${JSON.stringify(response)}`);
      return response.structuredContent ?? JSON.parse((response.content as [{ text: string }])[0].text);
    };
    const session_id = "cv1-fixture-operator";
    const target = { target_worktree: root, target_ref: targetRef, source_refs: waitingRefs.map(ref => `refs/heads/${ref}`), session_id };
    const before = await call("captain_merge_target_diagnose", target);
    assert.deepEqual(before.blockers.map((item: { kind: string }) => item.kind), ["branch_lease", "target_dirt"]);
    assert.equal(before.lease.state, "held");
    assert.deepEqual(before.blockers.map((item: { affected_sources: string[] }) => item.affected_sources), [target.source_refs, target.source_refs]);
    const diagnosis = await call("captain_branch_lease_diagnose", { project_root: root, target_worktree: root, target_branch: branch, session_id });
    assert.equal(diagnosis.eligible, true);
    const leaseRequest = {
      ...diagnosis.recovery.args, reason: "Release only the generated orphan reservation in the CV1 fixture",
      user_authorization: "Use repossession for this isolated fixture and retain both worktrees.",
    };
    const release = await call("captain_repossess_branch_lease", leaseRequest);
    assert.equal(release.state, "released");
    assert.deepEqual(await call("captain_repossess_branch_lease", leaseRequest), release);
    const afterRelease = await call("captain_merge_target_diagnose", target);
    assert.deepEqual(afterRelease.blockers.map((item: { kind: string }) => item.kind), ["target_dirt"]);
    assert.equal(afterRelease.target.head, binding.head);
    const bookkeeping = await call("captain_finalize_bookkeeping", {
      session_id, worktree: root, task_id: "CV1-fixture-records", paths: [notes, history],
      disposition: "commit", subject: "docs(captain): retain the open fixture note",
      expected_snapshot: afterRelease.dirt.notebook_disposition.expected_snapshot,
    });
    const refreshed = await call("captain_merge_target_diagnose", target);
    assert.deepEqual(refreshed.blockers, []);
    assert.notEqual(refreshed.target.head, binding.head);
    assert.equal(refreshed.target.head, bookkeeping.commit_oid);
    assert.equal(await git(["show", `HEAD:${notes}`], root), original.trim());
    assert.equal(await git(["show", `HEAD:${history}`], root), historyContent.trim());
    await assertWorktreeBinding(source, "first-source", binding.commonGitDir, sourceHead, true);
    const beforePrep = await readFile(path.join(binding.gitDir, "index"));
    const prepArgs = { source_worktree: source, target_worktree: root, target_branch: branch, session_id };
    const pending = await call("captain_merge_prep", prepArgs);
    assert.equal(pending.state, "needs_commit");
    assert.equal(await git(["rev-parse", "MERGE_HEAD"], source), bookkeeping.commit_oid);
    const prep = await call("captain_merge_prep", {
      ...prepArgs, merge_id: pending.merge_id,
      commit: { paths: [notes, history], subject: "docs(captain): bring reviewed notebook records into the source" },
    });
    assert.equal(prep.state, "ready");
    assert.equal(prep.receipt_valid, true);
    assert.equal(prep.target_binding.head, bookkeeping.commit_oid);
    assert.deepEqual(await readFile(path.join(root, notes)), Buffer.from(original));
    assert.deepEqual(await readFile(path.join(root, history)), Buffer.from(historyContent));
    assert.deepEqual(await readFile(path.join(binding.gitDir, "index")), beforePrep);
    await assertWorktreeBinding(root, branch, binding.commonGitDir, bookkeeping.commit_oid, true, binding.gitDir);
  } finally {
    await client.close();
  }
});
