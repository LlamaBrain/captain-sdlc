import { createHash, randomUUID } from "node:crypto";
import os from "node:os";
import { lstat, readFile, readdir, realpath } from "node:fs/promises";
import path from "node:path";
import { acquireAuthorizedLease, putAuthorizedOnceExact, readAuthorized, readAuthorizedReadOnly, readAuthorizedLease, readAuthorizedLeaseSnapshotReadOnly, readAuthorizedLeaseStateReadOnly, releaseAuthorizedLease, releaseAuthorizedLeaseAtGeneration } from "./authority.js";
import { BookkeepingFinalizationStore } from "./bookkeeping-finalization.js";
import { LifecycleStore } from "./lifecycle.js";
import { applyPreparedCommit, assertSafeGitAttributesAtCommit, assertSafeGitAttributesInWorktree, assertWorktreeBinding, bookkeepingHistoryValid, captureJournalInputManifest, commitAtomic, gateRunner, git, loadPolicy, prepareMerge, reconcilePreparedCommit, reconcilePreparedMerge, repositoryIdentity, sourceState, sourceManifestExcludingJournal } from "./workspace.js";
import { cleanupRegisteredWorktrees, readWorktreeCleanupCompletion, retainedWorktreeHead } from "./worktree-cleanup.js";
import { readWorktreeRegistration, storageRegistrationId } from "./worktree-storage.js";
import { prepareScopeOutputs } from "./output-retention.js";
import { primaryRepositoryRoot } from "./workspace.js";
import { containsIgnoredStrays, parkMergeStrays, remainingStrayPath, restoreMergeStrays, snapshotMergeStrays } from "./merge-strays.js";
import { captureMergeLeaseGeneration, closedGenerationState, readMergeLeaseClosure, recordMergeLeaseClosure } from "./merge-lease-closure.js";
import { applyLfsFastForward, assertVisibleFastForwardIndex, prepareLfsFastForward } from "./git-lfs-fastforward.js";
import { applyLfsMerge, assertJournalTrackedStatus, prepareLfsMerge } from "./git-lfs-merge.js";
import { listIndexedLfs } from "./git-safe-status.js";
import { verifyLfsObject } from "./lfs.js";
/** Context is attached only after Prep has established its caller-owned signed record. */
export class MergeWorkflowError extends Error {
    merge_id;
    constructor(merge_id, cause) {
        super(cause instanceof Error ? cause.message : String(cause), { cause });
        this.merge_id = merge_id;
        this.name = "MergeWorkflowError";
    }
}
const hash = (text) => createHash("sha256").update(text).digest("hex");
const digest = (value) => hash(JSON.stringify(value));
const samePath = (left, right) => process.platform === "win32" ? path.resolve(left).toLowerCase() === path.resolve(right).toLowerCase() : path.resolve(left) === path.resolve(right);
const safeId = (id) => { if (!/^[a-zA-Z0-9_-]+$/.test(id))
    throw new Error("unsafe merge id"); return id; };
const relativePath = (value) => { if (!value || value.includes("\0") || path.isAbsolute(value) || /(^|[\\/])\.\.([\\/]|$)/.test(value))
    throw new Error("dependency input must use a safe repository-relative path"); return value.replaceAll("\\", "/"); };
