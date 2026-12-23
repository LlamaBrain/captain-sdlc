import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { hostname } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { acquireAuthorizedLease, releaseAuthorizedLease } from "../src/authority.js";
import type { GitHubHostTransport } from "../src/github-host-transport.js";
import { MergeWorkflowStore } from "../src/merge-workflow.js";
import { recordUserAuthorizations } from "../src/user-authorization.js";

const exec = promisify(execFile);
const git = async (cwd: string, ...args: string[]) => (await exec("git", args, { cwd, windowsHide: true })).stdout.trim();
const runner = async () => ({ exitCode: 0, stdout: "fixture build passed", stderr: "" });
const repo = { id: 7371, fullName: "fixture/captain" };

async function fixture(t: TestContext, options: { hosted?: boolean; badProof?: boolean; keepWorktrees?: boolean; archivedReplacement?: boolean } = {}) {
  const scratch = await realpath(fileURLToPath(new URL(".", import.meta.url)));
  const folder = await mkdtemp(path.join(scratch, "sup-"));
  t.after(async () => {
    assert.equal(path.dirname(folder), scratch);
    assert.match(path.basename(folder), /^sup-[a-zA-Z0-9]{6}$/);
    await rm(folder, { recursive: true });
  });
  const retained = path.join(folder, "p"), source = path.join(folder, "s"), target = path.join(folder, "t"), data = path.join(folder, "a");
  await mkdir(path.join(retained, ".captain-sdlc"), { recursive: true });
  await git(retained, "init", "-b", "main");
  await git(retained, "config", "core.autocrlf", "false");
  await git(retained, "config", "user.name", "Captain Fixture");
  await git(retained, "config", "user.email", "captain@example.invalid");
  await git(retained, "remote", "add", "origin", `https://github.com/${repo.fullName}.git`);
  await writeFile(path.join(retained, ".captain-sdlc", "codex-policy.json"), JSON.stringify({
    profile: "low", visualRequired: false, commands: { build: "fixture build", ticket: "fixture ticket",
      "feature-smoke": "fixture smoke", "affected-regression": "fixture regression" },
    commit: { conventional: true, require_version_suffix: false, require_task_trailer: false, version_file: "VERSION",
      version_surfaces: [], changelog_files: ["CHANGELOG.md"] },
  }));
  await writeFile(path.join(retained, ".captain-sdlc", "merge-policy.json"), JSON.stringify({
    schema_version: 1, strictness: "low", hosted_squash: { ...repo, required_checks: [{ name: "fixture-ci", appId: 7372 }] },
  }));
  await writeFile(path.join(retained, "old.txt"), "to be deleted\n");
  await writeFile(path.join(retained, "VERSION"), "1.0.0\n");
  await writeFile(path.join(retained, "CHANGELOG.md"), "fixture baseline\n");
  await git(retained, "add", ".");
  await git(retained, "commit", "-m", "fixture baseline");
  const targetBranch = options.hosted ? "review-target" : "main";
  if (!options.hosted) await git(retained, "switch", "-c", "keeper");
  await git(retained, "worktree", "add", ...(options.hosted ? ["-b", targetBranch, target] : [target, targetBranch]));
  await git(retained, "worktree", "add", "-b", "task", source);
  await writeFile(path.join(source, "feature.txt"), "required content\n");
  await git(source, "rm", "old.txt");
  await git(source, "add", "feature.txt");
  await git(source, "commit", "-m", "fixture implementation");
  let landed = "", hostWrites = 0;
  const sourceHead = await git(source, "rev-parse", "HEAD");
  let suppliedSourceHead = sourceHead;
  let suppliedPullTarget = "refs/heads/main";
  let suppliedRepository = repo;
  let suppliedArchiveHead = sourceHead;
  const hostedTrees = new Map<string, string>();
  const host: GitHubHostTransport = {
    readPullRequest: async () => ({ number: 1, state: "closed", merged: true, landed, draft: false,
      source: { repository: repo, ref: "refs/heads/reconciled-task", head: suppliedSourceHead },
      target: { repository: suppliedRepository, ref: suppliedPullTarget, head: landed } }),
    readBranchHead: async (_repository, ref) => ref.startsWith("refs/heads/archive/") ? suppliedArchiveHead : landed,
    readCommitTree: async (_repository, oid) => {
      const value = hostedTrees.get(oid);
      assert.ok(value, "host fixture has no tree for the exact requested commit");
      return value;
    },
    readTopicHead: async () => null, listOpenPullRequests: async () => [],
    assertRequiredChecks: async () => [], mergeSquash: async () => { hostWrites++; throw new Error("supersession attempted host mutation"); },
  };
  const store = new MergeWorkflowStore(data, runner, host);
  const historical = { source_worktree: source, target_worktree: target, target_branch: targetBranch, session_id: "historical-session" };
  const ready = await store.prep(historical);
  assert.equal(ready.state, "ready", ready.failure);
  if (!options.keepWorktrees) {
    await git(retained, "worktree", "remove", source);
    await git(retained, "worktree", "remove", target);
  }
  if (!options.hosted) await git(retained, "switch", "main");
  await git(retained, "cherry-pick", sourceHead);
  let archivedReplacement: { archived_ref: string; archived_head: string; replacement_head: string; historical_common_git_dir: string } | undefined;
  if (options.archivedReplacement) {
    const archived_ref = "refs/heads/archive/fixture-original";
    await git(retained, "branch", "archive/fixture-original", sourceHead);
    await writeFile(path.join(retained, "feature.txt"), "independently repaired content\n");
    await git(retained, "add", "feature.txt");
    await git(retained, "commit", "--amend", "-m", "repair replaces the archived preparation");
    suppliedSourceHead = await git(retained, "rev-parse", "HEAD");
    await git(retained, "branch", "replacement-source", suppliedSourceHead);
    archivedReplacement = { archived_ref, archived_head: sourceHead, replacement_head: suppliedSourceHead,
      historical_common_git_dir: ready.target_binding.commonGitDir };
  }
  if (options.badProof) await writeFile(path.join(retained, "feature.txt"), "wrong content\n");
  if (!options.archivedReplacement) await writeFile(path.join(retained, "only-new.txt"), "unrelated landed change\n");
  await git(retained, "add", "--all");
  await git(retained, "commit", "--amend", "-m", "independent verified integration");
  landed = await git(retained, "rev-parse", "HEAD");
  if (archivedReplacement) {
    await git(retained, "update-ref", "refs/remotes/origin/main", landed);
    hostedTrees.set(landed, await git(retained, "rev-parse", `${landed}^{tree}`));
    hostedTrees.set(archivedReplacement.replacement_head, await git(retained, "rev-parse", `${archivedReplacement.replacement_head}^{tree}`));
  }

  const child = spawn(process.execPath, ["-e", "0"], { windowsHide: true, stdio: "ignore" });
  const stopped = child.pid;
  assert.ok(stopped);
  await once(child, "exit");
  const leaseId = createHash("sha256").update(`merge-operation\0${ready.merge_id}`).digest("hex");
  const token = "retired-fixture-owner";
  await acquireAuthorizedLease(data, leaseId, { intentId: ready.merge_id, sessionId: historical.session_id,
    leaseToken: token, operation: "integration", ownerPid: stopped, ownerHost: hostname() });
  await releaseAuthorizedLease(data, leaseId, ready.merge_id, token);
  const operatorSession = "current-operator-session";
  const args = { merge_id: ready.merge_id, session_id: historical.session_id, expected_revision: ready.revision,
    operator_session_id: operatorSession, retained_worktree: retained, integration_branch: "main", integrated_head: landed,
    reason: "Authenticated external integration superseded this historical preparation", ...(options.hosted ? { pull_request: 1, repository: repo.fullName } : {}),
    ...(archivedReplacement ? { archived_replacement: archivedReplacement, repository_id: repo.id } : {}) };
  const approve = async (revoke = false, explicitReplacement = true, approvalRoot = retained,
    source: "UserPromptSubmit" | "client-adapter" = archivedReplacement && explicitReplacement ? "UserPromptSubmit" : "client-adapter") => (await recordUserAuthorizations(data, {
    projectRoot: approvalRoot, sessionId: operatorSession, turnId: revoke ? "revoke" : explicitReplacement ? `approve-${source}` : "approve-equivalence", source,
    prompt: `${revoke ? "Do not supersede" : "Supersede"} Merge Prep ${ready.merge_id} revision ${ready.revision} with ${landed} on main${options.hosted ? ` for PR #1 of ${repo.fullName}` : ""}` +
      (archivedReplacement && explicitReplacement ? ` retaining ${archivedReplacement.archived_head} at ${archivedReplacement.archived_ref} and replacing it with ${archivedReplacement.replacement_head} from "${archivedReplacement.historical_common_git_dir}" in repository ${repo.id}` : ""),
  }))[0]?.id;
  return { store, args, data, ready, retained, source, target, leaseId, hostWrites: () => hostWrites, approve,
    replaceHostedSource: (head: string) => { suppliedSourceHead = head; },
    replaceHostedArchive: (head: string) => { suppliedArchiveHead = head; },
    alterHost: (targetRef: string, repository: typeof repo) => { suppliedPullTarget = targetRef; suppliedRepository = repository; } };
}

