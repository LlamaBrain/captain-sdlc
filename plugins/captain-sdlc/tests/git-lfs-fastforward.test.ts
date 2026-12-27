import { hostname } from "node:os";
import { acquireAuthorizedLease, readAuthorizedLeaseSnapshotReadOnly } from "../src/authority.js";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { copyFile, lstat, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { stoppedOwnerPid } from "./fixtures/stopped-owner.js";
import { applyLfsFastForward, prepareLfsFastForward } from "../src/git-lfs-fastforward.js";
import { git as captainGit } from "../src/workspace.js";
import { exec, git, oldAsset, newAsset, newFile, fixture, interruptOnce, nestedFixture } from "./fixtures/git-lfs-fastforward.js";

// The hosted Windows qualification selects these cases by file and test name.
test("Windows fast-forward creates nested directories with native inherited ACLs", { skip: process.platform !== "win32" }, async t => {
  const native = await nestedFixture(t), actual = await nestedFixture(t);
  await git(native.target, "merge", "--ff-only", native.newHead);
  const plan = await prepareLfsFastForward(actual.target, "main", actual.oldHead, actual.newHead, captainGit);
  await applyLfsFastForward(plan, captainGit, async () => {}, async () => {});
  for (const relative of ["Tools", "Tools/Captain", "Tools/Captain/gate.txt", "Game", "Game/Fixtures", "Game/Fixtures/fixture.uasset"]) {
    assert.equal(await windowsSddl(path.join(actual.target, relative)), await windowsSddl(path.join(native.target, relative)), `${relative} ACL must match native Git inheritance`);
  }
  assert.equal(await readFile(path.join(actual.target, "Tools", "Captain", "gate.txt"), "utf8"), "nested gate\n");
  assert.deepEqual(await readFile(path.join(actual.target, "Game", "Fixtures", "fixture.uasset")), newFile);
  assert.equal(await git(actual.target, "rev-parse", "HEAD"), actual.newHead);
});

test("Windows refuses a changed staged directory ACL before publication", { skip: process.platform !== "win32" }, async t => {
  const f = await nestedFixture(t), plan = await prepareLfsFastForward(f.target, "main", f.oldHead, f.newHead, captainGit);
  assert.ok(plan.windows_directories?.length);
  const staged = plan.windows_directories![0].staged;
  await exec("icacls.exe", [staged, "/grant", "*S-1-1-0:(OI)(CI)R"], { windowsHide: true });
  await assert.rejects(applyLfsFastForward(plan, captainGit, async () => {}, async () => {}), /ACL|changed/i);
  assert.equal((await stat(staged)).isDirectory(), true); assert.equal(await git(f.target, "rev-parse", "HEAD"), f.oldHead);
});

test("Windows refuses a changed staged file ACL before publication", { skip: process.platform !== "win32" }, async t => {
  const f = await nestedFixture(t), plan = await prepareLfsFastForward(f.target, "main", f.oldHead, f.newHead, captainGit);
  const item = plan.changes.find(change => change.path === "Tools/Captain/gate.txt"); assert.ok(item?.staged);
  await exec("icacls.exe", [item!.staged!, "/grant", "*S-1-1-0:R"], { windowsHide: true });
  await assert.rejects(applyLfsFastForward(plan, captainGit, async () => {}, async () => {}), /ACL|changed/i);
  assert.equal(await git(f.target, "rev-parse", "HEAD"), f.oldHead);
});

async function windowsSddl(file: string) {
  const readAcl = `
    $ErrorActionPreference = 'Stop'
    $PSModuleAutoLoadingPreference = 'None'
    $file = $env:CAPTAIN_TEST_FILE
    $acl = if ([IO.Directory]::Exists($file)) {
      [IO.Directory]::GetAccessControl($file)
    } else {
      [IO.File]::GetAccessControl($file)
    }
    $acl.GetSecurityDescriptorSddlForm([Security.AccessControl.AccessControlSections]::All)
  `;
  return (await exec("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", readAcl], {
    env: { ...process.env, CAPTAIN_TEST_FILE: file }, windowsHide: true,
  })).stdout.trim();
}

test("Windows fast-forward preserves a custom ACL or refuses before publication", { skip: process.platform !== "win32" }, async t => {
  const f = await fixture(t), file = path.join(f.target, "assets", "changed.uasset");
  const user = `${process.env.USERDOMAIN}\\${process.env.USERNAME}`;
  await exec("icacls.exe", [file, "/inheritance:r", "/grant:r", `${user}:(F)`], { windowsHide: true });
  const original = await windowsSddl(file);
  let plan: Awaited<ReturnType<typeof prepareLfsFastForward>>;
  try { plan = await prepareLfsFastForward(f.target, "main", f.oldHead, f.newHead, captainGit); }
  catch (error) {
    const refusal = error as NodeJS.ErrnoException;
    if (refusal.code === "EPERM") {
      assert.equal(refusal.syscall, "open");
      assert.equal(refusal.path, file);
    } else assert.match(String(error), /read.?only|metadata|permission|acl/i);
    assert.equal(await windowsSddl(file), original);
    assert.deepEqual(await readFile(file), oldAsset);
    assert.equal(await git(f.target, "rev-parse", "HEAD"), f.oldHead);
    return;
  }
  await applyLfsFastForward(plan, captainGit, async () => {}, async () => {});
  assert.deepEqual(await readFile(file), newAsset);
  assert.equal(await windowsSddl(file), original, "replacement must retain the original ACL");
});

