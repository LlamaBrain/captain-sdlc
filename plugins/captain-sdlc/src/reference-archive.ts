import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { link, lstat, mkdir, open, readdir, realpath, unlink } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

export type ReferenceArtifact = { relative: string; sha256: string; bytes: number };
export type ReferenceProvenance = {
  sourceOid: string;
  targetOid: string;
  testedOid?: string;
  landedOid?: string;
  pullRequest?: number;
  disposition: string;
};
export type ReferenceArchiveRequest = {
  archiveRoot: string;
  projectKey: string;
  projectRoot: string;
  commonGitDir: string;
  sourceWorktree: string;
  controlRoots: readonly string[];
  feature: string;
  identity: string;
  provenance: ReferenceProvenance;
  artifacts: readonly ReferenceArtifact[];
};
export type ReferenceArchiveResult = {
  archivePath: string;
  manifestPath: string;
  manifestSha256: string;
  alreadyPublished: boolean;
};

const maxBytes = 16 * 1024 * 1024;
const maxFiles = 2048;
const maxDirectories = 4096;
const fullOid = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const sha256 = /^[a-f0-9]{64}$/;
const unsafeName = /[\x00-\x1f<>:"|?*]|[. ]$|^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i;
const exec = promisify(execFile);
const childEnvironment = {
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key))),
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
  GIT_OPTIONAL_LOCKS: '0',
  GIT_TERMINAL_PROMPT: '0',
};

const digest = (contents: Buffer) => createHash('sha256').update(contents).digest('hex');
const normalized = (value: string) => {
  const resolved = path.resolve(value);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
};
const same = (left: string, right: string) => normalized(left) === normalized(right);
const within = (root: string, file: string) => {
  const relative = path.relative(normalized(root), normalized(file));
  return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep));
};
const overlaps = (one: string, other: string) => within(one, other) || within(other, one);

function requireCondition(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message);
}

function absolute(value: string, label: string): string {
  requireCondition(typeof value === 'string' && path.isAbsolute(value) && !/[\0\r\n]/.test(value),
    label + ' must be configured as an absolute path');
  return path.resolve(value);
}

function namespace(value: string): string {
  requireCondition(typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(value) && !unsafeName.test(value),
    'Archive requires a safe project, feature, and operation identity');
  return value;
}

function relativeFile(value: string): string {
  requireCondition(typeof value === 'string' && value.length <= 1024, 'Archive requires a safe relative file path');
  const parts = value.replaceAll('\\', '/').split('/');
  requireCondition(parts.every(part => part && part !== '.' && part !== '..' && !unsafeName.test(part) &&
    !['.git', 'authority.key', 'storage-authority'].includes(part.toLowerCase())),
    'Archive requires a safe relative file path outside Git and reserved authority data');
  return parts.join('/');
}

async function statOptional(file: string) {
  try { return await lstat(file); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw error; }
}

async function safeAncestors(file: string): Promise<void> {
  for (let directory = path.dirname(file); ; directory = path.dirname(directory)) {
    const info = await statOptional(directory);
    if (info) {
      requireCondition(!info.isSymbolicLink() && info.isDirectory() && same(directory, await realpath(directory)),
        'Archive path crosses a symlink, reparse point, or non-directory');
    }
    if (path.dirname(directory) === directory) break;
  }
}

async function directory(directory: string, create = false): Promise<void> {
  await safeAncestors(directory);
  if (create) await mkdir(directory, { recursive: true, mode: 0o700 });
  const info = await lstat(directory);
  requireCondition(info.isDirectory() && !info.isSymbolicLink() && same(directory, await realpath(directory)),
    'Archive path crosses a symlink, reparse point, or non-directory');
}

async function git(directory: string, ...args: string[]): Promise<string> {
  return (await exec('git', ['--no-optional-locks', '--no-lazy-fetch', '--no-replace-objects', ...args], {
    cwd: directory, env: childEnvironment, windowsHide: true, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024,
  })).stdout;
}

async function checkGitIdentity(root: string, common: string): Promise<void> {
  await directory(root);
  const [topLevel, gitCommon] = await Promise.all([
    git(root, 'rev-parse', '--show-toplevel'),
    git(root, 'rev-parse', '--path-format=absolute', '--git-common-dir'),
  ]);
  requireCondition(same(root, topLevel.trim()) && same(common, gitCommon.trim()), 'Archive source belongs to another Git project');
}

async function registeredWorktrees(root: string): Promise<string[]> {
  const output = await git(root, 'worktree', 'list', '--porcelain', '-z');
  return output.split('\0').filter(value => value.startsWith('worktree ')).map(value => absolute(value.slice(9), 'Git worktree'));
}

async function withPhysicalRoots(roots: readonly string[]): Promise<string[]> {
  const result = new Set(roots);
  for (const root of result) if (await statOptional(root)) result.add(await realpath(root));
  return [...result];
}