test("supersession is one terminal signed revision, keeps original evidence, and replays without Git or host writes", async t => {
  const f = await fixture(t, { hosted: true });
  const beforeRefs = await git(f.retained, "show-ref");
  const index = path.join(f.retained, ".git", "index");
  const beforeIndex = await readFile(index);
  assert.equal(typeof f.store.supersedeHistoricalPrep, "function", "ready historical Prep has no supported terminal supersession API");
  const approval = await f.approve();
  assert.ok(approval, "exact supersession requires a signed current operator approval");
  const request = { ...f.args, authorization_id: approval };
  const result = await f.store.supersedeHistoricalPrep(request, { operator: true });
  assert.equal(result.state, "superseded");
  assert.equal(result.revision, f.ready.revision + 1);
  assert.equal(result.captain_green, false);
  assert.deepEqual(result.gates, f.ready.gates);
  assert.equal(result.supersession?.integrated_head, request.integrated_head);
  assert.deepEqual(await f.store.supersedeHistoricalPrep(request, { operator: true }), result);
  assert.equal((await f.store.status(request)).state, "superseded");
  await assert.rejects(f.store.back(request), /superseded/i);
  await assert.rejects(f.store.supersedeHistoricalPrep({ ...request, reason: "changed scope" }, { operator: true }), /exact|differs/i);
  const history = (await readdir(path.join(f.data, "merge-revisions"))).filter(name => name.startsWith(request.merge_id));
  assert.equal(history.length, f.ready.revision + 2);
  assert.equal(await git(f.retained, "show-ref"), beforeRefs);
  assert.deepEqual(await readFile(index), beforeIndex);
  assert.equal(f.hostWrites(), 0);
});

