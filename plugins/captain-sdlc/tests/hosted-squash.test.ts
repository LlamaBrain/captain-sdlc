import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { verifyHostedSquash } from '../src/hosted-squash.js';

function fixture(t) {
  const temporary = path.resolve(os.tmpdir());
  const repo = mkdtempSync(path.join(temporary, 'captain-hosted-squash-'));
  t.after(() => {
    assert.equal(path.dirname(repo), temporary);
    assert.match(path.basename(repo), /^captain-hosted-squash-/);
    rmSync(repo, { recursive: true, force: true });
  });
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  function commit(name, content, message = name) {
    writeFileSync(path.join(repo, name), content);
    git('add', '--', name);
    git('commit', '-m', message);
    return git('rev-parse', 'HEAD');
  }
  git('init', '-b', 'dev');
  git('config', 'user.name', 'Captain test');
  git('config', 'user.email', 'captain@example.invalid');
  const approvedBase = commit('shared.txt', 'initial\n');
  git('switch', '-c', 'captain/feature');
  const approvedHead = commit('feature.txt', 'feature\n');
  git('switch', 'dev');
  const landedParent = commit('before.txt', 'unrelated prior advancement\n');
  git('merge', '--squash', 'captain/feature');
  git('commit', '-m', 'squash');
  const landed = git('rev-parse', 'HEAD');
  const targetHead = commit('after.txt', 'unrelated subsequent advancement\n');
  const repository = { id: 712, fullName: 'owner/captain' };
  const request = {
    repository, number: 48, sourceRef: 'refs/heads/captain/feature', targetRef: 'refs/heads/dev',
    approvedHead, approvedBase, sourceBase: approvedBase, approvedPaths: ['feature.txt'],
    mergeReceipt: { method: 'squash', landed, pullRequest: 48, sourceHead: approvedHead, repository },
  };
  const pr = {
    number: 48, merged: true, landed, source: { repository, ref: request.sourceRef, head: approvedHead },
    target: { repository, ref: request.targetRef },
  };
  const host = {
    async readPullRequest(selected, number) {
      assert.deepEqual(selected, repository);
      assert.equal(number, 48);
      return pr;
    },
    async readBranchHead(selected, ref) {
      assert.deepEqual(selected, repository);
      assert.equal(ref, request.targetRef);
      return targetHead;
    },
  };
  return { repo, request, host, pr, git, commit, landedParent, landed, targetHead };
}

test('accepts exact hosted squash with unrelated advancement before and after it', async t => {
  const f = fixture(t);
  assert.deepEqual(await verifyHostedSquash(f.repo, f.request, f.host), {
    kind: 'hosted-squash', repository: f.request.repository, number: 48, sourceRef: f.request.sourceRef,
    targetRef: f.request.targetRef, approvedBase: f.request.approvedBase, approvedHead: f.request.approvedHead,
    sourceBase: f.request.sourceBase, landed: f.landed, landedParent: f.landedParent, targetHead: f.targetHead,
    paths: ['feature.txt'],
  });
});

for (const [name, override] of [
  ['wrong PR number', f => { f.pr.number++; }],
  ['wrong repository ID', f => { f.pr.target.repository = { ...f.pr.target.repository, id: 99 }; }],
  ['fork with a matching source ref and head', f => { f.pr.source.repository = { id: 99, fullName: 'fork/captain' }; }],
  ['wrong target ref', f => { f.pr.target.ref = 'refs/heads/main'; }],
  ['later or reused source head', f => { f.pr.source.head = f.targetHead; }],
  ['unmerged PR', f => { f.pr.merged = false; }],
  ['missing approved scope', f => { f.request.approvedPaths = []; }],
  ['approval that omits a source change', f => { f.request.approvedPaths = ['different.txt']; }],
  ['missing authenticated squash-method receipt', f => { delete f.request.mergeReceipt; }],
  ['rebase receipt disguised as squash', f => { f.request.mergeReceipt.method = 'rebase'; }],
  ['unrelated destination substitution', f => { f.host.readBranchHead = async () => f.request.approvedHead; }],
]) {
  test('rejects ' + name, async t => {
    const f = fixture(t);
    override(f);
    await assert.rejects(verifyHostedSquash(f.repo, f.request, f.host));
  });
}

