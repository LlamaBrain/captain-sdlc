import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { readConfiguredTaskIssue, readRepositoryNativePolicy } from "../src/repository-native-policy.js";
import { loadPolicy } from "../src/workspace.js";

const repository = { id: 41001, fullName: "captain-fixture/native-tasks" };
const raw = { schema_version: 1, mode: "github", repository, visibility: "private", target_ref: "refs/heads/dev" };
const selector = { provider: "github", key: "captain-fixture/native-tasks#12" };

test("an absent or explicit local-only policy returns without accessing a provider", async () => {
  for (const mode of [undefined, { schema_version: 1, mode: "local-only" }]) {
    const policy = readRepositoryNativePolicy(mode);
    assert.equal(policy, undefined);
    const result = await readConfiguredTaskIssue(policy, selector, async () => { throw new Error("unexpected GitHub read"); });
    assert.deepEqual(result, { state: "local_only" });
  }
});

test("configured issue intake requires the exact repository and canonical selector before any provider access", async () => {
  const policy = readRepositoryNativePolicy(raw);
  assert.ok(policy);
  for (const ref of [
    { provider: "github", key: "other/native-tasks#12" },
    { provider: "github", key: "captain-fixture/native-tasks#0012" },
    { provider: "github", key: "captain-fixture/native-tasks/../native-tasks#12" },
    { provider: "clickup", key: "captain-fixture/native-tasks#12" },
  ]) {
    let called = false;
    const result = await readConfiguredTaskIssue(policy, ref, async () => { called = true; throw new Error("unexpected GitHub read"); });
    assert.deepEqual(result, { state: "blocked", reason: "unsupported_issue_selector" });
    assert.equal(called, false);
  }
});

test("provider metadata is read as an observation, including an intentionally closed issue", async () => {
  const policy = readRepositoryNativePolicy(raw);
  assert.ok(policy);
  const issue = { repository, visibility: "private" as const, number: 12, nodeId: "I_fixture_twelve", title: "Synthetic task",
    body: "Human-authored scope.", state: "closed" as const, locked: false, milestoneNumber: 3 };
  const observed = await readConfiguredTaskIssue(policy, selector, async (requestedRepo, number) => {
    assert.deepEqual(requestedRepo, repository);
    assert.equal(number, 12);
    return issue;
  });
  assert.deepEqual(observed, { state: "observed", issue });

  const changedVisibility = await readConfiguredTaskIssue(policy, selector, async () => ({ ...issue, visibility: "public" }));
  assert.deepEqual(changedVisibility, { state: "blocked", reason: "provider_identity_changed" });
  const denied = await readConfiguredTaskIssue(policy, selector, async () => { throw new Error("forbidden"); });
  assert.deepEqual(denied, { state: "unavailable" });
});

test("malformed or unknown opt-in configuration fails closed", () => {
  for (const value of [
    { ...raw, schema_version: 2 },
    { ...raw, mode: "automatic" },
    { ...raw, target_ref: "refs/heads/../main" },
    { ...raw, repository: { id: repository.id, fullName: "captain-fixture/.." } },
    { ...raw, visibility: "internal" },
    { ...raw, upload_all: true },
  ]) assert.throws(() => readRepositoryNativePolicy(value), /repository-native policy/i);
});

test("Project selection names the exact owner, project and allowed status option IDs", () => {
  const project = { owner_type: "organization", owner_login: "captain-fixture", number: 2,
    node_id: "PVT_fixture", visibility: "public", status_field: { node_id: "PVTSSF_status", name: "Status",
      allowed_option_ids: ["confirmed", "operator-review"] } };
  assert.deepEqual(readRepositoryNativePolicy({ ...raw, project })?.project, {
    ownerType: "organization", ownerLogin: "captain-fixture", number: 2, nodeId: "PVT_fixture", visibility: "public",
    statusField: { nodeId: "PVTSSF_status", name: "Status", allowedOptionIds: ["confirmed", "operator-review"] },
  });
  for (const invalid of [
    { ...project, visibility: undefined }, { ...project, owner_type: "repository" },
    { ...project, status_field: { ...project.status_field, allowed_option_ids: ["same", "same"] } },
    { ...project, grant_automatic_update: true },
  ]) assert.throws(() => readRepositoryNativePolicy({ ...raw, project: invalid }), /repository-native policy/);
});