test("operator authority, exact revision, released lease, verified scope and authentic hosted binding are independent requirements", async t => {
  const f = await fixture(t, { hosted: true });
  const approval = await f.approve();
  assert.ok(approval);
  const request = { ...f.args, authorization_id: approval };
  await assert.rejects(f.store.supersedeHistoricalPrep(request, { operator: false }), /operator/i);
  await assert.rejects(f.store.supersedeHistoricalPrep({ ...request, expected_revision: request.expected_revision - 1 }, { operator: true }), /revision/i);
  await assert.rejects(f.store.supersedeHistoricalPrep({ ...request, authorization_id: "a".repeat(64) }, { operator: true }), /authorization|approval/i);
  await assert.rejects(f.store.supersedeHistoricalPrep({ ...request, operator_session_id: request.session_id }, { operator: true }), /operator|approval/i);
  assert.ok(await f.approve(true));
  await assert.rejects(f.store.supersedeHistoricalPrep(request, { operator: true }), /revoked/i);
  await acquireAuthorizedLease(f.data, f.leaseId, { intentId: request.merge_id, sessionId: request.session_id,
    leaseToken: "busy", operation: "integration", ownerPid: process.pid, ownerHost: hostname() });
  await assert.rejects(f.store.supersedeHistoricalPrep(request, { operator: true }), /released|active|held/i);
  await releaseAuthorizedLease(f.data, f.leaseId, request.merge_id, "busy");
  await assert.rejects(f.store.supersedeHistoricalPrep(request, { operator: true }), /owner.*active|stopped/i);
  assert.equal((await f.store.status(request)).state, "ready");
});

test("rejects a forged PR destination, a different repository binding, and a changed landed scope", async t => {
  const f = await fixture(t, { hosted: true });
  const authorization_id = await f.approve();
  assert.ok(authorization_id);
  f.alterHost("refs/heads/wrong", repo);
  await assert.rejects(f.store.supersedeHistoricalPrep({ ...f.args, authorization_id }, { operator: true }), /PR|destination/i);
  f.alterHost("refs/heads/main", { id: repo.id + 1, fullName: repo.fullName });
  await assert.rejects(f.store.supersedeHistoricalPrep({ ...f.args, authorization_id }, { operator: true }), /host|repository|PR/i);
  const otherRepo = path.join(path.dirname(f.retained), "different");
  await git(f.retained, "clone", "--no-hardlinks", f.retained, otherRepo);
  await assert.rejects(f.store.supersedeHistoricalPrep({ ...f.args, authorization_id, retained_worktree: otherRepo }, { operator: true }), /repository binding diverged/i);
  const changed = await fixture(t, { badProof: true });
  const changedApproval = await changed.approve();
  assert.ok(changedApproval);
  await assert.rejects(changed.store.supersedeHistoricalPrep({ ...changed.args, authorization_id: changedApproval }, { operator: true }), /prepared scope|scope.*differs/i);
});

