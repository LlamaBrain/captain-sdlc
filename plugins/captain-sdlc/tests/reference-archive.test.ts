import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import * as archive from '../src/reference-archive.js';
const { publishReferenceArchive } = archive;

const sha = bytes => createHash('sha256').update(bytes).digest('hex');

function setup(t) {
  const temporary = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "Temp", "automation-scratch");
  mkdirSync(temporary, { recursive: true });
  const root = mkdtempSync(path.join(temporary, 'captain-reference-fixture-'));
  t.after(() => {
    assert.equal(path.dirname(root), temporary);
    assert.match(path.basename(root), /^captain-reference-fixture-/);
    rmSync(root, { recursive: true, force: true });
  });
  const projectRoot = path.join(root, 'project');
  const sourceWorktree = path.join(root, 'source');
  const archiveRoot = path.join(root, 'archive');
  const controlRoot = path.join(root, 'control');
  const git = (cwd, ...args) => execFileSync('git', args, {
    cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
  mkdirSync(projectRoot);
  mkdirSync(controlRoot);
  git(projectRoot, 'init', '-b', 'dev');
  git(projectRoot, 'config', 'user.name', 'Captain Test');
  git(projectRoot, 'config', 'user.email', 'captain@example.invalid');
  writeFileSync(path.join(projectRoot, 'tracked.txt'), 'tracked');
  git(projectRoot, 'add', '.');
  git(projectRoot, 'commit', '-m', 'fixture');
  const head = git(projectRoot, 'rev-parse', 'HEAD');
  git(projectRoot, 'worktree', 'add', '-b', 'captain/test', sourceWorktree);
  mkdirSync(path.join(sourceWorktree, 'proof'));
  const reference = Buffer.from('exact compact proof\n');
  writeFileSync(path.join(sourceWorktree, 'proof', 'result.txt'), reference);
  writeFileSync(path.join(sourceWorktree, 'proof', 'private-note.txt'), 'excluded');
  const request = {
    archiveRoot, projectKey: 'owner-project', projectRoot, commonGitDir: path.join(projectRoot, '.git'),
    sourceWorktree, controlRoots: [controlRoot], feature: 'cap-001', identity: 'intent-123',
    provenance: { sourceOid: head, targetOid: head, testedOid: head, pullRequest: 13, disposition: 'reference-only' },
    artifacts: [{ relative: 'proof/result.txt', sha256: sha(reference), bytes: reference.length }],
  };
  return { root, git, request, reference };
}

test('publishes exact selected bytes and a deterministic manifest, and verifies retry after removal', async t => {
  const f = setup(t);
  const first = await publishReferenceArchive(f.request);
  assert.deepEqual(readFileSync(path.join(first.archivePath, 'files/proof/result.txt')), f.reference);
  assert.equal(existsSync(path.join(first.archivePath, 'files/proof/private-note.txt')), false);
  const manifest = readFileSync(path.join(first.archivePath, 'manifest.json'));
  assert.equal(first.manifestSha256, sha(manifest));
  assert.deepEqual(JSON.parse(manifest).artifacts, f.request.artifacts);
  assert.deepEqual(JSON.parse(manifest).provenance, f.request.provenance);
  assert.equal(existsSync(path.join(first.archivePath, '.captain-pending-manifest.json')), false);
  rmSync(path.join(f.request.sourceWorktree, 'proof/result.txt'));
  rmSync(path.join(f.request.sourceWorktree, 'proof/private-note.txt'));
  f.git(f.request.projectRoot, 'worktree', 'remove', f.request.sourceWorktree);
  const second = await publishReferenceArchive(f.request);
  assert.deepEqual(second, { ...first, alreadyPublished: true });
});

test('concurrent identical attempts verify the same published manifest', async t => {
  const f = setup(t);
  const [one, two] = await Promise.all([publishReferenceArchive(f.request), publishReferenceArchive(f.request)]);
  assert.equal(one.manifestSha256, two.manifestSha256);
  assert.equal(one.archivePath, two.archivePath);
  assert.equal(readdirSync(one.archivePath).some(name => name.startsWith('.stage-')), false);
});

for (const [label, pathValue] of [['traversal', '../secret'], ['Git metadata', 'proof/.git/config'],
  ['alternate data stream', 'proof/result.txt:secret'], ['reserved filename', 'proof/AUX.txt'],
  ['authority capability', 'proof/authority.key'], ['absolute path', 'C:/secrets.txt']]) {
  test('rejects ' + label, async t => {
    const f = setup(t);
    f.request.artifacts[0].relative = pathValue;
    await assert.rejects(publishReferenceArchive(f.request), /safe|reserved|authority|relative/i);
    assert.equal(existsSync(f.request.archiveRoot), false);
  });
}

test('rejects selecting directories or malformed/mismatching source evidence', async t => {
  const f = setup(t);
  await assert.rejects(publishReferenceArchive({ ...f.request,
    artifacts: [{ ...f.request.artifacts[0], relative: 'proof' }] }), /regular file/i);
  await assert.rejects(publishReferenceArchive({ ...f.request,
    artifacts: [{ ...f.request.artifacts[0], sha256: 'b'.repeat(64) }] }), /hash/i);
  assert.equal(existsSync(f.request.archiveRoot), false);
});

test('rejects overlapping project, worktree, repository-control and ancestor roots', async t => {
  const f = setup(t);
  for (const base of [f.root, f.request.projectRoot, f.request.commonGitDir, f.request.sourceWorktree, ...f.request.controlRoots]) {
    await assert.rejects(publishReferenceArchive({ ...f.request, archiveRoot: base }), /overlap/i);
  }
  const sibling = path.join(f.root, 'other-task');
  f.git(f.request.projectRoot, 'worktree', 'add', '-b', 'captain/other-task', sibling);
  await assert.rejects(publishReferenceArchive({ ...f.request, archiveRoot: path.join(sibling, 'archive') }), /overlap/i);
  const alias = path.join(f.root, 'control-alias');
  symlinkSync(f.request.controlRoots[0], alias, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(publishReferenceArchive({ ...f.request,
    controlRoots: [alias], archiveRoot: path.join(f.request.controlRoots[0], 'archive') }), /overlap/i);
});

test('rejects source and archive directory links without following either', async t => {
  const f = setup(t);
  const link = path.join(f.root, 'redirect');
  mkdirSync(f.request.archiveRoot);
  symlinkSync(f.request.archiveRoot, link, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(publishReferenceArchive({ ...f.request, archiveRoot: link }), /reparse|symlink/i);
  const existingProof = path.join(f.request.sourceWorktree, 'proof');
  symlinkSync(existingProof, path.join(f.request.sourceWorktree, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(publishReferenceArchive({ ...f.request,
    artifacts: [{ ...f.request.artifacts[0], relative: 'linked/result.txt' }] }), /reparse|symlink/i);
});

test('rejects proof in a nested Git repository or hard-linked to control data', async t => {
  const f = setup(t);
  const proof = path.join(f.request.sourceWorktree, 'proof');
  f.git(proof, 'init');
  await assert.rejects(publishReferenceArchive(f.request), /nested Git/i);
  const controlFile = path.join(f.request.controlRoots[0], 'control.txt');
  writeFileSync(controlFile, f.reference);
  linkSync(controlFile, path.join(f.request.sourceWorktree, 'linked.txt'));
  await assert.rejects(publishReferenceArchive({ ...f.request,
    artifacts: [{ ...f.request.artifacts[0], relative: 'linked.txt' }] }), /hard link/i);
});

test('rejects a second project claiming an existing archived namespace', async t => {
  const f = setup(t);
  const another = setup(t);
  await publishReferenceArchive(f.request);
  await assert.rejects(publishReferenceArchive({ ...another.request, archiveRoot: f.request.archiveRoot }), /ownership|another project/i);
});

test('rejects a changed source HEAD before creating the archive', async t => {
  const f = setup(t);
  f.git(f.request.sourceWorktree, 'commit', '--allow-empty', '-m', 'advanced source');
  await assert.rejects(publishReferenceArchive(f.request), /source HEAD/i);
  assert.equal(existsSync(f.request.archiveRoot), false);
});

test('rejects a missing supplied Git provenance commit before creating the archive', async t => {
  const f = setup(t);
  f.request.provenance.testedOid = 'a'.repeat(40);
  await assert.rejects(publishReferenceArchive(f.request), /provenance commit/i);
  assert.equal(existsSync(f.request.archiveRoot), false);
});

test('rejects corrupted retained files without replacing existing proof', async t => {
  const f = setup(t);
  const saved = await publishReferenceArchive(f.request);
  const artifact = path.join(saved.archivePath, 'files/proof/result.txt');
  writeFileSync(artifact, 'corrupted');
  await assert.rejects(publishReferenceArchive(f.request), /hash|size|bytes/i);
  assert.equal(readFileSync(artifact, 'utf8'), 'corrupted');
});

test('resumes an unpublished exact manifest without rewriting selected files', async t => {
  const f = setup(t);
  const saved = await publishReferenceArchive(f.request);
  rmSync(saved.manifestPath);
  const retried = await publishReferenceArchive(f.request);
  assert.deepEqual(retried, saved);
});

test('enforces the existing exact evidence size and file budgets before writing archive state', async t => {
  const f = setup(t);
  await assert.rejects(publishReferenceArchive({ ...f.request,
    artifacts: [{ ...f.request.artifacts[0], bytes: 16 * 1024 * 1024 + 1 }] }), /budget/i);
  await assert.rejects(publishReferenceArchive({ ...f.request,
    artifacts: Array.from({ length: 2049 }, (_, index) => ({ ...f.request.artifacts[0], relative: 'proof/' + index })) }), /budget/i);
  await assert.rejects(publishReferenceArchive({ ...f.request,
    artifacts: Array.from({ length: 1500 }, (_, index) => ({ ...f.request.artifacts[0], relative: index + '/a/b/file', bytes: 0 })) }),
  /4096-directory retention budget/i);
  assert.equal(existsSync(f.request.archiveRoot), false);
});

test('captures exact named artifact metadata without creating archive state', async t => {
  const f = setup(t);
  assert.deepEqual(await archive.captureReferenceArtifacts(f.request.sourceWorktree, ['proof/result.txt'], f.request.controlRoots),
    f.request.artifacts);
  assert.equal(existsSync(f.request.archiveRoot), false);
  await assert.rejects(archive.captureReferenceArtifacts(f.request.sourceWorktree, ['proof/../tracked.txt']), /safe relative/i);
  const adjacent = path.join(f.request.sourceWorktree, 'linked-proof');
  symlinkSync(path.join(f.request.sourceWorktree, 'proof'), adjacent, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(archive.captureReferenceArtifacts(f.request.sourceWorktree, ['linked-proof/result.txt']), /reparse|symlink/i);
  await assert.rejects(archive.captureReferenceArtifacts(f.request.sourceWorktree, ['proof']), /regular file/i);
  assert.equal(existsSync(f.request.archiveRoot), false);
});
