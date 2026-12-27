import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { access, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { acquireAuthorizedLease, readAuthorizedReadOnly } from "../src/authority.js";
import { recordExternalRetirement } from "../src/external-retirement.js";
import { LifecycleStore } from "../src/lifecycle.js";
import { captainBegin, captainIssueIntent } from "../src/server.js";
import { finishOrdinaryActivity, readOrdinaryActivity } from "../src/storage-activity.js";
import { runStorageCommand } from "../src/storage-cli.js";
import { recordUserAuthorizations } from "../src/user-authorization.js";
import { captureWorktreeCleanupEvidence, cleanupRegisteredWorktrees } from "../src/worktree-cleanup.js";
import { readWorktreeRegistration } from "../src/worktree-storage.js";
import { assertWorktreeBinding, ensureWorktree, loadPolicy, repositoryIdentity } from "../src/workspace.js";

const exec = promisify(execFile);
const git = async (cwd: string, ...args: string[]) => (await exec("git", args, { cwd, windowsHide: true })).stdout.trim();
const proof = "artifacts/report.txt";
const authorization = "Original operator authorized retirement of the exact integrated registered checkout and retention of its report.";

async function fixture(t: TestContext, lfs = false, enrolled = false) {
  // Keep generated Windows Git directories independent of the package checkout depth.
  const scratch = await realpath(process.platform === "win32" ? os.tmpdir() : fileURLToPath(new URL("../", import.meta.url)));
  const root = await mkdtemp(path.join(scratch, "external-fixture-"));
  t.after(async () => {
    assert.equal(path.dirname(root), scratch);
    assert.match(path.basename(root), /^external-fixture-[A-Za-z0-9]{6}$/);
    await rm(root, { recursive: true });
  });
  const target = path.join(root, "r");
  await mkdir(target);
  await git(target, "init", "-b", "main");
  await git(target, "config", "user.name", "Captain Test");
  await git(target, "config", "user.email", "captain@example.invalid");
  await git(target, "config", "core.autocrlf", "false");
  await writeFile(path.join(target, ".gitignore"), "/.captain-sdlc/storage-authority/\n/.captain-sdlc/worktrees/\n/artifacts/\n");
  await writeFile(path.join(target, "author.txt"), "retained original\n");
  if (enrolled) {
    await mkdir(path.join(target, ".captain-sdlc"));
    await writeFile(path.join(target, ".captain-sdlc", "codex-policy.json"), JSON.stringify({
      profile: "low", visualRequired: false, commands: { build: "trusted build", ticket: "trusted ticket", "feature-smoke": "trusted smoke",
        "affected-regression": "trusted affected", "super-smoke": "trusted ritual" },
      commit: { conventional: true, require_version_suffix: false, require_task_trailer: false, version_file: "VERSION", version_surfaces: [], changelog_files: ["CHANGELOG.md"] },
    }));
    await writeFile(path.join(target, "VERSION"), "1.0.0\n");
    await writeFile(path.join(target, "CHANGELOG.md"), "baseline\n");
  }
  await git(target, "add", "--all");
  await git(target, "commit", "-m", "baseline");
  const base = await git(target, "rev-parse", "HEAD");
  const commonGitDir = await git(target, "rev-parse", "--path-format=absolute", "--git-common-dir");
  const nativeAuthority = path.join(root, "authority");
  const created = enrolled
    ? { worktree_path: (await ensureWorktree(target, base, "external-source", undefined, commonGitDir, nativeAuthority)).worktreePath,
      storage_authority: nativeAuthority }
    : await runStorageCommand(["create", "--project", target, "--task", "external-source"]);
  const source = String(created.worktree_path), dataRoot = String(created.storage_authority);
  const registration = await readWorktreeRegistration(dataRoot, commonGitDir, source);
  assert.ok(registration);
  let startup = target;
  let lfsObject: { file: string; bytes: Buffer } | undefined;
  if (lfs) {
    // This retained Git checkout has the same common directory and a pre-LFS HEAD.
    // Native allocation can run here without changing the committed executable-attribute policy.
    startup = path.join(root, "safe");
    await git(target, "worktree", "add", "-b", "safe-start", startup, base);
    await git(target, "lfs", "install", "--local", "--skip-smudge", "--skip-repo");
    await git(source, "lfs", "track", "*.uasset");
    const bytes = Buffer.from("synthetic binary LFS artifact\x00\x01\x02\xff", "latin1");
    const oid = createHash("sha256").update(bytes).digest("hex");
    await writeFile(path.join(source, "Content.uasset"), bytes);
    await git(source, "add", ".gitattributes", "Content.uasset");
    lfsObject = { file: path.join(commonGitDir, "lfs", "objects", oid.slice(0, 2), oid.slice(2, 4), oid), bytes };
    assert.deepEqual(await readFile(lfsObject.file), bytes);
  } else {
    await writeFile(path.join(source, "change.txt"), "integrated outside Captain\n");
    await git(source, "add", "change.txt");
  }
  await git(source, "commit", "-m", "external contribution");
  const sourceHead = await git(source, "rev-parse", "HEAD");
  await git(target, "merge", "--ff-only", sourceHead);
  await mkdir(path.join(source, "artifacts"));
  await writeFile(path.join(source, proof), "exact retained evidence\n");
  const request = ["record-external-retirement", "--source", source, "--source-head", sourceHead, "--target", target,
    "--target-branch", "main", "--integrated-head", sourceHead, "--authorization", authorization, "--evidence", proof];
  return { source, target, startup, base, sourceHead, lfsObject, dataRoot, registration, request };
}

type Recovery = { operation_id: string; state: "complete" | "blocked"; reason?: string; next_action?: string; evidence_root?: string };

function scope(f: { source: string; target: string; sourceHead: string }) {
  return { source_worktree: f.source, source_head: f.sourceHead, target_worktree: f.target, target_branch: "main", integrated_head: f.sourceHead,
    evidence_paths: [proof] };
}

async function approval(f: { source: string; target: string; sourceHead: string; dataRoot: string }, turnId: string,
  source: "UserPromptSubmit" | "client-adapter" = "UserPromptSubmit", decision = "Approve") {
  const [receipt] = await recordUserAuthorizations(f.dataRoot, { projectRoot: f.target, sessionId: `authorization-${turnId}`, turnId, source,
    prompt: `${decision} external worktree retirement ${JSON.stringify(scope(f))}` });
  assert.ok(receipt);
  return receipt;
}

test("enrolled external retirement refuses operator-supplied text without signed human approval", { timeout: 120_000 }, async t => {
  const f = await fixture(t, false, true);
  const packageRoot = fileURLToPath(new URL("../", import.meta.url));
  const client = new Client({ name: "external-approval-fixture", version: "1.0.0" });
  const peer = new StdioClientTransport({ command: process.execPath, args: ["--import", "tsx", "src/server.ts"], cwd: packageRoot,
    env: { CAPTAIN_PLUGIN_DATA: f.dataRoot, CAPTAIN_DIAGNOSTIC_SCOPE: "operator" } });
  t.after(() => client.close());
  await client.connect(peer);
  const response = await client.callTool({ name: "captain_record_external_retirement", arguments: {
    ...scope(f), user_authorization: authorization,
  } });
  assert.equal(response.isError, true, "the enrolled MCP importer signed an obligation based solely on caller text");
  const adapter = await approval(f, "untrusted", "client-adapter");
  const record = (id: string, evidence_paths = [proof]) => client.callTool({ name: "captain_record_external_retirement",
    arguments: { ...scope(f), evidence_paths, authorization_id: id } });
  assert.equal((await record(adapter.id)).isError, true, "an adapter-created receipt was accepted as human approval");
  const signed = await approval(f, "captured");
  assert.equal((await record(signed.id, [])).isError, true, "a different evidence selection obtained authority");
  assert.equal((await record(signed.id)).structuredContent?.state, "pending");
  await approval(f, "revocation", "UserPromptSubmit", "Revoke");
  const store = new LifecycleStore(f.dataRoot, async () => ({ exitCode: 0, stdout: "", stderr: "" }));
  const intent = await captainIssueIntent(store, { session_id: "new-session", turn_id: "new-task", project_root: f.target,
    prompt: "Implement a separate new fixture task" });
  const next = await captainBegin(store, { intent_id: intent.intent_id, objective: "Implement a separate new fixture task", project_root: f.target },
    { ensureWorktree, loadPolicy, repositoryIdentity, storageDataRoot: f.dataRoot }) as Record<string, unknown>;
  const operations = next.external_retirement_recovery as Recovery[];
  assert.equal(operations[0].state, "blocked");
  assert.match(operations[0].reason ?? "", /revoked/i);
  await access(f.source);
});

test("native Core Begin discovers external reconciliation without a run or AGENTS file", { timeout: 120_000 }, async t => {
  const f = await fixture(t, false, true);
  const receipt = await approval(f, "original");
  const expected = await recordExternalRetirement(f.dataRoot, { ...scope(f), authorization_id: receipt.id });
  const start = async (tag: string) => {
    const store = new LifecycleStore(f.dataRoot, async () => ({ exitCode: 0, stdout: "", stderr: "" }));
    const intent = await captainIssueIntent(store, { session_id: `external-fixture-${tag}`, turn_id: "new-task", project_root: f.target,
      prompt: "Implement a separate new fixture task" });
    return captainBegin(store, { intent_id: intent.intent_id, objective: "Implement a separate new fixture task", project_root: f.target },
      { ensureWorktree, loadPolicy, repositoryIdentity, storageDataRoot: f.dataRoot });
  };
  const next = await start("first") as Record<string, unknown>;
  assert.equal(next.status, "running");
  const operations = next.external_retirement_recovery as Recovery[];
  assert.equal(operations?.[0].operation_id, expected.operation_id, "native unrelated Begin omitted the signed external retirement");
  assert.equal(operations[0].state, "complete", operations[0].reason);
  await assert.rejects(access(f.source), { code: "ENOENT" });
  assert.equal((await start("later") as Record<string, unknown>).external_retirement_recovery, undefined);
});

for (const scenario of ["Core", "Git LFS"]) {
  test(`unrelated ordinary startup retires explicitly reconciled ${scenario} worktree exactly once`, { timeout: 120_000 }, async t => {
    const f = await fixture(t, scenario === "Git LFS");
    await finishOrdinaryActivity(f.dataRoot, f.registration);
    const recorded = await runStorageCommand(f.request);
    assert.match(String(recorded.operation_id), /^[0-9a-f]{64}$/);
    assert.equal((await runStorageCommand(f.request)).operation_id, recorded.operation_id);
    await access(f.source);
    await writeFile(path.join(f.target, "author.txt"), "unrelated local edit\n");

    const next = await runStorageCommand(["create", "--project", f.startup, "--task", "new-task"]);
    assert.equal(typeof next.worktree_path, "string");
    const operations = next.external_retirement_recovery as Recovery[];
    assert.equal(operations?.length, 1, "unrelated startup omitted the signed external retirement");
    assert.equal(operations[0].operation_id, recorded.operation_id);
    assert.equal(operations[0].state, "complete", operations[0].reason);
    assert.ok(operations[0].evidence_root);
    const retainedReports = await readdir(operations[0].evidence_root);
    assert.equal(retainedReports.length, 1);
    assert.equal(await readFile(path.join(operations[0].evidence_root, retainedReports[0], proof), "utf8"), "exact retained evidence\n");
    await assert.rejects(access(f.source), { code: "ENOENT" });
    assert.equal(await git(f.target, "rev-parse", f.registration.branch), f.sourceHead);
    assert.equal(await readFile(path.join(f.target, "author.txt"), "utf8"), "unrelated local edit\n");
    if (f.lfsObject) assert.deepEqual(await readFile(f.lfsObject.file), f.lfsObject.bytes);

    const repeated = await runStorageCommand(["create", "--project", f.startup, "--task", "later-task"]);
    assert.equal(repeated.external_retirement_recovery, undefined);
  });
}

test("external startup preserves live ownership, a dirty source, and a rewound destination", { timeout: 120_000 }, async t => {
  const f = await fixture(t);
  await runStorageCommand(f.request);
  const run = async (task: string) => (await runStorageCommand(["create", "--project", f.target, "--task", task])).external_retirement_recovery as Recovery[];
  assert.match((await run("still-active"))[0].reason ?? "", /leased|active/i);
  assert.equal(await readOrdinaryActivity(f.dataRoot, f.registration), "active");
  await finishOrdinaryActivity(f.dataRoot, f.registration);

  await writeFile(path.join(f.source, proof), "replacement evidence\n");
  assert.match((await run("proof-replaced"))[0].reason ?? "", /evidence changed/i);
  assert.equal(await readFile(path.join(f.source, proof), "utf8"), "replacement evidence\n");
  await writeFile(path.join(f.source, proof), "exact retained evidence\n");
  await writeFile(path.join(f.source, "author.txt"), "dirty authored state\n");
  assert.equal(await git(f.target, "status", "--porcelain"), "");
  const [dirty] = await run("source-dirty");
  assert.equal(dirty.state, "blocked");
  assert.equal(dirty.reason, "Source worktree must be clean before retirement. Local changes were detected.");
  assert.equal(dirty.next_action, "Preserve or reconcile the source changes, then retry retirement from the retained checkout.");
  assert.equal(await readFile(path.join(f.source, "author.txt"), "utf8"), "dirty authored state\n");
  await git(f.source, "restore", "--source=HEAD", "--", "author.txt");

  await git(f.target, "reset", "--keep", f.base);
  assert.match((await run("target-rewound"))[0].reason ?? "", /descend|integration/i);
  await access(f.source);
  await git(f.target, "merge", "--ff-only", f.sourceHead);
  assert.equal((await run("target-restored"))[0].state, "complete");
});

test("missing and unregistered sources cannot acquire completed external retirement", { timeout: 120_000 }, async t => {
  const f = await fixture(t);
  await finishOrdinaryActivity(f.dataRoot, f.registration);
  const legacy = path.join(path.dirname(f.target), "legacy");
  await git(f.target, "worktree", "add", "-b", "legacy", legacy, f.sourceHead);
  const legacyRequest = [...f.request];
  legacyRequest[2] = legacy;
  await assert.rejects(runStorageCommand(legacyRequest), /signed.*registration/i);
  await access(legacy);

  await runStorageCommand(f.request);
  await git(f.target, "worktree", "remove", f.source);
  const next = await runStorageCommand(["create", "--project", f.target, "--task", "unrelated"]);
  const pending = next.external_retirement_recovery as Recovery[];
  assert.equal(pending[0].state, "blocked");
  assert.match(pending[0].reason ?? "", /missing.*(?:journal|disposition)/i);
});

test("the recorder closes an independently signed completed removal from the surviving checkout", { timeout: 120_000 }, async t => {
  const f = await fixture(t);
  const removed = await runStorageCommand(["cleanup", "--source", f.source, "--target", f.target, "--evidence", proof]);
  assert.deepEqual(removed.removed_worktrees, [f.source]);
  await assert.rejects(access(f.source), { code: "ENOENT" });
  const restored = await runStorageCommand(f.request);
  assert.equal(restored.state, "complete", "signed terminal cleanup could not be recognized from the retained checkout");
  assert.deepEqual(await runStorageCommand(f.request), restored);
  const next = await runStorageCommand(["create", "--project", f.target, "--task", "already-idle"]);
  assert.equal(next.external_retirement_recovery, undefined);
});

test("concurrent unrelated startups reconcile an interrupted exact removal only once", { timeout: 120_000 }, async t => {
  const f = await fixture(t);
  await finishOrdinaryActivity(f.dataRoot, f.registration);
  const recorded = await runStorageCommand(f.request);
  const interrupted = await cleanupRegisteredWorktrees(f.dataRoot, f.target, [{ registration: f.registration,
    head: f.sourceHead, evidencePaths: [proof], externalApproval: { target: await assertWorktreeBinding(f.target),
      evidence: await captureWorktreeCleanupEvidence(f.source, [proof]) } }], async () => {
    await access(f.source).catch(error => {
      if (error.code !== "ENOENT") throw error;
      throw new Error("fixture stopped after removal and before its receipt");
    });
  });
  assert.match(interrupted.retained_worktrees[0].reason, /stopped after removal/);
  await assert.rejects(access(f.source), { code: "ENOENT" });

  const start = (task: string) => runStorageCommand(["create", "--project", f.target, "--task", task]);
  const results = await Promise.all([start("concurrent-one"), start("concurrent-two")]);
  for (const result of results) assert.equal(typeof result.worktree_path, "string");
  const operations = results.flatMap(result => result.external_retirement_recovery as Recovery[] ?? []);
  assert.equal(operations.filter(item => item.operation_id === recorded.operation_id && item.state === "complete").length, 1);
  assert.equal((await start("next-start")).external_retirement_recovery, undefined);
});

test("ordinary startup preserves a live exact external claim and takes over after its process stops", { timeout: 120_000 }, async t => {
  const f = await fixture(t);
  await finishOrdinaryActivity(f.dataRoot, f.registration);
  const { operation_id } = await runStorageCommand(f.request), id = String(operation_id);
  const buckets = (await readdir(f.dataRoot)).filter(name => /^external-retirements-[a-f0-9]{64}$/.test(name));
  assert.equal(buckets.length, 1);
  const record = await readAuthorizedReadOnly(f.dataRoot, buckets[0], id);
  const worker = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { cwd: f.target, windowsHide: true, stdio: "ignore" });
  const exited = once(worker, "exit");
  t.after(async () => { if (worker.exitCode === null && worker.signalCode === null) { worker.kill(); await exited; } });
  await once(worker, "spawn");
  assert.ok(worker.pid);
  await acquireAuthorizedLease(f.dataRoot, `external-retirement-${id}`, { intentId: id, leaseToken: randomUUID(),
    operation: "external-retirement", obligationSha256: createHash("sha256").update(JSON.stringify(record)).digest("hex"),
    ownerHost: os.hostname(), ownerPid: worker.pid });

  const startup = (task: string) => runStorageCommand(["create", "--project", f.target, "--task", task]);
  const live = (await startup("live-claim")).external_retirement_recovery as Recovery[];
  assert.match(live[0].reason ?? "", /claim has an active/i);
  await access(f.source);
  worker.kill();
  await exited;
  const recovered = (await startup("stopped-claim")).external_retirement_recovery as Recovery[];
  assert.equal(recovered[0].state, "complete", recovered[0].reason);
  assert.equal((await startup("after-claim-cleanup")).external_retirement_recovery, undefined);
});
