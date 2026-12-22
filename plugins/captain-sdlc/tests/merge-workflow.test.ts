import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { access, mkdir, mkdtemp, readFile, readdir, realpath, rm, unlink, writeFile } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { once } from "node:events";
import path from "node:path";
import { promisify } from "node:util";
import { acquireAuthorizedLease, putAuthorizedOnceExact, readAuthorizedLease, readAuthorizedLeaseSnapshotReadOnly, releaseAuthorizedLease } from "../src/authority.js";
import { LifecycleStore } from "../src/lifecycle.js";
import { assertWorktreeBinding, commitAtomic, commitEvidence, ensureWorktree, repositoryIdentity, sourceState, loadPolicy } from "../src/workspace.js";
import { MergeWorkflowStore } from "../src/merge-workflow.js";
import { captainBegin, captainIssueIntent } from "../src/server.js";
import { cleanupRegisteredWorktrees } from "../src/worktree-cleanup.js";
import { readWorktreeRegistration, storageRegistrationId } from "../src/worktree-storage.js";
const exec = promisify(execFile);
const git = async (cwd: string, ...args: string[]) => (await exec("git", args, { cwd, windowsHide: true })).stdout.trim();
const ok = { exitCode: 0, stdout: "pass", stderr: "" };
async function fixture(strictness = "low", registered = false, hostedRepository?: { id: number; fullName: string }, pruneLocal = false,
  retirement_reference?: { files: string[]; required: boolean }, fixtureTemp = tmpdir(), hostedConfig: Record<string, unknown> = {}) {
  const container = await mkdtemp(path.join(fixtureTemp, "captain-merge-")), target = path.join(container, "target"), source = path.join(target, ".captain-sdlc", "worktrees", "task"), data = path.join(container, "authority");
  await mkdir(target); await git(target, "init", "-b", "main"); await git(target, "config", "core.autocrlf", "false"); await git(target, "config", "user.name", "Captain Test"); await git(target, "config", "user.email", "captain@example.invalid"); await mkdir(path.join(target, ".captain-sdlc"));
  await writeFile(path.join(target, ".captain-sdlc", "codex-policy.json"), JSON.stringify({ profile: "low", visualRequired: false, commands: { build: "trusted build", ticket: "trusted ticket", "feature-smoke": "trusted smoke", "affected-regression": "trusted affected", "super-smoke": "trusted ritual" }, commit: { conventional: true, require_version_suffix: false, require_task_trailer: false, version_file: "VERSION", version_surfaces: [], changelog_files: ["CHANGELOG.md"] }, sourceManifestExcludes: ["Temp"] }));
  const hosted_squash = hostedRepository ? { ...hostedRepository, allow_captain_merge: true, automation_mode: "solo",
    prune_local_ref: pruneLocal, required_checks: [{ name: "fixture-ci", appId: 4432 }], ...hostedConfig } : undefined;
  await writeFile(path.join(target, ".captain-sdlc", "merge-policy.json"), JSON.stringify({ schema_version: 1, strictness, hosted_squash, retirement_reference })); await writeFile(path.join(target, ".gitignore"), "Temp/\nvendor/\nvendor.meta\n.captain-sdlc/worktrees/\n"); await writeFile(path.join(target, "shared.txt"), "base\n"); await writeFile(path.join(target, "VERSION"), "1.0.0\n"); await writeFile(path.join(target, "CHANGELOG.md"), "base\n"); await git(target, "add", "."); await git(target, "commit", "-m", "baseline"); await git(target, "worktree", "add", "-b", "task", source);
  if (registered) {
    await git(target, "worktree", "remove", source);
    await ensureWorktree(target, await git(target, "rev-parse", "HEAD"), "task", "task", undefined, data);
  }
  return { container, target, source, data, args: { source_worktree: source, target_worktree: target, target_branch: "main", session_id: "session-a" } };
}
for (const scenario of ["disabled", "missing correlation", "revoked", "exact correlation", "check rerun", "destination changes", "stopped handoff"] as const)
test(`shared hosted external prepare: ${scenario}`, async t => {
  const repository = { id: 4431, fullName: "fixture/captain" };
  const f = await fixture("low", true, repository, true, undefined, tmpdir(),
    { automation_mode: "shared", allow_captain_merge: false, allow_external_retirement: scenario !== "disabled", prune_remote_ref: true });
  t.after(async () => {
    assert.equal(path.dirname(f.container), path.resolve(tmpdir()));
    assert.match(path.basename(f.container), /^captain-merge-/);
    await rm(f.container, { recursive: true });
  });
  await commit(f.source, "task.txt", "external reviewed change\n");
  const head = await git(f.source, "rev-parse", "HEAD");
  const base = await git(f.target, "rev-parse", "HEAD");
  const request = { mode: "prepare-external" as const, pull_request: 7 };
  let landed: string | null = null;
  let hostedTarget: string | undefined;
  let putCalls = 0;
  let checksAllowed = false;
  let checkId = 4433;
  const host = {
    readPullRequest: async () => ({
      number: 7, state: landed ? "closed" as const : "open" as const, merged: Boolean(landed), landed, draft: false,
      source: { repository, ref: "refs/heads/task", head },
      target: { repository, ref: "refs/heads/main", head: await git(f.target, "rev-parse", "HEAD") },
    }),
    readBranchHead: async () => hostedTarget ?? git(f.target, "rev-parse", "HEAD"),
    readTopicHead: async () => head,
    listOpenPullRequests: async () => [],
    assertRequiredChecks: async (_repository: unknown, checkHead: string) => {
      assert.equal(checkHead, head);
      if (!checksAllowed) throw new Error("Fixture hosted check did not pass");
      return [{ name: "fixture-ci", appId: 4432, id: scenario === "check rerun" ? checkId++ : checkId, head }];
    },
    mergeSquash: async () => { putCalls++; throw new Error("Shared preparation cannot send PUT"); },
  };
  const runner = async () => ok;
  const lifecycle = new LifecycleStore(f.data, runner);
  const store = new MergeWorkflowStore(f.data, runner, host);
  const ready = await store.prep(f.args);
  const args = { merge_id: ready.merge_id, session_id: f.args.session_id };
  if (scenario === "disabled") {
    await assert.rejects(store.back({ ...args, hosted: request }), /committed destination policy does not authorize/i);
    assert.equal((await store.status(args)).state, "ready");
    assert.equal(putCalls, 0);
    return;
  }
  await assert.rejects(store.back({ ...args, hosted: request }), /approval.*unavailable/i);
  await lifecycle.recordUserAuthorization({ projectRoot: f.source, sessionId: f.args.session_id, turnId: "external-approval",
    prompt: "merge to main", source: "client-adapter" });
  await assert.rejects(store.back({ ...args, hosted: request }), /check did not pass/i);
  await assert.rejects(store.back({ ...args, hosted: { pull_request: 7, title: "fix: direct", message: "" } }), /does not authorize/i);
  checksAllowed = true;
  const armed = await store.back({ ...args, hosted: request });
  assert.equal(armed.state, "integrating");
  const trailer = armed.hosted_handoff?.append_to_squash_body;
  assert.match(trailer ?? "", /^Captain-Retirement: [a-f0-9]{64}$/);
  assert.equal(armed.hosted_handoff?.pull_request, 7);
  assert.equal(await git(f.target, "rev-parse", "HEAD"), base);
  assert.equal(await git(f.source, "rev-parse", "HEAD"), head);
  assert.equal(putCalls, 0);
  const pending = await store.status(args);
  assert.equal(pending.hosted_handoff, undefined);
  assert.ok(!JSON.stringify(pending).includes(trailer!));
  await assert.rejects(store.back({ ...args, session_id: "other-session", hosted: request }), /session ownership mismatch/i);
  await assert.rejects(store.back({ ...args, hosted: { ...request, pull_request: 8 } }), /does not match the signed hosted PR/i);
  assert.equal((await store.back({ ...args, hosted: request })).hosted_handoff?.append_to_squash_body, trailer);
  const before = await store.resumeRepositoryRetirements(ready.source_binding.commonGitDir, f.target);
  assert.equal(before[0].state, "pending");
  assert.match(before[0].next_action ?? "", /awaiting external squash/i);
  assert.ok(!JSON.stringify(before).includes(trailer!));
  await access(f.source);
  if (scenario === "check rerun") {
    checksAllowed = false;
    const fresh = new MergeWorkflowStore(f.data, runner, host);
    const blocked = await fresh.resumeRepositoryRetirements(ready.source_binding.commonGitDir, f.target);
    assert.equal(blocked[0].state, "blocked");
    assert.match(blocked[0].reason ?? "", /check did not pass/i);
    assert.match(blocked[0].next_action ?? "", /check/i);
    checksAllowed = true;
    assert.equal((await fresh.back({ ...args, hosted: request })).hosted_handoff?.append_to_squash_body, trailer);
    await access(f.source);
    assert.equal(putCalls, 0);
    return;
  }
  if (scenario === "destination changes") {
    const tree = await git(f.target, "rev-parse", `${base}^{tree}`);
    const fresh = new MergeWorkflowStore(f.data, runner, host);
    hostedTarget = await git(f.target, "commit-tree", tree, "-m", "diverged hosted target");
    await assert.rejects(fresh.back({ ...args, hosted: request }), /destination.*approved base/i);
    const blocked = await fresh.resumeRepositoryRetirements(ready.source_binding.commonGitDir, f.target);
    assert.equal(blocked[0].state, "blocked");
    assert.match(blocked[0].reason ?? "", /destination.*approved base/i);
    assert.match(blocked[0].next_action ?? "", /prep|destination/i);
    hostedTarget = await git(f.target, "commit-tree", tree, "-p", base, "-m", "valid hosted target descendant");
    assert.equal((await fresh.back({ ...args, hosted: request })).hosted_handoff?.append_to_squash_body, trailer);
    const pending = await fresh.resumeRepositoryRetirements(ready.source_binding.commonGitDir, f.target);
    assert.equal(pending[0].state, "pending");
    assert.match(pending[0].next_action ?? "", /awaiting external squash/i);
    await access(f.source);
    assert.equal(putCalls, 0);
    return;
  }
  if (scenario === "stopped handoff") {
    const fresh = new MergeWorkflowStore(f.data, runner, host);
    await git(f.target, "commit", "--allow-empty", "-m", "valid local advancement while the PR remains open");
    const localTip = await git(f.target, "rev-parse", "HEAD");
    const hash = (value: string) => createHash("sha256").update(value).digest("hex");
    const operationId = hash(`merge-operation\0${ready.merge_id}`);
    const ownership = { intentId: ready.merge_id, sessionId: args.session_id, ownerHost: hostname() };
    const recovery = { ...f.args, ...args, expected_revision: armed.revision, expected_lease_token: "handoff-stopped" };
    await acquireAuthorizedLease(f.data, operationId,
      { ...ownership, operation: "integration", leaseToken: "handoff-live", ownerPid: process.pid });
    const liveRecord = await readAuthorizedLeaseSnapshotReadOnly(f.data, operationId);
    await assert.rejects(fresh.recoverStaleLease({ ...recovery, expected_lease_token: "handoff-live" }), /still active/i);
    assert.deepEqual(await readAuthorizedLeaseSnapshotReadOnly(f.data, operationId), liveRecord);
    await releaseAuthorizedLease(f.data, operationId, ready.merge_id, "handoff-live");

    const stopped = { ...ownership, ownerPid: await stoppedOwnerPid(t) };
    await acquireAuthorizedLease(f.data, operationId,
      { ...stopped, operation: "integration", leaseToken: recovery.expected_lease_token });
    const leaseIds = [operationId];
    for (const binding of [ready.source_binding, ready.target_binding]) {
      const id = hash(`${path.resolve(binding.commonGitDir)}\0refs/heads/${binding.branch}`.toLowerCase());
      leaseIds.push(id);
      await acquireAuthorizedLease(f.data, id, { ...stopped, operation: "integration-branch", leaseToken: `interrupted-${binding.branch}`,
        commonGitDir: binding.commonGitDir, targetBranch: binding.branch, targetOid: binding.head,
        mergeOperationToken: recovery.expected_lease_token });
    }
    const snapshots = () => Promise.all(leaseIds.map(id => readAuthorizedLeaseSnapshotReadOnly(f.data, id)));
    const held = await snapshots();
    const unchanged = async () => assert.deepEqual(await snapshots(), held);
    const recoveryFailure = async () => {
      const message = await fresh.recoverStaleLease(recovery).then(() => "", (error: Error) => error.message);
      assert.ok(message, "expected stopped lease recovery to preserve the original generation");
      await unchanged();
      return message;
    };
    const tree = await git(f.target, "rev-parse", `${base}^{tree}`);
    const unrelatedTarget = await git(f.target, "commit-tree", tree, "-m", "unrelated target identity");
    hostedTarget = unrelatedTarget;
    const blocked = await fresh.resumeRepositoryRetirements(ready.source_binding.commonGitDir, f.target);
    assert.equal(blocked[0].state, "blocked");
    await unchanged();
    hostedTarget = localTip;
    await git(f.target, "update-ref", "refs/heads/main", unrelatedTarget, localTip);
    const localFailure = await recoveryFailure();
    await git(f.target, "update-ref", "refs/heads/main", localTip, unrelatedTarget);
    checksAllowed = false;
    const checkFailure = await recoveryFailure();
    checksAllowed = true;
    await git(f.target, "switch", "-c", "replacement-target-branch");
    const branchFailure = await recoveryFailure();
    await git(f.target, "switch", "main");
    const report = await fresh.resumeRepositoryRetirements(ready.source_binding.commonGitDir, f.target);
    const resumed = report.find(item => item.merge_id === ready.merge_id);
    assert.equal(resumed?.state, "pending", JSON.stringify(resumed));
    assert.match(blocked[0].reason ?? "", /destination.*approved base/i);
    assert.match(localFailure, /local.*target.*approved base/i);
    assert.match(checkFailure, /check did not pass/i);
    assert.match(branchFailure, /branch/i);
    const released = await snapshots();
    assert.deepEqual(released.map(item => item?.state), ["released", "released", "released"]);
    const after = await fresh.back({ ...args, hosted: request });
    assert.equal(after.revision, armed.revision);
    assert.equal(after.hosted_handoff?.append_to_squash_body, trailer);
    assert.equal(await git(f.target, "rev-parse", "HEAD"), localTip);
    await access(f.source);
    assert.equal(putCalls, 0);
    return;
  }
  if (scenario === "revoked") {
    await lifecycle.recordUserAuthorization({ projectRoot: f.source, sessionId: f.args.session_id, turnId: "external-revocation",
      prompt: "do not merge to main", source: "client-adapter" });
    await assert.rejects(store.back({ ...args, hosted: request }), /approval.*revoked/i);
  }

  await git(f.target, "merge", "--squash", head);
  if (scenario === "missing correlation") {
    await git(f.target, "commit", "-m", "fix: uncorrelated matching squash");
    landed = await git(f.target, "rev-parse", "HEAD");
    const unverified = await store.resumeRepositoryRetirements(ready.source_binding.commonGitDir, f.target);
    assert.equal(unverified[0].state, "blocked");
    assert.match(unverified[0].reason ?? "", /exact single merge correlation trailer/);
    assert.equal((await store.status(args)).state, "integrating");
    await access(f.source);
    assert.equal(putCalls, 0);
    return;
  }
  await git(f.target, "commit", "-m", "fix: external reviewed merge", "-m", trailer!);
  landed = await git(f.target, "rev-parse", "HEAD");
  await commit(f.target, "other.txt", "unrelated target advancement\n");
  const fresh = new MergeWorkflowStore(f.data, runner, host);
  await fresh.resumeRepositoryRetirements(ready.source_binding.commonGitDir, f.target);
  const complete = await fresh.status(args);
  assert.equal(complete.integrated_head, landed);
  assert.equal(complete.receipt_valid, true);
  if (scenario === "revoked") {
    assert.equal(complete.retirement?.state, "blocked");
    assert.match(complete.retirement?.reason ?? "", /approval.*revoked/i);
    await access(f.source);
    assert.equal(putCalls, 0);
    return;
  }
  assert.equal(complete.retirement?.state, "complete");
  assert.equal(complete.hosted_handoff, undefined);
  assert.equal(complete.ref_retirement, undefined);
  await assert.rejects(access(f.source), { code: "ENOENT" });
  assert.equal(await git(f.target, "rev-parse", "refs/heads/task"), head);
  assert.equal(putCalls, 0);
});
async function commit(cwd: string, filename: string, text: string) { await writeFile(path.join(cwd, filename), text); await git(cwd, "add", filename); await git(cwd, "commit", "-m", "fix(test): change fixture"); }
async function mergeCommit(cwd: string, paths: string[], subject: string) { await writeFile(path.join(cwd, "VERSION"), "1.0.1\n"); await writeFile(path.join(cwd, "CHANGELOG.md"), "base\nmerge preparation\n"); return { paths: [...paths, "VERSION", "CHANGELOG.md"], subject }; }

