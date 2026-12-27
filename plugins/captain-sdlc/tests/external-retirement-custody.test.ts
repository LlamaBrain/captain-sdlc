import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { runStorageCommand } from "../src/storage-cli.js";
import { readWorktreeCleanupCompletion } from "../src/worktree-cleanup.js";
import { readWorktreeRegistration } from "../src/worktree-storage.js";
import { git } from "../src/workspace.js";

test("authorized ordinary cleanup preserves a pending external retirement's exact archive selection", { timeout: 120_000 }, async t => {
  const scratch = await realpath(fileURLToPath(new URL("../", import.meta.url)));
  const root = await mkdtemp(path.join(scratch, "retirement-custody-fixture-"));
  t.after(async () => {
    assert.equal(path.dirname(root), scratch);
    assert.match(path.basename(root), /^retirement-custody-fixture-[A-Za-z0-9]{6}$/);
    await rm(root, { recursive: true });
  });
  const target = path.join(root, "r");
  await mkdir(target);
  await git(["init", "-b", "main"], target);
  await git(["config", "user.name", "Captain Test"], target);
  await git(["config", "user.email", "captain@example.invalid"], target);
  await git(["config", "core.autocrlf", "false"], target);
  await writeFile(path.join(target, ".gitignore"), "/.captain-sdlc/storage-authority/\n/.captain-sdlc/worktrees/\n/artifacts/\n");
  await writeFile(path.join(target, "source.txt"), "baseline\n");
  await git(["add", "--all"], target);
  await git(["commit", "-m", "baseline"], target);

  const created = await runStorageCommand(["create", "--project", target, "--task", "custody"]);
  const source = String(created.worktree_path), authority = String(created.storage_authority);
  const common = await git(["rev-parse", "--path-format=absolute", "--git-common-dir"], target);
  const registration = await readWorktreeRegistration(authority, common, source);
  assert.ok(registration);
  await writeFile(path.join(source, "source.txt"), "integrated task\n");
  await git(["add", "source.txt"], source);
  await git(["commit", "-m", "integrated fixture change"], source);
  const head = await git(["rev-parse", "HEAD"], source);
  await git(["merge", "--ff-only", head], target);

  const slot = "artifacts/active";
  await runStorageCommand(["prepare-output", "--worktree", source, "--root", slot]);
  const externalProof = `${slot}/external-proof.json`, ordinaryProof = `${slot}/ordinary-proof.json`;
  const externalBytes = '{"approved":"external selection"}\n', ordinaryBytes = '{"approved":"ordinary selection"}\n';
  await writeFile(path.join(source, externalProof), externalBytes);
  await writeFile(path.join(source, ordinaryProof), ordinaryBytes);
  assert.equal(await git(["status", "--porcelain"], source), "");

  const externalRequest = ["record-external-retirement", "--source", source, "--source-head", head,
    "--target", target, "--target-branch", "main", "--integrated-head", head,
    "--authorization", "Retire the exact integrated fixture source and preserve the selected external proof.", "--evidence", externalProof];
  const pending = await runStorageCommand(externalRequest);
  assert.equal(pending.state, "pending");
  assert.match(String(pending.operation_id), /^[a-f0-9]{64}$/);

  const competing = await runStorageCommand(["cleanup", "--source", source, "--target", target, "--evidence", ordinaryProof]);
  const readProof = (file: string) => readFile(path.join(source, file), "utf8").catch(error => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
  assert.deepEqual({ removed: competing.removed_worktrees, external: await readProof(externalProof), ordinary: await readProof(ordinaryProof) },
    { removed: [], external: externalBytes, ordinary: ordinaryBytes }, "competing retirement discarded a pending signed archive selection");
  const report = competing.retained_worktrees as Array<{ worktree: string; reason: string }>;
  assert.deepEqual(report.map(item => item.worktree), [source]);
  assert.ok(report[0].reason.includes(String(pending.operation_id)));
  assert.match(report[0].reason, /signed external retirement.*exact destination and evidence/i);
  assert.equal(await readWorktreeCleanupCompletion(authority, registration, head), undefined);
  assert.equal(await git(["rev-parse", "HEAD"], source), head);
  assert.equal(await git(["rev-parse", "HEAD"], target), head);
  assert.deepEqual(await runStorageCommand(externalRequest), pending);
});