test("evidence custody needs explicit bounded source roots and per-task budget", () => {
  const evidence = { source_roots: ["artifacts/verification", ".captain-proof"], max_selected_bytes: 9000000,
    max_retained_bytes: 18000000 };
  assert.deepEqual(readRepositoryNativePolicy({ ...raw, evidence })?.evidence,
    { sourceRoots: ["artifacts/verification", ".captain-proof"], maxSelectedBytes: 9000000, maxRetainedBytes: 18000000 });
  for (const invalid of [
    { ...evidence, source_roots: [".git"] }, { ...evidence, source_roots: ["reports/../work"] },
    { ...evidence, source_roots: ["reports", "REPORTS"] }, { ...evidence, max_retained_bytes: 2000 },
    { ...evidence, source_roots: ["notes:primary"] },
  ]) assert.throws(() => readRepositoryNativePolicy({ ...raw, evidence: invalid }), /repository-native policy/);
});

test("legacy lineage policy pins the exact committed manifest and normalized approved plan hash", () => {
  const lineage = { manifest_sha256: "a".repeat(64), approved_plan: { path: "plans/release.md", sha256: "b".repeat(64) } };
  assert.deepEqual(readRepositoryNativePolicy({ ...raw, lineage })?.lineage, {
    manifestSha256: lineage.manifest_sha256, approvedPlan: lineage.approved_plan,
  });
  for (const invalid of [{ ...lineage, manifest_sha256: "unpinned" }, { ...lineage, approved_plan: { ...lineage.approved_plan, path: "../plan.md" } }]) {
    assert.throws(() => readRepositoryNativePolicy({ ...raw, lineage: invalid }), /repository-native policy/);
  }
});

test("Captain captures native opt-in only from committed policy at the exact base", async () => {
  const scratch = await realpath(tmpdir());
  const cwd = await mkdtemp(path.join(scratch, "captain-native-policy-"));
  const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", windowsHide: true }).trim();
  const file = path.join(cwd, ".captain-sdlc", "codex-policy.json");
  const baseline = { profile: "low", visualRequired: false, commands: {
    build: "npm run build", ticket: "npm test", "feature-smoke": "npm run smoke", "affected-regression": "npm run typecheck",
  } };

  try {
    git("init", "-b", "dev");
    git("config", "user.name", "Synthetic Captain Fixture");
    git("config", "user.email", "fixture@example.invalid");
    await mkdir(path.dirname(file));
    await writeFile(file, JSON.stringify(baseline));
    git("add", "--", ".captain-sdlc/codex-policy.json");
    git("-c", "commit.gpgsign=false", "commit", "-m", "Seed local policy");
    const localHead = git("rev-parse", "HEAD");

    await writeFile(file, JSON.stringify({ ...baseline, repositoryNative: raw }));
    assert.equal(Object.hasOwn(await loadPolicy(cwd, localHead), "repositoryNative"), false);
    git("add", "--", ".captain-sdlc/codex-policy.json");
    git("-c", "commit.gpgsign=false", "commit", "-m", "Opt in the synthetic repository");
    const optedInHead = git("rev-parse", "HEAD");
    await writeFile(file, JSON.stringify({ ...baseline, repositoryNative: { ...raw, visibility: "public" } }));

    assert.deepEqual((await loadPolicy(cwd, optedInHead)).repositoryNative, readRepositoryNativePolicy(raw));
  } finally {
    const resolved = await realpath(cwd);
    assert.equal(path.dirname(resolved), scratch);
    assert.match(path.basename(resolved), /^captain-native-policy-[A-Za-z0-9]+$/);
    await rm(resolved, { recursive: true });
  }
});
