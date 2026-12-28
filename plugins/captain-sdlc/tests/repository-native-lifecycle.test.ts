import { recordUserRequestSource } from "../src/user-request-source.js";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { createGitHubNativeProjectReader } from "../src/github-native-project.js";
import { putAuthorizedOnceExact } from "../src/authority.js";
import { IssuePublicationService, issuePublicationGrantBucket, issuePublicationTextDigest, type PublishedIssue } from "../src/issue-publication.js";
import { approvedPlanDigest, LifecycleStore } from "../src/lifecycle.js";
import { captainBegin, captainIssueIntent, captainResume } from "../src/server.js";
import { assertWorktreeBinding, commitEvidence, ensureWorktree, git, loadPolicy, repositoryIdentity } from "../src/workspace.js";

async function nativeRepository(t: test.TestContext, project?: Record<string, unknown>, withLineage = false) {
  const temporary = await realpath(tmpdir());
  const scratch = await mkdtemp(path.join(temporary, "captain-native-lifecycle-"));
  t.after(async () => {
    const resolved = await realpath(scratch);
    assert.equal(path.dirname(resolved), temporary);
    assert.match(path.basename(resolved), /^captain-native-lifecycle-[A-Za-z0-9]+$/);
    await rm(resolved, { recursive: true });
  });
  const root = path.join(scratch, "repository"), data = path.join(scratch, "authority");
  await mkdir(path.join(root, ".captain-sdlc"), { recursive: true });
  const plan = "# Synthetic approved plan\n\nImplement the independently selected child scope.\n";
  await writeFile(path.join(root, "PLAN.md"), plan);
  const repository = { id: 41001, fullName: "captain-fixture/native-tasks" };
  const artifactPaths = [".captain-sdlc/codex-policy.json", "PLAN.md"];
  let lineage: { manifest_sha256: string; approved_plan: { path: string; sha256: string } } | undefined;
  if (withLineage) {
    const approvedPlan = { path: "PLAN.md", sha256: approvedPlanDigest(plan) };
    const manifest = JSON.stringify({ schemaVersion: 1, repositoryId: repository.id, targetRef: "refs/heads/dev", plan: approvedPlan,
      tasks: [
        { taskId: "CAP-parent", issue: { repositoryId: repository.id, number: 2, nodeId: "I_fixture_parent" }, legacyKeys: [] },
        { taskId: "CAP-child", issue: { repositoryId: repository.id, number: 12, nodeId: "I_fixture_twelve" },
          legacyKeys: [{ key: "legacy-current", state: "current" }, { key: "legacy-retired", state: "retired" }], parentTaskId: "CAP-parent" },
      ],
    });
    const ref = ".captain-sdlc/task-lineage.json";
    await writeFile(path.join(root, ref), manifest);
    artifactPaths.push(ref);
    lineage = { manifest_sha256: createHash("sha256").update(manifest).digest("hex"), approved_plan: approvedPlan };
  }
  await writeFile(path.join(root, ".captain-sdlc", "codex-policy.json"), JSON.stringify({
    profile: "feature", visualRequired: false, commands: {
      build: "npm run build", ticket: "npm test", "feature-smoke": "npm run smoke", "affected-regression": "npm run typecheck",
    }, repositoryNative: { schema_version: 1, mode: "github", repository, visibility: "private", target_ref: "refs/heads/dev",
      ...(project ? { project } : {}), ...(lineage ? { lineage } : {}) },
  }));
  await git(["init", "-b", "dev"], root);
  await git(["add", "--", ...artifactPaths], root);
  await git(["-c", "user.name=Test", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "commit", "-m", "Synthetic policy"], root);
  return { root, data, repository, plan };
}

test("MCP intake accepts a canonical issue and recovers the same owner on a reworded request", async t => {
  const { root, data, repository } = await nativeRepository(t);
  const pluginRoot = path.resolve(import.meta.dirname, "..");
  const env = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
  const client = new Client({ name: "captain-native-intake", version: "1" });
  const transport = new StdioClientTransport({ command: process.execPath, args: ["dist/server.js"],
    cwd: pluginRoot, stderr: "pipe", env: { ...env, CAPTAIN_PLUGIN_DATA: data, CODEX_PLUGIN_ROOT: pluginRoot, PLUGIN_ROOT: pluginRoot } });
  try {
    await client.connect(transport);
    const intake = async (session: string, prompt: string) => {
      await recordUserRequestSource(data, { projectRoot: root, sessionId: session, turnId: "request", prompt, source: "UserPromptSubmit" });
      const result = await client.callTool({ name: "captain_issue_intent", arguments: { session_id: session, turn_id: "request",
        project_root: root, prompt, external_task_ref: { provider: "github", key: `${repository.fullName}#12` } } });
      assert.notEqual(result.isError, true, JSON.stringify(result.content));
      const content = (result.content as { type: "text"; text: string }[])[0];
      return JSON.parse(content.text);
    };
    const first = await intake("first-session", "Implement the approved fixture scope");
    const second = await intake("fresh-session", "Pick up the existing work for this issue");
    assert.equal(first.intent_id, second.intent_id);
    assert.equal(second.existing_owner, true);
    const tools = await client.listTools();
    assert.ok(tools.tools.some(tool => tool.name === "captain_publish_task_issue"));
  } finally {
    await client.close();
  }
});