function selectedPaths(selected: readonly string[]): string[] {
  requireCondition(Array.isArray(selected) && selected.length > 0, 'No optional reference files selected');
  requireCondition(selected.length <= maxFiles, 'Archive exceeds the 2048-file retention budget');
  const files = new Set<string>();
  const directories = new Set<string>();
  const paths = selected.map(value => {
    const relative = relativeFile(value);
    requireCondition(!files.has(relative.toLowerCase()), 'Duplicate archive file path');
    files.add(relative.toLowerCase());
    const parts = relative.toLowerCase().split('/');
    for (let length = 1; length < parts.length; length++) directories.add(parts.slice(0, length).join('/'));
    requireCondition(directories.size <= maxDirectories, 'Archive exceeds the 4096-directory retention budget');
    return relative;
  });
  requireCondition(![...files].some(value => directories.has(value)), 'An archive path is both a file and a directory');
  return paths;
}

function exactSelection(requested: readonly ReferenceArtifact[]) {
  requireCondition(Array.isArray(requested), 'No optional reference files selected');
  const paths = selectedPaths(requested.map(input => input.relative));
  let bytes = 0;
  const artifacts = requested.map((input, index) => {
    requireCondition(typeof input.sha256 === 'string' && sha256.test(input.sha256) &&
      Number.isSafeInteger(input.bytes) && input.bytes >= 0, 'Archive requires exact file hashes and sizes');
    bytes += input.bytes;
    requireCondition(bytes <= maxBytes, 'Archive exceeds the 16 MiB retention budget');
    return { relative: paths[index], sha256: input.sha256, bytes: input.bytes };
  });
  return artifacts.sort((left, right) => left.relative < right.relative ? -1 : Number(left.relative > right.relative));
}

function exactProvenance(input: ReferenceProvenance): ReferenceProvenance {
  requireCondition(fullOid.test(input.sourceOid) && fullOid.test(input.targetOid) &&
    (input.testedOid === undefined || fullOid.test(input.testedOid)) &&
    (input.landedOid === undefined || fullOid.test(input.landedOid)) &&
    (input.pullRequest === undefined || Number.isSafeInteger(input.pullRequest) && input.pullRequest > 0) &&
    typeof input.disposition === 'string' && input.disposition.trim() && input.disposition.length <= 2000,
    'Archive requires an exact bounded source, target, and disposition');
  return { sourceOid: input.sourceOid, targetOid: input.targetOid,
    ...(input.testedOid === undefined ? {} : { testedOid: input.testedOid }),
    ...(input.landedOid === undefined ? {} : { landedOid: input.landedOid }),
    ...(input.pullRequest === undefined ? {} : { pullRequest: input.pullRequest }),
    disposition: input.disposition };
}

async function exactBytes(file: string, bytes: number, hash: string | undefined, sourceFile = false): Promise<Buffer> {
  await safeAncestors(file);
  const named = await lstat(file);
  requireCondition(named.isFile() && !named.isSymbolicLink() && same(file, await realpath(file)), 'Reference evidence must be a regular file');
  requireCondition(!sourceFile || named.nlink === 1, 'Reference evidence has an unverified hard link');
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const before = await handle.stat();
    requireCondition(before.isFile() && before.dev === named.dev && before.ino === named.ino && before.size === bytes && (!sourceFile || before.nlink === 1),
      'Reference evidence size or identity changed');
    const result = Buffer.alloc(bytes + 1);
    let offset = 0;
    while (offset < result.length) {
      const { bytesRead } = await handle.read(result, offset, result.length - offset, offset);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    const after = await lstat(file);
    await safeAncestors(file);
    requireCondition(after.isFile() && !after.isSymbolicLink() && after.dev === before.dev && after.ino === before.ino &&
      after.size === before.size && (!sourceFile || after.nlink === 1) && offset === bytes &&
      (hash === undefined || digest(result.subarray(0, bytes)) === hash),
      'Reference evidence hash or size changed');
    return result.subarray(0, bytes);
  } finally { await handle.close(); }
}

function serialize(value: unknown): Buffer {
  return Buffer.from(JSON.stringify(value, null, 2) + '\n');
}

function protectedSourcePaths(source: string, common: string, controlRoots: readonly string[], worktrees: string[]) {
  return [common, ...controlRoots, ...worktrees.filter(root => !same(root, source) && !within(root, source))];
}

async function sourcePath(source: string, relative: string, protectedRoots: readonly string[]) {
  const file = path.join(source, relative);
  requireCondition(!protectedRoots.some(root => within(root, file)), 'Reference path belongs to another worktree or control root');
  await safeAncestors(file);
  for (let parent = path.dirname(file); !same(parent, source); parent = path.dirname(parent)) {
    requireCondition(!await statOptional(path.join(parent, '.git')), 'Reference path belongs to a nested Git repository');
  }
  return file;
}

