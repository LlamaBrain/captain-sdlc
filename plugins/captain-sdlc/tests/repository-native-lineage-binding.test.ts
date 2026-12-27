import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { approvedPlanDigest } from "../src/lifecycle.js";
import { repositoryNativeLineagePath, type RepositoryNativeLineageManifest } from "../src/repository-native-lineage.js";
import { resolveRepositoryNativeLineageBinding, type RepositoryNativeLineageBindingInput } from "../src/repository-native-lineage-binding.js";

const repository = { id: 202, fullName: "Fixture/Captain" };
const targetRef = "refs/heads/dev";
const issue = { repositoryId: repository.id, number: 27, nodeId: "I_fixture_27" };
const taskId = "stable-release-task";
const planPath = "docs/RC 7.md";
const planText = "# RC 7\r\n\r\nApproved café and arrows →.\r\n";
const retiredKey = "RC-7#release#3515a665410b";
const currentKey = "RC-7#release#c03202f72402";

function git(root: string, args: string[], input?: string) {
  return execFileSync("git", [...args], { cwd: root, input, encoding: "utf8", windowsHide: true }).trim();
}

async function fixture(t: TestContext, options: { planBytes?: Buffer; approvedText?: string } = {}) {
  const projectRoot = await mkdtemp(path.join(tmpdir(), "captain-lineage-git-"));
  t.after(() => rm(projectRoot, { force: true, recursive: true }));
  git(projectRoot, ["init", "--initial-branch=dev"]);
  for (const [name, value] of [["user.name", "Captain Fixture"], ["user.email", "fixture@invalid.example"],
    ["commit.gpgsign", "false"], ["core.autocrlf", "false"]]) git(projectRoot, ["config", "--local", name, value]);

  const approvedPlan = { path: planPath, sha256: approvedPlanDigest(options.approvedText ?? planText) };
  const manifest: RepositoryNativeLineageManifest = { schemaVersion: 1, repositoryId: repository.id, targetRef, plan: approvedPlan,
    tasks: [{ taskId: "epic-root", issue: { ...issue, number: 12, nodeId: "I_fixture_12" }, legacyKeys: [] },
      { taskId: "historical-source", issue: { ...issue, number: 19, nodeId: "I_fixture_19" }, legacyKeys: [] },
      { taskId, issue, legacyKeys: [{ key: currentKey, state: "current" }, { key: retiredKey, state: "retired" }],
        parentTaskId: "epic-root", splitFromTaskId: "historical-source" }] };
  const manifestText = `${JSON.stringify(manifest, null, 2)}\n`;
  const manifestSha256 = createHash("sha256").update(manifestText).digest("hex");
  for (const [file, bytes] of [[repositoryNativeLineagePath, manifestText], [planPath, options.planBytes ?? planText]] as const) {
    const output = path.join(projectRoot, file);
    await mkdir(path.dirname(output), { recursive: true });
    await writeFile(output, bytes);
  }
  git(projectRoot, ["add", "--", repositoryNativeLineagePath, planPath]);
  git(projectRoot, ["commit", "-m", "Synthetic frozen Taskout plan"]);
  const baseHead = git(projectRoot, ["rev-parse", "HEAD"]);
  const policy = { schemaVersion: 1 as const, repository, visibility: "private" as const, targetRef,
    lineage: { manifestSha256, approvedPlan } };
  const input: RepositoryNativeLineageBindingInput = { projectRoot, baseHead, policy, selector: { provider: "taskout", key: retiredKey } };
  return { input, projectRoot, baseHead, policy };
}

test("unconfigured and unsupported legacy routes do not need a Git checkout", async () => {
  const absent = { projectRoot: "unavailable fixture directory", baseHead: "a".repeat(40), selector: { provider: "taskout", key: retiredKey } };
  assert.deepEqual(await resolveRepositoryNativeLineageBinding(absent), { status: "local_only" });
  assert.deepEqual(await resolveRepositoryNativeLineageBinding({ ...absent, selector: { provider: "github", key: "Fixture/Captain#27" } }),
    { status: "not_applicable" });
  const policy = { schemaVersion: 1 as const, repository, visibility: "private" as const, targetRef };
  assert.deepEqual(await resolveRepositoryNativeLineageBinding({ ...absent, policy }), { status: "unconfigured" });
});

