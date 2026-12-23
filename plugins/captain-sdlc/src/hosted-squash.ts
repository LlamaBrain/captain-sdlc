import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

export type HostedRepository = { id: number; fullName: string };
export type HostedPullRequest = {
  number: number;
  merged: boolean;
  landed: string | null;
  source: { repository: HostedRepository | null; ref: string; head: string | null };
  target: { repository: HostedRepository | null; ref: string };
};

/** Implemented by the authenticated transport, never populated from user-supplied API payloads. */
export interface HostedProvider {
  readPullRequest(repository: HostedRepository, number: number): Promise<HostedPullRequest>;
  readBranchHead(repository: HostedRepository, ref: string): Promise<string | null>;
}

type HostedMergeIdentity = {
  method: 'squash';
  repository: HostedRepository;
  pullRequest: number;
  sourceHead: string;
};

export type HostedMergeReceipt = HostedMergeIdentity & { landed: string };
export type HostedMergeAttempt = HostedMergeIdentity & { nonce: string };

type HostedApprovedScope = {
  repository: HostedRepository;
  number: number;
  sourceRef: string;
  targetRef: string;
  approvedHead: string;
  approvedBase: string;
  sourceBase: string;
  approvedPaths: readonly string[];
};

/** Caller obtains the approved scope and method evidence from authenticated signed records. */
export type HostedSquashRequest = HostedApprovedScope & (
  { mergeReceipt: HostedMergeReceipt; mergeAttempt?: HostedMergeAttempt } |
  { mergeReceipt?: undefined; mergeAttempt: HostedMergeAttempt }
);

export type HostedSquashProof = Omit<HostedApprovedScope, 'approvedPaths'> & {
  kind: 'hosted-squash';
  landed: string;
  landedParent: string;
  targetHead: string;
  paths: string[];
  methodEvidence?: 'merge-body-correlation';
};

const exec = promisify(execFile);
const oidPattern = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const gitEnvironment = {
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key))),
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
  GIT_OPTIONAL_LOCKS: '0',
  GIT_TERMINAL_PROMPT: '0',
};