test("Begin and Resume observe the same signed external issue under a committed opt-in", async t => {
  const { root, data, repository } = await nativeRepository(t, { owner_type: "organization", owner_login: "captain-fixture",
    number: 2, node_id: "PVT_fixture", visibility: "public" });
  const store = new LifecycleStore(data, async () => ({ exitCode: 0, stdout: "", stderr: "" }));
  const external = { provider: "github", key: `${repository.fullName}#12` };
  const issued = await captainIssueIntent(store, { session_id: "original", turn_id: "begin", project_root: root,
    prompt: "Begin the approved synthetic scope", action: "start", task_id: "CAP-003-ISSUE", external_task_ref: external });
  let observations = 0;
  const readNativeIssue = async (input: typeof repository, issueNumber: number) => {
    assert.deepEqual(input, repository);
    assert.equal(issueNumber, 12);
    observations++;
    return { repository, visibility: "private" as const, number: 12, nodeId: "I_fixture_twelve", title: "Synthetic issue",
      body: "The human body stays with its author.", state: observations === 1 ? "open" as const : "closed" as const, locked: false, milestoneNumber: 3 };
  };
  const requestedProjects: unknown[] = [];
  const readNativeProject: ReturnType<typeof createGitHubNativeProjectReader> = async input => {
    requestedProjects.push(input);
    return { state: "pending", reason: "provider-unavailable" };
  };
  const started = await captainBegin(store, { project_root: root, intent_id: issued.intent_id, task_id: "CAP-003-ISSUE",
    objective: "Implement approved synthetic issue scope" }, { repositoryIdentity, loadPolicy, ensureWorktree, readNativeIssue, readNativeProject });
  assert.deepEqual(started.native_issue, { state: "observed", repository, visibility: "private", number: 12,
    nodeId: "I_fixture_twelve", issueState: "open", milestoneNumber: 3, project: { state: "pending", reason: "provider-unavailable" } });
  assert.equal(started.phase, "tdd_red");

  await store.pause(started.intentId, { summary: "Synthetic pause", nextSteps: ["Recover the same task"] });
  const resume = await captainIssueIntent(store, { session_id: "next", turn_id: "resume", project_root: root, prompt: "Resume the same task",
    action: "resume", task_id: "CAP-003-ISSUE" });
  const resumed = await captainResume(store, resume.intent_id, { assertWorktreeBinding, git, commitEvidence, readNativeIssue, readNativeProject });
  assert.equal(resumed.runId, started.runId);
  assert.equal(resumed.worktreePath, started.worktreePath);
  assert.equal(resumed.phase, "tdd_red");
  assert.deepEqual(resumed.native_issue, { ...started.native_issue, issueState: "closed" });
  assert.equal(observations, 2);
  assert.deepEqual(requestedProjects, Array.from({ length: 2 }, () => ({
    repository, repositoryVisibility: "private", issue: { repositoryId: repository.id, number: 12, nodeId: "I_fixture_twelve" },
    project: { ownerType: "organization", ownerLogin: "captain-fixture", number: 2, nodeId: "PVT_fixture", visibility: "public" },
  })));
  assert.deepEqual((await store.intentRecord(resumed.intentId))?.externalTaskReference, external);
});

test("repository-native plan intake freezes the already approved Git content before allocating a worktree", async t => {
  const { root, data, plan } = await nativeRepository(t);
  const store = new LifecycleStore(data, async () => ({ exitCode: 0, stdout: "", stderr: "" }));
  const issueIntent = (task: string, sha256: string) => captainIssueIntent(store, {
    session_id: "plan-adapter", turn_id: task, project_root: root, task_id: task,
    prompt: "Implement the approved child task", action: "start",
    plan_reference: { label: "Synthetic approved plan", sha256 },
  });
  const wrongPlan = await issueIntent("CAP-wrong-plan", "e".repeat(64));
  await assert.rejects(() => captainBegin(store, { intent_id: wrongPlan.intent_id, objective: "Implement the approved child task",
    project_root: root, plan_paths: ["PLAN.md"] }), /signed plan reference/);
  const rightPlan = await issueIntent("CAP-approved-child", approvedPlanDigest(plan));
  const run = await captainBegin(store, { intent_id: rightPlan.intent_id, objective: "Implement the approved child task",
    project_root: root, plan_paths: ["PLAN.md"] });
  assert.equal(run.taskId, "CAP-approved-child");
  assert.deepEqual(run.policy.approvedPlans, [{ path: "PLAN.md", sha256: approvedPlanDigest(plan) }]);
});