test("Prep stops ready; Back alone integrates without repeating gates", async () => {
  const f = await fixture(), gates: string[] = [], store = new MergeWorkflowStore(f.data, async command => { gates.push(command); return ok; }); await commit(f.source, "task.txt", "task\n"); const before = await git(f.target, "rev-parse", "HEAD");
  const prep = await store.prep(f.args); assert.equal(prep.state, "ready"); assert.deepEqual(gates, ["trusted build"]); assert.equal(await git(f.target, "rev-parse", "HEAD"), before);
  const back = await store.back({ merge_id: prep.merge_id, session_id: f.args.session_id }); assert.equal(back.state, "merged"); assert.equal(await git(f.target, "rev-parse", "HEAD"), await git(f.source, "rev-parse", "HEAD")); assert.equal(gates.length, 1); assert.equal((await store.back({ merge_id: prep.merge_id, session_id: f.args.session_id })).state, "merged"); assert.equal(gates.length, 1);
});
test("Prep parks untracked files in both worktrees and Back restores them to their original checkout", async () => {
  const f = await fixture();
  await commit(f.source, "task.txt", "task\n");
  const targetHead = await git(f.target, "rev-parse", "HEAD");
  const stray = " local draft [1].txt";
  const sourceDraft = Buffer.from("source draft\r\n");
  await writeFile(path.join(f.source, stray), sourceDraft);
  await writeFile(path.join(f.target, stray), "target draft\n");
  let gates = 0;
  const store = new MergeWorkflowStore(f.data, async () => {
    gates++;
    assert.equal(await git(f.source, "status", "--porcelain"), "");
    assert.equal(await git(f.target, "status", "--porcelain"), "");
    return ok;
  });

  const prep = await store.prep(f.args);
  assert.equal(prep.state, "ready");
  assert.equal(await git(f.target, "rev-parse", "HEAD"), targetHead);
  await writeFile(path.join(f.target, "other.txt"), "separate stash\n");
  await git(f.target, "stash", "push", "--include-untracked", "--message", "user stash");
  const unrelated = await git(f.target, "rev-parse", "refs/stash");

  const args = { merge_id: prep.merge_id, session_id: f.args.session_id };
  const back = await store.back(args);
  assert.equal(back.state, "merged");
  assert.equal(back.receipt_valid, true);
  assert.deepEqual(await readFile(path.join(f.source, stray)), sourceDraft);
  assert.equal(await readFile(path.join(f.target, stray), "utf8"), "target draft\n");
  assert.equal(await git(f.target, "rev-parse", "refs/stash"), unrelated);
  await assert.rejects(readFile(path.join(f.target, "other.txt")), { code: "ENOENT" });
  assert.equal((await store.back(args)).revision, back.revision);
  assert.equal(gates, 1);
});

test("Back integrates when a parked path becomes tracked and retains the original in its stash", async () => {
  const f = await fixture();
  const file = "incoming.txt";
  await writeFile(path.join(f.target, file), "local draft\n");
  await commit(f.source, file, "committed file\n");
  const store = new MergeWorkflowStore(f.data, async () => ok);
  const prep = await store.prep(f.args);
  assert.equal(prep.state, "ready");

  const args = { merge_id: prep.merge_id, session_id: f.args.session_id };
  const back = await store.back(args);
  assert.equal(back.state, "merged");
  assert.equal(back.receipt_valid, true);
  assert.equal(await readFile(path.join(f.target, file), "utf8"), "committed file\n");
  const retained = back.temporary_stashes?.find(stash => stash.side === "target");
  assert.equal(retained?.state, "restore_blocked");
  assert.match(retained?.failure ?? "", /incoming\.txt/);
  assert.equal(await git(f.target, "show", retained?.stash_oid + "^3:" + file), "local draft");
  assert.equal((await store.status(args)).receipt_valid, true);
});
test("Prep remains ready when Unity regenerates ignored Addressables build outputs", async () => {
  const f = await fixture();
  const policyPath = path.join(f.source, ".captain-sdlc", "codex-policy.json");
  const policy = JSON.parse(await readFile(policyPath, "utf8"));
  policy.sourceManifestExcludes = [
    "Temp",
    "Assets/AddressableAssetsData/link.xml",
    "Assets/AddressableAssetsData/link.xml.meta",
    "Assets/AddressableAssetsData/Windows/addressables_content_state.bin",
    "Assets/AddressableAssetsData/Windows/addressables_content_state.bin.meta",
    "Assets/ThirdParty/GameAnalytics/Resources/GameAnalytics/Settings.asset",
    "Assets/TextMesh Pro/Resources/Fonts & Materials/LiberationSans SDF - Fallback.asset",
  ];
  await writeFile(policyPath, JSON.stringify(policy));
  await writeFile(path.join(f.source, ".gitignore"), "Temp/\nvendor/\nvendor.meta\n.captain-sdlc/worktrees/\nAssets/AddressableAssetsData/link.xml*\nAssets/AddressableAssetsData/*/*.bin*\nAssets/ThirdParty/\nAssets/TextMesh Pro/\n");
  await git(f.source, "add", ".captain-sdlc/codex-policy.json", ".gitignore");
  await git(f.source, "commit", "-m", "test generated Addressables policy");
  await commit(f.source, "task.txt", "task\n");
  const store = new MergeWorkflowStore(f.data, async () => {
    const generated = path.join(f.source, "Assets", "AddressableAssetsData");
    await mkdir(generated, { recursive: true });
    await writeFile(path.join(generated, "link.xml"), "<linker />\n");
    await writeFile(path.join(generated, "link.xml.meta"), "generated meta\n");
    const windows = path.join(generated, "Windows");
    await mkdir(windows, { recursive: true });
    await writeFile(path.join(windows, "addressables_content_state.bin"), "generated addressables state\n");
    await writeFile(path.join(windows, "addressables_content_state.bin.meta"), "generated state meta\n");
    const analytics = path.join(f.source, "Assets", "ThirdParty", "GameAnalytics", "Resources", "GameAnalytics");
    await mkdir(analytics, { recursive: true });
    await writeFile(path.join(analytics, "Settings.asset"), "version: 2.570.3\n");
    const fallback = path.join(f.source, "Assets", "TextMesh Pro", "Resources", "Fonts & Materials");
    await mkdir(fallback, { recursive: true });
    await writeFile(path.join(fallback, "LiberationSans SDF - Fallback.asset"), "generated fallback\n");
    return ok;
  });

  const prep = await store.prep(f.args);

  assert.equal(prep.state, "ready");
});
test("stale merge lease recovery requires the exact signed generation and resumes the same operation", async () => {
  const f = await fixture(), gates: string[] = [], store = new MergeWorkflowStore(f.data, async command => { gates.push(command); return ok; });
  const owner = await activeOwner(f, f.args.session_id); await new LifecycleStore(f.data, async () => ok).pause("active", { summary: "fixture paused for merge integration", nextSteps: ["resume after integration"] });
  await commit(f.source, "task.txt", "task\n");
  const first = await store.prep(f.args);
  gates.splice(0);
  const signedFirst = JSON.parse(await readFile(path.join(f.data, "merge-revisions", `${first.merge_id}-${first.revision}.json`), "utf8")).payload;
  const stale = { ...signedFirst, revision: signedFirst.revision + 1, previous_sha256: createHash("sha256").update(JSON.stringify(signedFirst)).digest("hex"), state: "verifying" as const, gates: [], ready_inputs: undefined, failure: undefined };
  await putAuthorizedOnceExact(f.data, "merge-revisions", `${first.merge_id}-${stale.revision}`, stale);
  await putAuthorizedOnceExact(f.data, "merge-watermarks", `${first.merge_id}-${stale.revision}`, { merge_id: first.merge_id, revision: stale.revision, sha256: createHash("sha256").update(JSON.stringify(stale)).digest("hex") });
  const staleLedger = path.join(f.data, "merge-revisions", `${first.merge_id}-${stale.revision}.json`), staleLedgerBytes = await readFile(staleLedger, "utf8");
  const staleStatus = await store.status({ merge_id: first.merge_id, session_id: f.args.session_id });
  assert.equal(staleStatus.state, "verifying");
  const leaseId = createHash("sha256").update(`merge-operation\0${first.merge_id}`).digest("hex"), leaseToken = "abandoned-generation";
  await acquireAuthorizedLease(f.data, leaseId, { intentId: first.merge_id, leaseToken, sessionId: f.args.session_id, operation: "integration" });
  const fenceId = createHash("sha256").update(`worktree-mutation\0${owner.runId}`).digest("hex");
  await acquireAuthorizedLease(f.data, fenceId, { intentId: first.merge_id, leaseToken: "abandoned-fence", sessionId: f.args.session_id, operation: "integration-worktree" });
  const bindingLeaseId = (branch: string, common: string) => createHash("sha256").update(`${path.resolve(common)}\0refs/heads/${branch}`.toLowerCase()).digest("hex");
  const sourceBranchLease = bindingLeaseId(first.source_binding.branch, first.source_binding.commonGitDir), targetBranchLease = bindingLeaseId(first.target_binding.branch, first.target_binding.commonGitDir);
  await acquireAuthorizedLease(f.data, sourceBranchLease, { intentId: first.merge_id, leaseToken: "abandoned-source-branch", sessionId: f.args.session_id, operation: "integration-branch", commonGitDir: first.source_binding.commonGitDir, targetBranch: first.source_binding.branch, targetOid: first.source_binding.head });
  await acquireAuthorizedLease(f.data, targetBranchLease, { intentId: first.merge_id, leaseToken: "abandoned-target-branch", sessionId: f.args.session_id, operation: "integration-branch", commonGitDir: first.target_binding.commonGitDir, targetBranch: first.target_binding.branch, targetOid: first.target_binding.head });
  const recovery = { merge_id: first.merge_id, session_id: f.args.session_id, source_worktree: f.source, target_worktree: f.target, target_branch: "main", expected_revision: staleStatus.revision, expected_lease_token: leaseToken, confirm_owner_stopped: true };
  await assert.rejects(() => store.recoverStaleLease({ ...recovery, confirm_owner_stopped: false }), /confirm that its owner is stopped/);
  await assert.rejects(() => store.recoverStaleLease({ ...recovery, expected_lease_token: "wrong" }), /generation|token|owner/);
  await assert.rejects(() => store.recoverStaleLease({ ...recovery, expected_revision: staleStatus.revision - 1 }), /revision/);
  assert.equal((await readAuthorizedLease<any>(f.data, leaseId)).leaseToken, leaseToken);
  const sourceHead = await git(f.source, "rev-parse", "HEAD"), targetHead = await git(f.target, "rev-parse", "HEAD");
  await store.recoverStaleLease(recovery);
  assert.equal(await readFile(staleLedger, "utf8"), staleLedgerBytes);
  assert.equal(await git(f.source, "rev-parse", "HEAD"), sourceHead); assert.equal(await git(f.target, "rev-parse", "HEAD"), targetHead);
  await assert.rejects(() => readAuthorizedLease(f.data, leaseId), /not held/);
  for (const id of [fenceId, sourceBranchLease, targetBranchLease]) await assert.rejects(() => readAuthorizedLease(f.data, id), /not held/);
  assert.equal((await store.recoverStaleLease(recovery)).released_resource_leases, 0);
  const resumed = await store.prep({ ...f.args, merge_id: first.merge_id });
  assert.equal(resumed.merge_id, first.merge_id); assert.equal(resumed.state, "ready"); assert.deepEqual(gates, ["trusted build"]);
});
test("stale merge lease recovery refuses an operation active in this process", async () => {
  const f = await fixture(); let enter!: () => void, finish!: () => void;
  const entered = new Promise<void>(resolve => { enter = resolve; }), pending = new Promise<void>(resolve => { finish = resolve; });
  const store = new MergeWorkflowStore(f.data, async () => { enter(); await pending; return ok; }); await commit(f.source, "task.txt", "task\n");
  const prep = store.prep(f.args); await entered;
  const mergeId = (await readdir(path.join(f.data, "merge-revisions"))).find(name => name.endsWith("-0.json"))!.replace(/-0\.json$/, "");
  const status = await store.status({ merge_id: mergeId, session_id: f.args.session_id });
  const leaseId = createHash("sha256").update(`merge-operation\0${status.merge_id}`).digest("hex"), lease = await readAuthorizedLease<any>(f.data, leaseId);
  await assert.rejects(() => store.recoverStaleLease({ merge_id: status.merge_id, session_id: f.args.session_id, source_worktree: f.source, target_worktree: f.target, target_branch: "main", expected_revision: status.revision, expected_lease_token: lease.leaseToken, confirm_owner_stopped: true }), /active in this process/);
  finish(); assert.equal((await prep).state, "ready");
});

