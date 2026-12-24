import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { access, lstat, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { putAuthorizedOnceExact } from "../src/authority.js";
import { finishOrdinaryActivity } from "../src/storage-activity.js";
import { runStorageCommand } from "../src/storage-cli.js";
import { readWorktreeRegistration, storageRegistrationId } from "../src/worktree-storage.js";
import { assertWorktreeBinding, git } from "../src/workspace.js";

const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const key = (value: string) => process.platform === "win32" ? path.resolve(value).toLowerCase() : path.resolve(value);
async function identity(file: string) {
  const info = await lstat(file, { bigint: true });
  return { device: String(info.dev), inode: String(info.ino), created: String(info.birthtimeNs) };
}
async function repositoryFixture(t: TestContext) {
  const scratch = await realpath(process.cwd());
  const folder = await mkdtemp(path.join(scratch, "external-red-fixture-"));
  t.after(async () => {
    assert.equal(path.dirname(folder), scratch);
    assert.match(path.basename(folder), /^external-red-fixture-[A-Za-z0-9]{6}$/);
    await rm(folder, { recursive: true });
  });
  const target = path.join(folder, "r");
  await mkdir(target);
  await git(["init", "-b", "main"], target);
  await git(["config", "user.name", "Captain Test"], target);
  await git(["config", "user.email", "captain@example.invalid"], target);
  await writeFile(path.join(target, ".gitignore"), "/.captain-sdlc/worktrees/\n/.captain-sdlc/storage-authority/\n");
  await git(["add", ".gitignore"], target);
  await git(["commit", "-m", "baseline"], target);
  const created = await runStorageCommand(["create", "--project", target, "--task", "external-red"]);
  const worktree = String(created.worktree_path), authority = String(created.storage_authority);
  await writeFile(path.join(worktree, "contribution.txt"), "externally integrated contribution\n");
  await git(["add", "contribution.txt"], worktree);
  await git(["commit", "-m", "external contribution"], worktree);
  const source = await assertWorktreeBinding(worktree);
  await git(["merge", "--ff-only", source.head], target);
  const destination = await assertWorktreeBinding(target);
  const registration = await readWorktreeRegistration(authority, destination.commonGitDir, worktree);
  assert.ok(registration);
  await finishOrdinaryActivity(authority, registration);
  return { authority, registration, source, destination };
}

test("unrelated ordinary startup finds the exact signed external retirement before creating a new task", { timeout: 90_000 }, async t => {
  const { authority, registration, source, destination } = await repositoryFixture(t);
  const common = destination.commonGitDir;
  const operation = hash({ common: key(common), registration: storageRegistrationId(common, source.topLevel), sourceHead: source.head, approval: null });
  const bind = async <T extends { topLevel: string; gitDir: string }>(checkout: T) => ({ ...checkout,
    checkout: await identity(checkout.topLevel), administration: await identity(checkout.gitDir) });
  await putAuthorizedOnceExact(authority, `external-retirements-${hash(key(common))}`, operation, {
    schema_version: 1, operation_id: operation, operation: "external-registered-worktree-retirement", common_git_dir: common,
    repository: await identity(common), project_root: destination.topLevel, registration, source: await bind(source), destination: await bind(destination),
    approval: { target: destination, evidence: [] }, authorization: { kind: "ordinary-operator", statement: "Retire this exact external fixture source." },
    evidence_paths: [], steps: ["archive-approved-evidence", "retire-registered-worktree"],
  });
  const startup = await runStorageCommand(["create", "--project", destination.topLevel, "--task", "unrelated"]);
  assert.equal(typeof startup.worktree_path, "string");
  const recovered = startup.external_retirement_recovery as { operation_id: string; state: string }[] | undefined;
  assert.equal(recovered?.[0].operation_id, operation, "unrelated startup omitted the exact signed external retirement");
  assert.equal(recovered[0].state, "complete");
  await assert.rejects(access(source.topLevel), { code: "ENOENT" });
});

test("ordinary operator can record external retirement of an exactly integrated registered source", { timeout: 90_000 }, async t => {
  const { source, destination } = await repositoryFixture(t);
  const recorded = await runStorageCommand(["record-external-retirement", "--source", source.topLevel, "--source-head", source.head,
    "--target", destination.topLevel, "--target-branch", destination.branch, "--integrated-head", destination.head,
    "--authorization", "Retire this exact registered external fixture source after verified integration."]);
  assert.match(String(recorded.operation_id), /^[a-f0-9]{64}$/);
  assert.equal(recorded.state, "pending");
  await access(source.topLevel);
});