test("Windows fast-forward uses destination-parent ACL for a newly added asset or refuses", { skip: process.platform !== "win32" }, async t => {
  const f = await fixture(t), reference = path.join(f.target, "assets", "local-reference.tmp"), file = path.join(f.target, "assets", "added.uasset");
  const user = `${process.env.USERDOMAIN}\\${process.env.USERNAME}`;
  await exec("icacls.exe", [path.dirname(reference), "/inheritance:r", "/grant:r", `${user}:(OI)(CI)F`], { windowsHide: true });
  await writeFile(reference, "local comparison\n");
  const inherited = await windowsSddl(reference);
  let plan: Awaited<ReturnType<typeof prepareLfsFastForward>>;
  try { plan = await prepareLfsFastForward(f.target, "main", f.oldHead, f.newHead, captainGit); }
  catch (error) {
    assert.match(String(error), /read.?only|metadata|permission|acl/i);
    await assert.rejects(readFile(file), { code: "ENOENT" });
    assert.equal(await readFile(reference, "utf8"), "local comparison\n");
    assert.equal(await git(f.target, "rev-parse", "HEAD"), f.oldHead);
    return;
  }
  await applyLfsFastForward(plan, captainGit, async () => {}, async () => {});
  assert.deepEqual(await readFile(file), newFile);
  assert.equal(await windowsSddl(file), inherited, "new asset must inherit the destination directory ACL");
});

async function interruptedFixture(t: TestContext, phase: string) {
  const f = await fixture(t);
  const ready = await f.store.prep(f.args);
  assert.equal(ready.state, 'ready');
  const interrupted = interruptOnce(f.store, phase);
  const args = { merge_id: ready.merge_id, session_id: f.args.session_id };
  await assert.rejects(f.store.back(args), /simulated interruption/);
  assert.equal(interrupted(), true);
  const hash = (value: string) => createHash('sha256').update(value).digest('hex');
  const operationId = hash(`merge-operation\0${ready.merge_id}`);
  const operationToken = 'stopped-lfs-back';
  const stopped = { ownerPid: await stoppedOwnerPid(t), ownerHost: hostname(), intentId: ready.merge_id, sessionId: f.args.session_id };
  await acquireAuthorizedLease(f.data, operationId, { ...stopped, leaseToken: operationToken, operation: 'integration' });
  const branchIds = [];
  for (const binding of [ready.source_binding, ready.target_binding]) {
    const leaseId = hash(`${path.resolve(binding.commonGitDir)}\0refs/heads/${binding.branch}`.toLowerCase());
    await acquireAuthorizedLease(f.data, leaseId, { ...stopped, leaseToken: `stopped-lfs-${binding.branch}`, operation: 'integration-branch',
      commonGitDir: binding.commonGitDir, targetBranch: binding.branch, targetOid: binding.head, mergeOperationToken: operationToken });
    branchIds.push(leaseId);
  }
  const history = async () => Promise.all([operationId, ...branchIds].map(id => readAuthorizedLeaseSnapshotReadOnly(f.data, id)));
  const lock = path.join(ready.target_binding.gitDir, 'index.lock');
  const index = path.join(ready.target_binding.gitDir, 'index');
  return { ...f, ready, args, history, lock, index };
}

test('CAP-001 LFS stopped owner can recover its signed native index lock', async t => {
  const f = await interruptedFixture(t, 'index-lock');
  const original = await f.history();
  const lockedBytes = await readFile(f.lock);
  const indexBytes = await readFile(f.index);
  assert.equal(await git(f.target, 'rev-parse', 'HEAD'), f.oldHead);
  assert.deepEqual(await f.history(), original);
  assert.deepEqual(await readFile(f.lock), lockedBytes);
  assert.deepEqual(await readFile(f.index), indexBytes);
  assert.equal(await git(f.target, 'rev-parse', 'HEAD'), f.oldHead);
  const stale = (await f.store.status(f.args)).operation_lease?.recovery;
  assert.equal(stale?.eligible, true);
  const released = await f.store.recoverStaleLease(stale!.args);
  assert.equal(released.released, true);
  assert.deepEqual(await readFile(f.lock), lockedBytes);
  assert.equal(await git(f.target, 'rev-parse', 'HEAD'), f.oldHead);
  const completed = await f.store.back(f.args);
  assert.equal(completed.state, 'merged');
  assert.equal(await git(f.target, 'rev-parse', 'HEAD'), f.newHead);
  assert.deepEqual(await readFile(path.join(f.target, 'assets', 'changed.uasset')), newAsset);
});

test('CAP-001 LFS stopped owner preserves a foreign byte-identical index lock', async t => {
  const f = await interruptedFixture(t, 'index-lock');
  const oldIdentity = await lstat(f.lock, { bigint: true });
  const extra = f.lock + '.independent';
  await copyFile(f.lock, extra);
  await unlink(f.lock);
  await rename(extra, f.lock);
  const differentIdentity = await lstat(f.lock, { bigint: true });
  assert.notEqual(differentIdentity.ino, oldIdentity.ino);
  const original = await f.history();
  const lockBytes = await readFile(f.lock);
  const stale = (await f.store.status(f.args)).operation_lease?.recovery;
  assert.equal(stale?.eligible, true);
  await assert.rejects(f.store.recoverStaleLease(stale!.args), /foreign index lock/);
  assert.deepEqual(await f.history(), original);
  assert.deepEqual(await readFile(f.lock), lockBytes);
  assert.equal((await lstat(f.lock, { bigint: true })).ino, differentIdentity.ino);
  assert.equal(await git(f.target, 'rev-parse', 'HEAD'), f.oldHead);
});