async function abandonedMerge(owner: Record<string, unknown> = {}) {
  const f = await fixture(), gates: string[] = [], store = new MergeWorkflowStore(f.data, async command => { gates.push(command); return ok; });
  await commit(f.source, "task.txt", "task\n");
  const ready = await store.prep(f.args), leaseId = createHash("sha256").update(`merge-operation\0${ready.merge_id}`).digest("hex");
  const leaseToken = "fixture-abandoned-generation";
  await acquireAuthorizedLease(f.data, leaseId, { intentId: ready.merge_id, sessionId: f.args.session_id, operation: "integration", leaseToken, ...owner });
  return { ...f, store, ready, leaseId, leaseToken, gates, statusArgs: { merge_id: ready.merge_id, session_id: f.args.session_id } };
}

test("completed Back permits exact terminal lease recovery without treating the PID as stopped", async () => {
  const f = await fixture(), gates: string[] = [];
  const store = new MergeWorkflowStore(f.data, async command => { gates.push(command); return ok; });
  await commit(f.source, "task.txt", "task\n");
  const ready = await store.prep(f.args);
  const args = { merge_id: ready.merge_id, session_id: f.args.session_id };
  const merged = await store.back(args);
  const hash = (value: string) => createHash("sha256").update(value).digest("hex");
  const operationId = hash(`merge-operation\0${ready.merge_id}`);
  const branchId = (binding: typeof ready.target_binding) => hash(`${path.resolve(binding.commonGitDir)}\0refs/heads/${binding.branch}`.toLowerCase());
  const targetId = branchId(ready.target_binding), sourceId = branchId(ready.source_binding);
  const revertFixtureRelease = async (id: string) => {
    const snapshot = await readAuthorizedLeaseSnapshotReadOnly(f.data, id);
    assert.equal(snapshot?.state, "released");
    for (const bucket of ["lease-watermarks", "lease-revisions"]) {
      await unlink(path.join(f.data, bucket, `${id}-${snapshot.revision}.json`));
    }
  };
  // Recreate a lost response/crash window using only this disposable signed fixture.
  await revertFixtureRelease(operationId);
  await revertFixtureRelease(targetId);
  await acquireAuthorizedLease(f.data, sourceId, { intentId: "new-task", leaseToken: "replacement-source" });
  const before = await git(f.target, "rev-parse", "HEAD");
  const diagnostic = (await store.status(args)).operation_lease!;
  assert.equal(diagnostic.state, "held");
  assert.equal(diagnostic.owner?.state, "live");
  assert.equal(diagnostic.recovery?.eligible, true);
  assert.equal(diagnostic.recovery?.requires_owner_stop_verification, false);
  assert.equal((await readAuthorizedLeaseSnapshotReadOnly(f.data, targetId))?.state, "held");

  const recovered = await store.recoverStaleLease(diagnostic.recovery!.args);
  assert.equal(recovered.released_resource_leases, 1);
  assert.equal((await readAuthorizedLeaseSnapshotReadOnly(f.data, operationId))?.state, "released");
  assert.equal((await readAuthorizedLeaseSnapshotReadOnly(f.data, targetId))?.state, "released");
  assert.equal((await readAuthorizedLease(f.data, sourceId)).leaseToken, "replacement-source");
  assert.equal((await store.recoverStaleLease(diagnostic.recovery!.args)).released_resource_leases, 0);
  await revertFixtureRelease(targetId);
  const residual = (await store.status(args)).operation_lease!;
  assert.equal(residual.state, "released");
  assert.equal(residual.recovery?.eligible, true);
  assert.equal((await store.recoverStaleLease(residual.recovery!.args)).released_resource_leases, 1);
  assert.equal(await git(f.target, "rev-parse", "HEAD"), before);
  assert.equal((await store.back(args)).revision, merged.revision);
  await assert.rejects(() => store.recoverStaleLease(diagnostic.recovery!.args), /generation owner or token mismatch/);
  assert.deepEqual(gates, ["trusted build"]);
});

test("an older live merge operation stays held without exact terminal evidence", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const f = await abandonedMerge({ ownerPid: process.pid, ownerHost: hostname() });
  t.mock.timers.tick(7 * 24 * 60 * 60 * 1000);
  const diagnostic = (await f.store.status(f.statusArgs)).operation_lease!;
  assert.equal(diagnostic.state, "held");
  assert.equal(diagnostic.recovery?.eligible, false);
  await assert.rejects(() => f.store.recoverStaleLease(diagnostic.recovery!.args), /still active/);
  await assert.rejects(() => f.store.back(f.statusArgs), /already leased/);
  assert.equal((await readAuthorizedLeaseSnapshotReadOnly(f.data, f.leaseId))?.state, "held");
});

test("a replaced Prep operation cannot publish a finished gate or overwrite the signed checkpoint", async () => {
  const f = await fixture();
  await commit(f.source, "task.txt", "task\n");
  const entered = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>();
  const store = new MergeWorkflowStore(f.data, async () => { entered.resolve(); await finish.promise; return ok; });
  const prepping = store.prep(f.args);
  const rejected = assert.rejects(prepping, /merge lease authority changed/);
  try {
    await Promise.race([entered.promise, prepping]);
    const files = await readdir(path.join(f.data, "merge-revisions"));
    const mergeId = files.find(file => file.endsWith("-0.json"))!.slice(0, -"-0.json".length);
    const leaseId = createHash("sha256").update(`merge-operation\0${mergeId}`).digest("hex");
    const old = await readAuthorizedLease(f.data, leaseId);
    await releaseAuthorizedLease(f.data, leaseId, mergeId, old.leaseToken);
    await acquireAuthorizedLease(f.data, leaseId, { ...old, leaseToken: "replacement-operation" });
    finish.resolve();
    await rejected;
    assert.deepEqual(await readdir(path.join(f.data, "merge-revisions")), files);
    assert.equal((await readAuthorizedLease(f.data, leaseId)).leaseToken, "replacement-operation");
  } finally {
    finish.resolve();
    await rejected;
  }
});

async function stoppedOwnerPid(t: TestContext) {
  if (process.platform !== "win32") {
    const result = await exec(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { windowsHide: true });
    return Number(result.stdout);
  }
  // A retained native handle prevents Windows recycling this exited PID during Git-heavy setup.
  const script = [
    "$ErrorActionPreference = 'Stop'", "$owner = $null", "try {",
    "$start = New-Object System.Diagnostics.ProcessStartInfo",
    "$start.FileName = $env:CAPTAIN_TEST_NODE",
    "$start.Arguments = '-e \"process.exit(0)\"'",
    "$start.UseShellExecute = $false", "$start.CreateNoWindow = $true",
    "$owner = [System.Diagnostics.Process]::Start($start)", "$handle = $owner.Handle",
    "$owner.WaitForExit()", "[Console]::Out.WriteLine($owner.Id)", "[Console]::Out.Flush()",
    "[Console]::In.ReadLine() | Out-Null", "} finally { if ($null -ne $owner) { $owner.Dispose() } }",
  ].join("; ");
  const keeper = spawn("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script], { windowsHide: true, env: { ...process.env, CAPTAIN_TEST_NODE: process.execPath }, stdio: ["pipe", "pipe", "pipe"] });
  const closed = once(keeper, "close");
  t.after(async () => {
    const timeout = setTimeout(() => { keeper.kill(); }, 10_000);
    try { if (!keeper.stdin.destroyed) keeper.stdin.end("\n"); await closed; }
    finally { clearTimeout(timeout); }
  });
  let output = "", errors = "";
  keeper.stderr.on("data", value => { errors += value; });
  return await new Promise<number>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("stopped-process handle keeper readiness timed out: " + errors)), 30_000);
    const fail = (error: Error) => { clearTimeout(timeout); reject(error); };
    keeper.stdout.on("data", value => {
      output += value;
      const match = /^([0-9]+)\r?\n/.exec(output);
      if (match) { clearTimeout(timeout); resolve(Number(match[1])); }
    });
    keeper.once("error", fail);
    keeper.once("close", () => fail(new Error("stopped-process handle keeper exited before readiness: " + errors)));
  });
}

test("public recovery status discovers a stopped separate process and resumes without confirmation", async t => {
  const f = await abandonedMerge({ ownerPid: await stoppedOwnerPid(t), ownerHost: hostname() });
  const ledger = path.join(f.data, "merge-revisions", `${f.ready.merge_id}-${f.ready.revision}.json`), before = await readFile(ledger, "utf8");
  const sourceHead = await git(f.source, "rev-parse", "HEAD"), targetHead = await git(f.target, "rev-parse", "HEAD");
  const status = await f.store.status(f.statusArgs), lease = status.operation_lease!;
  assert.equal(lease.state, "held"); assert.equal(lease.owner!.state, "stopped");
  assert.equal(lease.owner!.host, hostname()); assert.equal(lease.recovery!.eligible, true);
  assert.equal(lease.recovery!.next_tool, "captain_recover_merge_lease");
  assert.equal(lease.recovery!.requires_owner_stop_verification, false);
  assert.deepEqual(lease.recovery!.args, { ...f.args, merge_id: f.ready.merge_id, expected_revision: f.ready.revision, expected_lease_token: f.leaseToken });
  assert.equal((await readAuthorizedLease<any>(f.data, f.leaseId)).leaseToken, f.leaseToken);
  await f.store.recoverStaleLease(lease.recovery!.args);
  assert.equal(await readFile(ledger, "utf8"), before);
  assert.equal(await git(f.source, "rev-parse", "HEAD"), sourceHead); assert.equal(await git(f.target, "rev-parse", "HEAD"), targetHead);
  assert.deepEqual(f.gates, ["trusted build"]);
  assert.equal((await f.store.status(f.statusArgs)).operation_lease!.state, "released");
  assert.equal((await f.store.prep({ ...f.args, merge_id: f.ready.merge_id })).revision, f.ready.revision);
  assert.equal((await f.store.back(f.statusArgs)).state, "merged"); assert.deepEqual(f.gates, ["trusted build"]);
});

test("public recovery status protects a live separate owner process", async () => {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { windowsHide: true, stdio: "ignore" });
  await once(child, "spawn");
  try {
    const f = await abandonedMerge({ ownerPid: child.pid, ownerHost: hostname() });
    const lease = (await f.store.status(f.statusArgs)).operation_lease!;
    assert.equal(lease.owner!.state, "live"); assert.equal(lease.recovery!.eligible, false);
    assert.match(lease.recovery!.reason, /still active/);
    await assert.rejects(() => f.store.recoverStaleLease({ ...lease.recovery!.args, confirm_owner_stopped: true }), /still active/);
    assert.equal((await readAuthorizedLease<any>(f.data, f.leaseId)).leaseToken, f.leaseToken);
  } finally { const closed = once(child, "close"); child.kill(); await closed; }
});

for (const [owner, state, reason] of [
  [{}, "legacy", /independently verify/],
  [{ ownerPid: 1, ownerHost: "another-host.invalid" }, "foreign_host", /another host/],
  [{ ownerPid: -1, ownerHost: hostname() }, "unknown", /invalid/],
] as const) test(`public recovery status reports ${state} owner without inventing verification`, async () => {
  const f = await abandonedMerge(owner), lease = (await f.store.status(f.statusArgs)).operation_lease!;
  assert.equal(lease.owner!.state, state); assert.equal(lease.recovery!.eligible, false);
  assert.equal(lease.recovery!.requires_owner_stop_verification, state === "legacy");
  assert.match(lease.recovery!.reason, reason); assert.equal(lease.recovery!.args.confirm_owner_stopped, undefined);
  await assert.rejects(() => f.store.recoverStaleLease(lease.recovery!.args), /confirm|another host|invalid/);
  assert.equal((await readAuthorizedLease<any>(f.data, f.leaseId)).leaseToken, f.leaseToken);
  if (state === "legacy") await f.store.recoverStaleLease({ ...lease.recovery!.args, confirm_owner_stopped: true });
});