test("Taskout, Flay and Interrogate bind one historical key to the same approved GitHub issue and stable task", async t => {
  const { input, baseHead } = await fixture(t);
  for (const provider of ["taskout", "flay", "interrogate"]) {
    const selector = { provider, key: retiredKey };
    const result = await resolveRepositoryNativeLineageBinding({ ...input, selector, expectedTaskId: taskId });

    assert.equal(result.status, "mapped");
    assert.deepEqual(result.scope, { repositoryId: repository.id, targetRef, taskId });
    assert.deepEqual(result.issue, issue);
    assert.deepEqual(result.selector, { provider: "github", key: "Fixture/Captain#27" });
    assert.equal(result.expectedIssueNodeId, issue.nodeId);
    assert.deepEqual(result.legacySelector, selector);
    assert.deepEqual(result.matchedKey, { key: retiredKey, state: "retired" });
    assert.deepEqual(result.plan, { path: planPath, commit: baseHead, sha256: approvedPlanDigest(planText) });
    assert.equal(result.parentTaskId, "epic-root");
    assert.equal(result.splitFromTaskId, "historical-source");
  }
});

test("the committed base pins the mapping and plan against local edits and Git replacement objects", async t => {
  const { input, projectRoot, baseHead } = await fixture(t);
  await writeFile(path.join(projectRoot, repositoryNativeLineagePath), "unapproved worktree mapping\n");
  await writeFile(path.join(projectRoot, planPath), "unapproved worktree plan\n");
  assert.equal((await resolveRepositoryNativeLineageBinding(input)).status, "mapped");
  git(projectRoot, ["add", "--", repositoryNativeLineagePath, planPath]);
  git(projectRoot, ["commit", "-m", "Synthetic unapproved replacement"]);
  const replacement = git(projectRoot, ["rev-parse", "HEAD"]);
  git(projectRoot, ["replace", baseHead, replacement]);

  assert.equal((await resolveRepositoryNativeLineageBinding(input)).status, "mapped");
  assert.deepEqual(await resolveRepositoryNativeLineageBinding({ ...input, baseHead: replacement }),
    { status: "blocked", reason: "manifest_digest_mismatch" });
});

test("the binding rejects expressions and non-commit Git objects as an approved base", async t => {
  const { input, projectRoot } = await fixture(t);
  const tree = git(projectRoot, ["rev-parse", "HEAD^{tree}"]);

  for (const baseHead of ["HEAD", `${input.baseHead}^{tree}`, tree]) {
    assert.deepEqual(await resolveRepositoryNativeLineageBinding({ ...input, baseHead }),
      { status: "blocked", reason: "invalid_base_commit" });
  }
});

test("a committed symlink with identical approved plan bytes is not an approved regular file", async t => {
  const { input, projectRoot } = await fixture(t);
  const pretendSymlink = git(projectRoot, ["hash-object", "-w", "--stdin"], planText);
  git(projectRoot, ["update-index", "--cacheinfo", `120000,${pretendSymlink},${planPath}`]);
  git(projectRoot, ["commit", "-m", "Synthetic non-regular plan"]);
  const baseHead = git(projectRoot, ["rev-parse", "HEAD"]);

  assert.deepEqual(await resolveRepositoryNativeLineageBinding({ ...input, baseHead }),
    { status: "blocked", reason: "committed_plan_unavailable" });
});

test("malformed UTF-8 cannot masquerade as an approved replacement character of the same byte length", async t => {
  const prefix = "# RC 7\n";
  const invalid = Buffer.concat([Buffer.from(prefix), Buffer.from([0xF0, 0x90, 0x80])]);
  const approved = `${prefix}\uFFFD`;
  assert.equal(invalid.length, Buffer.byteLength(approved));
  assert.equal(invalid.toString("utf8"), approved);
  const { input } = await fixture(t, { planBytes: invalid, approvedText: approved });

  assert.deepEqual(await resolveRepositoryNativeLineageBinding(input), { status: "blocked", reason: "committed_plan_unavailable" });
});

test("oversized approved plan and inconsistent task hints block before forming a GitHub selector", async t => {
  const large = "p".repeat(1024 * 1024 + 1);
  const oversized = await fixture(t, { planBytes: Buffer.from(large), approvedText: large });
  const ordinary = await fixture(t);

  assert.deepEqual(await resolveRepositoryNativeLineageBinding(oversized.input), { status: "blocked", reason: "committed_plan_unavailable" });
  assert.deepEqual(await resolveRepositoryNativeLineageBinding({ ...ordinary.input, expectedTaskId: "different-task" }),
    { status: "blocked", reason: "task_mismatch" });
});