test("a Taskout plan and a retired Flay key recover one owned task and exact GitHub issue", async t => {
  const { root, data, repository } = await nativeRepository(t, undefined, true);
  const store = new LifecycleStore(data, async () => ({ exitCode: 0, stdout: "", stderr: "" }));
  const issued = await captainIssueIntent(store, { session_id: "taskout", turn_id: "start", project_root: root,
    action: "start", prompt: "Implement the approved child task", external_task_ref: { provider: "taskout", key: "legacy-current" } });
  assert.deepEqual(issued.plan_paths, ["PLAN.md"]);
  let observations = 0;
  const readNativeIssue = async (input: typeof repository, number: number) => {
    assert.deepEqual(input, repository);
    assert.equal(number, 12);
    observations++;
    return { repository, visibility: "private" as const, number, nodeId: "I_fixture_twelve",
      title: "Synthetic child", body: "Human issue wording.", state: "open" as const, locked: false, milestoneNumber: 3 };
  };
  const original = await captainBegin(store, { intent_id: issued.intent_id, project_root: root, objective: "Implement the approved child task",
    plan_paths: issued.plan_paths }, { repositoryIdentity, loadPolicy, ensureWorktree, readNativeIssue });
  assert.equal(original.taskId, "CAP-child");
  assert.equal(original.native_issue?.state, "observed");
  assert.ok(original.native_issue && "lineage" in original.native_issue);
  assert.equal(original.native_issue.lineage?.parent_task_id, "CAP-parent");
  await store.pause(original.intentId, { summary: "Synthetic pause", nextSteps: ["Resume the approved child"] });
  const followup = await captainIssueIntent(store, { session_id: "flay", turn_id: "resume", project_root: root, action: "resume",
    prompt: "Continue this same child task", external_task_ref: { provider: "flay", key: "legacy-retired" } });
  const resumed = await captainResume(store, followup.intent_id, { assertWorktreeBinding, git, commitEvidence, readNativeIssue });
  assert.equal(resumed.runId, original.runId);
  assert.equal(resumed.worktreePath, original.worktreePath);
  assert.deepEqual(resumed.native_issue, original.native_issue);
  assert.equal(observations, 2);
});

test("existing-issue intake recovers the previously published direct-request task instead of allocating a second identity", async t => {
  const { root, data, repository } = await nativeRepository(t);
  const store = new LifecycleStore(data, async () => ({ exitCode: 0, stdout: "", stderr: "" }));
  const original = await captainIssueIntent(store, { session_id: "original-direct", turn_id: "initial", project_root: root,
    task_id: "CAP-direct", prompt: "Implement the approved direct request scope", action: "start" });
  const scope = { repository, visibility: "private" as const, targetRef: "refs/heads/dev", taskId: "CAP-direct" };
  const checkpoint = { head: "a".repeat(40), tree: "b".repeat(40), commandSha256: "c".repeat(64) };
  const publicText = { title: "Track the original direct task", body: "Synthetic approved scope." };
  const grantId = "fixture-issue-approval";
  const context = { repository, visibility: "private" as const, actorId: 71 };
  let issue: PublishedIssue | undefined;
  const service = new IssuePublicationService(data, { async verifyCheckpoint() { return true; }, host: {
    async readContext() { return context; },
    async listIssues() { return { complete: true, issues: issue ? [issue] : [] }; },
    async readIssue() { assert.ok(issue); return issue; },
    async createIssue(text) { issue = { ...text, number: 12, nodeId: "I_fixture_direct", state: "open" }; },
  } });
  await putAuthorizedOnceExact(data, issuePublicationGrantBucket, grantId,
    { schemaVersion: 1, scope, checkpoint, actorId: context.actorId, textSha256: issuePublicationTextDigest(publicText) });
  assert.equal((await service.publish({ mode: "repository-native", scope, checkpoint, publicText, grantId })).state, "open");
  const lookup = await captainIssueIntent(store, { session_id: "later-issue", turn_id: "existing", project_root: root,
    prompt: "Continue the same scope from the issue", external_task_ref: { provider: "github", key: `${repository.fullName}#12` } }, data);
  assert.equal(lookup.intent_id, original.intent_id);
  assert.equal(lookup.existing_owner, true);
});