test("public recovery status refuses foreign sessions and source target identity mismatches", async () => {
  const f = await abandonedMerge();
  await assert.rejects(() => f.store.status({ ...f.statusArgs, session_id: "foreign" }), /session/);
  await assert.rejects(() => f.store.status({ ...f.statusArgs, source_worktree: f.target }), /identity/);
  const lease = (await f.store.status(f.statusArgs)).operation_lease!;
  await assert.rejects(() => f.store.recoverStaleLease({ ...lease.recovery!.args, target_worktree: f.source, confirm_owner_stopped: true }), /identity/);
  await releaseAuthorizedLease(f.data, f.leaseId, f.ready.merge_id, f.leaseToken);
  await acquireAuthorizedLease(f.data, f.leaseId, { intentId: f.ready.merge_id, sessionId: "foreign", operation: "integration", leaseToken: "foreign-fixture-token" });
  await assert.rejects(() => f.store.status(f.statusArgs), /owner|operation|session/);
});

test("public recovery status cannot release a rotated lease generation", async () => {
  const f = await abandonedMerge(), args = (await f.store.status(f.statusArgs)).operation_lease!.recovery!.args;
  await releaseAuthorizedLease(f.data, f.leaseId, f.ready.merge_id, f.leaseToken);
  await acquireAuthorizedLease(f.data, f.leaseId, { intentId: f.ready.merge_id, sessionId: f.args.session_id, operation: "integration", leaseToken: "rotated-fixture-token" });
  await assert.rejects(() => f.store.recoverStaleLease({ ...args, confirm_owner_stopped: true }), /generation|token/);
  assert.equal((await readAuthorizedLease<any>(f.data, f.leaseId)).leaseToken, "rotated-fixture-token");
});

for (const changed of ["source-branch", "target-head"] as const) test(`public recovery checks actual ${changed} binding before releasing leases`, async () => {
  const f = await abandonedMerge(), args = (await f.store.status(f.statusArgs)).operation_lease!.recovery!.args;
  const target = f.ready.target_binding, branchLeaseId = createHash("sha256").update(`${path.resolve(target.commonGitDir)}\0refs/heads/${target.branch}`.toLowerCase()).digest("hex");
  await acquireAuthorizedLease(f.data, branchLeaseId, { intentId: f.ready.merge_id, sessionId: f.args.session_id, operation: "integration-branch", leaseToken: "fixture-target-generation", commonGitDir: target.commonGitDir, targetBranch: target.branch, targetOid: target.head });
  if (changed === "source-branch") await git(f.source, "switch", "-c", "replacement-source");
  else await commit(f.target, "moved.txt", "foreign movement\n");
  const ledger = path.join(f.data, "merge-revisions", `${f.ready.merge_id}-${f.ready.revision}.json`), before = await readFile(ledger, "utf8");
  await assert.rejects(() => f.store.recoverStaleLease({ ...args, confirm_owner_stopped: true }), /binding|diverged/);
  assert.equal((await readAuthorizedLease<any>(f.data, f.leaseId)).leaseToken, f.leaseToken);
  assert.equal((await readAuthorizedLease<any>(f.data, branchLeaseId)).leaseToken, "fixture-target-generation");
  assert.equal(await readFile(ledger, "utf8"), before); assert.deepEqual(f.gates, ["trusted build"]);
});

