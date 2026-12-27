import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { captureOrdinaryActivity, finishExactOrdinaryActivity } from "../src/storage-activity.js";
import { runStorageCommand } from "../src/storage-cli.js";
import { WorktreeCompaction, type CompactionBinding, type CompactionInventory } from "../src/worktree-compaction.js";
import { readWorktreeRegistration } from "../src/worktree-storage.js";

const exec = promisify(execFile);
const git = async (cwd: string, ...args: string[]) => (await exec("git", args, { cwd, windowsHide: true })).stdout.trim();
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const output = "artifacts/active";

async function fixture(t: TestContext) {
  const scratch = await realpath(fileURLToPath(new URL("../", import.meta.url)));
  const root = await mkdtemp(path.join(scratch, "ordinary-assessment-"));
  t.after(async () => {
    assert.equal(path.dirname(root), scratch);
    assert.match(path.basename(root), /^ordinary-assessment-[A-Za-z0-9]{6}$/);
    await rm(root, { recursive: true });
  });
  const project = path.join(root, "p");
  await mkdir(project);
  await git(project, "init", "-b", "main");
  await git(project, "config", "user.name", "Captain Test");
  await git(project, "config", "user.email", "captain@example.invalid");
  await git(project, "config", "core.autocrlf", "false");
  await writeFile(path.join(project, ".gitignore"), ".captain-sdlc/storage-authority/\n.captain-sdlc/worktrees/\nartifacts/\n");
  await writeFile(path.join(project, "author.txt"), "baseline");
  await git(project, "add", "--all");
  await git(project, "commit", "-m", "baseline");
  const created = await runStorageCommand(["create", "--project", project, "--task", "prior"]);
  const worktree = String(created.worktree_path), authority = String(created.storage_authority);
  const commonGitDir = await git(project, "rev-parse", "--path-format=absolute", "--git-common-dir");
  const registration = await readWorktreeRegistration(authority, commonGitDir, worktree);
  assert.ok(registration);
  await runStorageCommand(["prepare-output", "--worktree", worktree]);
  return { project, worktree, authority, commonGitDir, registration };
}

test("ordinary resume reports retained bytes from its exact signed slot and preserves authored state", { timeout: 60_000 }, async t => {
  const { worktree } = await fixture(t);
  await writeFile(path.join(worktree, "author.txt"), "staged change");
  await git(worktree, "add", "author.txt");
  await writeFile(path.join(worktree, "author.txt"), "unstaged change");
  await writeFile(path.join(worktree, "note.txt"), "untracked authored note");
  await writeFile(path.join(worktree, output, "unknown.bin"), "generated-looking but unproven");
  await writeFile(path.join(worktree, "artifacts", "outside.txt"), "outside the exact signed slot");
  const nested = path.join(worktree, output, "unregistered-clone");
  await mkdir(nested);
  await git(nested, "init");
  const status = await git(worktree, "status", "--porcelain=v1");
  const index = await git(worktree, "show", ":author.txt");

  const result = await runStorageCommand(["resume", "--worktree", worktree]);
  const report = result.retained_storage as CompactionInventory & { recoveredBytes: number; blocker: string };
  assert.ok(report, "ordinary resume omitted retained storage assessment");
  assert.equal(report.retainedBytes, Buffer.byteLength("generated-looking but unproven"));
  assert.equal(report.reclaimableBytes, 0);
  assert.equal(report.recoveredBytes, 0);
  assert.equal(report.allocatedBytes, null);
  assert.equal(report.complete, false);
  assert.match(report.blocker, /producer/i);
  assert.match(JSON.stringify(report.items), /unmeasured nested repository/);
  assert.doesNotMatch(JSON.stringify(report.items), /outside\.txt/);
  assert.equal(await git(worktree, "status", "--porcelain=v1"), status);
  assert.equal(await git(worktree, "show", ":author.txt"), index);
  assert.equal(await readFile(path.join(worktree, "author.txt"), "utf8"), "unstaged change");
  assert.equal(await readFile(path.join(worktree, "note.txt"), "utf8"), "untracked authored note");
  assert.equal(await readFile(path.join(worktree, output, "unknown.bin"), "utf8"), "generated-looking but unproven");
  assert.equal(await readFile(path.join(worktree, "artifacts", "outside.txt"), "utf8"), "outside the exact signed slot");
});

test("unrelated ordinary create surfaces signed pending custody without releasing or replaying it", { timeout: 60_000 }, async t => {
  const { project, worktree, authority, commonGitDir, registration } = await fixture(t);
  const producer = "fixture trusted producer";
  const binding: CompactionBinding = {
    registration, ownerId: registration.intent_id,
    policy: { commands: { build: producer }, outputRetention: { schema_version: 1, roots: { build: [output] } } },
  };
  const generation = await captureOrdinaryActivity(authority, registration);
  assert.ok(generation);
  const assertOwner = async () => assert.deepEqual(await captureOrdinaryActivity(authority, registration), generation);
  const interrupted = new WorktreeCompaction(authority, { afterQuarantine: async () => { throw new Error("interrupted fixture"); } });
  for (const revision of [1, 2]) {
    const name = `${output}/build-${revision}.bin`, contents = `build ${revision}`;
    await writeFile(path.join(worktree, name), contents);
    await interrupted.recordGeneratedOutput(binding, {
      scope: "build", generationId: `fixture-${revision}`, producerSha256: digest(producer), revision,
      files: [{ path: name, sha256: digest(contents), bytes: Buffer.byteLength(contents) }],
    }, assertOwner);
  }
  await assert.rejects(interrupted.compact(binding, { budgetBytes: 0 }, assertOwner), /interrupted fixture/);
  await finishExactOrdinaryActivity(authority, registration, generation);

  const result = await runStorageCommand(["create", "--project", project, "--task", "unrelated"]);
  assert.equal(typeof result.worktree_path, "string");
  const pending = result.compaction_recovery as Array<{ id: string; owner_id: string; worktree_path: string; reason: string }>;
  assert.ok(pending, "ordinary startup omitted the pending signed compaction plan");
  assert.equal(pending.length, 1);
  assert.match(pending[0].id, /^[0-9a-f]{64}$/);
  assert.equal(pending[0].worktree_path, worktree);
  assert.equal(pending[0].owner_id, registration.intent_id);
  assert.match(pending[0].reason, /producer|fence/i);
  assert.deepEqual(await interrupted.pendingOwners(commonGitDir), [{ ownerId: registration.intent_id, worktreePath: worktree }]);
  assert.equal(await readFile(path.join(worktree, output, "build-2.bin"), "utf8"), "build 2");
});