/** Capture only explicit artifact metadata; publish later under the verified operation binding. */
export async function captureReferenceArtifacts(
  sourceWorktree: string, selectedRelativeFiles: readonly string[], controlRoots: readonly string[] = [],
): Promise<ReferenceArtifact[]> {
  const selected = selectedPaths(selectedRelativeFiles);
  const source = absolute(sourceWorktree, 'Source worktree');
  await directory(source);
  const common = absolute((await git(source, 'rev-parse', '--path-format=absolute', '--git-common-dir')).trim(), 'Git common directory');
  const worktrees = await registeredWorktrees(source);
  requireCondition(worktrees.some(root => same(root, source)), 'Reference source is not the exact registered worktree');
  await checkGitIdentity(source, common);
  const forbidden = await withPhysicalRoots(protectedSourcePaths(source, common,
    controlRoots.map(root => absolute(root, 'Captain control root')), worktrees));
  const head = (await git(source, 'rev-parse', '--verify', 'HEAD^{commit}')).trim();
  const artifacts: ReferenceArtifact[] = [];
  let total = 0;
  for (const relative of selected) {
    const file = await sourcePath(source, relative, forbidden);
    const info = await lstat(file);
    requireCondition(info.isFile() && !info.isSymbolicLink(), 'Reference evidence must be a regular file');
    total += info.size;
    requireCondition(total <= maxBytes, 'Archive exceeds the 16 MiB retention budget');
    const bytes = await exactBytes(file, info.size, undefined, true);
    artifacts.push({ relative, bytes: bytes.length, sha256: digest(bytes) });
  }
  await checkGitIdentity(source, common);
  requireCondition((await git(source, 'rev-parse', '--verify', 'HEAD^{commit}')).trim() === head,
    'Reference source HEAD changed during artifact capture');
  return exactSelection(artifacts);
}

// The hard link publishes complete bytes without replacing a file created by another process.
async function publishImmutable(file: string, content: Buffer, stageRoot: string) {
  const hash = digest(content);
  if (await statOptional(file)) { await exactBytes(file, content.length, hash); return false; }
  await directory(stageRoot, true);
  const stage = path.join(stageRoot, '.stage-' + randomUUID());
  const handle = await open(stage, 'wx', 0o600);
  try {
    try { await handle.writeFile(content); await handle.sync(); }
    finally { await handle.close(); }
    await exactBytes(stage, content.length, hash);
    await safeAncestors(file);
    try { await link(stage, file); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      await exactBytes(file, content.length, hash);
      return false;
    }
    await exactBytes(file, content.length, hash);
    return true;
  } finally { await unlink(stage); }
}

async function verifyFiles(archive: string, artifacts: ReferenceArtifact[]): Promise<void> {
  const files = path.join(archive, 'files');
  const expected = new Set(artifacts.map(item => item.relative));
  const expectedDirectories = new Set<string>();
  for (const entry of artifacts) {
    const segments = entry.relative.split('/');
    for (let index = 1; index < segments.length; index++) expectedDirectories.add(segments.slice(0, index).join('/'));
    await exactBytes(path.join(files, entry.relative), entry.bytes, entry.sha256);
  }
  async function walk(parent: string, relative: string) {
    for (const name of await readdir(parent)) {
      const file = relative ? relative + '/' + name : name;
      const full = path.join(parent, name);
      if (expectedDirectories.has(file)) { await directory(full); await walk(full, file); }
      else requireCondition(expected.has(file), 'Archive has unexpected files or directories');
    }
  }
  await directory(files);
  await walk(files, '');
}

/**
 * Publish only caller-selected optional references. A verified manifest is the commit point.
 * No signed operation state is written here. The caller decides how a failure affects retirement.
 */