function requireProof(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function sameRepository(left: HostedRepository | null | undefined, right: HostedRepository): boolean {
  return left?.id === right.id && left.fullName === right.fullName;
}

async function git(cwd: string, ...args: string[]): Promise<string> {
  const result = await exec('git', ['--no-optional-locks', '--no-lazy-fetch', '--no-replace-objects', ...args], {
    cwd, env: gitEnvironment, windowsHide: true, maxBuffer: 4 * 1024 * 1024, encoding: 'utf8',
  });
  return result.stdout;
}

async function ancestor(cwd: string, before: string, after: string, message: string): Promise<void> {
  try {
    await git(cwd, 'merge-base', '--is-ancestor', before, after);
  } catch (error) {
    throw new Error(message, { cause: error });
  }
}

async function changes(cwd: string, before: string, after: string): Promise<string[]> {
  const result = await git(cwd, 'diff-tree', '-r', '--no-renames', '--no-commit-id', '--name-only', '-z', before, after);
  return result.split('\0').filter(Boolean).sort();
}

function samePaths(actual: readonly string[], expected: readonly string[]): boolean {
  return actual.length === expected.length && actual.every((value, index) => value === expected[index]);
}

async function verifyMergeCorrelation(
  cwd: string, nonce: string, { approvedBase, sourceBase, approvedHead }: HostedApprovedScope,
  landedParent: string, landed: string,
): Promise<void> {
  const trailers = (await git(cwd, 'show', '-s', '--format=%(trailers:key=Captain-Retirement,valueonly,unfold)', landed))
    .trim().split(/\r?\n/);
  requireProof(trailers.length === 1 && trailers[0] === nonce, 'The landed commit does not contain the exact single merge correlation trailer');
  const inputMessages = await git(cwd, 'log', '-z', '--format=%B', approvedHead, landedParent, '^' + sourceBase);
  const baseMessages = await git(cwd, 'show', '-s', '--format=%B', approvedBase, sourceBase);
  requireProof(!inputMessages.includes(nonce) && !baseMessages.includes(nonce), 'The merge correlation was already present in an approved input commit');
}

/**
 * Verify an authorized hosted squash against present local Git objects and trusted host reads.
 * request is bound by the caller to signed Prep/merge authority, including the receipt's method.
 * provider is the repository's authenticated adapter. It must retrieve the live PR and destination.
 * This verifier runs no merge/push/ref operation against the repository or remote.
 */
export async function verifyHostedSquash(repo: string, request: HostedSquashRequest, provider: HostedProvider): Promise<HostedSquashProof> {
  const { repository, number, sourceRef, targetRef, approvedHead, approvedBase, sourceBase, approvedPaths, mergeReceipt, mergeAttempt } = request;
  requireProof(Number.isSafeInteger(repository?.id) && repository.id > 0 && /^[^/\s]+\/[^/\s]+$/.test(repository.fullName), 'Missing exact approved repository');
  requireProof(Number.isSafeInteger(number) && number > 0, 'Missing exact approved PR number');
  requireProof(typeof sourceRef === 'string' && sourceRef.startsWith('refs/heads/') &&
    typeof targetRef === 'string' && targetRef.startsWith('refs/heads/') && sourceRef !== targetRef, 'Invalid approved source or target ref');
  await git(repo, 'check-ref-format', sourceRef);
  await git(repo, 'check-ref-format', targetRef);
  requireProof([approvedHead, approvedBase, sourceBase].every(oid => typeof oid === 'string' && oidPattern.test(oid)), 'Missing exact approved commit identities');
  requireProof(Array.isArray(approvedPaths) && approvedPaths.length > 0 &&
    approvedPaths.every(value => typeof value === 'string' && value.length > 0) &&
    new Set(approvedPaths).size === approvedPaths.length, 'Missing exact approved path scope');
  const scope = [...approvedPaths].sort();
  const attempt = mergeReceipt ?? mergeAttempt;
  requireProof(attempt?.method === 'squash' && attempt.pullRequest === number &&
    attempt.sourceHead === approvedHead && sameRepository(attempt.repository, repository),
    'Missing matching authenticated squash receipt or correlation attempt');
  const correlation = mergeReceipt ? null : mergeAttempt?.nonce;
  if (mergeReceipt) {
    requireProof(typeof mergeReceipt.landed === 'string' && oidPattern.test(mergeReceipt.landed), 'Missing exact squash receipt result');
  } else {
    requireProof(typeof correlation === 'string' && /^[a-f0-9]{64}$/.test(correlation), 'Missing pre-request merge correlation');
  }

  const pr = await provider.readPullRequest(repository, number);
  requireProof(pr?.number === number && pr.merged === true && typeof pr.landed === 'string' && oidPattern.test(pr.landed) &&
    (!mergeReceipt || pr.landed === mergeReceipt.landed) &&
    sameRepository(pr.source?.repository, repository) && sameRepository(pr.target?.repository, repository) &&
    pr.source.ref === sourceRef && pr.source.head === approvedHead && pr.target.ref === targetRef, 'Hosted PR source, destination, or result differs from approval');
  const targetHead = await provider.readBranchHead(repository, targetRef);
  requireProof(typeof targetHead === 'string' && oidPattern.test(targetHead), 'Missing exact hosted destination tip');
  const landed = pr.landed;

  // Reconstruct in a temporary bare repository. merge-tree writes objects, so the original
  // object database is a read-only alternate; local filters, merge drivers, and refs are absent.
  const objectDirectory = await realpath((await git(repo, 'rev-parse', '--path-format=absolute', '--git-path', 'objects')).trim());
  requireProof(!/[\r\n]/.test(objectDirectory), 'Unsafe Git object directory');
  const objectFormat = (await git(repo, 'rev-parse', '--show-object-format')).trim();
  requireProof(objectFormat === 'sha1' || objectFormat === 'sha256', 'Unsupported Git object format');
  const temporary = await realpath(os.tmpdir());
  const isolated = await mkdtemp(path.join(temporary, 'captain-squash-verify-'));
  try {
    await git(isolated, 'init', '--bare', '--template=', '--object-format=' + objectFormat);
    const info = path.join(isolated, 'objects', 'info');
    await mkdir(info, { recursive: true });
    await writeFile(path.join(info, 'alternates'), objectDirectory + '\n', { flag: 'wx' });

    for (const oid of new Set([approvedBase, sourceBase, approvedHead, landed, targetHead])) {
      requireProof((await git(isolated, 'cat-file', '-t', oid)).trim() === 'commit', 'Expected an exact commit object');
    }
    const [actualLanded, ...parents] = (await git(isolated, 'rev-list', '--parents', '-1', landed)).trim().split(' ');
    requireProof(actualLanded === landed && parents.length === 1, 'Hosted squash must have exactly one parent');
    const [landedParent] = parents;
    if (correlation) await verifyMergeCorrelation(isolated, correlation, request, landedParent, landed);
    await ancestor(isolated, landed, targetHead, 'Hosted destination does not contain the landed commit');
    await ancestor(isolated, approvedBase, landedParent, 'Landed parent does not descend from the approved base');
    requireProof((await git(isolated, 'merge-base', '--all', approvedBase, approvedHead)).trim() === sourceBase &&
      (await git(isolated, 'merge-base', '--all', landedParent, approvedHead)).trim() === sourceBase, 'Source merge base is ambiguous or changed since approval');
    requireProof(samePaths(await changes(isolated, sourceBase, approvedHead), scope), 'Approved scope does not account for all source changes');
    requireProof(samePaths(await changes(isolated, landedParent, landed), scope), 'Landed scope differs from the approved source');
    let expectedTree;
    try {
      expectedTree = (await git(isolated, 'merge-tree', '--write-tree', landedParent, approvedHead)).trim();
    } catch (error) {
      throw new Error('Could not reconstruct an unambiguous squash tree', { cause: error });
    }
    const landedTree = (await git(isolated, 'rev-parse', landed + '^{tree}')).trim();
    requireProof(expectedTree === landedTree, 'Landed tree differs from the reconstructed squash');
    return { kind: 'hosted-squash', repository, number, sourceRef, targetRef, approvedBase, approvedHead,
      sourceBase, landed, landedParent, targetHead, paths: scope,
      ...(correlation ? { methodEvidence: 'merge-body-correlation' } : {}) };
  } finally {
    if (path.dirname(isolated) === temporary && path.basename(isolated).startsWith('captain-squash-verify-')) {
      await rm(isolated, { recursive: true, force: true });
    }
  }
}