test('rejects extra material in an otherwise matching one-parent candidate', async t => {
  const f = fixture(t);
  f.git('switch', '-c', 'tampered', f.landedParent);
  f.git('merge', '--squash', 'captain/feature');
  const tampered = f.commit('unapproved.txt', 'extra material\n');
  f.pr.landed = tampered;
  f.request.mergeReceipt.landed = tampered;
  f.host.readBranchHead = async () => tampered;
  await assert.rejects(verifyHostedSquash(f.repo, f.request, f.host), /scope|tree/);
});

test('rejects a regular merge commit even with correct hosted association', async t => {
  const f = fixture(t);
  f.git('switch', '-c', 'normal-merge', f.landedParent);
  f.git('merge', '--no-ff', '-m', 'regular merge', 'captain/feature');
  const ordinaryMerge = f.git('rev-parse', 'HEAD');
  f.pr.landed = ordinaryMerge;
  f.request.mergeReceipt.landed = ordinaryMerge;
  f.host.readBranchHead = async () => ordinaryMerge;
  await assert.rejects(verifyHostedSquash(f.repo, f.request, f.host), /one parent/);
});

function lostResponse(f, trailers) {
  const { repository, number, approvedHead } = f.request;
  const nonce = 'a83af96ba81145df1d1aa6c23977969438c5b77cabc28ae43c2033a17dc4a9ae';
  f.request.mergeAttempt = { method: 'squash', repository, pullRequest: number, sourceHead: approvedHead, nonce };
  delete f.request.mergeReceipt;
  f.git('switch', '-c', 'correlated-result', f.landedParent);
  f.git('merge', '--squash', 'captain/feature');
  f.git('commit', '-m', 'squash', '-m', trailers(nonce));
  f.pr.landed = f.git('rev-parse', 'HEAD');
  f.host.readBranchHead = async () => f.pr.landed;
  return nonce;
}

test('recovers a lost squash response with the exact previously recorded trailer', async t => {
  const f = fixture(t);
  const nonce = lostResponse(f, value => 'Captain-Retirement: ' + value);
  const result = await verifyHostedSquash(f.repo, f.request, f.host);
  assert.equal(result.landed, f.pr.landed);
  assert.equal(result.landedParent, f.landedParent);
  assert.equal(result.methodEvidence, 'merge-body-correlation');
  assert.equal(JSON.stringify(result).includes(nonce), false);
});

test('does not recover when the host landed a commit without the exact correlation', async t => {
  const f = fixture(t);
  lostResponse(f, () => 'Captain-Retirement: ' + 'b'.repeat(64));
  await assert.rejects(verifyHostedSquash(f.repo, f.request, f.host), /correlation/i);
});

test('does not recover with multiple correlation trailers', async t => {
  const f = fixture(t);
  lostResponse(f, nonce => 'Captain-Retirement: ' + nonce + '\nCaptain-Retirement: ' + nonce);
  await assert.rejects(verifyHostedSquash(f.repo, f.request, f.host), /correlation/i);
});

test('does not use correlation already present in the approved source commit history', async t => {
  const f = fixture(t);
  const nonce = 'a83af96ba81145df1d1aa6c23977969438c5b77cabc28ae43c2033a17dc4a9ae';
  f.git('switch', 'captain/feature');
  f.git('commit', '--amend', '-m', 'authored', '-m', 'Captain-Retirement: ' + nonce);
  f.request.approvedHead = f.pr.source.head = f.git('rev-parse', 'HEAD');
  lostResponse(f, value => 'Captain-Retirement: ' + value);
  await assert.rejects(verifyHostedSquash(f.repo, f.request, f.host), /already present/);
});