test("an exact present old checkout is preserved and a moved historical ref is refused", async t => {
  const f = await fixture(t, { hosted: true, keepWorktrees: true });
  const approval = await f.approve();
  assert.ok(approval);
  const request = { ...f.args, authorization_id: approval };
  const sourceHead = await git(f.source, "rev-parse", "HEAD");
  const targetHead = await git(f.target, "rev-parse", "HEAD");
  await git(f.source, "reset", "--hard", targetHead);
  await assert.rejects(f.store.supersedeHistoricalPrep(request, { operator: true }), /historical worktree identity or ref changed/i);
  await git(f.source, "reset", "--hard", sourceHead);

  const saved = `${f.source}-saved`, replacement = `${f.source}-replacement`;
  const pointer = await readFile(path.join(f.source, ".git"));
  await rename(f.source, saved);
  await mkdir(f.source);
  await writeFile(path.join(f.source, ".git"), pointer);
  assert.equal(await git(f.source, "rev-parse", "HEAD"), sourceHead);
  await assert.rejects(f.store.supersedeHistoricalPrep(request, { operator: true }), /historical worktree identity.*replaced/i);
  await rename(f.source, replacement);
  await rename(saved, f.source);
  const layout = await git(f.retained, "worktree", "list", "--porcelain");
  assert.equal((await f.store.supersedeHistoricalPrep(request, { operator: true })).state, "superseded");
  assert.equal(await git(f.source, "rev-parse", "HEAD"), sourceHead);
  assert.equal(await git(f.target, "rev-parse", "HEAD"), targetHead);
  assert.equal(await git(f.retained, "worktree", "list", "--porcelain"), layout);
});

test("the operator-only MCP tool applies signed exact authorization from the current session", { timeout: 90_000 }, async t => {
  const f = await fixture(t);
  const authorization_id = await f.approve();
  assert.ok(authorization_id);
  const request = { ...f.args, authorization_id };
  const cwd = fileURLToPath(new URL("..", import.meta.url));
  const script = 'import { startCaptainMcp } from "./src/server.ts"; await startCaptainMcp();';
  const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "--eval", script], {
    cwd, windowsHide: true, stdio: ["pipe", "pipe", "inherit"],
    env: { ...process.env, CAPTAIN_PLUGIN_DATA: f.data, CAPTAIN_DIAGNOSTIC_SCOPE: "operator" },
  });
  const closed = once(child, "close");
  const replies = createInterface({ input: child.stdout });
  t.after(async () => {
    replies.close();
    child.stdin.end();
    if (child.exitCode === null) child.kill();
    await closed;
  });
  const rpc = async (id: number, method: string, params: Record<string, unknown>) => {
    const pending = once(replies, "line", { signal: AbortSignal.timeout(30_000) });
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    const [line] = await pending;
    const reply = JSON.parse(line);
    assert.equal(reply.id, id);
    assert.equal(reply.error, undefined, JSON.stringify(reply));
    return reply.result;
  };
  await rpc(1, "initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "fixture", version: "1" } });
  child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
  const tools = await rpc(2, "tools/list", {});
  assert.ok(tools.tools.some((tool: {name: string}) => tool.name === "captain_supersede_merge_prep"));
  const response = await rpc(3, "tools/call", { name: "captain_supersede_merge_prep", arguments: request });
  assert.equal(response.structuredContent?.state, "superseded", JSON.stringify(response));
  assert.equal((await f.store.status(request)).state, "superseded");
});

