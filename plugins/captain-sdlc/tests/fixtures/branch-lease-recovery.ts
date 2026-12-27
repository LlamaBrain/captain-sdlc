import assert from "node:assert/strict";
import { type TestContext } from "node:test";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { acquireAuthorizedLease, putAuthorizedOnceExact, readAuthorizedLeaseSnapshotReadOnly, readAuthorizedReadOnly, releaseAuthorizedLease, writeAuthorized } from "../../src/authority.js";
import { LifecycleStore } from "../../src/lifecycle.js";

const exec = promisify(execFile);

export const git = async (cwd: string, ...args: string[]) => (await exec("git", ["--no-optional-locks", ...args], { cwd, windowsHide: true })).stdout.trim();

export const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

export const oldIntent = "intent-orphan-fixture";

export async function fixture(t: TestContext, legacyStorage = false) {
  const container = await mkdtemp(path.join(tmpdir(), "captain-orphan-lease-"));
  t.after(async () => { assert.ok(path.basename(container).startsWith("captain-orphan-lease-")); await rm(container, { recursive: true, force: true }); });
  const target = path.join(container, "target"), data = path.join(container, "authority");
  await mkdir(target); await git(target, "init", "-b", "main");
  await git(target, "config", "core.autocrlf", "false"); await git(target, "config", "user.name", "Fixture"); await git(target, "config", "user.email", "fixture@example.invalid");
  await writeFile(path.join(target, "product.txt"), "base\n"); await git(target, "add", "."); await git(target, "commit", "-m", "base");
  const commonGitDir = path.resolve(await git(target, "rev-parse", "--path-format=absolute", "--git-common-dir"));
  const leaseId = createHash("sha256").update(`${commonGitDir}\0refs/heads/main`.toLowerCase()).digest("hex");
  const payload = { intentId: oldIntent, leaseToken: "private-fixture-token", commonGitDir, targetBranch: "main", targetOid: await git(target, "rev-parse", "HEAD") };
  if (legacyStorage) await writeAuthorized(data, "leases", leaseId, payload);
  else await acquireAuthorizedLease(data, leaseId, payload);
  const { BranchLeaseRecoveryStore } = await import("../../src/branch-lease-recovery.js");
  const args = { project_root: target, target_worktree: target, target_branch: "main", session_id: "session-current" };
  return { container, target, data, commonGitDir, leaseId, payload, args, store: new BranchLeaseRecoveryStore(data), BranchLeaseRecoveryStore };
}

type Fixture = Awaited<ReturnType<typeof fixture>>;