test("public recovery permits the exact already integrated target without repeating gates", async t => {
  const f = await abandonedMerge({ ownerPid: await stoppedOwnerPid(t), ownerHost: hostname() });
  await git(f.target, "merge", "--ff-only", f.ready.ready_inputs!.source.head);
  const status = await f.store.status(f.statusArgs);
  assert.equal(status.receipt_valid, true);
  await f.store.recoverStaleLease(status.operation_lease!.recovery!.args);
  assert.equal((await f.store.back(f.statusArgs)).state, "merged"); assert.deepEqual(f.gates, ["trusted build"]);
});
test("divergence prepares audited source merge and requires its explicit policy commit", async () => {
  const f = await fixture(), store = new MergeWorkflowStore(f.data, async () => ok); await commit(f.source, "task.txt", "task\n"); await commit(f.target, "target.txt", "target\n"); const targetHead = await git(f.target, "rev-parse", "HEAD");
  const pending = await store.prep(f.args); assert.equal(pending.state, "needs_commit"); assert.equal(await git(f.source, "rev-parse", "MERGE_HEAD"), targetHead); await assert.rejects(() => store.back({ merge_id: pending.merge_id, session_id: f.args.session_id }), /ready/);
  const ready = await store.prep({ ...f.args, merge_id: pending.merge_id, commit: await mergeCommit(f.source, ["target.txt"], "chore(merge): prepare target") }); assert.equal(ready.state, "ready"); assert.equal(await git(f.target, "rev-parse", "HEAD"), targetHead); assert.equal((await git(f.source, "rev-list", "--parents", "-n", "1", "HEAD")).split(" ").length, 3); assert.equal((await store.back({ merge_id: ready.merge_id, session_id: f.args.session_id })).state, "merged");
});
test("conflicts remain in source until resumed exact commit resolves them", async () => {
  const f = await fixture(), gates: string[] = [], store = new MergeWorkflowStore(f.data, async command => { gates.push(command); return ok; }); await commit(f.source, "shared.txt", "task\n"); await commit(f.target, "shared.txt", "main\n"); const targetHead = await git(f.target, "rev-parse", "HEAD"); const pending = await store.prep(f.args);
  assert.equal(pending.state, "needs_resolution"); assert.deepEqual(pending.conflicts, ["shared.txt"]); assert.equal(gates.length, 0); await writeFile(path.join(f.source, "shared.txt"), "task and main\n"); const ready = await store.prep({ ...f.args, merge_id: pending.merge_id, commit: await mergeCommit(f.source, ["shared.txt"], "fix(merge): resolve target conflict") }); assert.equal(ready.state, "ready"); assert.equal(await git(f.target, "rev-parse", "HEAD"), targetHead);
});
test("target ahead still pulls into the same source worktree", async () => { const f = await fixture(), store = new MergeWorkflowStore(f.data, async () => ok); await commit(f.target, "target.txt", "ahead\n"); const pending = await store.prep(f.args); assert.equal(pending.state, "needs_commit"); assert.equal((await store.prep({ ...f.args, merge_id: pending.merge_id, commit: await mergeCommit(f.source, ["target.txt"], "chore(merge): incorporate target") })).state, "ready"); });
for (const [strictness, expected] of [["standard", ["trusted build", "trusted ticket", "trusted smoke", "trusted affected"]], ["strict", ["trusted build", "trusted ticket", "trusted smoke", "trusted affected", "trusted ritual"]]] as const) test(`${strictness} runs exactly captured existing scopes`, async () => { const f = await fixture(strictness), gates: string[] = [], store = new MergeWorkflowStore(f.data, async command => { gates.push(command); return ok; }); await commit(f.source, "task.txt", "task\n"); assert.equal((await store.prep(f.args)).state, "ready"); assert.deepEqual(gates, expected); });
test("gate failure prevents Back and unchanged retries", async () => {
  const f = await fixture(); let failed = true, count = 0; const store = new MergeWorkflowStore(f.data, async () => { count++; return failed ? { ...ok, exitCode: 1 } : ok; }); await commit(f.source, "task.txt", "task\n"); const first = await store.prep(f.args); assert.equal(first.state, "failed"); await assert.rejects(() => store.back({ merge_id: first.merge_id, session_id: f.args.session_id }), /ready/); failed = false; await assert.rejects(() => store.prep({ ...f.args, merge_id: first.merge_id }), /relevant.*input|unchanged/); assert.equal(count, 1); await commit(f.source, "task.txt", "repaired\n"); assert.equal((await store.prep({ ...f.args, merge_id: first.merge_id })).state, "ready"); assert.equal(count, 2);
});
test("Back rejects target and source movement", async () => { for (const changed of ["target", "source"] as const) { const f = await fixture(), store = new MergeWorkflowStore(f.data, async () => ok); await commit(f.source, "task.txt", "task\n"); const ready = await store.prep(f.args); await commit(f[changed], "shared.txt", `${changed}\n`); await assert.rejects(() => store.back({ merge_id: ready.merge_id, session_id: f.args.session_id }), /stale|changed|diverged/); } });
test("Back pins ignored inputs and untracked root metadata", async () => { for (const filename of ["vendor/code.txt", "vendor.meta"]) { const f = await fixture(), store = new MergeWorkflowStore(f.data, async () => ok); await mkdir(path.join(f.source, "vendor")); await writeFile(path.join(f.source, filename), "before\n"); await commit(f.source, "task.txt", "task\n"); const ready = await store.prep(f.args); assert.equal(ready.state, "ready"); await writeFile(path.join(f.source, filename), "after\n"); await assert.rejects(() => store.back({ merge_id: ready.merge_id, session_id: f.args.session_id }), /input|stale|changed/); } });
test("local file packages pin actual content and revision", async () => {
  const f = await fixture(), dep = path.join(f.container, "dependency"); await mkdir(dep); await git(dep, "init", "-b", "main"); await git(dep, "config", "user.name", "Captain Test"); await git(dep, "config", "user.email", "captain@example.invalid"); await commit(dep, "code.ts", "before\n"); await mkdir(path.join(f.source, "Packages")); await writeFile(path.join(f.source, "Packages", "manifest.json"), JSON.stringify({ dependencies: { "com.example.dep": `file:${dep.replaceAll("\\", "/")}` } })); await git(f.source, "add", "Packages"); await git(f.source, "commit", "-m", "feat(test): package fixture"); const store = new MergeWorkflowStore(f.data, async () => ok), ready = await store.prep(f.args); assert.equal(ready.state, "ready"); await writeFile(path.join(dep, "code.ts"), "dirty after\n"); await assert.rejects(() => store.back({ merge_id: ready.merge_id, session_id: f.args.session_id }), /depend|input|stale/);
});
test("trusted gate source mutation produces failed prep", async () => { const f = await fixture(); await commit(f.source, "task.txt", "task\n"); const store = new MergeWorkflowStore(f.data, async () => { await writeFile(path.join(f.source, "task.txt"), "gate changed source\n"); return ok; }); const result = await store.prep(f.args); assert.equal(result.state, "failed"); await assert.rejects(() => store.back({ merge_id: result.merge_id, session_id: f.args.session_id }), /ready/); });
test("ownership rejects another session and foreign target branch lease", async () => {
  const f = await fixture(), store = new MergeWorkflowStore(f.data, async () => ok); await commit(f.source, "task.txt", "task\n"); const ready = await store.prep(f.args); await assert.rejects(() => store.back({ merge_id: ready.merge_id, session_id: "other" }), /session|owner/); const common = await git(f.target, "rev-parse", "--path-format=absolute", "--git-common-dir"), lease = createHash("sha256").update(`${path.resolve(common)}\0refs/heads/main`.toLowerCase()).digest("hex"); await acquireAuthorizedLease(f.data, lease, { intentId: "foreign", leaseToken: "token", sessionId: "other" }); await assert.rejects(() => store.back({ merge_id: ready.merge_id, session_id: f.args.session_id }), /leased|owner/);
});
test("dirty target is refused without discarding human work", async () => { const f = await fixture(), store = new MergeWorkflowStore(f.data, async () => ok); await writeFile(path.join(f.target, "shared.txt"), "human work\n"); await assert.rejects(() => store.prep(f.args), /clean|dirty/); assert.equal(await readFile(path.join(f.target, "shared.txt"), "utf8"), "human work\n"); });
test("signed tampering and revision tail rollback cannot restore readiness", async () => {
  for (const mode of ["tamper", "rollback"]) { const f = await fixture(), store = new MergeWorkflowStore(f.data, async () => ok); await commit(f.source, "task.txt", "task\n"); const ready = await store.prep(f.args), files = (await readdir(path.join(f.data, "merge-revisions"))).filter(name => name.startsWith(ready.merge_id)).sort((a, b) => Number(a.match(/-(\d+)\.json$/)![1]) - Number(b.match(/-(\d+)\.json$/)![1])); assert.ok(files.length > 1); const latest = path.join(f.data, "merge-revisions", files.at(-1)!); if (mode === "tamper") { const content = JSON.parse(await readFile(latest, "utf8")); content.payload.state = "failed"; await writeFile(latest, JSON.stringify(content)); } else await unlink(latest); await assert.rejects(() => store.back({ merge_id: ready.merge_id, session_id: f.args.session_id }), /authority|tag|watermark|regressed/); }
});
test("interrupted Back recovers the exact already integrated target without gates", async () => {
  const f = await fixture(); let count = 0; const store = new MergeWorkflowStore(f.data, async () => { count++; return ok; }); await commit(f.source, "task.txt", "task\n"); const ready = await store.prep(f.args);
  const previous = JSON.parse(await readFile(path.join(f.data, "merge-revisions", `${ready.merge_id}-${ready.revision}.json`), "utf8")).payload, recovering = { ...previous, revision: previous.revision + 1, previous_sha256: createHash("sha256").update(JSON.stringify(previous)).digest("hex"), state: "integrating" };
  await putAuthorizedOnceExact(f.data, "merge-revisions", `${ready.merge_id}-${recovering.revision}`, recovering); await git(f.target, "merge", "--ff-only", ready.ready_inputs!.source.head);
  assert.equal((await store.back({ merge_id: ready.merge_id, session_id: f.args.session_id })).state, "merged"); assert.equal(count, 1);
});
test("required reference archive failure preserves the source and resumes the verified merge", async t => {
  const fixtureTemp = await realpath(tmpdir());
  const f = await fixture("low", true, undefined, false, { files: ["Temp/reference.json"], required: true }, fixtureTemp);
  const originalRoot = process.env.CAPTAIN_REFERENCE_ARCHIVE_ROOT;
  t.after(async () => {
    if (originalRoot === undefined) delete process.env.CAPTAIN_REFERENCE_ARCHIVE_ROOT;
    else process.env.CAPTAIN_REFERENCE_ARCHIVE_ROOT = originalRoot;
    assert.equal(path.dirname(f.container), fixtureTemp);
    assert.ok(path.basename(f.container).startsWith("captain-merge-"));
    await rm(f.container, { recursive: true });
  });
  delete process.env.CAPTAIN_REFERENCE_ARCHIVE_ROOT;
  await commit(f.source, "task.txt", "retirement proof\n");
  await mkdir(path.join(f.source, "Temp"));
  await writeFile(path.join(f.source, "Temp/reference.json"), '{"verified":true}\n');
  let gates = 0;
  const store = new MergeWorkflowStore(f.data, async () => { gates++; return ok; });
  const ready = await store.prep(f.args);
  const args = { session_id: f.args.session_id, merge_id: ready.merge_id };
  const blocked = await store.back(args);
  assert.equal(blocked.state, "merged");
  assert.equal(blocked.retirement?.state, "blocked");
  assert.match(blocked.retirement?.reason ?? "", /no configured archive root/);
  await access(f.source);

  const archiveRoot = path.join(f.container, "reference archive");
  await mkdir(archiveRoot);
  process.env.CAPTAIN_REFERENCE_ARCHIVE_ROOT = archiveRoot;
  const restarted = new MergeWorkflowStore(f.data, async () => { gates++; return ok; });
  await restarted.resumeRepositoryRetirements(ready.source_binding.commonGitDir, f.target);
  const result = await restarted.status(args);
  assert.equal(result.retirement?.state, "complete", result.retirement?.reason);
  await assert.rejects(access(f.source), { code: "ENOENT" });
  const resultArchive = result.reference_archive?.result;
  assert.ok(resultArchive);
  const bytes = await readFile(resultArchive.manifestPath);
  assert.equal(createHash("sha256").update(bytes).digest("hex"), resultArchive.manifestSha256);
  assert.equal(gates, 1);
});
for (const pruneLocal of [false, true]) {
test(`hosted Back persists authority before a lost response and retires on fresh repository startup (prune local: ${pruneLocal})`, async t => {
  const repository = { id: 4431, fullName: "fixture/captain" };
  const f = await fixture("low", true, repository, pruneLocal);
  t.after(async () => {
    assert.equal(path.dirname(f.container), path.resolve(tmpdir()));
    assert.ok(path.basename(f.container).startsWith("captain-merge-"));
    await rm(f.container, { recursive: true });
  });
  await commit(f.source, "task.txt", "hosted change\n");
  const approvedHead = await git(f.source, "rev-parse", "HEAD");
  let landed: string | undefined;
  let calls = 0;
  let mergeId: string;
  const host = {
    readPullRequest: async () => ({
      number: 7, state: landed ? "closed" as const : "open" as const, merged: Boolean(landed), landed, draft: false,
      source: { repository, ref: "refs/heads/task", head: approvedHead },
      target: { repository, ref: "refs/heads/main" }
    }),
    readBranchHead: async () => git(f.target, "rev-parse", "HEAD"),
    readTopicHead: async () => approvedHead,
    listOpenPullRequests: async () => [],
    assertRequiredChecks: async (_repository: unknown, head: string) => {
      assert.equal(head, approvedHead);
      return [{ name: "fixture-ci", appId: 4432, id: 4433, head }];
    },
    mergeSquash: async (request: { commitTitle: string; commitMessage: string }) => {
      calls++;
      const journal = path.join(f.data, "merge-revisions");
      const records = (await readdir(journal)).filter(name => name.startsWith(mergeId + "-"));
      const latest = records.sort((a, b) => a.localeCompare(b, "en", { numeric: true })).at(-1)!;
      const { payload } = JSON.parse(await readFile(path.join(journal, latest), "utf8"));
      assert.equal(payload.state, "integrating");
      assert.equal(payload.retirement_authorization.source_head, approvedHead);
      assert.equal(payload.retirement_authorization.hosted.number, 7);
      await git(f.target, "merge", "--squash", approvedHead);
      await git(f.target, "commit", "-m", request.commitTitle, "-m", request.commitMessage);
      landed = await git(f.target, "rev-parse", "HEAD");
      throw new Error("Host accepted the squash before the response was lost");
    }
  };
  const runner = async () => ok;
  await new LifecycleStore(f.data, runner).recordUserAuthorization({ projectRoot: f.source,
    sessionId: f.args.session_id, turnId: "hosted-approval", prompt: "merge to main", source: "client-adapter" });
  const original = new MergeWorkflowStore(f.data, runner, host);
  const ready = await original.prep(f.args);
  mergeId = ready.merge_id;
  const args = { session_id: f.args.session_id, merge_id: mergeId };
  const back = await original.back({ ...args, hosted: { pull_request: 7, title: "fix: integrate task", message: "Scoped hosted proof" } });
  assert.ok(landed);
  assert.equal(back.state, "integrating");
  assert.ok(!JSON.stringify(back).includes("Captain-Retirement:"));
  await access(f.source);
  await commit(f.target, "later.txt", "unrelated destination advancement\n");
  const latest = await git(f.target, "rev-parse", "HEAD");
  const fresh = new MergeWorkflowStore(f.data, runner, host);
  if (!pruneLocal) {
    const readPullRequest = host.readPullRequest;
    host.readPullRequest = async () => { throw new Error("Hosted PR read denied for the configured account"); };
    const blocked = await fresh.resumeRepositoryRetirements(ready.source_binding.commonGitDir, f.target);
    assert.equal(blocked[0]?.state, "blocked");
    assert.match(blocked[0]?.reason ?? "", /Hosted PR read denied for the configured account/);
    assert.match(blocked[0]?.next_action ?? "", /resolve|retry/i);
    await access(f.source);
    assert.equal(calls, 1);
    host.readPullRequest = readPullRequest;
  }
  await fresh.resumeRepositoryRetirements(ready.source_binding.commonGitDir, f.target);
  assert.equal(calls, 1);
  await assert.rejects(access(f.source), { code: "ENOENT" });
  const result = await fresh.status(args);
  assert.equal(result.state, "merged");
  assert.equal(result.integrated_head, landed);
  assert.equal(result.retirement?.state, "complete");
  if (pruneLocal) {
    assert.equal(result.ref_retirement?.local?.state, "retired");
    await assert.rejects(git(f.target, "show-ref", "--verify", "refs/heads/task"));
  } else {
    assert.equal(await git(f.target, "rev-parse", "refs/heads/task"), approvedHead);
  }
  assert.equal(await git(f.target, "rev-parse", "HEAD"), latest);
  assert.deepEqual(await fresh.resumeRepositoryRetirements(ready.source_binding.commonGitDir), []);
});
}
for (const scenario of ["landed", "not landed", "dirty source", "concurrent", "legacy", "after removal"] as const) {
test(`unrelated Begin checks retirement after Merge Back was interrupted: ${scenario}`, async t => {
  const f = await fixture("low", true);
  t.after(async () => {
    assert.equal(path.dirname(f.container), path.resolve(tmpdir()));
    assert.ok(path.basename(f.container).startsWith("captain-merge-"));
    await rm(f.container, { recursive: true });
  });
  const gates: string[] = [];
  const merges = new MergeWorkflowStore(f.data, async command => {
    gates.push(command);
    return ok;
  });
  await commit(f.source, "task.txt", "task\n");
  const ready = await merges.prep(f.args);
  const file = path.join(f.data, "merge-revisions", `${ready.merge_id}-${ready.revision}.json`);
  const { payload: previous } = JSON.parse(await readFile(file, "utf8"));
  const integrating = {
    ...previous,
    revision: previous.revision + 1,
    previous_sha256: createHash("sha256").update(JSON.stringify(previous)).digest("hex"),
    state: "integrating",
    retirement_authorization: scenario === "legacy" ? undefined : {
      schema_version: 1,
      kind: "merge-back",
      approved_revision: ready.revision,
      source_head: ready.ready_inputs!.source.head,
      target_head: ready.target_binding.head
    }
  };
  await putAuthorizedOnceExact(f.data, "merge-revisions", `${ready.merge_id}-${integrating.revision}`, integrating);
  if (scenario !== "not landed") await git(f.target, "merge", "--ff-only", ready.ready_inputs!.source.head);
  if (scenario === "dirty source") await writeFile(path.join(f.source, "authored.txt"), "keep this work\n");
  const sourceHead = ready.ready_inputs!.source.head;
  if (scenario === "after removal") {
    const hash = (value: string) => createHash("sha256").update(value).digest("hex");
    const merged = { ...integrating, state: "merged", integrated_head: sourceHead,
      revision: integrating.revision + 1, previous_sha256: hash(JSON.stringify(integrating)) };
    await putAuthorizedOnceExact(f.data, "merge-revisions", `${ready.merge_id}-${merged.revision}`, merged);
    const binding = ready.source_binding;
    const registration = (await readWorktreeRegistration(f.data, binding.commonGitDir, f.source))!;
    const cleanup = await cleanupRegisteredWorktrees(f.data, f.target, [{ registration, head: sourceHead }]);
    assert.deepEqual(cleanup.removed_worktrees, [f.source]);
    const cleanupId = hash(`${storageRegistrationId(binding.commonGitDir, f.source)}\0${sourceHead}`);
    await unlink(path.join(f.data, "worktree-cleanup-completions", `${cleanupId}.json`));
    const stopped = { ownerPid: await stoppedOwnerPid(t), ownerHost: hostname() };
    await acquireAuthorizedLease(f.data, hash(`merge-operation\0${ready.merge_id}`), {
      ...stopped, intentId: ready.merge_id, leaseToken: "stopped-merge", sessionId: f.args.session_id, operation: "integration"
    });
    await acquireAuthorizedLease(f.data, hash(`${path.resolve(binding.commonGitDir)}\0refs/heads/${binding.branch}`.toLowerCase()), {
      ...stopped, intentId: cleanupId, leaseToken: "stopped-cleanup", operation: "worktree-cleanup"
    });
    await commit(f.target, "following.txt", "unrelated destination advance\n");
  }
  const targetAfterFixture = await git(f.target, "rev-parse", "HEAD");
  const startUnrelated = async (session_id: string) => {
    const lifecycle = new LifecycleStore(f.data, async () => ok);
    const intent = await captainIssueIntent(lifecycle, {
      session_id,
      turn_id: "unrelated-start",
      project_root: f.target,
      prompt: "Implement an unrelated task"
    });
    const unrelated = await captainBegin(lifecycle, {
      intent_id: intent.intent_id,
      objective: "Implement an unrelated task",
      project_root: f.target
    }, {
      repositoryIdentity,
      loadPolicy,
      storageDataRoot: f.data,
      ensureWorktree,
      afterStage: async stage => {
        if (scenario === "landed" && stage === "lease-acquired") {
          await assert.rejects(access(f.source), { code: "ENOENT" });
        }
      },
    });
    assert.equal(unrelated.status, "running");
  };
  await Promise.all(scenario === "concurrent"
    ? [startUnrelated("different-session"), startUnrelated("third-session")]
    : [startUnrelated("different-session")]);
  const receipt = await merges.status({ merge_id: ready.merge_id, session_id: f.args.session_id });
  assert.deepEqual(gates, ["trusted build"]);
  assert.equal(await git(f.target, "rev-parse", "HEAD"), targetAfterFixture);
  if (scenario === "not landed" || scenario === "legacy") {
    assert.equal(receipt.state, "integrating");
    await access(f.source);
  } else {
    assert.equal(receipt.state, "merged");
    assert.equal(receipt.receipt_valid, true);
    if (scenario === "dirty source") {
      assert.equal(receipt.retirement?.state, "blocked");
      assert.equal(await readFile(path.join(f.source, "authored.txt"), "utf8"), "keep this work\n");
    } else {
      assert.deepEqual(receipt.cleanup?.removed_worktrees, [f.source]);
      assert.equal(receipt.retirement?.state, "complete");
      assert.deepEqual(await merges.resumeRepositoryRetirements(ready.target_binding.commonGitDir), []);
    }
  }
});
}
test("a failed subsequent prep supersedes an earlier successful receipt", async () => {
  const f = await fixture(); let failed = false; const store = new MergeWorkflowStore(f.data, async () => failed ? { ...ok, exitCode: 1 } : ok); await commit(f.source, "task.txt", "task\n"); const ready = await store.prep(f.args); await commit(f.source, "task.txt", "later\n"); failed = true;
  assert.equal((await store.prep({ ...f.args, merge_id: ready.merge_id })).state, "failed"); await assert.rejects(() => store.back({ merge_id: ready.merge_id, session_id: f.args.session_id }), /ready/);
});
test("completed signed implementation evidence stays byte for byte unchanged", async () => {
  const f = await fixture(), store = new MergeWorkflowStore(f.data, async () => ok); await commit(f.source, "task.txt", "task\n"); const { user_request: _context, ...owner } = await activeOwner(f, "past-session"), signed = { ...owner, revision: owner.revision + 1, previousRevisionSha256: createHash("sha256").update(JSON.stringify(owner)).digest("hex"), phase: "complete", status: "green", evidence: [{ kind: "proof_passed", head: await git(f.source, "rev-parse", "HEAD") }] };
  await putAuthorizedOnceExact(f.data, "run-revisions", `active-${signed.revision}`, signed); const files = await readdir(path.join(f.data, "run-revisions")), before = await Promise.all(files.map(file => readFile(path.join(f.data, "run-revisions", file), "utf8"))); const ready = await store.prep(f.args); await store.back({ merge_id: ready.merge_id, session_id: f.args.session_id }); assert.deepEqual(await readdir(path.join(f.data, "run-revisions")), files); assert.deepEqual(await Promise.all(files.map(file => readFile(path.join(f.data, "run-revisions", file), "utf8"))), before);
});
test("local archive bytes changing invalidate readiness", async () => {
  const f = await fixture(), archive = path.join(f.container, "package.tgz"); await writeFile(archive, "archive-before"); await mkdir(path.join(f.source, "Packages")); await writeFile(path.join(f.source, "Packages", "manifest.json"), JSON.stringify({ dependencies: { "com.example.archive": `file:${archive.replaceAll("\\", "/")}` } })); await git(f.source, "add", "Packages"); await git(f.source, "commit", "-m", "fixture"); const store = new MergeWorkflowStore(f.data, async () => ok), ready = await store.prep(f.args); await writeFile(archive, "archive-after"); await assert.rejects(() => store.back({ merge_id: ready.merge_id, session_id: f.args.session_id }), /input|stale/);
});
async function activeOwner(f: Awaited<ReturnType<typeof fixture>>, sessionId: string) { const binding = await assertWorktreeBinding(f.source), policy = await loadPolicy(f.source, binding.head), lifecycle = new LifecycleStore(f.data, async () => ok); await lifecycle.markIntent({ intentId: "active", sessionId, turnId: "turn", projectRoot: f.target, prompt: "active implementation" }); return lifecycle.begin({ intentId: "active", objective: "active implementation", projectRoot: f.target, worktreePath: f.source, baseHead: binding.head, branch: binding.branch, commonGitDir: binding.commonGitDir, gitDir: binding.gitDir, policy }); }
test("ordinary active source owner is protected even without target branch lease", async () => {
  const f = await fixture(); const owner = await activeOwner(f, "foreign-session"); assert.equal(owner.leaseId, undefined); await commit(f.source, "task.txt", "task\n"); await commit(f.target, "target.txt", "target\n"); const store = new MergeWorkflowStore(f.data, async () => ok); await assert.rejects(() => store.prep(f.args), /session|owner/); await assert.rejects(() => git(f.source, "rev-parse", "--verify", "MERGE_HEAD"));
});
test("same-session ordinary owner retains signed run while its mutation fence is held", async () => {
  const f = await fixture(), owner = await activeOwner(f, f.args.session_id); await commit(f.source, "task.txt", "task\n"); const before = await readFile(path.join(f.data, "run-revisions", "active-0.json"), "utf8"), fenceId = createHash("sha256").update(`worktree-mutation\0${owner.runId}`).digest("hex"), store = new MergeWorkflowStore(f.data, async () => { assert.equal((await readAuthorizedLease<any>(f.data, fenceId)).operation, "integration-worktree"); return ok; }); assert.equal((await store.prep(f.args)).state, "ready"); assert.equal(await readFile(path.join(f.data, "run-revisions", "active-0.json"), "utf8"), before);
});
for (const ownerStatus of ["running", "paused"] as const) test(`divergent Prep preserves a same-session tdd_red ${ownerStatus} owner`, async () => {
  const f = await fixture();
  const owner = await activeOwner(f, f.args.session_id);
  const lifecycle = new LifecycleStore(f.data, async () => { throw new Error("legacy Ticket proof must remain unrun"); });
  if (ownerStatus === "paused") await lifecycle.pause(owner.intentId, { summary: "legacy Ticket proof unavailable", nextSteps: ["retain original proof while preparing integration"] });
  const before = await lifecycle.status(owner.intentId);
  const signedSnapshot = async () => Promise.all(["run-revisions", "run-watermarks"].map(async directory => {
    const files = (await readdir(path.join(f.data, directory))).sort();
    return Promise.all(files.map(async file => [file, await readFile(path.join(f.data, directory, file), "utf8")]));
  }));
  const signedBefore = await signedSnapshot();
  await commit(f.source, "task.txt", "retained task implementation\n");
  await commit(f.target, "target.txt", "incoming target\n");
  const targetHead = await git(f.target, "rev-parse", "HEAD"), gates: string[] = [];
  const store = new MergeWorkflowStore(f.data, async command => {
    gates.push(command);
    assert.equal(command, "trusted build", "standalone Prep must use its captured merge gate");
    return ok;
  });
  const pending = await store.prep(f.args);
  assert.equal(pending.state, "needs_commit");
  const ready = await store.prep({ ...f.args, merge_id: pending.merge_id,
    commit: await mergeCommit(f.source, ["target.txt"], "chore(merge): prepare legacy task") });
  assert.equal(ready.state, "ready");
  assert.equal(ready.captain_green, false);
  assert.deepEqual(gates, ["trusted build"]);
  assert.equal(await git(f.target, "rev-parse", "HEAD"), targetHead);
  const after = await lifecycle.status(owner.intentId);
  assert.equal(after.phase, "tdd_red");
  assert.equal(after.status, ownerStatus);
  assert.equal(after.revision, before.revision);
  assert.deepEqual(after.evidence, before.evidence);
  assert.deepEqual(await signedSnapshot(), signedBefore);
  await assert.rejects(() => store.reconcileImplementation({ merge_id: ready.merge_id, session_id: f.args.session_id, intent_id: owner.intentId }), /implement|phase|running/);
  assert.deepEqual(await signedSnapshot(), signedBefore);
});