const resourceId = (common, branch) => hash(`${path.resolve(common)}\0refs/heads/${branch}`.toLowerCase());
/** Independent integration ledger. Signed candidates may append intermediate phase evidence; prior proof is retained. */
export class MergeWorkflowStore {
    dataRoot;
    runner;
    activeOperations = new Set();
    constructor(dataRoot, runner = gateRunner) {
        this.dataRoot = dataRoot;
        this.runner = runner;
    }
    async fastForwardCheckpoint(_phase) { }
    async lfsMergeCheckpoint(_phase) { }
    async diagnose(args) {
        this.session(args.session_id);
        const source = await readOnlyBinding(args.source_worktree), target = await readOnlyBinding(args.target_worktree, args.target_branch, source.commonGitDir);
        if (samePath(source.topLevel, target.topLevel) || source.branch === target.branch)
            throw new Error("merge diagnosis requires distinct source and target worktree/branch bindings");
        const revisions = await directoryNames(path.join(this.dataRoot, "merge-revisions")), watermarks = await directoryNames(path.join(this.dataRoot, "merge-watermarks"));
        const ids = [...new Set([...revisions, ...watermarks].map(name => /^([A-Za-z0-9_-]+)-[0-9]+\.json$/.exec(name)?.[1]).filter((id) => Boolean(id)))].sort();
        const operations = [];
        for (const id of ids) {
            const record = await this.readForDiagnosis(id, revisions, watermarks);
            if (record.session_id !== args.session_id || !samePath(record.source_worktree, source.topLevel) || !samePath(record.target_worktree, target.topLevel) || record.target_branch !== args.target_branch)
                continue;
            for (const [stored, actual] of [[record.source_binding, source], [record.target_binding, target]]) {
                if (!stored || stored.branch !== actual.branch || !samePath(stored.topLevel, actual.topLevel) || !samePath(stored.commonGitDir, actual.commonGitDir) || !samePath(stored.gitDir, actual.gitDir) || !/^[0-9a-f]{40,64}$/i.test(stored.head))
                    throw new Error("signed merge Git/worktree binding diverged");
                if (await git(["--no-optional-locks", "rev-parse", "--verify", `${stored.head}^{commit}`], actual.topLevel) !== stored.head)
                    throw new Error("signed merge commit binding diverged");
            }
            operations.push({ merge_id: record.merge_id, revision: record.revision, state: record.state, source_worktree: record.source_worktree, target_worktree: record.target_worktree, target_branch: record.target_branch, source_head: record.source_binding.head, target_head: record.target_binding.head });
        }
        const lease = await readAuthorizedLeaseStateReadOnly(this.dataRoot, resourceId(target.commonGitDir, target.branch));
        let target_lease = { state: "absent" };
        if (lease) {
            const payload = lease.payload;
            target_lease = { state: lease.state, intent_id: safeId(payload.intentId), ...(typeof payload.operation === "string" ? { operation: payload.operation } : {}), owner: this.leaseOwnerStatus(payload).owner, session_match: typeof payload.sessionId !== "string" || !payload.sessionId.trim() ? "unknown" : payload.sessionId === args.session_id ? "same" : "other" };
        }
        return { read_only: true, captain_green: false, operations, target_lease };
    }
    async prep(args) {
        this.session(args.session_id);
        const mergeId = safeId(args.merge_id ?? `merge-${randomUUID()}`);
        let durableMergeId;
        try {
            return await this.lock(mergeId, args.session_id, async (assertOperation, activity) => {
                let record;
                if (args.merge_id) {
                    record = await this.read(mergeId);
                    this.match(record, args);
                }
                else {
                    const sourceRoot = path.resolve(args.source_worktree), targetRoot = path.resolve(args.target_worktree);
                    if (samePath(sourceRoot, targetRoot))
                        throw new Error("Merge Prep needs distinct source and target worktrees");
                    const source = await assertWorktreeBinding(sourceRoot), target = await assertWorktreeBinding(targetRoot, args.target_branch, source.commonGitDir);
                    if (source.branch === target.branch)
                        throw new Error("source and target branches must differ");
                    await assertNoOperation(sourceRoot);
                    await assertNoOperation(targetRoot);
                    await repositoryIdentity(sourceRoot);
                    await repositoryIdentity(targetRoot);
                    const policy = await loadPolicy(sourceRoot, source.head), mergePolicyText = await committedFile(sourceRoot, source.head, ".captain-sdlc/merge-policy.json"), mergePolicy = JSON.parse(mergePolicyText ?? '{"schema_version":1,"strictness":"low"}');
                    if (mergePolicy.schema_version !== 1 || !["low", "standard", "strict"].includes(mergePolicy.strictness))
                        throw new Error("trusted merge policy must configure schema_version 1 and low, standard, or strict");
                    const scopes = mergePolicy.strictness === "low" ? ["build"] : ["build", "ticket", "feature-smoke", "affected-regression", ...(mergePolicy.strictness === "strict" ? ["super-smoke"] : [])];
                    for (const scope of scopes)
                        if (!policy.commands[scope])
                            throw new Error(`trusted merge policy is missing ${scope} command`);
                    await assertOperation();
                    record = await this.initial({ schema_version: 1, merge_id: mergeId, revision: 0, session_id: args.session_id, state: "preparing", source_worktree: sourceRoot, target_worktree: targetRoot, target_branch: args.target_branch, source_binding: source, target_binding: target, captured_policy: policy, policy_sha256: digest({ policy, mergePolicyText }), strictness: mergePolicy.strictness, scopes, conflicts: [], gates: [] });
                }
                durableMergeId = record.merge_id;
                if (record.state === "merged")
                    return this.output(record);
                record = await this.finalizeSelected(record, args.finalization, assertOperation);
                return this.resources(record, activity, async (assertResources, sourceHasUnfinishedRun) => {
                    const assertAuthority = async () => { await assertOperation(); await assertResources(); };
                    const update = (next) => this.update(next, assertAuthority);
                    record = await this.advanceBookkeepingTarget(record, assertAuthority);
                    if (record.state === "preparing" && !record.prepared_merge && !record.prepared_commit && !record.ready_inputs && !record.attempted_inputs) {
                        record = await this.parkInitialStrays(record, assertAuthority, sourceHasUnfinishedRun);
                    }
                    await this.bindings(record, false);
                    await assertNoOperation(record.target_worktree);
                    await this.assertTargetLfsCompatibility(record);
                    if (record.lfs_merge)
                        return this.output(await this.resumeLfsMerge(record, assertAuthority));
                    let recoveredCommit = false;
                    if (record.prepared_commit) {
                        if (args.commit && digest(args.commit) !== digest(record.prepared_commit_request))
                            throw new Error("prepared integration commit recovery must use the same signed commit request");
                        const currentHead = await git(["rev-parse", "HEAD"], record.source_worktree);
                        if (currentHead === record.prepared_commit.candidate) {
                            await assertAuthority();
                            await reconcilePreparedCommit(record.source_worktree, record.prepared_commit, record.source_binding.branch, record.source_binding.commonGitDir, record.source_binding.gitDir);
                        }
                        else if (currentHead === record.prepared_commit.preCommitHead) {
                            const prepared = record.prepared_commit;
                            await applyPreparedCommit(record.source_worktree, prepared, record.source_binding.branch, record.source_binding.commonGitDir, record.source_binding.gitDir, async (candidate) => { await assertAuthority(); await this.bindings(record, false); if (digest((await this.read(record.merge_id)).prepared_commit) !== digest(candidate))
                                throw new Error("signed integration commit recovery authority changed"); });
                        }
                        else
                            throw new Error("prepared commit recovery found diverged source HEAD");
                        record = await update({ ...record, prepared_commit: undefined, prepared_commit_request: undefined, prepared_merge: undefined, state: "preparing", conflicts: [] });
                        recoveredCommit = true;
                    }
                    if (record.prepared_merge && !await optionalGit(["rev-parse", "--verify", "MERGE_HEAD"], record.source_worktree)) {
                        await assertAuthority();
                        await reconcilePreparedMerge(record.source_worktree, record.prepared_merge);
                        record = await update({ ...record, prepared_merge: undefined, state: "preparing" });
                    }
                    if (record.prepared_merge) {
                        const mergeHead = await optionalGit(["rev-parse", "--verify", "MERGE_HEAD"], record.source_worktree), head = await git(["rev-parse", "HEAD"], record.source_worktree);
                        if (mergeHead !== record.prepared_merge.targetOid || head !== record.prepared_merge.preMergeHead)
                            throw new Error("source no longer matches the signed pending merge; recover that operation before another prep");
                        await assertNoOperation(record.source_worktree, true);
                        if (args.commit) {
                            const pending = record.prepared_merge;
                            await assertAuthority();
                            await commitAtomic(record.source_worktree, args.commit.paths, args.commit.subject, args.commit.task_outcome, args.commit.task_id, record.captured_policy.commit, [pending], record.source_binding.branch, record.source_binding.commonGitDir, pending.preMergeHead, record.source_binding.gitDir, async (prepared) => { record = await update({ ...record, prepared_commit: prepared, prepared_commit_request: args.commit }); }, async () => { record = await update({ ...record, prepared_commit: undefined, prepared_commit_request: undefined }); }, undefined, async (prepared) => { const latest = await this.read(record.merge_id); if (digest(latest.prepared_commit) !== digest(prepared))
                                throw new Error("signed integration commit authority changed"); await this.bindings(record, false); await assertAuthority(); });
                            record = await update({ ...record, prepared_commit: undefined, prepared_commit_request: undefined, prepared_merge: undefined, state: "preparing", conflicts: [] });
                        }
                        else {
                            const conflicts = lines(await git(["diff", "--name-only", "--diff-filter=U"], record.source_worktree));
                            record = await update({ ...record, state: conflicts.length ? "needs_resolution" : "needs_commit", conflicts });
                            return this.output(record);
                        }
                    }
                    else if (args.commit && !recoveredCommit)
                        throw new Error("Merge Prep commit metadata is only valid for its signed pending target merge");
                    await assertNoOperation(record.source_worktree);
                    await assertWorktreeBinding(record.source_worktree, record.source_binding.branch, record.source_binding.commonGitDir, undefined, true, record.source_binding.gitDir);
                    await this.reconcileOwnedImplementation(record, assertAuthority);
                    if (!await ancestor(record.target_binding.head, await git(["rev-parse", "HEAD"], record.source_worktree), record.source_worktree)) {
                        const currentHead = await git(["rev-parse", "HEAD"], record.source_worktree);
                        const sourceLfs = await assertSafeGitAttributesAtCommit(record.source_worktree, currentHead);
                        const targetLfs = await assertSafeGitAttributesAtCommit(record.target_worktree, record.target_binding.head);
                        if (sourceLfs || targetLfs) {
                            await assertSafeGitAttributesInWorktree(record.source_worktree, [".gitattributes"]);
                            await assertSafeGitAttributesInWorktree(record.target_worktree, [".gitattributes"]);
                            const before = await sourceManifestExcludingJournal(record.source_worktree, record.captured_policy, []);
                            const plan = await prepareLfsMerge(record.source_worktree, record.source_binding.branch, currentHead, record.target_binding.head, git, candidate => assertSafeGitAttributesAtCommit(record.source_worktree, candidate));
                            await assertSafeGitAttributesInWorktree(record.source_worktree, [".gitattributes"]);
                            await assertSafeGitAttributesInWorktree(record.target_worktree, [".gitattributes"]);
                            plan.input_manifest = await sourceManifestExcludingJournal(record.source_worktree, record.captured_policy, plan.transition.changes.map(change => change.path));
                            if (before !== await sourceManifestExcludingJournal(record.source_worktree, record.captured_policy, []))
                                throw new Error("source inputs changed during LFS merge planning");
                            await assertAuthority();
                            await this.bindings(record, false);
                            await assertNoOperation(record.source_worktree);
                            await assertWorktreeBinding(record.source_worktree, record.source_binding.branch, record.source_binding.commonGitDir, currentHead, true, record.source_binding.gitDir);
                            const id = `lfs-merge-${randomUUID()}`;
                            await putAuthorizedOnceExact(this.dataRoot, "lfs-merge-plans", id, plan);
                            const prepared = { preMergeHead: currentHead, targetOid: record.target_binding.head, strategy: "ort", operationToken: mergeId };
                            record = await this.update({ ...record, state: "preparing", prepared_merge: prepared, lfs_merge: { id, sha256: digest(plan) }, ...(record.ready_inputs ? {} : { ready_inputs: undefined, integration_inputs: undefined, gates: [] }) }, assertAuthority);
                            await this.lfsMergeCheckpoint("prepared");
                            return this.output(await this.resumeLfsMerge(record, assertAuthority));
                        }
                        const result = await prepareMerge(record.source_worktree, record.target_binding.head, "ort", async (prepared) => { record = await update({ ...record, state: "preparing", prepared_merge: prepared, ...(record.ready_inputs ? {} : { ready_inputs: undefined, integration_inputs: undefined, gates: [] }) }); }, async () => { record = await update({ ...record, prepared_merge: undefined, state: "failed", failure: "target merge preparation was rejected" }); }, record.source_binding.branch, record.source_binding.commonGitDir, currentHead, record.source_binding.gitDir, undefined, mergeId, async (prepared) => { await this.bindings(record, false); const latest = await this.read(mergeId); if (digest(latest.prepared_merge) !== digest(prepared))
                            throw new Error("signed target merge authority changed"); await assertAuthority(); });
                        record = await update({ ...record, state: result.status === "conflicts" ? "needs_resolution" : "needs_commit", conflicts: result.conflicts });
                        return this.output(record);
                    }
                    const inputs = await captureInputs(record.source_worktree, record.captured_policy, record.target_binding.head);
                    if (record.ready_inputs) {
                        const retained = await this.associateBookkeepingInputs(record, inputs);
                        if (retained) {
                            const ready = { ...retained, state: "ready", failure: undefined };
                            if (digest(ready) !== digest(record))
                                record = await update(ready);
                            await this.assertReady(record);
                            return this.output(record, true);
                        }
                    }
                    if (record.state === "failed" && digest(inputs) === digest(record.attempted_inputs))
                        throw new Error("failed prep inputs are unchanged; repair a relevant source or dependency input before retrying");
                    record = await update({ ...record, state: "verifying", ready_inputs: undefined, integration_inputs: undefined, attempted_inputs: inputs, gates: [], failure: undefined });
                    try {
                        await git(["diff", "--check", record.target_binding.head, inputs.source.head], record.source_worktree);
                        for (const scope of record.scopes) {
                            await assertAuthority();
                            await this.bindings(record, false);
                            await this.assertInputs(record, inputs);
                            await assertAuthority();
                            await prepareScopeOutputs(record.source_worktree, record.captured_policy, scope);
                            await assertAuthority();
                            const command = record.captured_policy.commands[scope], result = await this.runner(command, record.source_worktree);
                            record = await update({ ...record, gates: [...record.gates, { scope, commandSha256: hash(command), exitCode: result.exitCode, stdoutSha256: hash(result.stdout), stderrSha256: hash(result.stderr) }] });
                            if (result.exitCode !== 0)
                                throw new Error(`${scope} merge prep gate failed (exit ${result.exitCode})`);
                            await assertAuthority();
                            await this.bindings(record, false);
                            await this.assertInputs(record, inputs);
                        }
                        record = await update({ ...record, state: "ready", ready_inputs: inputs });
                        return this.output(record, true);
                    }
                    catch (error) {
                        record = await update({ ...record, state: "failed", ready_inputs: undefined, failure: error.message });
                        return this.output(record, false);
                    }
                });
            });
        }
        catch (error) {
            if (durableMergeId)
                throw new MergeWorkflowError(durableMergeId, error);
            throw error;
        }
    }
    /** Recover an older signed Prep candidate without trusting caller-supplied source evidence. */
    async reconcileImplementation(args) {
        this.session(args.session_id);
        safeId(args.merge_id);
        safeId(args.intent_id);
        return this.lock(args.merge_id, args.session_id, async (assertOperation, activity) => {
            const record = await this.read(args.merge_id);
            this.match(record, args);
            return this.resources(record, activity, async (assertResources) => {
                const assertAuthority = async () => { await assertOperation(); await assertResources(); };
                await assertNoOperation(record.source_worktree);
                await assertNoOperation(record.target_worktree);
                const targetHead = await git(["rev-parse", "HEAD"], record.target_worktree);
                await this.bindings(record, Boolean(this.deliveryInputs(record) && targetHead === this.deliveryInputs(record).source.head));
                const implementation = await this.reconcileOwnedImplementation(record, assertAuthority, args.intent_id);
                if (!implementation)
                    throw new Error("no exact signed merge candidate belongs to this implementation owner");
                return { merge_id: record.merge_id, implementation, captain_green: false };
            });
        });
    }
    async reconcileOwnedImplementation(record, assertAuthority, intentId) {
        const lifecycle = new LifecycleStore(this.dataRoot, this.runner, sourceState);
        const owners = (await lifecycle.doctor()).activeRuns.filter(owner => samePath(owner.worktreePath, record.source_worktree));
        if (owners.length > 1 || owners.some(owner => owner.sessionId !== record.session_id))
            throw new Error("source implementation session owner mismatch");
        const owner = owners[0];
        if (!owner || intentId && owner.intentId !== intentId) {
            if (intentId)
                throw new Error("signed merge does not belong to the selected implementation intent");
            return undefined;
        }
        // Standalone readiness must not advance or reinterpret an unfinished proof phase.
        if (owner.phase !== "implement" || owner.status !== "running") {
            if (intentId)
                throw new Error(`merge reconciliation requires an implement/running owner; found ${owner.phase}/${owner.status}`);
            return undefined;
        }
        const head = await git(["rev-parse", "HEAD"], record.source_worktree);
        // read() authenticates the complete revision/watermark chain before selecting a candidate.
        const verified = await this.read(record.merge_id);
        if (verified.revision !== record.revision || digest(verified) !== digest(record))
            throw new Error("signed merge changed before lifecycle reconciliation");
        let candidate;
        for (let revision = record.revision; revision >= 0; revision--) {
            const historical = await readAuthorized(this.dataRoot, "merge-revisions", `${record.merge_id}-${revision}`);
            if (historical.prepared_commit?.candidate === head && historical.prepared_merge && historical.prepared_commit_request) {
                candidate = historical;
                break;
            }
        }
        if (!candidate) {
            if (intentId)
                throw new Error("source HEAD is not an exact authenticated signed Prep candidate");
            return undefined;
        }
        await assertAuthority();
        return lifecycle.recordMergeIntegration(owner.intentId, record.merge_id, candidate.revision, assertAuthority);
    }
    async back(args) {
        this.session(args.session_id);
        safeId(args.merge_id);
        return this.lock(args.merge_id, args.session_id, async (assertOperation, activity) => {
            let record = await this.read(args.merge_id);
            this.match(record, args);
            if (!["ready", "integrating", "merged"].includes(record.state) || !record.ready_inputs)
                throw new Error("Merge Back requires a successful current ready Merge Prep");
            if (record.state === "merged") {
                await this.assertHistoricalMerge(record);
                if (record.temporary_stashes?.some(stash => stash.state !== "restored")) {
                    record = await this.resources(record, activity, async (assertResources) => this.restoreParkedStrays(record, async () => {
                        await assertOperation();
                        await assertResources();
                    }), true);
                }
                if (record.cleanup?.removed_worktrees.length && record.cleanup.retained_worktrees.length === 0) {
                    await this.closeCompletedActivity(record, activity, assertOperation);
                    return this.output(record, true);
                }
                return this.cleanupMergedChain(record, activity, assertOperation);
            }
            record = await this.finalizeSelected(record, args.finalization, assertOperation);
            record = await this.resources(record, activity, async (assertResources) => {
                const assertAuthority = async () => { await assertOperation(); await assertResources(); };
                await assertAuthority();
                if (record.state !== "merged") {
                    const inputs = await captureInputs(record.source_worktree, record.captured_policy, record.target_binding.head);
                    const retained = await this.associateBookkeepingInputs(record, inputs);
                    if (!retained)
                        throw new Error("merge prep product or dependency inputs changed; readiness is stale; continue the same Merge Prep");
                    if (digest(retained) !== digest(record))
                        record = await this.update(retained, assertAuthority);
                }
                const targetHead = await git(["rev-parse", "HEAD"], record.target_worktree), sourceHead = this.deliveryInputs(record).source.head;
                if (record.lfs_fast_forward) {
                    if (record.state !== "integrating")
                        throw new Error("signed Git LFS fast-forward has an invalid merge state");
                    if (!record.ready_inputs || record.gates.length !== record.scopes.length || record.gates.some((gate, index) => gate.exitCode !== 0 || gate.scope !== record.scopes[index] || gate.commandSha256 !== hash(record.captured_policy.commands[gate.scope])))
                        throw new Error("signed Merge Prep has no complete ready gate receipt");
                    await assertWorktreeBinding(record.source_worktree, record.source_binding.branch, record.source_binding.commonGitDir, undefined, false, record.source_binding.gitDir);
                    const plan = await readAuthorized(this.dataRoot, "lfs-fastforward-plans", record.lfs_fast_forward.id);
                    if (digest(plan) !== record.lfs_fast_forward.sha256 || !samePath(plan.root, record.target_worktree) || !samePath(plan.git_dir, record.target_binding.gitDir) || !samePath(plan.common_git_dir, record.target_binding.commonGitDir) || plan.branch !== record.target_branch || plan.old_head !== record.target_binding.head || plan.new_head !== sourceHead)
                        throw new Error("signed Git LFS fast-forward plan binding diverged");
                    const planReference = digest(record.lfs_fast_forward);
                    const authorize = async () => { await assertOperation(); await assertResources(); const current = await this.read(record.merge_id); if (current.state !== "integrating" || digest(current.lfs_fast_forward) !== planReference)
                        throw new Error("signed Git LFS fast-forward authority changed"); };
                    const validateInputs = async () => this.validateLfsFastForwardInputs(record, plan);
                    await applyLfsFastForward(plan, git, authorize, phase => this.fastForwardCheckpoint(phase), validateInputs);
                    await this.assertReady(record, true);
                    record = await this.update({ ...record, state: "merged", integrated_head: sourceHead }, assertAuthority);
                    return this.restoreParkedStrays(record, assertAuthority);
                }
                await this.assertReady(record, targetHead === sourceHead);
                if (targetHead !== sourceHead) {
                    const hasLfs = await assertSafeGitAttributesAtCommit(record.target_worktree, record.target_binding.head) || await assertSafeGitAttributesAtCommit(record.source_worktree, sourceHead);
                    if (hasLfs) {
                        await assertAuthority();
                        await this.assertReady(record);
                        const targetBefore = await sourceManifestExcludingJournal(record.target_worktree, record.captured_policy, []);
                        const plan = await prepareLfsFastForward(record.target_worktree, record.target_branch, record.target_binding.head, sourceHead, git);
                        await this.fastForwardCheckpoint("planned");
                        plan.input_manifest = await sourceManifestExcludingJournal(record.target_worktree, record.captured_policy, plan.changes.map(change => change.path));
                        if (targetBefore !== await sourceManifestExcludingJournal(record.target_worktree, record.captured_policy, []))
                            throw new Error("target inputs changed during Git LFS fast-forward planning");
                        await assertAuthority();
                        await this.assertReady(record);
                        await assertVisibleFastForwardIndex(record.target_worktree, git);
                        const id = `lfs-ff-${randomUUID()}`;
                        await putAuthorizedOnceExact(this.dataRoot, "lfs-fastforward-plans", id, plan);
                        record = await this.update({ ...record, state: "integrating", lfs_fast_forward: { id, sha256: digest(plan) } }, assertAuthority);
                        await this.fastForwardCheckpoint("prepared");
                        const planReference = digest(record.lfs_fast_forward);
                        const authorize = async () => { await assertAuthority(); const current = await this.read(record.merge_id); if (current.state !== "integrating" || digest(current.lfs_fast_forward) !== planReference)
                            throw new Error("signed Git LFS fast-forward authority changed"); };
                        const validateInputs = async () => this.validateLfsFastForwardInputs(record, plan);
                        await applyLfsFastForward(plan, git, authorize, phase => this.fastForwardCheckpoint(phase), validateInputs);
                        await this.assertReady(record, true);
                        record = await this.update({ ...record, state: "merged", integrated_head: sourceHead }, assertAuthority);
                        return this.restoreParkedStrays(record, assertAuthority);
                    }
                    record = await this.update({ ...record, state: "integrating" }, assertAuthority);
                    await this.assertReady(record);
                    await assertAuthority();
                    // git() isolates hooks, external configuration, filters and ambient Git redirection.
                    await git(["merge", "--ff-only", sourceHead], record.target_worktree);
                    await this.assertReady(record, true);
                }
                record = await this.update({ ...record, state: "merged", integrated_head: sourceHead }, assertAuthority);
                return this.restoreParkedStrays(record, assertAuthority);
            }, true);
            // Source claims are released before independent cleanup. Back retains the target
            // generation until its terminal checkpoint so an interrupted release is recoverable.
            return this.cleanupMergedChain(record, activity, assertOperation);
        });
    }
    async status(args) {
        this.session(args.session_id);
        const record = await this.read(safeId(args.merge_id));
        this.match(record, args);
        const operation_lease = await this.operationLeaseStatus(record);
        if (record.state === "merged") {
            try {
                await this.assertHistoricalMerge(record);
                return { ...this.output(record, true), operation_lease };
            }
            catch (error) {
                return { ...this.output(record, false), stale_reason: error.message, operation_lease };
            }
        }
        if (["ready", "integrating", "merged"].includes(record.state)) {
            try {
                await this.assertReady(record, await git(["rev-parse", "HEAD"], record.target_worktree) === this.deliveryInputs(record)?.source.head);
                return { ...this.output(record, true), operation_lease };
            }
            catch (error) {
                return { ...this.output(record, false), stale_reason: error.message, operation_lease };
            }
        }
        return { ...this.output(record, false), operation_lease };
    }
    async assertHistoricalMerge(record) {
        const source = this.deliveryInputs(record)?.source;
        if (!source || record.integrated_head !== source.head || record.gates.length !== record.scopes.length ||
            record.gates.some((gate, index) => gate.exitCode !== 0 || gate.scope !== record.scopes[index] || gate.commandSha256 !== hash(record.captured_policy.commands[gate.scope])))
            throw new Error("signed merged operation has no complete integration proof");
        const lookup = await this.historicalRepository(record);
        const targetHead = await git(["rev-parse", "--verify", `refs/heads/${record.target_branch}^{commit}`], lookup);
        if (!await ancestor(source.head, targetHead, lookup))
            throw new Error("integrated commit is no longer retained by the target");
        for (const root of record.cleanup?.removed_worktrees ?? []) {
            const registration = await readWorktreeRegistration(this.dataRoot, record.target_binding.commonGitDir, root);
            if (!registration)
                throw new Error("removed worktree creation record is missing");
            const completionHead = record.cleanup?.removed_heads?.[root] ?? (samePath(root, record.source_worktree) ? source.head : await this.cleanedHead(record, root));
            if (!completionHead || !await readWorktreeCleanupCompletion(this.dataRoot, registration, completionHead))
                throw new Error("removed worktree has no authenticated proof retention receipt");
        }
    }
    async historicalRepository(record) {
        try {
            await lstat(record.target_worktree);
            await assertWorktreeBinding(record.target_worktree, record.target_branch, record.target_binding.commonGitDir, undefined, false, record.target_binding.gitDir);
            return record.target_worktree;
        }
        catch (error) {
            if (error.code !== "ENOENT")
                throw error;
            const registration = await readWorktreeRegistration(this.dataRoot, record.target_binding.commonGitDir, record.target_worktree);
            if (!registration || registration.branch !== record.target_branch || !samePath(registration.git_dir, record.target_binding.gitDir))
                throw new Error("historical merge target is missing without its registered identity");
            const retained = await retainedWorktreeHead(this.dataRoot, registration);
            if (!retained)
                throw new Error("historical merge target has no authenticated cleanup receipt");
            const primary = await primaryRepositoryRoot(registration.project_root, registration.common_git_dir);
            const branchHead = await git(["rev-parse", "--verify", `refs/heads/${record.target_branch}^{commit}`], primary);
            if (!await ancestor(retained, branchHead, primary))
                throw new Error("retired merge target branch lost its retained head");
            return primary;
        }
    }
    async cleanedHead(record, root) {
        const candidates = await this.cleanupCandidates(record);
        return candidates.find(candidate => samePath(candidate.registration.worktree_path, root))?.head;
    }
    async compactEvidence(record) {
        const selected = [];
        for (const [role, relative] of Object.entries(record.captured_policy.artifactPaths ?? {})) {
            if (role === "build") {
                if (/\.(json|jsonl|xml|txt|log|md)$/i.test(relative))
                    selected.push(relative);
                continue;
            }
            const required = role === "smoke" && record.scopes.includes("feature-smoke") || role === "visual" && record.captured_policy.visualRequired;
            if (required)
                selected.push(relative);
            else {
                try {
                    await lstat(path.join(record.source_worktree, relative));
                    selected.push(relative);
                }
                catch (error) {
                    if (error.code !== "ENOENT")
                        throw error;
                }
            }
        }
        return selected;
    }
    async cleanupCandidates(record) {
        const common = record.source_binding.commonGitDir, candidates = new Map();
        const add = async (root, head, evidencePaths = [], outputRoots = []) => {
            const registration = await readWorktreeRegistration(this.dataRoot, common, root);
            if (!registration)
                return;
            const key = storageRegistrationId(common, root), existing = candidates.get(key);
            if (existing && existing.head !== head && !samePath(root, record.source_worktree))
                existing.retentionReason = "predecessor has conflicting completed heads; preserve its ambiguous checkout";
            if (!existing)
                candidates.set(key, { registration, head, evidencePaths, outputRoots });
        };
        await add(record.source_worktree, this.deliveryInputs(record).source.head, await this.compactEvidence(record), Object.values(record.captured_policy.outputRetention?.roots ?? {}).flat());
        if (!candidates.size)
            return [];
        const names = await directoryNames(path.join(this.dataRoot, "merge-revisions"));
        const ids = [...new Set(names.map(name => /^(.*)-0\.json$/.exec(name)?.[1]).filter((id) => Boolean(id)))];
        const merged = [], stashWorktrees = new Map();
        for (const id of ids) {
            const previous = await this.read(id);
            if (!samePath(previous.source_binding.commonGitDir, common))
                continue;
            if (previous.state === "merged")
                merged.push(previous);
            for (const stash of previous.temporary_stashes ?? []) {
                const worktree = stash.side === "source" ? previous.source_worktree : previous.target_worktree;
                const key = storageRegistrationId(common, worktree);
                const prior = stashWorktrees.get(key) ?? [];
                prior.push(stash);
                stashWorktrees.set(key, prior);
            }
        }
        const lookup = await this.historicalRepository(record);
        for (let index = 0; index < candidates.size; index++) {
            if (candidates.size > 256)
                throw new Error("worktree chain exceeds the bounded cleanup graph");
            const candidate = [...candidates.values()][index], parent = candidate.registration.parent_worktree;
            if (parent) {
                const registration = await readWorktreeRegistration(this.dataRoot, common, parent.worktree_path);
                if (!registration || storageRegistrationId(common, parent.worktree_path) !== parent.registration_id || registration.branch !== parent.branch || !samePath(registration.git_dir, parent.git_dir))
                    throw new Error("worktree predecessor registration diverged");
                await add(parent.worktree_path, parent.head);
            }
            for (const previous of merged)
                if (samePath(previous.target_worktree, candidate.registration.worktree_path)) {
                    const previousHead = previous.integrated_head;
                    if (previousHead && await ancestor(previousHead, candidate.head, lookup))
                        await add(previous.source_worktree, previousHead, await this.compactEvidence(previous), Object.values(previous.captured_policy.outputRetention?.roots ?? {}).flat());
                }
        }
        for (const [id, candidate] of candidates) {
            const stashes = stashWorktrees.get(id);
            if (!stashes)
                continue;
            if (stashes.some(stash => stash.state !== "restored")) {
                candidate.retentionReason = "worktree has an outstanding temporary Merge Prep stash";
            }
            else {
                const paths = [...new Set(stashes.flatMap(stash => stash.files.map(file => file.path)))];
                if (await containsIgnoredStrays(candidate.registration.worktree_path, paths)) {
                    candidate.retentionReason = "worktree contains restored local files that Git now ignores";
                }
            }
        }
        return [...candidates.values()];
    }
    async cleanupMergedChain(record, activity, assertOperation) {
        let cleanup;
        try {
            const candidates = await this.cleanupCandidates(record);
            cleanup = candidates.length ? await cleanupRegisteredWorktrees(this.dataRoot, await this.historicalRepository(record), candidates, assertOperation) :
                { removed_worktrees: [], retained_worktrees: [{ worktree: record.source_worktree, reason: "legacy or unregistered worktree; automatic cleanup applies only to new creation records" }] };
        }
        catch (error) {
            cleanup = { removed_worktrees: record.cleanup?.removed_worktrees ?? [], retained_worktrees: [{ worktree: record.source_worktree, reason: error.message }] };
        }
        await assertOperation();
        if (digest(cleanup) !== digest(record.cleanup ?? null))
            record = await this.update({ ...record, cleanup }, assertOperation);
        await this.closeCompletedActivity(record, activity, assertOperation);
        return this.output(record, true);
    }
    async closeCompletedActivity(record, activity, assertOperation) {
        if (record.state !== "merged" || !record.cleanup || record.temporary_stashes?.some(stash => stash.state !== "restored"))
            return;
        if (Object.values(record.finalization_requests ?? {}).some(pending => !record.finalizations?.some(receipt => receipt.finalization_id === pending.selection.finalization_id)))
            return;
        if (digest(await this.read(record.merge_id)) !== digest(record))
            throw new Error("merge changed before recording its completed activity");
        for (const { generation, token } of activity.deferredReleases) {
            const current = await captureMergeLeaseGeneration(this.dataRoot, generation.leaseId, record.merge_id, token);
            if (current.generation !== generation.generation)
                throw new Error("merge target lease changed before recording completed activity");
        }
        await assertOperation();
        await recordMergeLeaseClosure(this.dataRoot, activity.token, { schemaVersion: 1,
            mergeId: record.merge_id, sessionId: record.session_id, mergeRevision: record.revision, mergeSha256: digest(record),
            operation: activity.operation, resources: activity.resources });
    }
    async operationLeaseStatus(record) {
        const leaseId = hash(`merge-operation\0${record.merge_id}`), operation = await readAuthorizedLeaseSnapshotReadOnly(this.dataRoot, leaseId);
        if (!operation)
            return { state: "absent" };
        const lease = operation.payload;
        this.assertMergeLease(lease, record.merge_id, record.session_id, "integration");
        const { owner, reason } = this.leaseOwnerStatus(lease);
        const terminal = await this.completedActivity(record, leaseId, operation);
        if (operation.state === "released") {
            if (!terminal)
                return { state: "released", owner };
            const resources = await Promise.all(terminal.resources.map(async (resource) => closedGenerationState(resource, await readAuthorizedLeaseSnapshotReadOnly(this.dataRoot, resource.leaseId))));
            if (!resources.includes("held"))
                return { state: "released", owner };
        }
        const inProcess = this.activeOperations.has(leaseId);
        return {
            state: operation.state, owner,
            recovery: {
                next_tool: "captain_recover_merge_lease",
                args: { merge_id: record.merge_id, session_id: record.session_id, source_worktree: record.source_worktree, target_worktree: record.target_worktree, target_branch: record.target_branch, expected_revision: record.revision, expected_lease_token: lease.leaseToken },
                eligible: !inProcess && (Boolean(terminal) || owner.state === "stopped"),
                requires_owner_stop_verification: !terminal && owner.state === "legacy",
                reason: inProcess ? "merge operation is active in this process; recovery is refused"
                    : terminal ? "signed Merge Back completion covers this exact lease generation" : reason,
            },
        };
    }
    async recoverStaleLease(args) {
        this.session(args.session_id);
        safeId(args.merge_id);
        const leaseId = hash(`merge-operation\0${args.merge_id}`);
        if (this.activeOperations.has(leaseId))
            throw new Error("merge operation is active in this process and cannot be recovered");
        const record = await this.read(args.merge_id);
        this.match(record, args);
        if (record.revision !== args.expected_revision)
            throw new Error("signed merge revision changed; refresh status before recovery");
        const operation = await readAuthorizedLeaseSnapshotReadOnly(this.dataRoot, leaseId);
        if (!operation)
            throw new Error("signed merge operation lease history was not found");
        const lease = operation.payload;
        this.assertMergeLease(lease, args.merge_id, args.session_id, "integration");
        if (lease.leaseToken !== args.expected_lease_token)
            throw new Error("merge lease generation owner or token mismatch");
        const terminal = await this.completedActivity(record, leaseId, operation);
        if (terminal)
            return this.releaseCompletedActivity(record, terminal, lease.leaseToken);
        if (operation.state === "held") {
            if (this.activeOperations.has(leaseId))
                throw new Error("merge operation is active in this process and cannot be recovered");
        }
        this.assertLeaseOwnerStopped(lease, args.confirm_owner_stopped);
        const resources = [];
        const lifecycle = new LifecycleStore(this.dataRoot, this.runner), active = (await lifecycle.doctor()).activeRuns;
        if (active.some(owner => samePath(owner.worktreePath, record.target_worktree)))
            throw new Error("target worktree has an unfinished Captain owner; stale merge resources cannot be recovered");
        const sourceOwners = active.filter(owner => samePath(owner.worktreePath, record.source_worktree));
        if (sourceOwners.length > 1 || sourceOwners.some(owner => owner.sessionId !== record.session_id || owner.branch !== record.source_binding.branch))
            throw new Error("source Captain owner differs from the signed merge identity");
        for (const owner of sourceOwners) {
            const current = await lifecycle.status(owner.intentId);
            if (current.status !== "paused" || current.branch !== record.source_binding.branch || !samePath(current.commonGitDir, record.source_binding.commonGitDir) || !samePath(current.gitDir, record.source_binding.gitDir))
                throw new Error("source Captain owner must be paused and match the signed merge binding before stale integration resources can be recovered");
            const id = hash(`worktree-mutation\0${current.runId}`), fence = await this.readHeldLease(id);
            if (fence) {
                this.assertMergeLease(fence, args.merge_id, args.session_id, "integration-worktree");
                this.assertLeaseOwnerStopped(fence, args.confirm_owner_stopped);
                resources.push({ id, payload: fence });
            }
        }
        for (const binding of [record.source_binding, record.target_binding]) {
            const id = resourceId(binding.commonGitDir, binding.branch), existing = await this.readHeldLease(id);
            if (!existing)
                continue;
            if (existing.intentId === args.merge_id) {
                this.assertMergeLease(existing, args.merge_id, args.session_id, "integration-branch");
                if (!samePath(existing.commonGitDir, binding.commonGitDir) || existing.targetBranch !== binding.branch || existing.targetOid !== binding.head)
                    throw new Error("stale integration branch lease differs from the pinned merge binding");
                this.assertLeaseOwnerStopped(existing, args.confirm_owner_stopped);
                resources.push({ id, payload: existing });
            }
            else {
                const owner = sourceOwners.find(candidate => candidate.intentId === existing.intentId);
                if (binding !== record.source_binding || !owner)
                    throw new Error("a branch lease is owned by another Captain operation; preserve it");
                const fullOwner = await lifecycle.status(owner.intentId);
                if (fullOwner.sessionId !== args.session_id || !samePath(fullOwner.worktreePath, record.source_worktree) || fullOwner.branch !== binding.branch || fullOwner.leaseId !== id || fullOwner.leaseToken !== existing.leaseToken)
                    throw new Error("a branch lease is owned by another Captain operation; preserve it");
            }
        }
        const targetIntegrated = !!record.ready_inputs && await git(["rev-parse", "HEAD"], record.target_worktree) === record.ready_inputs.source.head;
        await this.bindings(record, targetIntegrated);
        const latest = await this.read(args.merge_id);
        this.match(latest, args);
        if (latest.revision !== args.expected_revision)
            throw new Error("signed merge revision changed during recovery; refresh status");
        for (const resource of resources)
            await releaseAuthorizedLease(this.dataRoot, resource.id, args.merge_id, resource.payload.leaseToken);
        if (operation.state === "held")
            await releaseAuthorizedLease(this.dataRoot, leaseId, args.merge_id, args.expected_lease_token);
        return { merge_id: args.merge_id, released: true, released_resource_leases: resources.length, merge_revision: args.expected_revision, resumed_operation: "reuse captain_merge_prep or captain_merge_back with the same merge_id" };
    }
    async completedActivity(record, leaseId, lease) {
        if (lease.legacy || record.state !== "merged")
            return;
        const closure = await readMergeLeaseClosure(this.dataRoot, lease.payload.leaseToken);
        if (!closure)
            return;
        if (closure.schemaVersion !== 1 || closure.mergeId !== record.merge_id || closure.sessionId !== record.session_id
            || closure.mergeRevision !== record.revision || closure.mergeSha256 !== digest(record)
            || !record.cleanup || record.temporary_stashes?.some(stash => stash.state !== "restored")
            || closure.operation.leaseId !== leaseId || closedGenerationState(closure.operation, lease) === "replacement"
            || new Set(closure.resources.map(resource => resource.leaseId)).size !== closure.resources.length
            || closure.resources.some(resource => resource.leaseId === leaseId))
            throw new Error("signed merge completion does not match the current operation or lease generation");
        return closure;
    }
    async releaseCompletedActivity(record, receipt, operationToken) {
        const resources = [];
        let preservedReplacements = 0;
        for (const generation of receipt.resources) {
            const lease = await readAuthorizedLeaseSnapshotReadOnly(this.dataRoot, generation.leaseId);
            const state = closedGenerationState(generation, lease);
            if (state === "replacement")
                preservedReplacements++;
            if (state !== "held")
                continue;
            if (!lease || lease.payload.intentId !== record.merge_id || lease.payload.sessionId !== record.session_id
                || lease.payload.mergeOperationToken !== operationToken
                || !["integration-branch", "integration-worktree"].some(operation => lease.payload.operation === operation))
                throw new Error("completed merge resource is outside its signed operation");
            resources.push({ generation, token: lease.payload.leaseToken });
        }
        const latest = await this.read(record.merge_id);
        if (digest(latest) !== digest(record) || this.activeOperations.has(receipt.operation.leaseId))
            throw new Error("merge changed during completed lease recovery; refresh status");
        await this.assertHistoricalMerge(latest);
        const operation = await readAuthorizedLeaseSnapshotReadOnly(this.dataRoot, receipt.operation.leaseId);
        if (!operation || operation.payload.leaseToken !== operationToken || !await this.completedActivity(latest, receipt.operation.leaseId, operation))
            throw new Error("completed merge operation generation changed; refresh status");
        for (const { generation, token } of resources)
            await releaseAuthorizedLeaseAtGeneration(this.dataRoot, generation.leaseId, record.merge_id, token, generation.revision, generation.generation);
        await releaseAuthorizedLeaseAtGeneration(this.dataRoot, receipt.operation.leaseId, record.merge_id, operationToken, receipt.operation.revision, receipt.operation.generation);
        return { merge_id: record.merge_id, released: true, released_resource_leases: resources.length,
            preserved_replacement_resources: preservedReplacements, merge_revision: record.revision, resumed_operation: "completed merge receipt retained" };
    }
    assertMergeLease(lease, id, session, operation) {
        if (lease.intentId !== id || lease.sessionId !== session || lease.operation !== operation || typeof lease.leaseToken !== "string")
            throw new Error("merge lease generation owner or operation mismatch");
    }
    assertLeaseOwnerStopped(lease, confirmed) {
        const { owner, reason } = this.leaseOwnerStatus(lease);
        if (owner.state === "stopped" || (owner.state === "legacy" && confirmed === true))
            return;
        throw new Error(reason);
    }
    leaseOwnerStatus(lease) {
        const metadata = { ...(typeof lease.ownerPid === "number" ? { pid: lease.ownerPid } : {}), ...(typeof lease.ownerHost === "string" ? { host: lease.ownerHost } : {}) };
        if (lease.ownerPid === undefined && lease.ownerHost === undefined)
            return { owner: { state: "legacy" }, reason: "legacy merge lease has no process metadata; independently verify and confirm that its owner is stopped" };
        if (!Number.isSafeInteger(lease.ownerPid) || lease.ownerPid <= 0 || typeof lease.ownerHost !== "string" || !lease.ownerHost.trim())
            return { owner: { ...metadata, state: "unknown" }, reason: "merge lease owner process metadata is invalid; recovery refused" };
        if (lease.ownerHost.toLowerCase() !== os.hostname().toLowerCase())
            return { owner: { ...metadata, state: "foreign_host" }, reason: "merge lease owner is on another host and cannot be verified locally" };
        try {
            process.kill(lease.ownerPid, 0);
        }
        catch (error) {
            if (error.code === "ESRCH")
                return { owner: { ...metadata, state: "stopped" }, reason: "merge lease owner process is stopped; owner verification permits recovery, which must still validate current worktree and resource bindings" };
            return { owner: { ...metadata, state: "unknown" }, reason: "merge lease owner process state is unknown; recovery refused" };
        }
        return { owner: { ...metadata, state: "live" }, reason: "merge lease owner process is still active; recovery refused" };
    }
    async readHeldLease(id) {
        try {
            return await readAuthorizedLease(this.dataRoot, id);
        }
        catch (error) {
            if (error.code === "ENOENT")
                return undefined;
            throw error;
        }
    }
    session(value) { if (!value?.trim())
        throw new Error("integration session_id is required"); }
    match(record, args) {
        if (record.session_id !== args.session_id)
            throw new Error("signed merge session ownership mismatch");
        if ((args.source_worktree && !samePath(record.source_worktree, args.source_worktree)) || (args.target_worktree && !samePath(record.target_worktree, args.target_worktree)) || (args.target_branch && record.target_branch !== args.target_branch))
            throw new Error("signed merge source/target identity does not match this request");
    }
    output(record, receipt_valid) { return { ...record, ...(receipt_valid === undefined ? {} : { receipt_valid }), captain_green: false }; }
    async bindings(record, targetIntegrated) {
        await assertWorktreeBinding(record.source_worktree, record.source_binding.branch, record.source_binding.commonGitDir, undefined, false, record.source_binding.gitDir);
        await assertWorktreeBinding(record.target_worktree, record.target_branch, record.target_binding.commonGitDir, targetIntegrated ? this.deliveryInputs(record)?.source.head : record.target_binding.head, true, record.target_binding.gitDir);
    }
    async validateLfsFastForwardInputs(record, plan) {
        await assertJournalTrackedStatus(record.target_worktree, git, plan.changes.map(change => change.path), record.captured_policy);
        const target = await captureJournalInputManifest(record.target_worktree, record.captured_policy, plan.changes.map(change => change.path));
        if (target.manifest !== plan.input_manifest)
            throw new Error("target inputs changed during Git LFS fast-forward");
        const source = await captureJournalInputManifest(record.source_worktree, record.captured_policy, []);
        await this.assertInputs(record, this.deliveryInputs(record));
        await source.revalidate();
        await target.revalidate();
    }
    async resumeLfsMerge(record, assertAuthority) {
        if (!record.lfs_merge || !record.prepared_merge)
            throw new Error("signed LFS merge has no prepared operation");
        const plan = await readAuthorized(this.dataRoot, "lfs-merge-plans", record.lfs_merge.id), transition = plan.transition;
        if (digest(plan) !== record.lfs_merge.sha256 || !samePath(transition.root, record.source_worktree) || !samePath(transition.git_dir, record.source_binding.gitDir) || !samePath(transition.common_git_dir, record.source_binding.commonGitDir) || transition.branch !== record.source_binding.branch || transition.old_head !== record.prepared_merge.preMergeHead || plan.target_head !== record.target_binding.head || plan.target_head !== record.prepared_merge.targetOid || record.prepared_merge.operationToken !== record.merge_id)
            throw new Error("signed LFS merge plan binding diverged");
        const reference = digest(record.lfs_merge), prepared = digest(record.prepared_merge);
        const authorize = async () => {
            await assertAuthority();
            await this.bindings(record, false);
            await assertNoOperation(record.target_worktree);
            await assertNoOperation(record.source_worktree, true);
            const latest = await this.read(record.merge_id);
            if (latest.state !== "preparing" || digest(latest.lfs_merge) !== reference || digest(latest.prepared_merge) !== prepared)
                throw new Error("signed LFS merge authority changed");
        };
        const validateInputs = async () => { await assertJournalTrackedStatus(record.source_worktree, git, [...transition.changes.map(change => change.path), ...plan.conflicts], record.captured_policy); const input = await captureJournalInputManifest(record.source_worktree, record.captured_policy, transition.changes.map(change => change.path)); if (input.manifest !== plan.input_manifest)
            throw new Error("source inputs changed during LFS merge recovery"); await input.revalidate(); };
        await applyLfsMerge(plan, git, authorize, phase => this.lfsMergeCheckpoint(phase), validateInputs);
        await authorize();
        return this.update({ ...record, lfs_merge: undefined, state: plan.conflicts.length ? "needs_resolution" : "needs_commit", conflicts: plan.conflicts }, assertAuthority);
    }
    async assertTargetLfsCompatibility(record) {
        const sourceHead = await git(["rev-parse", "--verify", "HEAD^{commit}"], record.source_worktree);
        const hasLfs = await assertSafeGitAttributesAtCommit(record.source_worktree, sourceHead) || await assertSafeGitAttributesAtCommit(record.target_worktree, record.target_binding.head);
        if (!hasLfs)
            return;
        try {
            await git(["config", "--get-all", "lfs.storage"], record.target_worktree);
        }
        catch (error) {
            if (error.code === 1)
                return;
            throw error;
        }
        throw new Error("explicit target lfs.storage is not supported by signed LFS readiness");
    }
    async assertInputs(record, expected) { await this.assertTargetLfsCompatibility(record); if (digest(await captureInputs(record.source_worktree, record.captured_policy, record.target_binding.head)) !== digest(expected))
        throw new Error("merge prep source or dependency inputs changed; readiness is stale"); }
    async assertReady(record, targetIntegrated = false) {
        if (!record.ready_inputs || record.gates.length !== record.scopes.length || record.gates.some((gate, index) => gate.exitCode !== 0 || gate.scope !== record.scopes[index] || gate.commandSha256 !== hash(record.captured_policy.commands[gate.scope])))
            throw new Error("signed Merge Prep has no complete ready gate receipt");
        await this.bindings(record, targetIntegrated);
        await assertNoOperation(record.source_worktree);
        await assertNoOperation(record.target_worktree);
        await this.assertInputs(record, this.deliveryInputs(record));
        if (!await ancestor(record.target_binding.head, this.deliveryInputs(record).source.head, record.source_worktree))
            throw new Error("prepared source no longer contains the pinned target");
    }
    deliveryInputs(record) { return record.integration_inputs ?? record.ready_inputs; }
    async parkInitialStrays(record, assertAuthority, sourceHasUnfinishedRun) {
        if (!record.temporary_stashes) {
            const stashes = [];
            for (const side of ["source", "target"]) {
                const worktree = record[`${side}_worktree`], original = record[`${side}_binding`];
                const binding = await assertWorktreeBinding(worktree, original.branch, original.commonGitDir, side === "target" ? original.head : undefined, false, original.gitDir);
                await assertNoOperation(worktree);
                const files = await snapshotMergeStrays(worktree);
                if (files.length) {
                    if (side === "source" && sourceHasUnfinishedRun)
                        throw new Error("Resolve untracked files in the unfinished source task before Merge Prep");
                    stashes.push({ side, head: binding.head, files, state: "parking", marker: "Captain merge " + record.merge_id + " " + side });
                }
            }
            if (!stashes.length)
                return record;
            await assertAuthority();
            record = await this.update({ ...record, temporary_stashes: stashes }, assertAuthority);
        }
        for (const stash of record.temporary_stashes) {
            if (stash.state !== "parking")
                continue;
            if (stash.side === "source" && sourceHasUnfinishedRun)
                throw new Error("Resolve untracked files in the unfinished source task before Merge Prep");
            const { side } = stash, worktree = record[`${side}_worktree`], binding = record[`${side}_binding`];
            await assertAuthority();
            await assertWorktreeBinding(worktree, binding.branch, binding.commonGitDir, stash.head, false, binding.gitDir);
            await assertNoOperation(worktree);
            await assertAuthority();
            const stash_oid = await parkMergeStrays(worktree, stash);
            await assertAuthority();
            const remaining = await remainingStrayPath(worktree, stash);
            if (remaining) {
                if (stash_oid !== stash.stash_oid)
                    record = await this.updateTemporaryStash(record, { ...stash, stash_oid }, assertAuthority);
                throw new Error("Temporary merge stash " + stash_oid + " is retained. Resolve the file still at " + JSON.stringify(remaining) + " in " + worktree + " before retrying");
            }
            record = await this.updateTemporaryStash(record, { ...stash, state: "parked", stash_oid }, assertAuthority);
        }
        return record;
    }
    async restoreParkedStrays(record, assertAuthority) {
        for (const stash of record.temporary_stashes ?? []) {
            if (stash.state === "restored")
                continue;
            const { side } = stash, worktree = record[`${side}_worktree`], binding = record[`${side}_binding`];
            const restored = { ...stash, state: "restored", failure: undefined };
            await assertAuthority();
            try {
                await assertWorktreeBinding(worktree, binding.branch, binding.commonGitDir, record.integrated_head, false, binding.gitDir);
                await assertNoOperation(worktree);
                await assertAuthority();
                await restoreMergeStrays(worktree, stash);
            }
            catch (error) {
                restored.state = "restore_blocked";
                restored.failure = error.message;
            }
            await assertAuthority();
            if (digest(stash) !== digest(restored))
                record = await this.updateTemporaryStash(record, restored, assertAuthority);
        }
        return record;
    }
    async updateTemporaryStash(record, updated, assertAuthority) {
        return this.update({ ...record, temporary_stashes: record.temporary_stashes.map(stash => stash.side === updated.side ? updated : stash) }, assertAuthority);
    }
    /** Rules captured by Prep can excuse records, never new product or dependency inputs. */
    async associateBookkeepingInputs(record, inputs) {
        const tested = record.ready_inputs;
        if (!tested)
            return undefined;
        const current = this.deliveryInputs(record);
        if (digest(inputs) === digest(current))
            return record;
        const policy = record.captured_policy.commit;
        if (!policy?.bookkeeping || !tested.source.productManifest || !inputs.source.productManifest ||
            tested.source.productManifest !== inputs.source.productManifest || tested.metadata !== inputs.metadata ||
            digest(tested.dependencies) !== digest(inputs.dependencies) || JSON.stringify(tested.lfs_objects) !== JSON.stringify(inputs.lfs_objects) || inputs.source.status ||
            digest([tested.source.branch, tested.source.commonGitDir, tested.source.gitDir, tested.source.topLevel]) !==
                digest([inputs.source.branch, inputs.source.commonGitDir, inputs.source.gitDir, inputs.source.topLevel]) ||
            !await bookkeepingHistoryValid(record.source_worktree, tested.source.head, inputs.source.head, policy))
            return undefined;
        return { ...record, integration_inputs: inputs, bookkeeping_extensions: [...(record.bookkeeping_extensions ?? []),
                { kind: "source", from_head: current.source.head, to_head: inputs.source.head }] };
    }
    async advanceBookkeepingTarget(record, assertAuthority) {
        const before = record.target_binding, actual = await assertWorktreeBinding(record.target_worktree, record.target_branch, before.commonGitDir, undefined, false, before.gitDir);
        if (actual.head === before.head)
            return record;
        const policy = record.captured_policy.commit;
        if (!policy?.bookkeeping || !await bookkeepingHistoryValid(record.target_worktree, before.head, actual.head, policy))
            throw new Error("pinned target changed beyond bookkeeping; start fresh Merge Prep for the product inputs");
        return this.update({ ...record, target_binding: actual, bookkeeping_extensions: [...(record.bookkeeping_extensions ?? []),
                { kind: "target", from_head: before.head, to_head: actual.head }] }, assertAuthority);
    }
    async finalizeSelected(record, requested, assertOperation) {
        if (!requested && !record.finalization_requests)
            return record;
        if (!record.captured_policy.commit?.bookkeeping)
            throw new Error("bookkeeping finalization requires captured captain.ignore opt-in");
        for (const side of ["source", "target"]) {
            const binding = side === "source" ? record.source_binding : record.target_binding;
            const worktree = side === "source" ? record.source_worktree : record.target_worktree;
            if (requested?.[side] || record.finalization_requests?.[side])
                await assertWorktreeBinding(worktree, binding.branch, binding.commonGitDir, undefined, false, binding.gitDir);
            let pending = record.finalization_requests?.[side];
            const selection = requested?.[side];
            if (pending && !selection && !record.finalizations?.some(receipt => receipt.finalization_id === pending.selection.finalization_id)
                && !await new BookkeepingFinalizationStore(this.dataRoot).hasStarted({ finalization_id: pending.selection.finalization_id, session_id: record.session_id, worktree })
                && await git(["rev-parse", "HEAD"], worktree) === pending.expected_head && !await git(["status", "--porcelain"], worktree)) {
                record = await this.retireFinalizationRequest(record, side, assertOperation);
                pending = undefined;
            }
            if (pending && selection && record.finalizations?.some(receipt => receipt.finalization_id === pending.selection.finalization_id)) {
                const worktree = side === "source" ? record.source_worktree : record.target_worktree;
                const dirty = Boolean(await git(["status", "--porcelain"], worktree));
                if (dirty && selection.finalization_id === pending.selection.finalization_id)
                    throw new Error("completed finalization id cannot consume new dirty records; omit the id for a new generation");
                if (dirty || selection.finalization_id && selection.finalization_id !== pending.selection.finalization_id)
                    pending = undefined;
            }
            if (pending && selection && digest({ ...selection, finalization_id: selection.finalization_id ?? pending.selection.finalization_id }) !== digest(pending.selection) &&
                !await new BookkeepingFinalizationStore(this.dataRoot).hasStarted({ finalization_id: pending.selection.finalization_id, session_id: record.session_id, worktree }))
                pending = undefined;
            if (pending && selection && (selection.finalization_id && selection.finalization_id !== pending.selection.finalization_id || digest({ ...selection, finalization_id: pending.selection.finalization_id }) !== digest(pending.selection)))
                throw new Error("merge finalization recovery requires the same signed selection");
            if (!pending && selection) {
                const worktree = side === "source" ? record.source_worktree : record.target_worktree;
                const actualHead = await git(["rev-parse", "HEAD"], worktree);
                const expected = side === "source" ? this.deliveryInputs(record)?.source.head : record.target_binding.head;
                if (expected && actualHead !== expected && !await bookkeepingHistoryValid(worktree, expected, actualHead, record.captured_policy.commit))
                    throw new Error("finalization cannot adopt changed product HEAD; continue Merge Prep");
                pending = { selection: { ...selection, finalization_id: selection.finalization_id ?? `finalization-${record.merge_id}-${side}-${record.revision}` }, expected_head: actualHead };
                record = await this.update({ ...record, finalization_requests: { ...record.finalization_requests, [side]: pending } }, assertOperation);
            }
            if (!pending || record.finalizations?.some(receipt => receipt.finalization_id === pending.selection.finalization_id))
                continue;
            await assertOperation();
            let receipt;
            try {
                receipt = await new BookkeepingFinalizationStore(this.dataRoot).finalize({ ...pending.selection,
                    session_id: record.session_id, worktree: side === "source" ? record.source_worktree : record.target_worktree }, { policy: record.captured_policy, expected_head: pending.expected_head, expected_binding: binding, assert_owner: assertOperation });
            }
            catch (error) {
                if (!await new BookkeepingFinalizationStore(this.dataRoot).hasStarted({ finalization_id: pending.selection.finalization_id, session_id: record.session_id, worktree })) {
                    record = await this.retireFinalizationRequest(record, side, assertOperation);
                }
                throw error;
            }
            await assertOperation();
            record = await this.update({ ...record, finalizations: [...(record.finalizations ?? []), receipt] }, assertOperation);
        }
        return record;
    }
    async retireFinalizationRequest(record, side, assertOperation) {
        const requests = { ...record.finalization_requests };
        delete requests[side];
        return this.update({ ...record, finalization_requests: Object.keys(requests).length ? requests : undefined }, assertOperation);
    }
    assertRecordContinuity(current, previous) {
        const identity = (r) => [r.session_id, r.source_worktree, r.target_worktree, r.target_branch,
            r.source_binding, { ...r.target_binding, head: undefined }, r.policy_sha256, r.captured_policy, r.strictness, r.scopes];
        if (digest(identity(current)) !== digest(identity(previous)))
            throw new Error("signed merge identity or policy changed between revisions");
        if (current.target_binding.head !== previous.target_binding.head) {
            const oldExtensions = previous.bookkeeping_extensions ?? [], newExtensions = current.bookkeeping_extensions ?? [];
            const extension = newExtensions.at(-1);
            if (!current.captured_policy.commit?.bookkeeping || newExtensions.length !== oldExtensions.length + 1 ||
                digest(newExtensions.slice(0, -1)) !== digest(oldExtensions) || extension?.kind !== "target" ||
                extension.from_head !== previous.target_binding.head || extension.to_head !== current.target_binding.head)
                throw new Error("signed target changed without a bookkeeping association");
        }
    }
    async lock(id, session, action) {
        const leaseId = hash(`merge-operation\0${id}`), leaseToken = randomUUID(), payload = { intentId: id, leaseToken, sessionId: session, operation: "integration", ownerPid: process.pid, ownerHost: os.hostname() };
        if (this.activeOperations.has(leaseId))
            throw new Error("merge operation is already active in this process");
        this.activeOperations.add(leaseId);
        try {
            await acquireAuthorizedLease(this.dataRoot, leaseId, payload);
            let activity;
            try {
                const operation = await captureMergeLeaseGeneration(this.dataRoot, leaseId, id, leaseToken);
                activity = { token: leaseToken, operation, resources: [], deferredReleases: [] };
                return await action(async () => {
                    const current = await captureMergeLeaseGeneration(this.dataRoot, leaseId, id, leaseToken);
                    if (current.generation !== operation.generation)
                        throw new Error("integration operation lease generation changed");
                }, activity);
            }
            finally {
                if (!activity)
                    await releaseAuthorizedLease(this.dataRoot, leaseId, id, leaseToken);
                else {
                    try {
                        for (const { generation, token } of activity.deferredReleases)
                            await this.releaseOwnGeneration(generation, id, token);
                    }
                    finally {
                        await this.releaseOwnGeneration(activity.operation, id, leaseToken);
                    }
                }
            }
        }
        finally {
            this.activeOperations.delete(leaseId);
        }
    }
    async releaseOwnGeneration(generation, owner, token) {
        const lease = await readAuthorizedLeaseSnapshotReadOnly(this.dataRoot, generation.leaseId);
        if (closedGenerationState(generation, lease) === "held")
            await releaseAuthorizedLeaseAtGeneration(this.dataRoot, generation.leaseId, owner, token, generation.revision, generation.generation);
    }
    async resources(record, activity, action, retainTargetThroughCleanup = false) {
        const held = [];
        const acquire = async (id, payload) => {
            await acquireAuthorizedLease(this.dataRoot, id, payload);
            const claim = { id, payload, borrowed: false };
            held.push(claim);
            claim.generation = await captureMergeLeaseGeneration(this.dataRoot, id, payload.intentId, payload.leaseToken);
            activity.resources.push(claim.generation);
        };
        try {
            const lifecycle = new LifecycleStore(this.dataRoot, this.runner), active = (await lifecycle.doctor()).activeRuns;
            if (active.some(owner => samePath(owner.worktreePath, record.target_worktree)))
                throw new Error("target worktree has an unfinished Captain owner; preserve that task before integrating");
            const sourceOwners = active.filter(owner => samePath(owner.worktreePath, record.source_worktree));
            if (sourceOwners.length > 1 || sourceOwners.some(owner => owner.sessionId !== record.session_id))
                throw new Error("source worktree belongs to another active Captain session owner");
            const reserveFence = async (owner) => {
                if (owner.sessionId !== record.session_id)
                    throw new Error("source Captain session ownership changed before its mutation fence");
                if (owner.branch !== record.source_binding.branch || !samePath(owner.commonGitDir, record.source_binding.commonGitDir) || !samePath(owner.gitDir, record.source_binding.gitDir))
                    throw new Error("source Captain owner Git binding diverged");
                const fenceId = hash(`worktree-mutation\0${owner.runId}`);
                if (held.some(lease => lease.id === fenceId))
                    return;
                const fence = { intentId: record.merge_id, leaseToken: randomUUID(), sessionId: record.session_id, operation: "integration-worktree", ownerPid: process.pid, ownerHost: os.hostname(), mergeOperationToken: activity.token };
                await acquire(fenceId, fence);
            };
            for (const owner of sourceOwners) {
                const run = await lifecycle.status(owner.intentId);
                if (run.accountedCommit || run.committedState?.status)
                    throw new Error("source task has an accounted Git write with an outstanding clean commit gate; complete a clean governed commit before merge readiness");
                await reserveFence(run);
            }
            for (const binding of [record.source_binding, record.target_binding].sort((a, b) => resourceId(a.commonGitDir, a.branch).localeCompare(resourceId(b.commonGitDir, b.branch)))) {
                const id = resourceId(binding.commonGitDir, binding.branch), payload = { intentId: record.merge_id, leaseToken: randomUUID(), sessionId: record.session_id, operation: "integration-branch", commonGitDir: binding.commonGitDir, targetBranch: binding.branch, targetOid: binding.head, ownerPid: process.pid, ownerHost: os.hostname(), mergeOperationToken: activity.token };
                let existing;
                try {
                    existing = await readAuthorizedLease(this.dataRoot, id);
                }
                catch (error) {
                    if (error.code !== "ENOENT")
                        throw error;
                }
                if (existing) {
                    if (binding.branch !== record.source_binding.branch)
                        throw new Error("target branch is already leased by another Captain operation");
                    const owner = await lifecycle.status(existing.intentId);
                    if (owner.sessionId !== record.session_id || !samePath(owner.worktreePath, record.source_worktree) || owner.branch !== binding.branch || owner.leaseId !== id || owner.leaseToken !== existing.leaseToken)
                        throw new Error("source branch lease belongs to another session or worktree owner");
                    held.push({ id, payload: existing, borrowed: true,
                        generation: await captureMergeLeaseGeneration(this.dataRoot, id, existing.intentId, existing.leaseToken) });
                    await reserveFence(owner);
                }
                else
                    await acquire(id, payload);
            }
            return await action(async () => {
                for (const lease of held) {
                    const current = await captureMergeLeaseGeneration(this.dataRoot, lease.id, lease.payload.intentId, lease.payload.leaseToken);
                    if (current.generation !== lease.generation?.generation)
                        throw new Error("source or target lease generation changed before integration mutation");
                }
            }, sourceOwners.length > 0);
        }
        finally {
            const targetId = retainTargetThroughCleanup ? resourceId(record.target_binding.commonGitDir, record.target_branch) : undefined;
            const releases = await Promise.allSettled(held.filter(lease => !lease.borrowed).map(async (lease) => {
                if (lease.id === targetId && lease.generation) {
                    activity.deferredReleases.push({ generation: lease.generation, token: lease.payload.leaseToken });
                }
                else if (lease.generation) {
                    await this.releaseOwnGeneration(lease.generation, lease.payload.intentId, lease.payload.leaseToken);
                }
                else {
                    await releaseAuthorizedLease(this.dataRoot, lease.id, lease.payload.intentId, lease.payload.leaseToken);
                }
            }));
            const failures = releases.filter(release => release.status === "rejected").map(release => release.reason);
            if (failures.length)
                throw new AggregateError(failures, "could not release every owned merge resource lease");
        }
    }
    async initial(record) {
        const stored = await putAuthorizedOnceExact(this.dataRoot, "merge-revisions", `${record.merge_id}-0`, { ...record, recorded_at: new Date().toISOString() });
        try {
            await this.watermark(stored);
            return stored;
        }
        catch (error) {
            throw new MergeWorkflowError(stored.merge_id, error);
        }
    }
    async update(record, assertAuthority) {
        const current = await this.read(record.merge_id);
        if (current.revision !== record.revision)
            throw new Error("signed merge workflow changed concurrently");
        const next = JSON.parse(JSON.stringify({ ...record, revision: current.revision + 1, previous_sha256: digest(current), recorded_at: new Date().toISOString() }));
        await assertAuthority();
        const stored = await putAuthorizedOnceExact(this.dataRoot, "merge-revisions", `${record.merge_id}-${next.revision}`, next);
        await this.watermark(stored);
        return stored;
    }
    async watermark(record) { await putAuthorizedOnceExact(this.dataRoot, "merge-watermarks", `${record.merge_id}-${record.revision}`, { merge_id: record.merge_id, revision: record.revision, sha256: digest(record) }); }
    /** Verify existing history and watermarks; never repair a checkpoint while diagnosing. */
    async readForDiagnosis(id, names, watermarkNames) {
        safeId(id);
        const expression = new RegExp(`^${id}-([0-9]+)\\.json$`), revisions = names.map(name => expression.exec(name)).filter(Boolean).map(match => Number(match[1])).sort((a, b) => a - b);
        if (!revisions.length)
            throw new Error("signed merge revision tail regressed behind its watermark");
        let previous;
        for (let index = 0; index < revisions.length; index++) {
            if (revisions[index] !== index)
                throw new Error("signed merge revision chain is not contiguous");
            const current = await readAuthorizedReadOnly(this.dataRoot, "merge-revisions", `${id}-${index}`);
            if (current.schema_version !== 1 || current.merge_id !== id || current.revision !== index || (previous ? current.previous_sha256 !== digest(previous) : current.previous_sha256 !== undefined))
                throw new Error("signed merge revision binding is invalid");
            if (typeof current.session_id !== "string" || !current.session_id.trim() || typeof current.source_worktree !== "string" || typeof current.target_worktree !== "string" || typeof current.target_branch !== "string" || !["preparing", "needs_resolution", "needs_commit", "verifying", "failed", "ready", "integrating", "merged"].includes(current.state))
                throw new Error("signed merge identity/state is invalid");
            if (previous)
                this.assertRecordContinuity(current, previous);
            if (!watermarkNames.includes(`${id}-${index}.json`))
                throw new Error("signed merge watermark is missing");
            const watermark = await readAuthorizedReadOnly(this.dataRoot, "merge-watermarks", `${id}-${index}`);
            if (watermark.merge_id !== id || watermark.revision !== index || watermark.sha256 !== digest(current))
                throw new Error("signed merge watermark binding is invalid");
            previous = current;
        }
        if (watermarkNames.some(name => { const match = expression.exec(name); return match && Number(match[1]) > previous.revision; }))
            throw new Error("signed merge revision tail regressed behind its monotonic watermark");
        return previous;
    }
    async read(id) {
        safeId(id);
        const expression = new RegExp(`^${id}-([0-9]+)\\.json$`), names = await readdir(path.join(this.dataRoot, "merge-revisions")), revisions = names.map(name => expression.exec(name)).filter(Boolean).map(match => Number(match[1])).sort((a, b) => a - b);
        if (!revisions.length)
            throw new Error("signed merge workflow was not found");
        let previous;
        for (let index = 0; index < revisions.length; index++) {
            if (revisions[index] !== index)
                throw new Error("signed merge revision chain is not contiguous");
            const current = await readAuthorized(this.dataRoot, "merge-revisions", `${id}-${index}`);
            if (current.schema_version !== 1 || current.merge_id !== id || current.revision !== index || (previous ? current.previous_sha256 !== digest(previous) : current.previous_sha256 !== undefined))
                throw new Error("signed merge revision binding is invalid");
            if (previous)
                this.assertRecordContinuity(current, previous);
            await this.watermark(current);
            previous = current;
        }
        const watermarkNames = await readdir(path.join(this.dataRoot, "merge-watermarks"));
        if (watermarkNames.some(name => { const match = expression.exec(name); return match && Number(match[1]) > previous.revision; }))
            throw new Error("signed merge revision tail regressed behind its monotonic watermark");
        return previous;
    }
}
const lines = (value) => value.split(/\r?\n/).filter(Boolean);
async function directoryNames(directory) { try {
    return await readdir(directory);
}
catch (error) {
    if (error.code === "ENOENT")
        return [];
    throw error;
} }
async function readOnlyBinding(worktree, expectedBranch, expectedCommonGitDir) {
    const owned = path.resolve(worktree), real = await realpath(owned);
    if (!samePath(real, owned))
        throw new Error("worktree path resolves through a reparse point");
    const readGit = (args) => git(["--no-optional-locks", ...args], owned);
    const topLevel = path.resolve(await readGit(["rev-parse", "--show-toplevel"]));
    if (!samePath(topLevel, owned))
        throw new Error("Git top-level does not match the requested worktree");
    const branch = await readGit(["symbolic-ref", "--quiet", "--short", "HEAD"]);
    if (!branch || (expectedBranch !== undefined && branch !== expectedBranch))
        throw new Error("worktree symbolic target branch binding diverged");
    const commonGitDir = path.resolve(await readGit(["rev-parse", "--path-format=absolute", "--git-common-dir"])), gitDir = path.resolve(await readGit(["rev-parse", "--path-format=absolute", "--git-dir"]));
    if (expectedCommonGitDir && !samePath(commonGitDir, expectedCommonGitDir))
        throw new Error("worktree common Git repository binding diverged");
    const head = await readGit(["rev-parse", "--verify", "HEAD^{commit}"]);
    if (head !== await readGit(["rev-parse", "--verify", `refs/heads/${branch}^{commit}`]))
        throw new Error("worktree branch ref binding diverged");
    return { branch, commonGitDir, gitDir, topLevel, head };
}
async function optionalGit(args, cwd) { try {
    return await git(args, cwd);
}
catch {
    return undefined;
} }
async function ancestor(before, after, cwd) { try {
    await git(["merge-base", "--is-ancestor", before, after], cwd);
    return true;
}
catch (error) {
    if (error.code === 1)
        return false;
    throw error;
} }
async function assertNoOperation(cwd, allowMerge = false) {
    for (const name of ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "REBASE_HEAD", "BISECT_START", "rebase-merge", "rebase-apply", "sequencer"]) {
        if (name === "MERGE_HEAD" && allowMerge)
            continue;
        const file = await git(["rev-parse", "--path-format=absolute", "--git-path", name], cwd);
        try {
            await lstat(file);
            throw new Error(`preexisting Git operation ${name} must be resolved by its owner`);
        }
        catch (error) {
            if (error.code !== "ENOENT")
                throw error;
        }
    }
}
async function committedFile(cwd, head, relative) {
    const listing = await git(["ls-tree", head, "--", relative], cwd);
    if (!listing)
        return undefined;
    if (!/^100(?:644|755) blob /.test(listing))
        throw new Error(`trusted merge input must be a regular tracked file: ${relative}`);
    const text = await git(["show", `${head}:${relative}`], cwd);
    if (Buffer.byteLength(text) > 1024 * 1024)
        throw new Error("trusted merge input exceeds bounded limit");
    return text;
}
function excluded(relative, policy) {
    const lower = relative.toLowerCase();
    return (policy.sourceManifestExcludes ?? []).some(item => lower === item.toLowerCase() || lower.startsWith(`${item.toLowerCase()}/`)) || (!relative.includes("/") && (policy.sourceManifestRootFileExcludes ?? []).some(item => item.startsWith("*.") ? lower.endsWith(item.slice(1).toLowerCase()) : lower === item.toLowerCase()));
}
async function metadataInputs(cwd, policy, volatilePaths) {
    const files = (await git(["ls-files", "--others", "-z", "--", ":(icase,glob)**/*.meta"], cwd)).split("\0").filter(relative => relative.toLowerCase().endsWith(".meta") && !excluded(relative, policy) && !volatilePaths.has(relative.toLowerCase())).sort(), values = [];
    for (const relative of files) {
        const info = await lstat(path.join(cwd, relative));
        if (info.isSymbolicLink() || !info.isFile())
            throw new Error(`dependency metadata must be a regular file: ${relative}`);
        values.push(`${relative}:${hash(await readFile(path.join(cwd, relative)))}`);
    }
    return digest(values);
}
async function contentDigest(root, volatile = [], sharedPackage = false) {
    const values = [];
    const generated = new Set(["library", "temp", "logs", "artifacts", "obj", "bin", "node_modules"]);
    async function walk(full, relative) {
        const info = await lstat(full);
        if (info.isSymbolicLink())
            throw new Error(`dependency input crosses a reparse point: ${full}`);
        if (volatile.includes(relative))
            return;
        if (info.isDirectory()) {
            for (const entry of (await readdir(full, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
                if (entry.name === ".git" || (sharedPackage && !relative && generated.has(entry.name.toLowerCase())))
                    continue;
                await walk(path.join(full, entry.name), relative ? `${relative}/${entry.name}` : entry.name);
            }
        }
        else if (info.isFile())
            values.push(`${relative}:${hash(await readFile(full))}`);
        else
            throw new Error(`dependency input is not a regular file or directory: ${full}`);
    }
    await walk(root, "");
    return { sha256: digest(values), file_count: values.length };
}
async function captureInputs(cwd, policy, targetHead) {
    const source = await sourceState(cwd, policy);
    if (source.status)
        throw new Error("merge prep source must be clean before verifying inputs");
    const dependencies = [], volatilePaths = new Set(), lockText = await committedFile(cwd, source.head, ".captain-sdlc/dependency-lock.json"), lock = lockText ? JSON.parse(lockText) : undefined;
    if (lock?.inputs !== undefined && !Array.isArray(lock.inputs))
        throw new Error("dependency lock inputs must be an array");
    for (const input of lock?.inputs ?? []) {
        const relative = relativePath(input.path), full = path.resolve(cwd, relative), volatile = (input.volatile_paths ?? []).map((item) => relativePath(item));
        for (const item of volatile)
            volatilePaths.add(`${relative}/${item}`.toLowerCase());
        if (!samePath(full, path.join(cwd, relative)) || path.relative(cwd, full).startsWith(".."))
            throw new Error("locked dependency escapes source worktree");
        if (!samePath(full, await realpath(full)))
            throw new Error(`locked dependency crosses a reparse point: ${relative}`);
        dependencies.push({ kind: "locked-input", path: relative, ...await contentDigest(full, volatile) });
    }
    const manifestText = await committedFile(cwd, source.head, "Packages/manifest.json");
    if (manifestText) {
        const manifest = JSON.parse(manifestText);
        for (const [name, spec] of Object.entries(manifest.dependencies ?? {}).sort(([a], [b]) => a.localeCompare(b))) {
            if (typeof spec !== "string" || !spec.startsWith("file:"))
                continue;
            const supplied = spec.slice(5);
            if (!supplied || supplied.includes("\0"))
                throw new Error(`local dependency path is invalid: ${name}`);
            const full = path.resolve(path.join(cwd, "Packages"), supplied), canonical = await realpath(full);
            if (!samePath(full, canonical))
                throw new Error(`local dependency path crosses a reparse point: ${name}`);
            const info = await lstat(full);
            let gitState;
            const normalize = (value) => value.toLowerCase().replace(/[^a-z0-9]/g, "");
            const expected = (lock?.local_packages ?? []).find((entry) => normalize(name).endsWith(normalize(entry.name)));
            let ownGit = false;
            if (info.isDirectory()) {
                try {
                    await lstat(path.join(full, ".git"));
                    ownGit = true;
                }
                catch (error) {
                    if (error.code !== "ENOENT")
                        throw error;
                }
            }
            if (ownGit) {
                if (!samePath(await git(["rev-parse", "--show-toplevel"], full), full))
                    throw new Error(`local package Git identity diverged: ${name}`);
                const head = await git(["rev-parse", "HEAD"], full);
                gitState = { head, tree: await git(["rev-parse", "HEAD^{tree}"], full), status: await git(["status", "--porcelain"], full), indexSha256: hash(await git(["ls-files", "--stage", "-z"], full)) };
                if (expected && expected.source_commit !== head)
                    throw new Error(`Pinned shared local-package revision diverged: ${name}`);
            }
            else if (expected)
                throw new Error(`cannot verify pinned local-package revision without its Git identity: ${name}`);
            dependencies.push({ kind: info.isDirectory() ? "local-package" : "local-archive", name, path: full, ...(gitState ? { git: gitState } : {}), ...await contentDigest(full, [], info.isDirectory()) });
        }
    }
    let lfsObjects = [];
    if (targetHead && await assertSafeGitAttributesAtCommit(cwd, source.head)) {
        try {
            await git(["config", "--get-all", "lfs.storage"], cwd);
            throw new Error("explicit lfs.storage is not supported by signed LFS evidence");
        }
        catch (error) {
            if (error.code !== 1)
                throw error;
        }
        const changed = new Set((await git(["diff", "--no-ext-diff", "--no-textconv", "--no-renames", "--name-only", "-z", targetHead, source.head, "--"], cwd)).split("\0").filter(Boolean));
        const attrsChanged = [...changed].some(name => path.posix.basename(name).toLowerCase() === ".gitattributes");
        const selected = (await listIndexedLfs(cwd, git)).filter(item => item.size > 0 && (attrsChanged || changed.has(item.path)));
        const unique = new Map();
        for (const item of selected) {
            const existing = unique.get(item.oid);
            if (existing && existing.size !== item.size)
                throw new Error("Git LFS object has inconsistent signed sizes");
            unique.set(item.oid, { oid: item.oid, size: item.size });
        }
        lfsObjects = [...unique.values()].sort((a, b) => a.oid.localeCompare(b.oid));
        const root = path.join(source.commonGitDir, "lfs", "objects");
        for (let i = 0; i < lfsObjects.length; i += 4)
            await Promise.all(lfsObjects.slice(i, i + 4).map(item => verifyLfsObject(root, item)));
    }
    const result = { source, metadata: await metadataInputs(cwd, policy, volatilePaths), dependencies, ...(lfsObjects.length ? { lfs_objects: lfsObjects } : {}) };
    const after = await sourceState(cwd, policy);
    if (digest(after) !== digest(source))
        throw new Error("source changed during merge input capture");
    return result;
}