export async function tree(root: string) {
  const result: Record<string, string> = {};
  async function walk(directory: string, relative = "") {
    for (const entry of (await readdir(directory, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      const name = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isDirectory()) await walk(path.join(directory, entry.name), name);
      else result[name] = createHash("sha256").update(await readFile(path.join(directory, entry.name))).digest("hex");
    }
  }
  await walk(root); return result;
}

export async function recovery(f: Fixture) {
  const diagnosis = await f.store.diagnose(f.args);
  assert.equal(diagnosis.eligible, true);
  assert.ok(diagnosis.recovery);
  return { ...diagnosis.recovery.args, reason: "User directed recovery of this stranded reservation", user_authorization: "Unblock it. Sounds like you need a new lease or ability to refresh/repossess lease." };
}

export async function failedBeginFixture(t: TestContext, distinctOriginalRoot = false) {
  const f = await fixture(t); await releaseAuthorizedLease(f.data, f.leaseId, oldIntent, f.payload.leaseToken);
  const { captainIssueIntent, captainBegin } = await import("../../src/server.js");
  const workspace = await import("../../src/workspace.js");
  const lifecycle = new LifecycleStore(f.data, async () => ({ exitCode: 0, stdout: "", stderr: "" }));
  const issuedRoot = distinctOriginalRoot ? path.join(f.container, "original-private-issued-root") : f.target;
  if (distinctOriginalRoot) await git(f.target, "worktree", "add", "-b", "original-issued-root-task", issuedRoot);
  const issued = await captainIssueIntent(lifecycle, { session_id: "original-private-session", turn_id: "original-private-turn", project_root: issuedRoot, prompt: "Original bounded task", action: "start", target_branch: "main" });
  await assert.rejects(captainBegin(lifecycle, { intent_id: issued.intent_id, objective: "Original bounded task", project_root: issuedRoot }, { repositoryIdentity: workspace.repositoryIdentity, ensureWorktree: workspace.ensureWorktree, loadPolicy: async () => ({ profile: "low", visualRequired: false, commands: { build: "fixture build", ticket: "fixture ticket" } }) }), /outside the canonical worktree/);
  return { ...f, intent: issued.intent_id, lifecycle };
}

export async function failedRecovery(f: Awaited<ReturnType<typeof failedBeginFixture>>) {
  const diagnosis = await (f.store as any).diagnoseFailedBegin(f.args); assert.equal(diagnosis.eligible, true);
  return { ...diagnosis.recovery.args, reason: "Explicitly revoke only the unstarted reservation", user_authorization: "Unblock it. Retain the same worktree." };
}

export async function retainedMergeFixture(t: TestContext, state: "ready" | "failed", staleTarget = false) {
  const f = await failedBeginFixture(t), oldLease = await readAuthorizedLeaseSnapshotReadOnly<any>(f.data, f.leaseId), source = path.join(f.container, "retained-merge-source");
  await releaseAuthorizedLease(f.data, f.leaseId, f.intent, oldLease!.payload.leaseToken);
  await mkdir(path.join(f.target, ".captain-sdlc"), { recursive: true });
  await writeFile(path.join(f.target, ".captain-sdlc", "codex-policy.json"), JSON.stringify({ profile: "low", visualRequired: false, commands: { build: "build fixture", ticket: "ticket fixture", "feature-smoke": "smoke fixture", "affected-regression": "affected fixture", "super-smoke": "strict fixture" } }));
  await writeFile(path.join(f.target, ".captain-sdlc", "merge-policy.json"), JSON.stringify({ schema_version: 1, strictness: "low" }));
  await git(f.target, "add", "."); await git(f.target, "commit", "-m", "fixture merge policy"); await git(f.target, "worktree", "add", "-b", "retained-merge-task", source);
  const { MergeWorkflowStore } = await import("../../src/merge-workflow.js");
  const merge = new MergeWorkflowStore(f.data, async () => ({ exitCode: state === "failed" ? 1 : 0, stdout: "fixture", stderr: "" }));
  const session = "private-retained-merge-session", historicalTarget = staleTarget ? path.join(f.container, "old-merge-target") : f.target;
  if (staleTarget) { await git(f.target, "checkout", "-b", "historical-primary"); await git(f.target, "worktree", "add", historicalTarget, "main"); }
  let id: string;
  try { id = (await merge.prep({ source_worktree: source, target_worktree: historicalTarget, target_branch: "main", session_id: session })).merge_id; }
  catch (error: any) { assert.equal(state, "failed"); id = error.merge_id; }
  assert.ok(id!); const record = await merge.status({ merge_id: id!, session_id: session }); assert.equal(record.state, state);
  if (staleTarget) { const moved = path.join(f.container, "moved-retained-target"); await git(f.target, "worktree", "move", historicalTarget, moved); await git(moved, "checkout", "-b", "retained-old-target"); await git(f.target, "checkout", "main"); }
  await acquireAuthorizedLease(f.data, f.leaseId, oldLease!.payload);
  return { ...f, source, mergeId: id!, mergeSession: session, record };
}

export async function supersededMergeFixture(t: TestContext, state: "ready" | "preparing", finalization = false, side: "source" | "target" = "target") {
  const f = await retainedMergeFixture(t, "ready");
  const previous = await readAuthorizedReadOnly<any>(f.data, "merge-revisions", `${f.mergeId}-${f.record.revision}`);
  const next: any = { ...previous, revision: previous.revision + 1, previous_sha256: digest(previous), state };
  let receipt: any;
  if (finalization) {
    const binding = side === "source" ? f.record.source_binding : f.record.target_binding;
    const selection = { paths: ["Churn/retained.md"], subject: "docs(captain): retain completed records", task_id: "retained-task", disposition: "stash", finalization_id: "finalization-retained-records" };
    const normalized = { worktree: side === "source" ? f.source : f.target, session_id: f.mergeSession, task_id: selection.task_id, paths: selection.paths, subject: selection.subject, disposition: selection.disposition };
    receipt = { schema_version: 1, finalization_id: selection.finalization_id, revision: 0, ...normalized, state: "stashed", request_sha256: digest(normalized), before: binding, after: binding, policy: f.record.captured_policy, policy_sha256: digest(f.record.captured_policy), lease_specs: [], stash_oid: f.record.target_binding.head };
    await putAuthorizedOnceExact(f.data, "bookkeeping-revisions", `${receipt.finalization_id}-0`, receipt);
    await putAuthorizedOnceExact(f.data, "bookkeeping-watermarks", `${receipt.finalization_id}-0`, { finalization_id: receipt.finalization_id, revision: 0, sha256: digest(receipt) });
    next.finalization_requests = { [side]: { selection, expected_head: binding.head } };
    next.finalizations = [receipt];
  }
  await putAuthorizedOnceExact(f.data, "merge-revisions", `${f.mergeId}-${next.revision}`, next);
  await putAuthorizedOnceExact(f.data, "merge-watermarks", `${f.mergeId}-${next.revision}`, { merge_id: f.mergeId, revision: next.revision, sha256: digest(next) });
  await writeFile(path.join(f.target, "later-target.txt"), "target advanced after the dormant prep\n");
  await git(f.target, "add", "later-target.txt"); await git(f.target, "commit", "-m", "advance target beyond dormant receipt");
  return { ...f, record: next, receipt };
}