test("locked volatile metadata may change during a gate; other metadata stays pinned", async () => {
  const f = await fixture(); await mkdir(path.join(f.source, "vendor")); await writeFile(path.join(f.source, "vendor", "stable.txt"), "stable"); await writeFile(path.join(f.source, "vendor", "volatile.meta"), "before"); await commit(f.source, ".captain-sdlc/dependency-lock.json", JSON.stringify({ schema_version: 2, inputs: [{ path: "vendor", volatile_paths: ["volatile.meta"] }] })); const store = new MergeWorkflowStore(f.data, async () => { await writeFile(path.join(f.source, "vendor", "volatile.meta"), "after"); return ok; }); const ready = await store.prep(f.args); assert.equal(ready.state, "ready"); await writeFile(path.join(f.source, "vendor", "stable.meta"), "unexpected"); await assert.rejects(() => store.back({ merge_id: ready.merge_id, session_id: f.args.session_id }), /input|stale/);
});
for (const stage of ["before-ref", "after-ref"] as const) test(`prepared merge commit recovery ${stage} consumes the signed candidate`, async () => {
  const f = await fixture(), store = new MergeWorkflowStore(f.data, async () => ok); await commit(f.source, "task.txt", "task\n"); await commit(f.target, "target.txt", "target\n"); const pending = await store.prep(f.args), request = await mergeCommit(f.source, ["target.txt"], "chore(merge): prepared recovery");
  const old = JSON.parse(await readFile(path.join(f.data, "merge-revisions", `${pending.merge_id}-${pending.revision}.json`), "utf8")).payload;
  await assert.rejects(() => commitAtomic(f.source, request.paths, request.subject, undefined, undefined, pending.captured_policy.commit, [pending.prepared_merge!], pending.source_binding.branch, pending.source_binding.commonGitDir, pending.prepared_merge!.preMergeHead, pending.source_binding.gitDir, async prepared => { await putAuthorizedOnceExact(f.data, "merge-revisions", `${pending.merge_id}-${old.revision + 1}`, { ...old, revision: old.revision + 1, previous_sha256: createHash("sha256").update(JSON.stringify(old)).digest("hex"), prepared_commit: prepared, prepared_commit_request: request }); }, undefined, stage === "after-ref" ? async () => { throw new Error("simulated interruption"); } : undefined, stage === "before-ref" ? async () => { throw new Error("simulated interruption"); } : undefined), /simulated interruption/);
  assert.equal((await store.prep({ ...f.args, merge_id: pending.merge_id, commit: request })).state, "ready");
});
test("a crash after target merge authorization resumes the same clean operation", async () => {
  const f = await fixture(), store = new MergeWorkflowStore(f.data, async () => ok); await commit(f.source, "task.txt", "task\n"); await commit(f.target, "target.txt", "target\n"); const pending = await store.prep(f.args); await git(f.source, "merge", "--abort"); const resumed = await store.prep({ ...f.args, merge_id: pending.merge_id }); assert.equal(resumed.merge_id, pending.merge_id); assert.equal(resumed.state, "needs_commit"); assert.equal(await git(f.source, "rev-parse", "MERGE_HEAD"), pending.target_binding.head);
});
test("Back treats an exact independently prepared target as idempotent", async () => {
  const f = await fixture(); let gates = 0; const store = new MergeWorkflowStore(f.data, async () => { gates++; return ok; }); await commit(f.source, "task.txt", "task\n"); const ready = await store.prep(f.args); await git(f.target, "merge", "--ff-only", ready.ready_inputs!.source.head); assert.equal((await store.back({ merge_id: ready.merge_id, session_id: f.args.session_id })).state, "merged"); assert.equal(gates, 1);
});
test("an unfinished target task owner without branch lease prevents integration", async () => {
  const f = await fixture(), targetBinding = await assertWorktreeBinding(f.target), owner = { schemaVersion: 1, intentId: "target-owner", revision: 0, runId: "target-run", phase: "implement", status: "running", sessionId: f.args.session_id, worktreePath: f.target, branch: targetBinding.branch, commonGitDir: targetBinding.commonGitDir, gitDir: targetBinding.gitDir, policy: await loadPolicy(f.target, targetBinding.head), evidence: [] }; await putAuthorizedOnceExact(f.data, "run-revisions", "target-owner-0", owner); const store = new MergeWorkflowStore(f.data, async () => ok); await commit(f.source, "task.txt", "task\n"); await assert.rejects(() => store.prep(f.args), /target.*owner/);
});


async function bookkeepingFixture() {
  const f = await fixture();
  const policyPath = path.join(f.target, ".captain-sdlc/codex-policy.json");
  const policy = JSON.parse(await readFile(policyPath, "utf8"));
  policy.commit.bookkeeping = { path_file: ".captain-sdlc/captain.ignore" };
  await writeFile(policyPath, JSON.stringify(policy));
  await mkdir(path.join(f.target, ".captain-sdlc/notebook"));
  await writeFile(path.join(f.target, ".captain-sdlc/notebook/notes.json"), "{}\n");
  await writeFile(path.join(f.target, ".captain-sdlc/captain.ignore"), "# Operational records stay tracked\n/.captain-sdlc/notebook/\n/Churn/*.md\n");
  await git(f.target, "add", ".captain-sdlc/codex-policy.json", ".captain-sdlc/captain.ignore", ".captain-sdlc/notebook/notes.json");
  await git(f.target, "commit", "-m", "fixture bookkeeping opt-in");
  await git(f.source, "merge", "--ff-only", await git(f.target, "rev-parse", "HEAD"));
  return f;
}

test("bookkeeping source finalization after Prep retains gates at their tested revision through Back", async () => {
  const f = await bookkeepingFixture(), gates: string[] = [], store = new MergeWorkflowStore(f.data, async command => { gates.push(command); return ok; });
  await commit(f.source, "task.txt", "implemented task\n");
  const ready = await store.prep(f.args), tested = ready.ready_inputs!.source.head;
  await commit(f.source, ".captain-sdlc/notebook/notes.json", '{"completed":true}\n');
  await git(f.source, "commit", "--amend", "-m", "docs(captain): record completion");
  const integration = await git(f.source, "rev-parse", "HEAD");
  const back = await store.back({ merge_id: ready.merge_id, session_id: f.args.session_id }) as any;
  assert.equal(back.state, "merged");
  assert.equal(back.ready_inputs.source.head, tested, "proof must remain at the actually tested revision");
  assert.equal(back.integration_inputs.source.head, integration);
  assert.equal(await git(f.target, "rev-parse", "HEAD"), integration);
  assert.deepEqual(gates, ["trusted build"]);
  assert.ok(back.bookkeeping_extensions.length > 0);
});

test("bookkeeping target advancement is reconciled in the same Prep without rerunning product gates", async () => {
  const f = await bookkeepingFixture(), gates: string[] = [], store = new MergeWorkflowStore(f.data, async command => { gates.push(command); return ok; });
  await commit(f.source, "task.txt", "implemented task\n");
  const ready = await store.prep(f.args), tested = ready.ready_inputs!.source.head;
  await commit(f.target, ".captain-sdlc/notebook/notes.json", '{"targetRecord":true}\n');
  await git(f.target, "commit", "--amend", "-m", "docs(captain): retain target record");
  const targetHead = await git(f.target, "rev-parse", "HEAD");
  const pending = await store.prep({ ...f.args, merge_id: ready.merge_id });
  assert.equal(pending.state, "needs_commit");
  const combined = await store.prep({ ...f.args, merge_id: ready.merge_id, commit: { paths: [".captain-sdlc/notebook/notes.json"], subject: "docs(captain): reconcile target record" } }) as any;
  assert.equal(combined.state, "ready");
  assert.equal(combined.ready_inputs.source.head, tested);
  assert.equal(combined.target_binding.head, targetHead);
  assert.deepEqual(gates, ["trusted build"]);
  assert.equal((await store.back({ merge_id: ready.merge_id, session_id: f.args.session_id })).state, "merged");
  assert.deepEqual(gates, ["trusted build"]);
});

test("bookkeeping-labeled product change after Prep cannot inherit readiness", async () => {
  const f = await bookkeepingFixture(), gates: string[] = [], store = new MergeWorkflowStore(f.data, async command => { gates.push(command); return ok; });
  await commit(f.source, "task.txt", "implemented task\n");
  const ready = await store.prep(f.args), targetHead = await git(f.target, "rev-parse", "HEAD");
  await commit(f.source, "task.txt", "changed behavior\n");
  await git(f.source, "commit", "--amend", "-m", "docs(captain): disguised product change");
  await assert.rejects(() => store.back({ merge_id: ready.merge_id, session_id: f.args.session_id }), /bookkeeping|stale|input|diverg/);
  assert.equal(await git(f.target, "rev-parse", "HEAD"), targetHead);
  assert.deepEqual(gates, ["trusted build"]);
});

test("Back can park declared target bookkeeping dirt with an exact retained stash", async () => {
  const f = await bookkeepingFixture(), gates: string[] = [], store = new MergeWorkflowStore(f.data, async command => { gates.push(command); return ok; });
  await commit(f.source, "task.txt", "implemented task\n");
  const ready = await store.prep(f.args);
  await writeFile(path.join(f.target, ".captain-sdlc/notebook/notes.json"), '{"humanRecord":true}\n');
  const back = await store.back({ merge_id: ready.merge_id, session_id: f.args.session_id, finalization: { target: { paths: [".captain-sdlc/notebook/notes.json"], subject: "docs(captain): park target records", task_id: "merge-records", disposition: "stash" } } } as any) as any;
  assert.equal(back.state, "merged");
  assert.deepEqual(gates, ["trusted build"]);
  assert.equal(await git(f.target, "status", "--porcelain"), "");
  const receipt = back.finalizations[0];
  assert.match(receipt.stash_oid, /^[0-9a-f]{40}$/);
  assert.equal(await git(f.target, "show", `${receipt.stash_oid}:.captain-sdlc/notebook/notes.json`), '{"humanRecord":true}');
});