export async function publishReferenceArchive(request: ReferenceArchiveRequest): Promise<ReferenceArchiveResult> {
  const artifacts = exactSelection(request.artifacts);
  const provenance = exactProvenance(request.provenance);
  const archiveRoot = absolute(request.archiveRoot, 'Archive root');
  const projectRoot = absolute(request.projectRoot, 'Project root');
  const commonGitDir = absolute(request.commonGitDir, 'Git common directory');
  const sourceWorktree = absolute(request.sourceWorktree, 'Source worktree');
  const controlRoots = request.controlRoots.map(root => absolute(root, 'Captain control root'));
  const projectKey = namespace(request.projectKey);
  const feature = namespace(request.feature);
  const identity = namespace(request.identity);
  const projectArchive = path.join(archiveRoot, projectKey);
  const stageRoot = path.join(archiveRoot, '.captain-reference-staging', projectKey);
  const archivePath = path.join(projectArchive, feature, identity);
  const manifestPath = path.join(archivePath, 'manifest.json');
  const ownerFile = path.join(projectArchive, '.captain-reference-owner.json');
  const owner = serialize({ schema_version: 1, projectKey, projectRoot, commonGitDir });
  const manifest = serialize({ schema_version: 1, projectKey, sourceWorktree, feature, identity, provenance, artifacts });
  const manifestSha256 = digest(manifest);
  const manifestPin = Buffer.from(manifestSha256 + '\n');
  const manifestPinPath = path.join(archivePath, 'manifest.sha256');

  await checkGitIdentity(projectRoot, commonGitDir);
  await directory(commonGitDir);
  const worktrees = await registeredWorktrees(projectRoot);
  requireCondition(worktrees.length > 0 && same(worktrees[0], projectRoot), 'Archive project root is not the canonical primary Git worktree');
  requireCondition(!(await withPhysicalRoots([projectRoot, commonGitDir, sourceWorktree, ...controlRoots, ...worktrees]))
    .some(root => overlaps(archiveRoot, root)), 'Archive root overlaps a worktree or repository control root');
  await safeAncestors(archiveRoot);
  if (await statOptional(archiveRoot)) await directory(archiveRoot);
  await safeAncestors(archivePath);

  async function sourceBinding() {
    const current = await registeredWorktrees(projectRoot);
    requireCondition(!(await withPhysicalRoots(current)).some(root => overlaps(archiveRoot, root)),
      'Archive root overlaps a newly registered worktree');
    requireCondition(current.some(root => same(root, sourceWorktree)), 'Reference source is not the exact registered worktree');
    await checkGitIdentity(sourceWorktree, commonGitDir);
    requireCondition((await git(sourceWorktree, 'rev-parse', '--verify', 'HEAD^{commit}')).trim() === provenance.sourceOid,
      'Reference source HEAD changed since selection');
  }

  async function verifyPublication(alreadyPublished: boolean) {
    try { await exactBytes(ownerFile, owner.length, digest(owner)); }
    catch (error) { throw new Error('Archive namespace ownership conflicts with another project', { cause: error }); }
    await exactBytes(manifestPinPath, manifestPin.length, digest(manifestPin));
    await exactBytes(manifestPath, manifest.length, manifestSha256);
    const entries = (await readdir(archivePath)).sort();
    requireCondition(JSON.stringify(entries) === JSON.stringify(['files', 'manifest.json', 'manifest.sha256']),
      'Archive publication contains unexpected material');
    await verifyFiles(archivePath, artifacts);
    return { archivePath, manifestPath, manifestSha256, alreadyPublished };
  }

  if (await statOptional(manifestPath)) {
    if (await statOptional(sourceWorktree)) await sourceBinding();
    return verifyPublication(true);
  }

  await sourceBinding();
  const revisions = new Set([provenance.sourceOid, provenance.targetOid, provenance.testedOid, provenance.landedOid]);
  for (const oid of revisions) if (oid !== undefined) {
    const type = await git(projectRoot, 'cat-file', '-t', oid).then(value => value.trim(), () => undefined);
    requireCondition(type === 'commit', 'An exact archive provenance commit is unavailable in the bound repository');
  }
  const contents = new Map<string, Buffer>();
  const forbidden = await withPhysicalRoots(protectedSourcePaths(sourceWorktree, commonGitDir, controlRoots, worktrees));
  for (const artifact of artifacts) {
    const source = await sourcePath(sourceWorktree, artifact.relative, forbidden);
    contents.set(artifact.relative, await exactBytes(source, artifact.bytes, artifact.sha256, true));
  }

  await directory(archiveRoot, true);
  await directory(projectArchive, true);
  const existingNames = await readdir(projectArchive);
  if (!await statOptional(ownerFile)) requireCondition(existingNames.length === 0, 'Archive namespace has no verified project ownership');
  try { await publishImmutable(ownerFile, owner, stageRoot); }
  catch (error) { throw new Error('Archive namespace ownership conflicts with another project', { cause: error }); }
  await directory(archivePath, true);
  if (await statOptional(manifestPath)) return verifyPublication(true);
  const prior = await readdir(archivePath);
  if (!await statOptional(manifestPinPath)) requireCondition(prior.length === 0, 'Archive identity has unknown unclaimed material');
  await publishImmutable(manifestPinPath, manifestPin, stageRoot);

  for (const [relative, content] of contents) {
    const output = path.join(archivePath, 'files', relative);
    await directory(path.dirname(output), true);
    await publishImmutable(output, content, stageRoot);
  }
  await verifyFiles(archivePath, artifacts);
  requireCondition((await readdir(archivePath)).every(name => ['files', 'manifest.sha256', 'manifest.json'].includes(name)),
    'Archive publication contains unexpected material');
  await sourceBinding();
  const published = await publishImmutable(manifestPath, manifest, stageRoot);
  return verifyPublication(!published);
}