test("an archived replacement closes the old Prep with independent proof and exact signed disposition", { timeout: 120_000 }, async t => {
  const f = await fixture(t, { hosted: true, archivedReplacement: true });
  const exact = f.args.archived_replacement;
  assert.ok(exact);
  const generic = await f.approve(false, false);
  assert.ok(generic);
  const { archived_replacement, ...equivalent } = f.args;
  await assert.rejects(f.store.supersedeHistoricalPrep({ ...equivalent, authorization_id: generic }, { operator: true }), /prepared scope/i);
  const adapter = await f.approve(false, true, f.retained, "client-adapter");
  assert.ok(adapter);
  await assert.rejects(f.store.supersedeHistoricalPrep({ ...f.args, authorization_id: adapter }, { operator: true }), /approval/i);
  const signed = await f.approve();
  assert.ok(signed, "the existing authorization flow must capture the exact archival and replacement selectors");
  const request = { ...f.args, authorization_id: signed };
  await assert.rejects(f.store.supersedeHistoricalPrep({ ...request, authorization_id: generic }, { operator: true }), /approval/i);
  await git(f.retained, "update-ref", exact.archived_ref, exact.replacement_head, exact.archived_head);
  await assert.rejects(f.store.supersedeHistoricalPrep(request, { operator: true }), /archive.*exact|archive.*changed/i);
  await git(f.retained, "update-ref", exact.archived_ref, exact.archived_head, exact.replacement_head);
  f.replaceHostedSource(exact.archived_head);
  await assert.rejects(f.store.supersedeHistoricalPrep(request, { operator: true }), /PR source.*replacement/i);
  f.replaceHostedSource(exact.replacement_head);
  const before = await git(f.retained, "show-ref");
  const terminal = await f.store.supersedeHistoricalPrep(request, { operator: true });
  assert.equal(terminal.state, "superseded");
  assert.equal(terminal.integrated_head, undefined);
  assert.equal(terminal.retirement_authorization, undefined);
  assert.equal(terminal.supersession?.archived_replacement?.archived_head, exact.archived_head);
  assert.equal(terminal.supersession?.archived_replacement?.replacement_head, exact.replacement_head);
  assert.deepEqual(await f.store.supersedeHistoricalPrep(request, { operator: true }), terminal);
  assert.equal(await git(f.retained, "show-ref"), before);
  assert.equal(f.hostWrites(), 0);
});

test("archived clone replacement uses canonical tracking and authenticated trees without moving the checked-out target", { timeout: 120_000 }, async t => {
  const f = await fixture(t, { hosted: true, archivedReplacement: true });
  const archive = f.args.archived_replacement;
  assert.ok(archive);
  const canonical = path.join(path.dirname(f.retained), "canonical");
  await git(path.dirname(canonical), "clone", "--no-local", "--single-branch", "--no-tags", f.retained, canonical);
  await git(canonical, "fetch", "--no-tags", f.retained, `${archive.archived_ref}:refs/remotes/origin/archive/fixture-original`);
  await git(canonical, "remote", "set-url", "origin", `https://github.com/${repo.fullName}.git`);
  await git(canonical, "reset", "--hard", `${f.args.integrated_head}^`);
  await assert.rejects(git(canonical, "cat-file", "-t", archive.replacement_head));

  const authorization_id = await f.approve(false, true, canonical);
  assert.ok(authorization_id);
  const request = { ...f.args, retained_worktree: canonical, authorization_id };
  await assert.rejects(f.store.supersedeHistoricalPrep(request, { operator: true }), /historical disposable clone.*absent/i);
  await rename(f.retained, `${f.retained}-disposed`);
  const index = path.join(canonical, ".git", "index");
  const beforeIndex = await readFile(index);
  const branch = await git(canonical, "rev-parse", "HEAD");
  await git(canonical, "update-ref", "refs/remotes/origin/main", branch, f.args.integrated_head);
  await assert.rejects(f.store.supersedeHistoricalPrep(request, { operator: true }), /tracking target.*authenticated/i);
  await git(canonical, "update-ref", "refs/remotes/origin/main", f.args.integrated_head, branch);
  f.replaceHostedArchive(archive.replacement_head);
  await assert.rejects(f.store.supersedeHistoricalPrep(request, { operator: true }), /hosted archive.*exact original/i);
  f.replaceHostedArchive(archive.archived_head);
  const refs = await git(canonical, "show-ref");
  const terminal = await f.store.supersedeHistoricalPrep(request, { operator: true });
  assert.equal(terminal.state, "superseded");
  assert.equal(terminal.supersession?.archived_replacement?.historical_common_git_dir, path.resolve(archive.historical_common_git_dir));
  assert.notEqual(terminal.supersession?.archived_replacement?.retained_common_git_dir, archive.historical_common_git_dir);
  assert.deepEqual(await f.store.supersedeHistoricalPrep(request, { operator: true }), terminal);
  assert.equal(await git(canonical, "show-ref"), refs);
  assert.equal(await git(canonical, "rev-parse", "HEAD"), branch);
  assert.deepEqual(await readFile(index), beforeIndex);
  assert.equal(f.hostWrites(), 0);
});