test("Initial Prep imports a finalized target record with source stray files parked", async () => {
  const f = await bookkeepingFixture();
  const file = ".captain-sdlc/notebook/notes.json";
  await commit(f.source, "task.txt", "implemented task\n");
  await writeFile(path.join(f.source, "local.txt"), "source draft\n");
  await writeFile(path.join(f.target, file), '{"targetRecord":true}\n');
  const store = new MergeWorkflowStore(f.data, async () => ok);
  const pending = await store.prep({ ...f.args, finalization: { target: {
    paths: [file], subject: "docs(captain): retain target record", task_id: "records", disposition: "commit",
  } } });
  assert.equal(pending.state, "needs_commit");
  assert.equal(pending.target_binding.head, await git(f.target, "rev-parse", "HEAD"));
  assert.equal(pending.temporary_stashes?.[0].state, "parked");
  const ready = await store.prep({ ...f.args, merge_id: pending.merge_id, commit: {
    paths: [file], subject: "docs(captain): reconcile target record",
  } });
  assert.equal(ready.state, "ready");
  const back = await store.back({ merge_id: ready.merge_id, session_id: f.args.session_id });
  assert.equal(back.state, "merged");
  assert.equal(await readFile(path.join(f.source, "local.txt"), "utf8"), "source draft\n");
});

test("Prep and Back each park newly changed target records with separate retained stashes", async () => {
  const f = await bookkeepingFixture(), gates: string[] = [], store = new MergeWorkflowStore(f.data, async command => { gates.push(command); return ok; });
  await commit(f.source, "task.txt", "implemented task\n");
  const selection = { paths: [".captain-sdlc/notebook/notes.json"], subject: "docs(captain): preserve target records", task_id: "records", disposition: "stash" as const };
  await writeFile(path.join(f.target, selection.paths[0]), '{"phase":"prep"}\n');
  const ready = await store.prep({ ...f.args, finalization: { target: selection } });
  assert.equal(ready.state, "ready");
  const first = ready.finalizations![0];
  await writeFile(path.join(f.target, selection.paths[0]), '{"phase":"back"}\n');
  await assert.rejects(() => store.back({ merge_id: ready.merge_id, session_id: f.args.session_id,
    finalization: { target: { ...selection, finalization_id: first.finalization_id } } }), /completed|new.*generation/);
  assert.equal(await readFile(path.join(f.target, selection.paths[0]), "utf8"), '{"phase":"back"}\n');
  const back = await store.back({ merge_id: ready.merge_id, session_id: f.args.session_id, finalization: { target: selection } });
  assert.equal(back.state, "merged"); assert.equal(back.finalizations!.length, 2);
  const second = back.finalizations![1];
  assert.notEqual(first.finalization_id, second.finalization_id); assert.notEqual(first.stash_oid, second.stash_oid);
  assert.equal(await git(f.target, "show", `${first.stash_oid}:${selection.paths[0]}`), '{"phase":"prep"}');
  assert.equal(await git(f.target, "show", `${second.stash_oid}:${selection.paths[0]}`), '{"phase":"back"}');
  assert.deepEqual(gates, ["trusted build"]);
});

test("same-HEAD foreign branch is refused before merge finalization changes it", async () => {
  const f = await bookkeepingFixture(), store = new MergeWorkflowStore(f.data, async () => ok);
  await commit(f.source, "task.txt", "implemented task\n"); const ready = await store.prep(f.args);
  await git(f.target, "switch", "-c", "human-branch"); const before = await git(f.target, "rev-parse", "HEAD");
  await writeFile(path.join(f.target, ".captain-sdlc/notebook/notes.json"), '{"human":true}\n');
  await assert.rejects(() => store.back({ merge_id: ready.merge_id, session_id: f.args.session_id, finalization: { target: {
    paths: [".captain-sdlc/notebook/notes.json"], subject: "docs(captain): preserve records", task_id: "records", disposition: "commit" } } }), /branch|binding/);
  assert.equal(await git(f.target, "rev-parse", "HEAD"), before);
  assert.equal(await readFile(path.join(f.target, ".captain-sdlc/notebook/notes.json"), "utf8"), '{"human":true}\n');
});

test("ignored raw product change invalidates bookkeeping-only delivery extension", async () => {
  const f = await bookkeepingFixture(), store = new MergeWorkflowStore(f.data, async () => ok);
  await mkdir(path.join(f.source, "vendor")); await writeFile(path.join(f.source, "vendor/code.txt"), "before\n");
  await commit(f.source, "task.txt", "implemented task\n"); const ready = await store.prep(f.args);
  await commit(f.source, ".captain-sdlc/notebook/notes.json", '{"done":true}\n'); await git(f.source, "commit", "--amend", "-m", "docs(captain): completion");
  await writeFile(path.join(f.source, "vendor/code.txt"), "changed product input\n");
  await assert.rejects(() => store.back({ merge_id: ready.merge_id, session_id: f.args.session_id }), /input|stale/);
});

test("preflight-refused finalization selection can be corrected on the same ready merge", async () => {
  const f = await bookkeepingFixture(), gates: string[] = [], store = new MergeWorkflowStore(f.data, async command => { gates.push(command); return ok; });
  await commit(f.source, "task.txt", "implemented task\n"); const ready = await store.prep(f.args);
  await writeFile(path.join(f.target, ".captain-sdlc/notebook/notes.json"), '{"retained":true}\n');
  const selection = { paths: [".captain-sdlc/notebook/notes.json", ".captain-sdlc/captain.ignore"], subject: "docs(captain): retain records", task_id: "records", disposition: "stash" as const };
  await assert.rejects(() => store.back({ merge_id: ready.merge_id, session_id: f.args.session_id, finalization: { target: selection } }), /bookkeeping|selection|path|dirty/);
  const back = await store.back({ merge_id: ready.merge_id, session_id: f.args.session_id, finalization: { target: { ...selection, paths: [selection.paths[0]] } } });
  assert.equal(back.state, "merged"); assert.equal(back.finalizations!.length, 1); assert.deepEqual(gates, ["trusted build"]);
  assert.equal(await git(f.target, "show", `${back.finalizations![0].stash_oid}:${selection.paths[0]}`), '{"retained":true}');
});

test("unchanged ready bookkeeping Prep preserves its signed revision and checks", async () => {
  const f = await bookkeepingFixture(), gates: string[] = [], store = new MergeWorkflowStore(f.data, async command => { gates.push(command); return ok; });
  await commit(f.source, "task.txt", "implemented task\n"); const ready = await store.prep(f.args);
  const repeated = await store.prep({ ...f.args, merge_id: ready.merge_id });
  assert.equal(repeated.revision, ready.revision); assert.deepEqual(repeated.ready_inputs, ready.ready_inputs);
  assert.deepEqual(repeated.gates, ready.gates); assert.deepEqual(gates, ["trusted build"]);
});

async function governedMergeFixture() {
  const f = await fixture();
  const binding = await assertWorktreeBinding(f.source), policy = await loadPolicy(f.source, binding.head);
  policy.redGate = { expectedExitCodes: [1], outputPattern: "AssertionError" };
  const lifecycle = new LifecycleStore(f.data, async () => ({ exitCode: 1, stdout: "AssertionError: expected feature is missing", stderr: "" }), sourceState);
  await lifecycle.markIntent({ intentId: "active", sessionId: f.args.session_id, turnId: "turn", projectRoot: f.target, prompt: "active implementation" });
  await lifecycle.begin({ intentId: "active", objective: "active implementation", projectRoot: f.target, worktreePath: f.source, baseHead: binding.head, branch: binding.branch, commonGitDir: binding.commonGitDir, gitDir: binding.gitDir, policy });
  await lifecycle.recordRed("active");
  await writeFile(path.join(f.source, "task.txt"), "implemented task\n");
  await writeFile(path.join(f.source, "VERSION"), "1.0.1\n");
  await writeFile(path.join(f.source, "CHANGELOG.md"), "task\n");
  await git(f.source, "add", "task.txt", "VERSION", "CHANGELOG.md");
  await git(f.source, "commit", "-m", "feat(test): implemented task");
  await lifecycle.recordCommit("active", await commitEvidence(f.source, binding.head, policy), false);
  const before = await lifecycle.status("active");
  await commit(f.target, "target.txt", "target\n");
  return { ...f, lifecycle, before };
}
async function finishGovernedMerge(f: Awaited<ReturnType<typeof governedMergeFixture>>, store: MergeWorkflowStore) {
  const pending = await store.prep(f.args);
  await writeFile(path.join(f.source, "VERSION"), "1.0.2\n");
  await writeFile(path.join(f.source, "CHANGELOG.md"), "task\nmerge\n");
  const request = { paths: ["target.txt", "VERSION", "CHANGELOG.md"], subject: "chore(merge): prepare target" };
  const ready = await store.prep({ ...f.args, merge_id: pending.merge_id, commit: request });
  assert.equal(ready.state, "ready");
  return ready;
}

test("owned implementation Prep records its signed merge as an intermediate phase", async () => {
  const f = await governedMergeFixture(), store = new MergeWorkflowStore(f.data, async () => ok);
  const ready = await finishGovernedMerge(f, store), after = await f.lifecycle.status("active");
  assert.equal(after.committedState?.head, ready.ready_inputs!.source.head);
  assert.equal(after.phase, "implement"); assert.equal(after.status, "running");
  assert.deepEqual(after.evidence.slice(0, f.before.evidence.length), f.before.evidence);
  assert.ok(after.preparedMerges?.some(value => value.preMergeHead === f.before.committedState!.head));
  assert.equal(after.evidence.filter(value => value.kind === "merge_integration_commit").length, 1);
  const evidence = await commitEvidence(f.source, after.baseHead, after.policy, after.taskId, after.preparedMerges, f.before.committedState!.head);
  assert.equal(evidence.preparedMergesValid, true); assert.equal(evidence.phaseCommitsValid, true);
});

test("owned implementation historical recovery is exact and idempotent after target fast-forward", async () => {
  const f = await governedMergeFixture(), old = new MergeWorkflowStore(f.data, async () => ok);
  (old as any).reconcileOwnedImplementation = async () => undefined;
  const ready = await finishGovernedMerge(f, old);
  assert.equal((await f.lifecycle.status("active")).committedState?.head, f.before.committedState!.head);
  await git(f.target, "merge", "--ff-only", ready.ready_inputs!.source.head);
  const store = new MergeWorkflowStore(f.data, async () => ok), args = { merge_id: ready.merge_id, session_id: f.args.session_id, intent_id: "active" };
  await (store as any).reconcileImplementation(args);
  const after = await f.lifecycle.status("active");
  assert.equal(after.committedState?.head, ready.ready_inputs!.source.head);
  await (store as any).reconcileImplementation(args);
  assert.equal((await f.lifecycle.status("active")).revision, after.revision);
  assert.equal((await store.back({ merge_id: ready.merge_id, session_id: f.args.session_id })).state, "merged");
});

test("owned implementation recovery refuses foreign session and unsigned advanced HEAD", async () => {
  const f = await governedMergeFixture(), old = new MergeWorkflowStore(f.data, async () => ok);
  (old as any).reconcileOwnedImplementation = async () => undefined;
  const ready = await finishGovernedMerge(f, old), store = new MergeWorkflowStore(f.data, async () => ok);
  const args = { merge_id: ready.merge_id, session_id: f.args.session_id, intent_id: "active" };
  assert.equal(typeof (store as any).reconcileImplementation, "function", "Recovery needs a public signed merge association API.");
  await assert.rejects(() => (store as any).reconcileImplementation({ ...args, session_id: "foreign" }), /session|owner/);
  await commit(f.source, "unrelated.txt", "unsigned advancement\n");
  await assert.rejects(() => (store as any).reconcileImplementation(args), /candidate|HEAD|signed|source/);
  assert.equal((await f.lifecycle.status("active")).revision, f.before.revision);
});

test("unstarted refused finalization does not poison Back after owned records are restored", async () => {
  const f = await bookkeepingFixture(), store = new MergeWorkflowStore(f.data, async () => ok);
  await commit(f.source, "task.txt", "implemented task\n");
  const ready = await store.prep(f.args);
  await activeOwner(f, f.args.session_id);
  const recordPath = ".captain-sdlc/notebook/notes.json", original = await readFile(path.join(f.source, recordPath), "utf8");
  await writeFile(path.join(f.source, recordPath), '{"pending":true}\n');
  await assert.rejects(() => store.prep({ ...f.args, merge_id: ready.merge_id, finalization: { source: { paths: [recordPath], subject: "docs(captain): retain records", task_id: "records", disposition: "commit" } } }), /active Captain lifecycle owner/);
  const failed = await store.status({ merge_id: ready.merge_id, session_id: f.args.session_id });
  assert.equal(failed.finalization_requests?.source, undefined, "An unstarted rejected selection must retire without deleting signed history.");
  await writeFile(path.join(f.source, recordPath), original);
  assert.equal((await store.back({ merge_id: ready.merge_id, session_id: f.args.session_id })).state, "merged");
});

