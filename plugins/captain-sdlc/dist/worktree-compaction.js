import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { link, lstat, mkdir, open, opendir, readdir, realpath, rename, rmdir, unlink } from 'node:fs/promises';
import path from 'node:path';
import { putAuthorizedOnceExact, readAuthorizedReadOnly } from './authority.js';
import { outputRoot } from './output-retention.js';
import { publishReferenceArchive } from './reference-archive.js';
import { readWorktreeRegistration, storageRegistrationId } from './worktree-storage.js';
import { assertWorktreeBinding, git, gitRaw, withReadOnlyGit } from './workspace.js';
const generationBucket = 'worktree-compaction-generations';
const planBucket = 'worktree-compaction-plans';
const custodyBucket = 'worktree-compaction-custody';
const moveBucket = 'worktree-compaction-moves';
const removalBucket = 'worktree-compaction-removals';
const completionBucket = 'worktree-compaction-completions';
const archiveBucket = 'worktree-compaction-archives';
const shaPattern = /^[0-9a-f]{64}$/;
const safeId = /^[A-Za-z0-9_-]{1,96}$/;
const windowsDevice = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i;
const guardedSegments = new Set(['.git', '.agents', '.codex', '.captain-sdlc', 'worktrees', '.worktrees', 'node_modules']);
const maxEntries = 8192;
const maxCloneProbes = 4;
const maxCloneEntries = 1024;
const maxGenerations = 1024;
const maxJournalFiles = 512;
const rawHash = (value) => createHash('sha256').update(value).digest('hex');
const digest = (value) => rawHash(JSON.stringify(value));
const same = (a, b) => key(path.resolve(a)) === key(path.resolve(b));
const key = (value) => process.platform === 'win32' ? value.toLowerCase() : value;
const nested = (parent, child) => key(parent) === key(child) || key(child).startsWith(key(parent) + '/');
const missing = (error) => error?.code === 'ENOENT';
class CompactionInterrupted extends Error {
}
function relative(value) {
    if (typeof value !== 'string' || !value || path.isAbsolute(value) || /[\\\x00-\x1f\x7f:<>"|?*]/.test(value) ||
        value.split('/').some(part => !part || part === '.' || part === '..' || /[. ]$/.test(part) || windowsDevice.test(part))) {
        throw new Error('Compaction requires a safe repository-relative path.');
    }
    return value;
}
function pathUnder(root, file) {
    const rel = path.relative(path.resolve(root), path.resolve(file));
    return rel !== '' && !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep);
}
async function optionalStat(file) {
    try {
        return await lstat(file, { bigint: true });
    }
    catch (error) {
        if (!missing(error))
            throw error;
    }
}
async function directoryIdentity(directory) {
    const info = await lstat(directory, { bigint: true });
    if (!info.isDirectory() || info.isSymbolicLink() || !info.ino || !same(directory, await realpath(directory))) {
        throw new Error('Compaction requires an exact physical directory.');
    }
    return { dev: info.dev.toString(), ino: info.ino.toString(), birthtimeNs: info.birthtimeNs.toString() };
}
async function witness(file, name) {
    const info = await optionalStat(file);
    if (!info)
        return;
    if (!info.isFile() || info.isSymbolicLink() || !info.ino || info.nlink !== 1n || info.size > BigInt(Number.MAX_SAFE_INTEGER)) {
        throw new Error(`Compaction requires a regular single-link generated file: ${name}`);
    }
    const assertSame = (current) => {
        if (!current.isFile() || current.ino !== info.ino || current.dev !== info.dev || current.size !== info.size ||
            current.nlink !== info.nlink || current.mtimeNs !== info.mtimeNs || current.ctimeNs !== info.ctimeNs) {
            throw new Error(`Generated file changed during compaction verification: ${name}`);
        }
    };
    const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
        const contents = createHash('sha256');
        assertSame(await handle.stat({ bigint: true }));
        for await (const chunk of handle.createReadStream({ autoClose: false }))
            contents.update(chunk);
        assertSame(await handle.stat({ bigint: true }));
        assertSame(await lstat(file, { bigint: true }));
        return { path: name, dev: info.dev.toString(), ino: info.ino.toString(), birthtimeNs: info.birthtimeNs.toString(), bytes: Number(info.size),
            sha256: contents.digest('hex'), mtimeNs: info.mtimeNs.toString() };
    }
    finally {
        await handle.close();
    }
}
async function optionalRecord(dataRoot, bucket, id) {
    try {
        return await readAuthorizedReadOnly(dataRoot, bucket, id);
    }
    catch (error) {
        if (!missing(error))
            throw error;
    }
}
async function names(root, bucket) {
    try {
        return await readdir(path.join(root, bucket));
    }
    catch (error) {
        if (missing(error))
            return [];
        throw error;
    }
}
function scopeRoots(binding, scope) {
    const roots = binding.policy.outputRetention?.roots ?? {};
    return (scope === undefined ? Object.values(roots).flat() : roots[scope] ?? []).map(outputRoot);
}
async function gitSnapshot(worktree) {
    const head = await git(['rev-parse', '--verify', 'HEAD^{commit}'], worktree);
    const index = await gitRaw(['ls-files', '--stage', '-z'], worktree);
    const tracked = new Set([
        ...index.split('\0').filter(Boolean).map(entry => entry.slice(entry.indexOf('\t') + 1)),
        ...(await gitRaw(['ls-tree', '-r', '--name-only', '-z', head], worktree)).split('\0').filter(Boolean),
    ].map(key));
    const worktrees = (await gitRaw(['worktree', 'list', '--porcelain', '-z'], worktree)).split('\0')
        .filter(entry => entry.startsWith('worktree ')).map(entry => path.resolve(entry.slice(9)));
    return { head, index, tracked, worktrees };
}
function isTracked(tracked, item) {
    const name = key(item).split('/');
    return name.some((_, index) => tracked.has(name.slice(0, index + 1).join('/')));
}
function otherWorktreeOwns(registered, root, file) {
    // The storage convention places a linked checkout underneath the known primary checkout.
    return registered.some(other => !same(other, root) && !pathUnder(other, root) &&
        (same(other, file) || pathUnder(other, file) || pathUnder(file, other)));
}
function protectedMetadata(name) {
    const parts = name.toLowerCase().split('/');
    return parts.some((part, index) => guardedSegments.has(part) && !(index === 0 && part === '.captain-sdlc' && parts[1] === 'output'));
}
function planNamespace(commonGitDir) {
    return `${planBucket}-${rawHash(key(path.resolve(commonGitDir)))}`;
}
async function ignored(worktree, file) {
    try {
        await git(['check-ignore', '--no-index', '--quiet', '--', file], worktree);
        return true;
    }
    catch (error) {
        if (error?.code === 1)
            return false;
        throw error;
    }
}
/** Worktree compaction uses the caller's existing signed mutation fence. */
export class WorktreeCompaction {
    dataRoot;
    hooks;
    constructor(dataRoot, hooks) {
        this.dataRoot = dataRoot;
        this.hooks = hooks;
    }
    async binding(binding) {
        const reg = binding.registration;
        if (!safeId.test(binding.ownerId) || binding.ownerId !== reg.intent_id || pathUnder(reg.worktree_path, this.dataRoot) || same(reg.worktree_path, this.dataRoot)) {
            throw new Error('Compaction authority must bind the registered owner outside its worktree.');
        }
        const verified = await readWorktreeRegistration(this.dataRoot, reg.common_git_dir, reg.worktree_path);
        if (!verified || digest(verified) !== digest(reg))
            throw new Error('Compaction requires the exact signed worktree registration.');
        await assertWorktreeBinding(reg.worktree_path, reg.branch, reg.common_git_dir, undefined, false, reg.git_dir);
        return { ownerId: binding.ownerId, registration: reg,
            checkout: await directoryIdentity(reg.worktree_path), administration: await directoryIdentity(reg.git_dir) };
    }
    async verifyOwner(binding, expected, assertOwner) {
        await assertOwner();
        if (digest(await this.binding(binding)) !== digest(expected))
            throw new Error('Compaction worktree authority changed.');
    }
    generationPrefix(owner) {
        return storageRegistrationId(owner.registration.common_git_dir, owner.registration.worktree_path) + '-';
    }
    async generations(owner) {
        const prefix = this.generationPrefix(owner);
        const selected = (await names(this.dataRoot, generationBucket)).filter(name => name.startsWith(prefix) && name.endsWith('.json'));
        if (selected.length > maxGenerations)
            throw new Error('Compaction generation history exceeds the trusted bound.');
        const generations = [];
        for (const name of selected) {
            const entry = await readAuthorizedReadOnly(this.dataRoot, generationBucket, name.slice(0, -5));
            if (entry.schema !== 1 || digest(entry.owner) !== digest(owner) || !safeId.test(entry.generationId) ||
                name !== `${prefix}${entry.generationId}.json` || !Number.isSafeInteger(entry.revision) || entry.revision < 0) {
                throw new Error('Compaction generated output authority diverged.');
            }
            generations.push(entry);
        }
        return generations.sort((a, b) => b.revision - a.revision);
    }
    async recordGeneratedOutput(binding, selection, assertOwner) {
        await assertOwner();
        const owner = await withReadOnlyGit(() => this.binding(binding));
        const roots = scopeRoots(binding, selection.scope), command = binding.policy.commands[selection.scope];
        if (!safeId.test(selection.generationId) || !Number.isSafeInteger(selection.revision) || selection.revision < 0 || !command ||
            rawHash(command) !== selection.producerSha256 || !selection.files.length || selection.files.length > maxEntries || !roots.length) {
            throw new Error('Compaction generation requires trusted producer evidence and an enrolled output root.');
        }
        const snapshot = await withReadOnlyGit(() => gitSnapshot(owner.registration.worktree_path)), files = [], observed = new Set();
        for (const selected of selection.files) {
            const name = relative(selected.path);
            if (observed.has(key(name)) || !roots.some(root => nested(root, name)))
                throw new Error(`Generated file is outside its exact registered output root: ${name}`);
            if (isTracked(snapshot.tracked, name))
                throw new Error(`Generated output may not claim tracked or staged files: ${name}`);
            await this.filePath(owner, name, snapshot.worktrees);
            if (!await withReadOnlyGit(() => ignored(owner.registration.worktree_path, name)))
                throw new Error(`Generated file must be Git ignored: ${name}`);
            const current = await witness(path.join(owner.registration.worktree_path, name), name);
            if (!current || current.sha256 !== selected.sha256 || current.bytes !== selected.bytes)
                throw new Error(`Generated producer evidence differs from live file: ${name}`);
            observed.add(key(name));
            files.push(current);
        }
        const history = await this.generations(owner);
        if (history.some(event => event.scope === selection.scope && event.revision === selection.revision && event.generationId !== selection.generationId)) {
            throw new Error('Two generated output generations claim the same signed scope revision.');
        }
        await withReadOnlyGit(() => this.verifyOwner(binding, owner, assertOwner));
        const latest = await withReadOnlyGit(() => gitSnapshot(owner.registration.worktree_path));
        if (latest.head !== snapshot.head || latest.index !== snapshot.index)
            throw new Error('Compaction producer HEAD or index changed.');
        await putAuthorizedOnceExact(this.dataRoot, generationBucket, this.generationPrefix(owner) + selection.generationId, { schema: 1, owner, generationId: selection.generationId, revision: selection.revision, scope: selection.scope,
            producerSha256: selection.producerSha256, files });
    }
    async filePath(owner, name, worktrees) {
        const root = owner.registration.worktree_path, file = path.join(root, relative(name));
        if (!pathUnder(root, file) || otherWorktreeOwns(worktrees, root, file)) {
            throw new Error(`Compaction file overlaps another Git worktree: ${name}`);
        }
        if (protectedMetadata(name)) {
            throw new Error(`Compaction file overlaps protected metadata: ${name}`);
        }
        for (let cursor = path.dirname(file); !same(cursor, root); cursor = path.dirname(cursor)) {
            await directoryIdentity(cursor);
            if (await optionalStat(path.join(cursor, '.git')))
                throw new Error(`Compaction file overlaps nested repository metadata: ${name}`);
        }
        return file;
    }
    protectedPaths(binding, options) {
        return [...Object.values(binding.policy.artifactPaths ?? {}), ...(options.protectedPaths ?? [])].map(relative);
    }
    async selectable(binding, owner, options) {
        const active = new Set(options.activeGenerations ?? []), protection = this.protectedPaths(binding, options), history = await this.generations(owner);
        const highest = new Map(), byFile = new Map(), dependent = new Set();
        for (const item of history) {
            if (!highest.has(item.scope))
                highest.set(item.scope, item.revision);
            for (const file of item.files) {
                if (!byFile.has(key(file.path)))
                    byFile.set(key(file.path), item);
                if (active.has(item.generationId))
                    dependent.add(key(file.path));
            }
        }
        return (name) => {
            const candidate = byFile.get(key(name));
            if (!candidate || candidate.revision >= highest.get(candidate.scope) || dependent.has(key(name)) ||
                protection.some(p => nested(p, name) || nested(name, p)) || !scopeRoots(binding, candidate.scope).some(root => nested(root, name)))
                return;
            return candidate.files.find(file => key(file.path) === key(name));
        };
    }
    async inspect(binding, owner, options) {
        if (!Number.isSafeInteger(options.budgetBytes) || options.budgetBytes < 0)
            throw new Error('Compaction budget must be a non-negative safe integer in bytes.');
        const root = owner.registration.worktree_path, snapshot = await gitSnapshot(root), select = await this.selectable(binding, owner, options);
        const informational = [...(binding.policy.sourceManifestExcludes ?? []), ...(binding.inventoryRoots ?? [])].map(relative);
        const roots = [...new Set([...scopeRoots(binding), ...informational])].sort((a, b) => a.length - b.length || a.localeCompare(b));
        const inventoryRoots = roots.filter((source, index) => !roots.slice(0, index).some(parent => nested(parent, source)));
        const items = [], candidates = [];
        const hardlinks = new Set();
        let entries = 0, cloneProbes = 0, complete = true;
        async function add(target, name) {
            if (++entries > maxEntries) {
                complete = false;
                return;
            }
            const info = await optionalStat(target);
            if (!info)
                return;
            if (info.isSymbolicLink() || info.size > BigInt(Number.MAX_SAFE_INTEGER)) {
                items.push({ path: name, bytes: 0, disposition: 'retained', reason: 'unmeasured unsafe entry' });
                complete = false;
                return;
            }
            if (info.isDirectory()) {
                if (!same(target, root) && (snapshot.worktrees.some(other => same(other, target)) || await optionalStat(path.join(target, '.git')))) {
                    if (options.measureNestedClone && cloneProbes < maxCloneProbes) {
                        cloneProbes++;
                        const measured = await options.measureNestedClone(target, { maxEntries: maxCloneEntries }).catch(error => ({
                            bytes: null, complete: false, reason: `Managed temporary clone could not be verified: ${error.message}`,
                        }));
                        if (measured) {
                            const bytes = measured.bytes;
                            const valid = bytes !== null && Number.isSafeInteger(bytes) && bytes >= 0;
                            items.push({ path: name, bytes: valid ? bytes : 0, disposition: 'retained', reason: measured.reason });
                            if (!measured.complete || !valid)
                                complete = false;
                            return;
                        }
                    }
                    items.push({ path: name, bytes: 0, disposition: 'retained', reason: 'unmeasured nested repository or clone' });
                    complete = false;
                    return;
                }
                for await (const child of await opendir(target)) {
                    if (entries >= maxEntries) {
                        complete = false;
                        break;
                    }
                    if (guardedSegments.has(child.name.toLowerCase())) {
                        items.push({ path: `${name}/${child.name}`, bytes: 0, disposition: 'retained', reason: 'unmeasured protected metadata' });
                        complete = false;
                        continue;
                    }
                    await add(path.join(target, child.name), `${name}/${child.name}`);
                }
                return;
            }
            const shared = info.nlink > 1n && info.ino ? `${info.dev}:${info.ino}` : undefined;
            if (shared && hardlinks.has(shared)) {
                items.push({ path: name, bytes: 0, disposition: 'retained', reason: 'hardlinked alias already accounted for' });
                return;
            }
            if (shared)
                hardlinks.add(shared);
            const bytes = Number(info.size), selection = select(name);
            if (info.isFile() && info.nlink === 1n && !isTracked(snapshot.tracked, name) && selection &&
                info.dev.toString() === selection.dev && info.ino.toString() === selection.ino && bytes === selection.bytes &&
                !otherWorktreeOwns(snapshot.worktrees, root, target) && await ignored(root, name)) {
                if (digest(await witness(target, name) ?? null) === digest(selection)) {
                    items.push({ path: name, bytes, disposition: 'reclaimable', reason: 'verified superseded generated output' });
                    candidates.push(selection);
                    return;
                }
            }
            items.push({ path: name, bytes, disposition: 'retained', reason: 'current, protected, or unverified output' });
        }
        for (const relativeRoot of inventoryRoots) {
            const absolute = path.join(root, relativeRoot);
            let safe = !protectedMetadata(relativeRoot);
            for (let parent = path.dirname(absolute); !same(parent, root); parent = path.dirname(parent)) {
                const meta = await optionalStat(parent);
                if (meta?.isSymbolicLink()) {
                    safe = false;
                    break;
                }
            }
            if (safe)
                await add(absolute, relativeRoot);
            else {
                complete = false;
                items.push({ path: relativeRoot, bytes: 0, disposition: 'retained', reason: 'unmeasured protected or linked path' });
            }
        }
        for (const pending of await this.pending(owner.registration.common_git_dir)) {
            const { id, plan } = pending;
            if (digest(plan.owner) !== digest(owner))
                continue;
            const custody = await optionalRecord(this.dataRoot, custodyBucket, id);
            if (!custody)
                continue;
            const quarantine = path.join(owner.registration.git_dir, 'captain-compaction', plan.nonce);
            const exact = await directoryIdentity(quarantine).catch(() => undefined);
            if (!exact || digest(custody) !== digest({ schema: 1, plan: id, directory: exact })) {
                complete = false;
                continue;
            }
            for (const file of plan.files) {
                const held = await optionalStat(path.join(quarantine, rawHash(file.path)));
                if (!held)
                    continue;
                const identity = held.isFile() && held.nlink === 1n && held.dev.toString() === file.dev && held.ino.toString() === file.ino &&
                    held.size === BigInt(file.bytes) && held.mtimeNs.toString() === file.mtimeNs;
                if (!identity)
                    complete = false;
                items.push({ path: file.path, bytes: identity ? file.bytes : 0, disposition: 'retained', reason: 'interrupted compaction custody' });
            }
        }
        const retainedBytes = items.filter(item => item.disposition === 'retained').reduce((total, item) => total + item.bytes, 0);
        const reclaimableBytes = candidates.reduce((total, item) => total + item.bytes, 0);
        if (!Number.isSafeInteger(retainedBytes + reclaimableBytes))
            throw new Error('Compaction accounting exceeds the safe integer range.');
        const report = { retainedBytes, reclaimableBytes, budgetBytes: options.budgetBytes,
            overBudgetBytes: Math.max(0, retainedBytes + reclaimableBytes - options.budgetBytes), complete, measurement: 'logical', allocatedBytes: null, items };
        return { report, candidates };
    }
    async inventory(binding, options) {
        return withReadOnlyGit(async () => (await this.inspect(binding, await this.binding(binding), options)).report);
    }
    async pending(commonGitDir) {
        const result = [];
        const bucket = planNamespace(commonGitDir);
        for (const entry of await names(this.dataRoot, bucket)) {
            const id = entry.slice(0, -5);
            if (!entry.endsWith('.json') || !shaPattern.test(id))
                continue;
            const completed = await optionalRecord(this.dataRoot, completionBucket, id);
            if (completed && digest(completed) !== digest({ schema: 1, plan: id }))
                throw new Error('Compaction completion binding is invalid.');
            if (completed)
                continue;
            const plan = await readAuthorizedReadOnly(this.dataRoot, bucket, id);
            if (plan.schema !== 1 || digest(plan) !== id || !/^[0-9a-f]{32}$/.test(plan.nonce) ||
                !plan.files.length || plan.files.length > maxJournalFiles)
                throw new Error('Compaction journal binding is invalid.');
            if (!same(plan.owner.registration.common_git_dir, commonGitDir))
                throw new Error('Compaction journal belongs to a different repository.');
            result.push({ id, plan });
        }
        return result;
    }
    async pendingOperations(commonGitDir) {
        return (await this.pending(commonGitDir)).map(({ id, plan: { owner } }) => ({
            id, ownerId: owner.ownerId, worktreePath: owner.registration.worktree_path,
        }));
    }
    async pendingOwners(commonGitDir) {
        const owners = new Map();
        for (const { ownerId, worktreePath } of await this.pendingOperations(commonGitDir)) {
            owners.set(`${ownerId}\0${key(worktreePath)}`, { ownerId, worktreePath });
        }
        return [...owners.values()];
    }
    async ensureQuarantine(id, plan) {
        const container = path.join(plan.owner.registration.git_dir, 'captain-compaction');
        const directory = path.join(container, plan.nonce);
        const custody = await optionalRecord(this.dataRoot, custodyBucket, id);
        if (!custody) {
            for (const component of [container, directory]) {
                try {
                    await mkdir(component, { mode: 0o700 });
                }
                catch (error) {
                    if (error?.code !== 'EEXIST')
                        throw error;
                }
                const physical = await directoryIdentity(component);
                if (physical.dev !== plan.owner.administration.dev)
                    throw new Error('Compaction quarantine crosses the Git administration device.');
            }
            if ((await readdir(directory)).length)
                throw new Error('Unsigned compaction custody contains existing files.');
            await putAuthorizedOnceExact(this.dataRoot, custodyBucket, id, { schema: 1, plan: id, directory: await directoryIdentity(directory) });
        }
        if (!await optionalStat(directory))
            throw new Error(`Signed compaction quarantine is missing: ${directory}`);
        const identity = await directoryIdentity(directory);
        if (custody && digest(custody) !== digest({ schema: 1, plan: id, directory: identity })) {
            throw new Error(`Signed compaction quarantine changed: ${directory}`);
        }
        const allowed = new Set(plan.files.map(file => rawHash(file.path)));
        for (const file of await readdir(directory)) {
            if (!allowed.has(file))
                throw new Error(`Compaction quarantine has an unexpected entry: ${file}`);
        }
        return { directory, identity };
    }
    archiveRequest(owner, files, request) {
        if (!same(owner.registration.common_git_dir, request.commonGitDir) || !same(owner.registration.worktree_path, request.sourceWorktree) ||
            !request.artifacts.length || request.artifacts.some(artifact => !files.some(file => file.path === artifact.relative &&
            file.sha256 === artifact.sha256 && file.bytes === artifact.bytes))) {
            throw new Error('Compaction archive must bind the exact selected source and historical generated files.');
        }
        return { ...request, controlRoots: [...new Set([...request.controlRoots, this.dataRoot])] };
    }
    async stopAt(hook) {
        try {
            await this.hooks?.[hook]?.();
        }
        catch (error) {
            throw new CompactionInterrupted(error instanceof Error ? error.message : String(error), { cause: error });
        }
    }
    async apply(binding, options, assertOwner, pending) {
        const { id, plan } = pending, { owner } = plan, root = owner.registration.worktree_path;
        let recoveredBytes = 0;
        try {
            await this.verifyOwner(binding, owner, assertOwner);
            if (plan.referenceArchive) {
                const receipt = await optionalRecord(this.dataRoot, archiveBucket, id);
                if (receipt && (receipt.schema !== 1 || receipt.plan !== id || !shaPattern.test(receipt.manifestSha256))) {
                    throw new Error('Compaction archive receipt is invalid.');
                }
                // The publisher verifies the immutable archive, including the source identity when it still exists.
                const publication = await publishReferenceArchive(plan.referenceArchive);
                const signed = { schema: 1, plan: id, manifestSha256: publication.manifestSha256 };
                if (receipt && digest(receipt) !== digest(signed))
                    throw new Error('Compaction archive publication changed.');
                await putAuthorizedOnceExact(this.dataRoot, archiveBucket, id, signed);
            }
            const { directory: quarantine, identity: quarantineIdentity } = await this.ensureQuarantine(id, plan);
            for (const file of plan.files) {
                const receiptId = `${id}-${rawHash(file.path)}`;
                const expected = { schema: 1, plan: id, file };
                const [moved, removed] = await Promise.all([
                    optionalRecord(this.dataRoot, moveBucket, receiptId),
                    optionalRecord(this.dataRoot, removalBucket, receiptId),
                ]);
                if ((moved && digest(moved) !== digest(expected)) || (removed && (!moved || digest(removed) !== digest(expected)))) {
                    throw new Error(`Compaction custody receipt diverged: ${file.path}`);
                }
                const held = path.join(quarantine, rawHash(file.path));
                if (removed) {
                    if (await optionalStat(held))
                        throw new Error(`A retired quarantine path was unexpectedly reused: ${file.path}`);
                    recoveredBytes += file.bytes;
                    continue;
                }
                // A signed move followed by an absent private path proves an interrupted unlink, even if the live path was reused.
                if (moved && !await optionalStat(held)) {
                    await this.verifyOwner(binding, owner, assertOwner);
                    if (digest(await directoryIdentity(quarantine)) !== digest(quarantineIdentity))
                        throw new Error('Compaction quarantine changed.');
                    await putAuthorizedOnceExact(this.dataRoot, removalBucket, receiptId, expected);
                    recoveredBytes += file.bytes;
                    continue;
                }
                const choice = await this.selectable(binding, owner, options);
                if (digest(choice(file.path) ?? null) !== digest(file))
                    throw new Error(`Generated file is current, protected, or no longer authorized: ${file.path}`);
                const snapshot = await gitSnapshot(root);
                const original = await this.filePath(owner, file.path, snapshot.worktrees);
                if (isTracked(snapshot.tracked, file.path) || !await ignored(root, file.path)) {
                    throw new Error(`Generated file became tracked or is no longer ignored: ${file.path}`);
                }
                const revalidate = async () => {
                    await this.verifyOwner(binding, owner, assertOwner);
                    const latest = await gitSnapshot(root);
                    if (latest.head !== snapshot.head || latest.index !== snapshot.index || digest(latest.worktrees) !== digest(snapshot.worktrees) ||
                        !await ignored(root, file.path) || digest(await directoryIdentity(quarantine)) !== digest(quarantineIdentity)) {
                        throw new Error(`Git or quarantine changed during compaction: ${file.path}`);
                    }
                    await this.filePath(owner, file.path, latest.worktrees);
                };
                if (!await optionalStat(held)) {
                    if (file.dev !== quarantineIdentity.dev || digest(await witness(original, file.path) ?? null) !== digest(file)) {
                        throw new Error(`Exact source is missing or changed without a signed move receipt: ${file.path}`);
                    }
                    await revalidate();
                    if (await optionalStat(held) || digest(await witness(original, file.path) ?? null) !== digest(file)) {
                        throw new Error(`Source or its quarantine destination changed before transfer: ${file.path}`);
                    }
                    await rename(original, held);
                    await this.stopAt('afterQuarantine');
                }
                const quarantined = await witness(held, file.path).catch(error => {
                    throw new Error(`Unable to verify compaction custody for ${file.path}. Inspect ${held} before retrying.`, { cause: error });
                });
                if (digest(quarantined ?? null) !== digest(file)) {
                    // A concurrent writer may have replaced the source immediately before rename. Preserve those bytes in either location.
                    if (!await optionalStat(original)) {
                        await revalidate();
                        await link(held, original).catch(error => { if (error.code !== 'EEXIST')
                            throw error; });
                    }
                    throw new Error(`Quarantine contents differ from the signed source. Inspect ${held} before retrying.`);
                }
                await putAuthorizedOnceExact(this.dataRoot, moveBucket, receiptId, expected);
                await revalidate();
                if (digest(await witness(held, file.path) ?? null) !== digest(file))
                    throw new Error(`Quarantined bytes changed: ${file.path}`);
                await unlink(held);
                await this.stopAt('afterUnlink');
                if (await optionalStat(held))
                    throw new Error(`Quarantined path was replaced during unlink: ${file.path}`);
                await putAuthorizedOnceExact(this.dataRoot, removalBucket, receiptId, expected);
                recoveredBytes += file.bytes;
            }
            await this.verifyOwner(binding, owner, assertOwner);
            if (digest(await directoryIdentity(quarantine)) !== digest(quarantineIdentity))
                throw new Error('Compaction quarantine changed.');
            await putAuthorizedOnceExact(this.dataRoot, completionBucket, id, { schema: 1, plan: id });
            await rmdir(quarantine).catch(() => { });
            return { id, state: 'complete', recoveredBytes };
        }
        catch (error) {
            if (error instanceof CompactionInterrupted)
                throw error;
            return { id, state: 'blocked', recoveredBytes: 0, reason: error instanceof Error ? error.message : String(error) };
        }
    }
    async compact(binding, options, assertOwner) {
        return withReadOnlyGit(async () => {
            const owner = await this.binding(binding);
            await this.verifyOwner(binding, owner, assertOwner);
            const operations = [];
            const outstanding = (await this.pending(owner.registration.common_git_dir)).filter(({ plan }) => plan.owner.ownerId === owner.ownerId && same(plan.owner.registration.worktree_path, owner.registration.worktree_path));
            for (const pending of outstanding)
                operations.push(await this.apply(binding, options, assertOwner, pending));
            let { report, candidates } = await this.inspect(binding, owner, options);
            if (!options.recoveryOnly && report.overBudgetBytes > 0 && candidates.length && operations.every(operation => operation.state === 'complete')) {
                const files = [];
                let plannedBytes = 0;
                for (const candidate of candidates.sort((a, b) => b.bytes - a.bytes || a.path.localeCompare(b.path))) {
                    if (files.length >= maxJournalFiles || plannedBytes >= report.overBudgetBytes)
                        break;
                    files.push(candidate);
                    plannedBytes += candidate.bytes;
                }
                const plan = { schema: 1, owner, nonce: randomUUID().replaceAll('-', ''), files };
                const reference = options.referenceArchive ?? await options.referenceFor?.(files.map(({ path, sha256, bytes }) => ({ path, sha256, bytes })));
                if (reference)
                    plan.referenceArchive = this.archiveRequest(owner, files, reference);
                const id = digest(plan);
                await this.verifyOwner(binding, owner, assertOwner);
                await putAuthorizedOnceExact(this.dataRoot, planNamespace(owner.registration.common_git_dir), id, plan);
                operations.push(await this.apply(binding, options, assertOwner, { id, plan }));
                ({ report } = await this.inspect(binding, owner, options));
            }
            return { ...report, recoveredBytes: operations.reduce((total, operation) => total + operation.recoveredBytes, 0), operations };
        });
    }
}