test("legacy unstarted finalization on a now-clean side is retired without waiving ownership", async () => {
  const f = await bookkeepingFixture(), store = new MergeWorkflowStore(f.data, async () => ok);
  await commit(f.source, "task.txt", "implemented task\n");
  const ready = await store.prep(f.args); await activeOwner(f, f.args.session_id);
  const legacy = { ...ready, revision: ready.revision + 1, previous_sha256: createHash("sha256").update(JSON.stringify(JSON.parse(await readFile(path.join(f.data, "merge-revisions", `${ready.merge_id}-${ready.revision}.json`), "utf8")).payload)).digest("hex") } as any;
  delete legacy.receipt_valid; delete legacy.captain_green;
  legacy.finalization_requests = { source: { selection: { paths: [".captain-sdlc/notebook/notes.json"], subject: "docs(captain): retain records", task_id: "records", disposition: "commit", finalization_id: "legacy-unstarted" }, expected_head: ready.ready_inputs!.source.head } };
  await putAuthorizedOnceExact(f.data, "merge-revisions", `${legacy.merge_id}-${legacy.revision}`, legacy);
  await putAuthorizedOnceExact(f.data, "merge-watermarks", `${legacy.merge_id}-${legacy.revision}`, { merge_id: legacy.merge_id, revision: legacy.revision, sha256: createHash("sha256").update(JSON.stringify(legacy)).digest("hex") });
  const back = await store.back({ merge_id: ready.merge_id, session_id: f.args.session_id });
  assert.equal(back.state, "merged"); assert.equal(back.finalization_requests?.source, undefined);
});
test("owned implementation recovery refuses an unrelated merge even with a clean status", async () => {
  const f = await governedMergeFixture(), old = new MergeWorkflowStore(f.data, async () => ok);
  (old as any).reconcileOwnedImplementation = async () => undefined;
  const ready = await finishGovernedMerge(f, old), head = ready.ready_inputs!.source.head;
  const foreign = await git(f.source, "commit-tree", await git(f.source, "rev-parse", `${head}^{tree}`), "-p", ready.target_binding.head, "-m", "unrelated clean merge");
  await git(f.source, "merge", "--no-commit", "--no-ff", foreign);
  assert.equal(await git(f.source, "status", "--porcelain"), "");
  assert.equal(await git(f.source, "rev-parse", "MERGE_HEAD"), foreign);
  const store = new MergeWorkflowStore(f.data, async () => ok);
  await assert.rejects(() => store.reconcileImplementation({ merge_id: ready.merge_id, session_id: f.args.session_id, intent_id: "active" }), /unfinished|operation|MERGE_HEAD/);
  assert.equal((await f.lifecycle.status("active")).revision, f.before.revision);
});
test("owned implementation recovery preserves foreign intent, mutation and live session fences", async () => {
  const f = await governedMergeFixture(), old = new MergeWorkflowStore(f.data, async () => ok);
  (old as any).reconcileOwnedImplementation = async () => undefined;
  const ready = await finishGovernedMerge(f, old), store = new MergeWorkflowStore(f.data, async () => ok);
  const args = { merge_id: ready.merge_id, session_id: f.args.session_id, intent_id: "active" };
  await assert.rejects(() => store.reconcileImplementation({ ...args, intent_id: "foreign-intent" }), /intent|owner/);
  await git(f.source, "switch", "-c", "foreign-same-head");
  await assert.rejects(() => store.reconcileImplementation(args), /binding|branch/);
  await git(f.source, "switch", "task");
  const mutation = await f.lifecycle.acquireWorktreeMutation("active", "commit", { test: "overlap" });
  await assert.rejects(() => store.reconcileImplementation(args), /lease|held|active|owner/);
  await f.lifecycle.releaseWorktreeMutation("active", mutation);
  const before = await f.lifecycle.status("active"), lease = await readAuthorizedLease<any>(f.data, before.sessionLeaseId!);
  await releaseAuthorizedLease(f.data, before.sessionLeaseId!, lease.intentId, lease.leaseToken);
  await assert.rejects(() => store.reconcileImplementation(args), /lease|ownership|held/);
  assert.equal((await f.lifecycle.status("active")).revision, before.revision);
  assert.equal((await f.lifecycle.status("active")).committedState!.head, f.before.committedState!.head);
});

for (const stage of ["before-association", "after-association"] as const) test(`owned implementation crash ${stage} resumes its signed candidate once`, async () => {
  const f = await governedMergeFixture(), interrupted = new MergeWorkflowStore(f.data, async () => ok);
  const reconcile = (interrupted as any).reconcileOwnedImplementation.bind(interrupted);
  (interrupted as any).reconcileOwnedImplementation = async (...args: any[]) => {
    const advanced = await git(f.source, "rev-parse", "HEAD") !== f.before.committedState!.head;
    if (advanced && stage === "before-association") throw new Error("simulated association interruption");
    const result = await reconcile(...args);
    if (advanced) throw new Error("simulated association interruption");
    return result;
  };
  const pending = await interrupted.prep(f.args);
  await writeFile(path.join(f.source, "VERSION"), "1.0.2\n");
  await writeFile(path.join(f.source, "CHANGELOG.md"), "task\nmerge\n");
  await assert.rejects(() => interrupted.prep({ ...f.args, merge_id: pending.merge_id,
    commit: { paths: ["target.txt", "VERSION", "CHANGELOG.md"], subject: "chore(merge): prepare target" } }), /simulated association interruption/);
  const candidate = await git(f.source, "rev-parse", "HEAD"), resumed = new MergeWorkflowStore(f.data, async () => ok);
  const ready = await resumed.prep({ ...f.args, merge_id: pending.merge_id });
  assert.equal(ready.state, "ready"); assert.equal(ready.ready_inputs!.source.head, candidate);
  const after = await f.lifecycle.status("active");
  assert.equal(after.committedState!.head, candidate);
  assert.equal(after.evidence.filter(value => value.kind === "merge_integration_commit").length, 1);
});

test("started pre-journal finalization cannot be retired or replaced on a clean side", async () => {
  const f = await bookkeepingFixture(), store = new MergeWorkflowStore(f.data, async () => ok);
  await commit(f.source, "task.txt", "implemented task\n");
  const ready = await store.prep(f.args); await activeOwner(f, f.args.session_id);
  const original = JSON.parse(await readFile(path.join(f.data, "merge-revisions", `${ready.merge_id}-${ready.revision}.json`), "utf8")).payload;
  const id = "held-pre-journal", pending = { selection: { paths: [".captain-sdlc/notebook/notes.json"], subject: "docs(captain): retain records", task_id: "records", disposition: "commit", finalization_id: id }, expected_head: ready.ready_inputs!.source.head };
  const legacy = { ...original, revision: original.revision + 1, previous_sha256: createHash("sha256").update(JSON.stringify(original)).digest("hex"), finalization_requests: { source: pending } };
  await putAuthorizedOnceExact(f.data, "merge-revisions", `${legacy.merge_id}-${legacy.revision}`, legacy);
  await putAuthorizedOnceExact(f.data, "merge-watermarks", `${legacy.merge_id}-${legacy.revision}`, { merge_id: legacy.merge_id, revision: legacy.revision, sha256: createHash("sha256").update(JSON.stringify(legacy)).digest("hex") });
  const leaseId = createHash("sha256").update(`bookkeeping-operation\0${id}`).digest("hex");
  await acquireAuthorizedLease(f.data, leaseId, { intentId: id, leaseToken: "held-attempt", sessionId: f.args.session_id, operation: "bookkeeping-attempt", ownerPid: process.pid, ownerHost: hostname() });
  const args = { merge_id: ready.merge_id, session_id: f.args.session_id };
  await assert.rejects(() => store.back(args), /active|ambiguous|owner/);
  assert.deepEqual((await store.status(args)).finalization_requests!.source, pending);
  await assert.rejects(() => store.back({ ...args, finalization: { source: { ...pending.selection, disposition: "stash" } } }), /same signed selection/);
  assert.deepEqual((await store.status(args)).finalization_requests!.source, pending);
});

test("Prep uses the destination retirement policy when the topic omits its settings", async t => {
  const repository = { id: 4431, fullName: "fixture/captain" };
  const reference = { files: ["Temp/reference.json"], required: true };
  const f = await fixture("low", true, repository, true, reference);
  t.after(async () => {
    assert.equal(path.dirname(f.container), path.resolve(tmpdir()));
    assert.ok(path.basename(f.container).startsWith("captain-merge-"));
    await rm(f.container, { recursive: true });
  });
  await commit(f.source, ".captain-sdlc/merge-policy.json", '{"schema_version":1,"strictness":"low"}\n');
  const ready = await new MergeWorkflowStore(f.data, async () => ok).prep(f.args);
  assert.equal(ready.state, "ready");
  assert.deepEqual(ready.reference_policy, reference);
  assert.deepEqual(ready.hosted_repository, repository);
  assert.deepEqual(ready.hosted_pruning, { local: true, remote: false });
});

function cleanFixture(t: TestContext, container: string, fixtureTemp: string) {
  t.after(async () => {
    assert.equal(path.dirname(container), fixtureTemp);
    assert.ok(path.basename(container).startsWith('captain-merge-'));
    await rm(container, { recursive: true });
  });
}

test('retirement recovers a stopped direct Back when the landed destination advanced', async t => {
  const fixtureTemp = await realpath(tmpdir());
  const f = await fixture('low', true, undefined, false, undefined, fixtureTemp);
  cleanFixture(t, f.container, fixtureTemp);
  const gates: string[] = [];
  const merges = new MergeWorkflowStore(f.data, async command => { gates.push(command); return ok; });
  const hash = (value: string) => createHash('sha256').update(value).digest('hex');
  await commit(f.source, 'task.txt', 'task\n');
  const ready = await merges.prep(f.args);
  const previous = JSON.parse(await readFile(path.join(f.data, 'merge-revisions', `${ready.merge_id}-${ready.revision}.json`), 'utf8')).payload;
  const sourceHead = ready.ready_inputs!.source.head;
  const integrating = {
    ...previous, state: 'integrating', revision: ready.revision + 1, previous_sha256: hash(JSON.stringify(previous)),
    retirement_authorization: { schema_version: 1, kind: 'merge-back', approved_revision: ready.revision,
      source_head: sourceHead, target_head: ready.target_binding.head },
  };
  await putAuthorizedOnceExact(f.data, 'merge-revisions', `${ready.merge_id}-${integrating.revision}`, integrating);
  const stopped = { ownerPid: await stoppedOwnerPid(t), ownerHost: hostname(), intentId: ready.merge_id, sessionId: f.args.session_id };
  const operationId = hash(`merge-operation\0${ready.merge_id}`);
  await acquireAuthorizedLease(f.data, operationId, { ...stopped, leaseToken: 'interrupted-back', operation: 'integration' });
  for (const binding of [ready.source_binding, ready.target_binding]) {
    const leaseId = hash(`${path.resolve(binding.commonGitDir)}\0refs/heads/${binding.branch}`.toLowerCase());
    await acquireAuthorizedLease(f.data, leaseId, { ...stopped, operation: 'integration-branch', leaseToken: `interrupted-${binding.branch}`,
      commonGitDir: binding.commonGitDir, targetBranch: binding.branch, targetOid: binding.head, mergeOperationToken: 'interrupted-back' });
  }
  await git(f.target, 'merge', '--ff-only', sourceHead);
  await commit(f.target, 'following.txt', 'later target work\n');
  const targetTip = await git(f.target, 'rev-parse', 'HEAD');
  const lifecycle = new LifecycleStore(f.data, async () => ok);
  const intent = await captainIssueIntent(lifecycle, {
    session_id: 'independent-session', turn_id: 'new-task', project_root: f.target, prompt: 'Implement an independent task',
  });
  const next = await captainBegin(lifecycle, {
    intent_id: intent.intent_id, objective: 'Implement an independent task', project_root: f.target,
  }, { repositoryIdentity, loadPolicy, ensureWorktree, storageDataRoot: f.data });
  assert.equal(next.status, 'running');
  const report = 'retirement_recovery' in next ? next.retirement_recovery : undefined;
  const recovery = report && 'operations' in report ? report.operations.find(item => item.merge_id === ready.merge_id) : undefined;
  assert.equal(recovery?.state, 'complete', JSON.stringify(recovery));
  assert.equal(await git(f.target, 'rev-parse', 'HEAD'), targetTip);
  assert.deepEqual(gates, ['trusted build']);
  await assert.rejects(access(f.source), { code: 'ENOENT' });
  assert.deepEqual(await merges.resumeRepositoryRetirements(ready.source_binding.commonGitDir, f.target), []);
});

test('successor retirement preserves predecessor with pending required archive', async t => {
  const fixtureTemp = await realpath(tmpdir());
  const f = await fixture('low', true, undefined, false, undefined, fixtureTemp);
  cleanFixture(t, f.container, fixtureTemp);
  const originalRoot = process.env.CAPTAIN_REFERENCE_ARCHIVE_ROOT;
  t.after(() => {
    if (originalRoot === undefined) delete process.env.CAPTAIN_REFERENCE_ARCHIVE_ROOT;
    else process.env.CAPTAIN_REFERENCE_ARCHIVE_ROOT = originalRoot;
  });
  delete process.env.CAPTAIN_REFERENCE_ARCHIVE_ROOT;
  const base = await git(f.target, 'rev-parse', 'HEAD');
  await git(f.target, 'branch', 'bridge', base);
  const bridge = (await ensureWorktree(f.target, base, 'bridge', 'bridge', undefined, f.data)).worktreePath;
  await commit(bridge, '.captain-sdlc/merge-policy.json', JSON.stringify({ schema_version: 1, strictness: 'low',
    retirement_reference: { files: ['Temp/reference.json'], required: true } }));
  await git(f.source, 'merge', '--ff-only', 'bridge');
  await commit(f.source, 'task.txt', 'task\n');
  const evidence = path.join(f.source, 'Temp', 'reference.json');
  await mkdir(path.dirname(evidence));
  await writeFile(evidence, '{"required":true}\n');
  const store = new MergeWorkflowStore(f.data, async () => ok);
  const prior = await store.prep({ ...f.args, target_worktree: bridge, target_branch: 'bridge' });
  const priorArgs = { merge_id: prior.merge_id, session_id: f.args.session_id };
  const blocked = await store.back(priorArgs);
  assert.equal(blocked.state, 'merged');
  assert.equal(blocked.retirement?.state, 'blocked');
  assert.match(blocked.retirement?.reason ?? '', /no configured archive root/);
  await access(evidence);

  const successor = await store.prep({ ...f.args, source_worktree: bridge });
  const result = await store.back({ merge_id: successor.merge_id, session_id: f.args.session_id });
  assert.equal(result.state, 'merged');
  assert.ok(!result.cleanup?.removed_worktrees.includes(f.source), 'successor retirement removed the archive-blocked predecessor');
  assert.equal(await readFile(evidence, 'utf8'), '{"required":true}\n');
});
