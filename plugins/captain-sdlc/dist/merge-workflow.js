import { createHash, randomBytes, randomUUID } from "node:crypto";
import os from "node:os";
import { reconcileWorker } from "./worker-integration.js";
import { lstat, mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { acquireAuthorizedLease, putAuthorizedOnceExact, readAuthorized, readAuthorizedReadOnly, readAuthorizedLease, readAuthorizedLeaseSnapshotReadOnly, readAuthorizedLeaseStateReadOnly, releaseAuthorizedLease, releaseAuthorizedLeaseAtGeneration } from "./authority.js";
import { BookkeepingFinalizationStore } from "./bookkeeping-finalization.js";
import { LifecycleStore } from "./lifecycle.js";
import { applyPreparedCommit, assertSafeGitAttributesAtCommit, assertSafeGitAttributesInWorktree, assertWorktreeBinding, bookkeepingHistoryValid, captureJournalInputManifest, commitAtomic, gateRunner, git, gitForGitHub, gitRaw, loadPolicy, prepareGitTransaction, prepareMerge, reconcilePreparedCommit, reconcilePreparedMerge, repositoryIdentity, sourceState, sourceManifestExcludingJournal, withReadOnlyGit } from "./workspace.js";
import { captureWorktreeCleanupEvidence, cleanupRegisteredWorktrees, readWorktreeCleanupCompletion, readWorktreeCleanupRecovery, retainedWorktreeHead } from "./worktree-cleanup.js";
import { readWorktreeRegistration, storageRegistrationId } from "./worktree-storage.js";
import { prepareScopeOutputs } from "./output-retention.js";
import { primaryRepositoryRoot } from "./workspace.js";
import { containsIgnoredStrays, parkMergeStrays, remainingStrayPath, restoreMergeStrays, snapshotMergeStrays } from "./merge-strays.js";
import { captureMergeLeaseGeneration, closedGenerationState, readMergeLeaseClosure, recordMergeLeaseClosure } from "./merge-lease-closure.js";
import { createGitHubHostTransport, GitHubHostError } from "./github-host-transport.js";
import { verifyHostedSquash } from "./hosted-squash.js";
import { retireLocalTopicRef, retireRemoteTopicRef } from "./topic-ref-retirement.js";
import { captureReferenceArtifacts, publishReferenceArchive } from "./reference-archive.js";
import { applyLfsFastForward, assertVisibleFastForwardIndex, prepareLfsFastForward, validateLfsFastForwardRecovery } from "./git-lfs-fastforward.js";
import { applyLfsMerge, assertJournalTrackedStatus, prepareLfsMerge } from "./git-lfs-merge.js";
import { listIndexedLfs } from "./git-safe-status.js";
import { readGitPaths } from "./git-paths.js";
import { verifyLfsObject } from "./lfs.js";
import { validateSupersessionArgs, verifySupersedingIntegration } from "./merge-prep-supersession.js";
import { userAuthorizationStatus } from "./user-authorization.js";
import { projectTaskEvidenceIntegration } from "./task-evidence-integration.js";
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
const pendingLfsBack = "The signed Git LFS transition has not landed. Recover its stopped lease and continue the original Merge Back before retirement.";
const retryableRetirementRead = (error) => ["EBUSY", "EAGAIN", "ETIMEDOUT"].includes(error?.code ?? "");
function exactOpenHostedPull(pull, { repository, number, sourceRef, targetRef, approvedHead }) {
    return pull.number === number && pull.state === "open" && !pull.draft && !pull.merged &&
        pull.source.repository?.id === repository.id && pull.source.repository.fullName === repository.fullName &&
        pull.target.repository?.id === repository.id && pull.target.repository.fullName === repository.fullName &&
        pull.source.ref === sourceRef && pull.source.head === approvedHead && pull.target.ref === targetRef;
}
export function recordedRetirement(record) {
    const merge_id = record.merge_id;
    if (record.state !== "merged" && !record.retirement_authorization)
        return;
    if (record.hosted_refusal)
        return { merge_id, state: "blocked", reason: record.hosted_refusal,
            next_action: "Resolve the host refusal and request fresh authorized Merge Prep in the same source checkout." };
    if (record.state === "integrating" && record.retirement_authorization?.hosted?.external_handoff) {
        return { merge_id, state: "pending",
            next_action: "Awaiting external squash of the approved pull request through the existing GitHub review and merge workflow." };
    }
    const refBlocker = Object.values(record.ref_retirement ?? {}).find(result => result.state === "blocked");
    if (refBlocker?.state === "blocked")
        return { merge_id, state: "blocked",
            reason: refBlocker.detail ?? `${refBlocker.location} ref: ${refBlocker.reason}`,
            next_action: "Resolve the topic ref retirement blocker and recheck the signed operation." };
    const reason = record.cleanup?.retained_worktrees.map(retained => retained.reason).join("; ");
    if (reason)
        return { merge_id, state: "blocked", reason,
            next_action: "Resolve the reported worktree blocker and retry retirement." };
    if (record.state === "merged" && record.cleanup?.removed_worktrees.length &&
        !record.temporary_stashes?.some(stash => stash.state !== "restored")) {
        if ((record.hosted_pruning?.local && !record.ref_retirement?.local) ||
            (record.hosted_pruning?.remote && !record.ref_retirement?.remote)) {
            return { merge_id, state: "pending", next_action: "Verify and retire the remaining approved topic refs." };
        }
        return { merge_id, state: "complete" };
    }
    return { merge_id, state: "pending", next_action: "Confirm integration and finish retirement from the retained repository." };
}
/** Independent integration ledger. Signed candidates may append intermediate phase evidence; prior proof is retained. */
export class MergeWorkflowStore {
    dataRoot;
    runner;
    host;
    activeOperations = new Set();
    constructor(dataRoot, runner = gateRunner, host = createGitHubHostTransport()) {
        this.dataRoot = dataRoot;
        this.runner = runner;
        this.host = host;
    }
    async readTaskEvidenceIntegration(selection) {
        return projectTaskEvidenceIntegration(selection, async (id) => {
            const [revisions, watermarks] = await Promise.all([
                directoryNames(path.join(this.dataRoot, "merge-revisions")),
                directoryNames(path.join(this.dataRoot, "merge-watermarks")),
            ]);
            const namesOperation = new RegExp(`^${id}-[0-9]+\\.json$`);
            if (!revisions.some(name => namesOperation.test(name)) && !watermarks.some(name => namesOperation.test(name)))
                return undefined;
            const record = await this.readForDiagnosis(id, revisions, watermarks);
            return { record, deliveredSource: this.deliveryInputs(record)?.source,
                verifyHistorical: () => withReadOnlyGit(() => this.assertHistoricalMerge(record)),
                disposition: () => recordedRetirement(record)?.state ?? "pending" };
        });
    }
    async fastForwardCheckpoint(_phase) { }
    async lfsMergeCheckpoint(_phase) { }
    async assertExternalSourceAvailable(source, approvedEvidence) {
        const revisions = await directoryNames(path.join(this.dataRoot, "merge-revisions"));
        const watermarks = await directoryNames(path.join(this.dataRoot, "merge-watermarks"));
        for (const name of revisions) {
            const id = /^([A-Za-z0-9_-]+)-0\.json$/.exec(name)?.[1];
            if (!id)
                continue;
            const original = await readAuthorizedReadOnly(this.dataRoot, "merge-revisions", `${id}-0`);
            if (!samePath(original.source_worktree, source.topLevel) || original.source_binding.branch !== source.branch ||
                !samePath(original.source_binding.commonGitDir, source.commonGitDir) || !samePath(original.source_binding.gitDir, source.gitDir))
                continue;
            const current = await this.readForDiagnosis(id, revisions, watermarks);
            if (!current.lfs_fast_forward || this.deliveryInputs(current)?.source.head !== source.head)
                continue;
            if (current.state === "integrating")
                throw new Error(`Signed Git LFS Merge Back ${id} still needs this checkout to verify integration.`);
            if (current.state !== "merged" || current.cleanup?.removed_worktrees.some(root => samePath(root, source.topLevel)))
                continue;
            if (current.reference_policy?.required && !current.reference_archive?.result) {
                throw new Error(`Signed Git LFS Merge Back ${id} still requires publication of its approved reference archive.`);
            }
            const evidence = await captureWorktreeCleanupEvidence(source.topLevel, await this.compactEvidence(current));
            const uncovered = evidence.find(file => !approvedEvidence.some(approved => digest(approved) === digest(file)));
            if (uncovered)
                throw new Error(`Signed Git LFS Merge Back ${id} still requires proof ${uncovered.relative} outside the external retirement approval.`);
        }
    }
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
                    const targetPolicyText = await committedFile(targetRoot, target.head, ".captain-sdlc/merge-policy.json");
                    const targetPolicy = targetPolicyText ? JSON.parse(targetPolicyText) : {};
                    const hostedPolicy = targetPolicy.hosted_squash;
                    const reference = targetPolicy.retirement_reference;
                    if (reference !== undefined && (!Array.isArray(reference?.files) || reference.files.length === 0 ||
                        reference.files.length > 2048 || reference.files.some((file) => typeof file !== "string" || !file))) {
                        throw new Error("Trusted reference archive policy needs explicit relative file paths.");
                    }
                    const hosted_repository = hostedPolicy ? { id: hostedPolicy.id, fullName: hostedPolicy.fullName } : undefined;
                    const hosted_checks = hostedPolicy?.required_checks;
                    if (hosted_checks !== undefined && (!Array.isArray(hosted_checks) || hosted_checks.length < 1 ||
                        hosted_checks.length > 32 || hosted_checks.some(check => !check || typeof check.name !== "string" || !check.name.trim() ||
                        !Number.isSafeInteger(check.appId) || check.appId < 1))) {
                        throw new Error("Trusted hosted checks require exact check names and GitHub App IDs.");
                    }
                    if (hosted_repository !== undefined && (!Number.isSafeInteger(hosted_repository?.id) ||
                        hosted_repository.id < 1 || typeof hosted_repository.fullName !== "string" ||
                        !/^[A-Za-z0-9-]+\/[A-Za-z0-9_.-]+$/.test(hosted_repository.fullName))) {
                        throw new Error("Trusted hosted squash policy needs the exact GitHub repository ID and name.");
                    }
                    const scopes = mergePolicy.strictness === "low" ? ["build"] : ["build", "ticket", "feature-smoke", "affected-regression", ...(mergePolicy.strictness === "strict" ? ["super-smoke"] : [])];
                    for (const scope of scopes)
                        if (!policy.commands[scope])
                            throw new Error(`trusted merge policy is missing ${scope} command`);
                    await assertOperation();
                    record = await this.initial({ schema_version: 1, merge_id: mergeId, revision: 0, session_id: args.session_id, state: "preparing", source_worktree: sourceRoot, target_worktree: targetRoot, target_branch: args.target_branch, source_binding: source, target_binding: target, captured_policy: policy, policy_sha256: digest({ policy, mergePolicyText, targetPolicyText }), strictness: mergePolicy.strictness, scopes, conflicts: [], gates: [],
                        ...(reference ? { reference_policy: { files: reference.files, required: reference.required === true } } : {}),
                        ...(hosted_repository ? { hosted_repository, hosted_checks, ...(hostedPolicy.allow_captain_merge === true && hostedPolicy.automation_mode === "solo"
                                ? { hosted_automation: true, hosted_pruning: { local: hostedPolicy.prune_local_ref === true, remote: hostedPolicy.prune_remote_ref === true } }
                                : hostedPolicy.automation_mode === "shared" && hostedPolicy.allow_external_retirement === true
                                    ? { hosted_external_handoff: true } : {}) } : {}) });
                }
                durableMergeId = record.merge_id;
                if (record.state === "merged" || record.state === "superseded")
                    return this.output(record);
                if (record.retirement_authorization)
                    throw new Error("Merge Back has an existing signed authorization. Reconcile that attempt before changing Prep.");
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
            if (record.state === "superseded")
                throw new Error("Superseded Merge Prep cannot attach implementation evidence.");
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
        const owners = (await lifecycle.doctor(record.source_binding.commonGitDir)).activeRuns.filter(owner => samePath(owner.worktreePath, record.source_worktree));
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
    /** Process-local adapter. No tool parameter can select the worker grant,
     * supply its proofs or replace the GitHub submitter. */
    async reconcileWorker(provider, key) {
        return reconcileWorker(this.dataRoot, {
            live: () => provider.live?.(),
            observe: selector => provider.observe(selector),
            events: plan => provider.events(plan),
            back: async (plan, confirm) => {
                const { binding: b, mergeId, sessionId } = plan;
                const attempt = await this.performBack({ merge_id: mergeId, session_id: sessionId, hosted: {
                        pull_request: b.pullNumber, title: plan.title,
                        message: plan.message.slice(0, -("Captain-Retirement: " + plan.nonce).length).trimEnd(),
                    } }, false, undefined, { plan, confirm }).catch(async (error) => {
                    // A durable attempt may already exist. Only an unchanged ready Prep
                    // proves this writer never reached the transport.
                    const current = await this.read(mergeId);
                    if (current.state === "ready" && !current.retirement_authorization)
                        return current;
                    throw error;
                });
                if (attempt.hosted_refusal || attempt.state === "ready")
                    return "refused";
            },
            landing: async (plan) => {
                let record = await this.read(safeId(plan.mergeId));
                const scope = record.retirement_authorization?.hosted;
                if (!scope?.worker || digest(scope.worker) !== digest(plan) || record.hosted_refusal)
                    return;
                if (record.state === "integrating") {
                    await this.performBack({ merge_id: record.merge_id, session_id: record.session_id }, true);
                    record = await this.read(plan.mergeId);
                }
                if (record.state !== "merged" || !record.hosted_integration)
                    return;
                await this.assertHistoricalMerge(record);
                const observed = await provider.landing(plan);
                const proof = record.hosted_integration;
                if (observed && (observed.head !== proof.landed || observed.base !== proof.landedParent ||
                    observed.source !== proof.approvedHead))
                    return { ...observed, verified: false };
                return observed;
            },
        }, key);
    }
    async checkWorkerPrep(record, plan) {
        const b = plan.binding, name = b.repository.fullName;
        const remote = await git(["remote", "get-url", "--all", "origin"], record.source_worktree);
        const destination = await committedFile(record.target_worktree, b.base, ".captain-sdlc/merge-policy.json");
        if (record.revision !== plan.revision || record.merge_id !== plan.mergeId || record.session_id !== plan.sessionId ||
            !samePath(record.source_worktree, plan.projectRoot) || record.target_binding.head !== b.base ||
            record.source_binding.branch !== b.sourceRef.replace(/^refs\/heads\//, "") ||
            record.target_branch !== b.targetRef.replace(/^refs\/heads\//, "") ||
            record.source_binding.head !== b.finalHead || record.ready_inputs?.source.head !== b.finalHead ||
            record.ready_inputs.source.tree !== plan.approvedTree || record.ready_inputs.source.tree !== b.tree ||
            record.integration_inputs || record.prepared_commit || record.prepared_merge ||
            !["https://github.com/" + name, "git@github.com:" + name].some(url => remote === url || remote === url + ".git") ||
            (record.hosted_repository ? !record.hosted_automation || digest(record.hosted_repository) !== digest(b.repository)
                : destination !== undefined && destination !== null))
            throw new Error("Worker does not match the ready Prep, origin, assignment or destination policy.");
    }
    async back(args) {
        try {
            return await this.performBack(args, false);
        }
        catch (error) {
            const record = await this.read(args.merge_id).catch(() => undefined);
            if (!record || record.state !== "merged")
                throw error;
            this.match(record, args);
            await this.assertHistoricalMerge(record);
            return { ...this.output(record, true), retirement: { merge_id: record.merge_id, state: "blocked",
                    reason: error.message, next_action: "Recover the existing retirement journal and lease from the retained repository." } };
        }
    }
    async resumeRepositoryRetirements(commonGitDir, invocationWorktree) {
        const latest = new Map();
        for (const name of await directoryNames(path.join(this.dataRoot, "merge-revisions"))) {
            const match = /^([A-Za-z0-9_-]+)-(\d+)\.json$/.exec(name);
            if (!match)
                continue;
            const id = match[1], revision = Number(match[2]);
            if (revision > (latest.get(id) ?? -1))
                latest.set(id, revision);
        }
        const result = [];
        for (const [id, revision] of latest) {
            let record;
            try {
                record = await readAuthorizedReadOnly(this.dataRoot, "merge-revisions", `${id}-${revision}`);
            }
            catch {
                // An unauthenticated record cannot identify a repository or authorize a retry.
                continue;
            }
            if (!record.retirement_authorization || !record.target_binding || !samePath(record.target_binding.commonGitDir, commonGitDir))
                continue;
            if (record.hosted_refusal) {
                result.push(recordedRetirement(record));
                continue;
            }
            if (invocationWorktree && samePath(record.source_worktree, invocationWorktree)) {
                result.push({ merge_id: id, state: "blocked", reason: "The pending source is the invoking checkout.",
                    next_action: "Start from a retained checkout so Captain can recover retirement." });
                continue;
            }
            try {
                const lease = await this.operationLeaseStatus(record);
                if (lease.recovery?.eligible) {
                    await this.recoverStaleLease(lease.recovery.args, true);
                }
                else if (lease.state === "held" || lease.recovery) {
                    result.push({ merge_id: id, state: "blocked", reason: lease.recovery?.reason ?? "Merge operation is still reserved.",
                        next_action: "Resolve the existing merge lease or retry on the next startup." });
                    continue;
                }
                if (recordedRetirement(record)?.state === "complete")
                    continue;
                const args = { merge_id: id, session_id: record.session_id };
                let resumed;
                for (let attempt = 0;; attempt++) {
                    try {
                        resumed = await this.performBack(args, true, invocationWorktree);
                        break;
                    }
                    catch (error) {
                        if (attempt >= 2 || !retryableRetirementRead(error))
                            throw error;
                        await delay(50 * 2 ** attempt);
                    }
                }
                if (resumed.retirement)
                    result.push(resumed.retirement);
            }
            catch (error) {
                result.push({ merge_id: id, state: "blocked", reason: error.message,
                    next_action: "Inspect the signed merge operation and resolve the reported blocker before the next startup." });
            }
        }
        return result;
    }
    async performBack(args, recoveryOnly, invocationWorktree, worker) {
        this.session(args.session_id);
        safeId(args.merge_id);
        return this.lock(args.merge_id, args.session_id, async (assertOperation, activity) => {
            let record = await this.read(args.merge_id);
            this.match(record, args);
            if (record.state === "superseded")
                throw new Error("Superseded Merge Prep cannot be delivered by Merge Back.");
            if (!["ready", "integrating", "merged"].includes(record.state) || !record.ready_inputs)
                throw new Error("Merge Back requires a successful current ready Merge Prep");
            if (args.hosted || record.retirement_authorization?.hosted) {
                return this.hostedBack(record, args, activity, assertOperation, invocationWorktree, recoveryOnly, worker);
            }
            if (recoveryOnly) {
                const authorization = this.assertRetirementAuthorization(record);
                if (record.state !== "merged") {
                    // Recovery may acknowledge a landed update but must never initiate it.
                    if (record.lfs_fast_forward)
                        await this.inspectLfsBack(record, true);
                    const landed = { ...record, state: "merged", integrated_head: authorization.source_head };
                    await this.assertHistoricalMerge(landed);
                    record = await this.update(landed, assertOperation);
                }
            }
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
                return this.cleanupMergedChain(record, activity, assertOperation, invocationWorktree);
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
                const retirement_authorization = record.retirement_authorization ? this.assertRetirementAuthorization(record) : {
                    schema_version: 1,
                    kind: "merge-back",
                    approved_revision: record.revision,
                    source_head: sourceHead,
                    target_head: record.target_binding.head
                };
                if (record.lfs_fast_forward) {
                    const { plan, observation } = await this.inspectLfsBack(record);
                    // An explicit Back may authorize a previously journaled G05 operation.
                    if (!record.retirement_authorization)
                        record = await this.update({ ...record, retirement_authorization }, assertAuthority);
                    if (observation.state === "pending") {
                        const planReference = digest(record.lfs_fast_forward);
                        const authorize = async () => {
                            await assertAuthority();
                            const current = await this.read(record.merge_id);
                            if (current.state !== "integrating" || digest(current.lfs_fast_forward) !== planReference ||
                                digest(this.assertRetirementAuthorization(current)) !== digest(retirement_authorization)) {
                                throw new Error("signed Git LFS fast-forward authority changed");
                            }
                        };
                        await applyLfsFastForward(plan, git, authorize, phase => this.fastForwardCheckpoint(phase), () => this.validateLfsFastForwardInputs(record, plan));
                        await this.assertReady(record, true);
                    }
                    const landed = { ...record, state: "merged", integrated_head: sourceHead };
                    await this.assertHistoricalMerge(landed);
                    record = await this.update(landed, assertAuthority);
                    return this.restoreParkedStrays(record, assertAuthority);
                }
                await this.assertReady(record, targetHead === sourceHead);
                if (targetHead !== sourceHead) {
                    const hasLfs = await assertSafeGitAttributesAtCommit(record.target_worktree, record.target_binding.head) || await assertSafeGitAttributesAtCommit(record.source_worktree, sourceHead);
                    if (hasLfs) {
                        await assertAuthority();
                        await this.assertReady(record);
                        const targetSnapshot = await this.lfsTargetManifestPolicy(record);
                        const targetBefore = await sourceManifestExcludingJournal(record.target_worktree, targetSnapshot.policy, []);
                        const plan = await prepareLfsFastForward(record.target_worktree, record.target_branch, record.target_binding.head, sourceHead, git);
                        await this.fastForwardCheckpoint("planned");
                        const currentTarget = await this.lfsTargetManifestPolicy(record, targetSnapshot.worktrees);
                        plan.excluded_registered_worktrees = currentTarget.worktrees;
                        plan.input_manifest = await sourceManifestExcludingJournal(record.target_worktree, currentTarget.policy, plan.changes.map(change => change.path));
                        if (targetBefore !== await sourceManifestExcludingJournal(record.target_worktree, currentTarget.policy, []))
                            throw new Error("target inputs changed during Git LFS fast-forward planning");
                        await assertAuthority();
                        await this.assertReady(record);
                        await assertVisibleFastForwardIndex(record.target_worktree, git);
                        const id = `lfs-ff-${randomUUID()}`;
                        await putAuthorizedOnceExact(this.dataRoot, "lfs-fastforward-plans", id, plan);
                        record = await this.update({ ...record, state: "integrating", retirement_authorization, lfs_fast_forward: { id, sha256: digest(plan) } }, assertAuthority);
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
                    record = await this.update({ ...record, state: "integrating", retirement_authorization }, assertAuthority);
                    await this.assertReady(record);
                    await assertAuthority();
                    // git() isolates hooks, external configuration, filters and ambient Git redirection.
                    await git(["merge", "--ff-only", sourceHead], record.target_worktree);
                    await this.assertReady(record, true);
                }
                record = await this.update({ ...record, state: "merged", integrated_head: sourceHead, retirement_authorization }, assertAuthority);
                return this.restoreParkedStrays(record, assertAuthority);
            }, true);
            // Source claims are released before independent cleanup. Back retains the target
            // generation until its terminal checkpoint so an interrupted release is recoverable.
            return this.cleanupMergedChain(record, activity, assertOperation);
        });
    }
    assertRetirementAuthorization(record) {
        const authorization = record.retirement_authorization;
        if (!authorization || authorization.schema_version !== 1 || authorization.kind !== "merge-back" ||
            !Number.isInteger(authorization.approved_revision) || authorization.approved_revision < 0 ||
            authorization.approved_revision >= record.revision ||
            authorization.source_head !== this.deliveryInputs(record)?.source.head ||
            authorization.target_head !== record.target_binding.head) {
            throw new Error("Signed retirement authorization does not match this integration.");
        }
        const hosted = authorization.hosted;
        if (hosted?.worker && (hosted.worker.mergeId !== record.merge_id || hosted.worker.grantId !== hosted.approvalId ||
            hosted.worker.nonce !== hosted.mergeAttempt.nonce || hosted.worker.approvedTree !== record.ready_inputs?.source.tree ||
            hosted.worker.binding.pullNumber !== hosted.number || hosted.worker.binding.finalHead !== authorization.source_head ||
            hosted.worker.binding.base !== authorization.target_head || hosted.worker.revision !== authorization.approved_revision ||
            hosted.external_handoff))
            throw new Error("Worker scope changed after authorization.");
        if (hosted && ((!record.hosted_repository && !hosted.worker) ||
            digest(hosted.repository) !== digest(record.hosted_repository ?? hosted.worker.binding.repository) ||
            hosted.sourceRef !== `refs/heads/${record.source_binding.branch}` ||
            hosted.targetRef !== `refs/heads/${record.target_branch}` ||
            hosted.approvedHead !== authorization.source_head || hosted.approvedBase !== authorization.target_head ||
            hosted.mergeAttempt.pullRequest !== hosted.number || hosted.mergeAttempt.sourceHead !== hosted.approvedHead ||
            !/^[a-f0-9]{64}$/.test(hosted.mergeAttempt.nonce))) {
            throw new Error("Signed hosted authorization does not match the approved PR scope.");
        }
        if (hosted?.external_handoff !== undefined && (hosted.external_handoff !== true ||
            record.hosted_external_handoff !== true || record.hosted_automation || record.hosted_pruning || record.hosted_receipt)) {
            throw new Error("Signed external handoff cannot authorize hosted submission or pruning.");
        }
        return authorization;
    }
    async hostedBack(record, args, activity, assertOperation, invocationWorktree, recoveryOnly, worker) {
        const repository = record.hosted_repository ?? record.retirement_authorization?.hosted?.worker?.binding.repository ??
            worker?.plan.binding.repository;
        if (!repository)
            throw new Error("The committed destination policy has no trusted hosted squash repository.");
        if (record.hosted_refusal)
            return this.output(record, false);
        const selection = args.hosted;
        const external = selection?.mode === "prepare-external";
        if (external && args.finalization !== undefined) {
            throw new Error("External squash handoff requires ready Prep with finalized inputs.");
        }
        if (!record.retirement_authorization) {
            if (worker)
                await this.checkWorkerPrep(record, worker.plan);
            if (external ? record.hosted_external_handoff !== true : !worker && record.hosted_automation !== true) {
                throw new Error("The committed destination policy does not authorize the selected hosted squash mode.");
            }
            if (record.state !== "ready" || !selection || !Number.isSafeInteger(selection.pull_request) || selection.pull_request < 1) {
                throw new Error("Hosted Merge Back needs ready Prep and an explicit approved PR.");
            }
            if (!external && ((selection.mode !== undefined && selection.mode !== "submit") ||
                !selection.title.trim() || selection.title.length > 256 ||
                /[\r\n\0]/.test(selection.title) || /^\s*Captain-Retirement\s*:/im.test(selection.message) ||
                selection.message.length > 12000 || selection.message.includes("\0"))) {
                throw new Error("Hosted Merge Back needs ready Prep and an explicit approved PR, title and message.");
            }
            record = await this.finalizeSelected(record, args.finalization, assertOperation);
            record = await this.resources(record, activity, async (assertResources) => {
                const assertAuthority = async () => { await assertOperation(); await assertResources(); };
                const retained = await this.associateBookkeepingInputs(record, await captureInputs(record.source_worktree, record.captured_policy));
                if (!retained)
                    throw new Error("Hosted merge prep inputs changed; continue the same Merge Prep.");
                if (digest(retained) !== digest(record))
                    record = await this.update(retained, assertAuthority);
                await this.assertReady(record);
                if (worker) {
                    await this.checkWorkerPrep(record, worker.plan);
                    await worker.confirm();
                }
                const approvalId = worker?.plan.grantId ?? await this.hostedApproval(record);
                const approvedHead = this.deliveryInputs(record).source.head, approvedBase = record.target_binding.head;
                const sourceRef = `refs/heads/${record.source_binding.branch}`, targetRef = `refs/heads/${record.target_branch}`;
                const number = selection.pull_request, pull = await this.host.readPullRequest(repository, number);
                if (!exactOpenHostedPull(pull, { repository, number, sourceRef, targetRef, approvedHead }) ||
                    await this.host.readBranchHead(repository, targetRef) !== approvedBase) {
                    throw new Error("Hosted PR or destination does not match the exact ready Prep.");
                }
                const sourceBase = await git(["merge-base", "--all", approvedBase, approvedHead], record.source_worktree);
                if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(sourceBase))
                    throw new Error("Hosted PR has no unique source base.");
                const approvedPaths = (await gitRaw(["diff-tree", "-r", "--no-renames", "--no-commit-id", "--name-only", "-z",
                    sourceBase, approvedHead], record.source_worktree)).split("\0").filter(Boolean).sort();
                if (!approvedPaths.length)
                    throw new Error("Hosted squash has no approved source changes.");
                const verifyChecks = () => worker && !record.hosted_checks?.length ? Promise.resolve([]) :
                    this.host.assertRequiredChecks(repository, approvedHead, record.hosted_checks ?? []);
                const checks = await verifyChecks();
                const nonce = worker?.plan.nonce ?? randomBytes(32).toString("hex");
                const mergeAttempt = { method: "squash", repository, pullRequest: number, sourceHead: approvedHead, nonce };
                const hosted = { repository, number, sourceRef, targetRef, approvedHead, approvedBase, sourceBase, approvedPaths, mergeAttempt, approvalId, checks,
                    ...(worker ? { worker: worker.plan } : {}), ...(external ? { external_handoff: true } : {}) };
                const retirement_authorization = { schema_version: 1, kind: "merge-back",
                    approved_revision: record.revision, source_head: approvedHead, target_head: approvedBase, hosted };
                record = await this.update({ ...record, state: "integrating", retirement_authorization }, assertAuthority);
                if (external)
                    return record;
                const commitMessage = `${selection.message.trimEnd()}\n\nCaptain-Retirement: ${nonce}`.trimStart();
                let hosted_receipt;
                try {
                    if (worker ? worker.plan.message !== commitMessage || worker.plan.title !== selection.title :
                        await this.hostedApproval(record) !== approvalId) {
                        throw new GitHubHostError("refused", "Hosted merge approval changed before submission.");
                    }
                    try {
                        if (digest(await verifyChecks()) !== digest(checks)) {
                            throw new Error("Hosted verification changed before submission.");
                        }
                    }
                    catch {
                        throw new GitHubHostError("refused", "Hosted verification changed before sending the squash request.");
                    }
                    await assertAuthority();
                    hosted_receipt = await this.host.mergeSquash({ repository, number, sourceRef, targetRef, approvedHead,
                        nonce, commitTitle: selection.title, commitMessage, approvedBase,
                        beforeSubmit: async () => {
                            await assertAuthority();
                            if (digest(await verifyChecks()) !== digest(checks) ||
                                await this.host.readBranchHead(repository, targetRef) !== approvedBase)
                                throw new Error("Hosted checks or target changed before submission.");
                            await assertAuthority();
                            if (worker)
                                await worker.confirm();
                            else if (await this.hostedApproval(record) !== approvalId)
                                throw new Error("Hosted merge approval changed.");
                        } });
                }
                catch (error) {
                    if (error instanceof GitHubHostError && error.kind === "refused") {
                        return this.update({ ...record, hosted_refusal: error.message }, assertAuthority);
                    }
                    // A fresh call can reconcile the signed attempt using host reads only.
                    return record;
                }
                return this.update({ ...record, hosted_receipt }, assertAuthority);
            }, true);
            if (!external && !record.hosted_receipt)
                return this.output(record, false);
        }
        const attempt = this.assertRetirementAuthorization(record).hosted;
        if (!attempt || (selection && (attempt.number !== selection.pull_request || Boolean(attempt.external_handoff) !== external))) {
            throw new Error("Hosted merge request does not match the signed hosted PR.");
        }
        if (external) {
            if (record.state !== "integrating" ||
                !exactOpenHostedPull(await this.host.readPullRequest(repository, attempt.number), attempt)) {
                throw new Error("The external squash handoff no longer matches the approved open PR.");
            }
            await this.assertOpenExternalHandoff(record, attempt);
            await assertOperation();
            return { ...this.output(record, false), hosted_handoff: { pull_request: attempt.number,
                    append_to_squash_body: `Captain-Retirement: ${attempt.mergeAttempt.nonce}` } };
        }
        if (record.state !== "merged") {
            try {
                if (attempt.external_handoff && exactOpenHostedPull(await this.host.readPullRequest(repository, attempt.number), attempt)) {
                    try {
                        await this.assertOpenExternalHandoff(record, attempt);
                    }
                    catch (error) {
                        if (recoveryOnly && retryableRetirementRead(error))
                            throw error;
                        return { ...this.output(record, false), retirement: { merge_id: record.merge_id, state: "blocked",
                                reason: error.message,
                                next_action: "Resolve the destination or required hosted check blocker. Changed approval or base requires fresh authorized Merge Prep." } };
                    }
                    return this.output(record, false);
                }
                const hosted_integration = await this.verifyHosted(record);
                record = await this.update({ ...record, state: "merged", hosted_integration, integrated_head: hosted_integration.landed }, assertOperation);
            }
            catch (error) {
                if (recoveryOnly)
                    throw error;
                return { ...this.output(record, false), stale_reason: error.message };
            }
        }
        await this.assertHistoricalMerge(record);
        // A worker grant covers the squash only. Preserve the checkout until the
        // independent landing and Actions observation has also been recorded.
        if (attempt.worker)
            return this.output(record, true);
        if (record.temporary_stashes?.some(stash => stash.state !== "restored")) {
            try {
                record = await this.resources(record, activity, async (assertResources) => this.restoreParkedStrays(record, async () => {
                    await assertOperation();
                    await assertResources();
                }), true);
            }
            catch (error) {
                const reason = error.message;
                return { ...this.output(record, true), retirement: { merge_id: record.merge_id, state: "blocked",
                        reason, next_action: "Resolve the outstanding temporary stash in the original worktree before retirement." } };
            }
        }
        if (recordedRetirement(record)?.state === "complete") {
            await this.closeCompletedActivity(record, activity, assertOperation);
            return this.output(record, true);
        }
        return this.cleanupMergedChain(record, activity, assertOperation, invocationWorktree);
    }
    async verifyHosted(record) {
        const authorization = this.assertRetirementAuthorization(record).hosted;
        if (!authorization)
            throw new Error("The signed merge has no hosted authorization.");
        const { target } = await this.readHostedTargetCommit(record, authorization);
        const proof = await verifyHostedSquash(target, { ...authorization, ...(record.hosted_receipt ? { mergeReceipt: record.hosted_receipt } : {}) }, this.host);
        if (authorization.worker && (proof.landedParent !== authorization.approvedBase ||
            await git(["rev-parse", proof.landed + "^{tree}"], target) !== authorization.worker.approvedTree))
            throw new Error("Worker landed on an unreviewed parent or tree.");
        return proof;
    }
    async assertOpenExternalHandoff(record, scope) {
        if (await this.hostedApproval(record) !== scope.approvalId)
            throw new Error("The external squash approval changed.");
        const { target, targetHead } = await this.readHostedTargetCommit(record, scope);
        if (!await ancestor(scope.approvedBase, targetHead, target)) {
            throw new Error("The hosted destination no longer descends from the approved base.");
        }
        await this.host.assertRequiredChecks(scope.repository, scope.approvedHead, record.hosted_checks ?? []);
    }
    async readHostedTargetCommit(record, { repository, targetRef }) {
        const targetHead = await this.host.readBranchHead(repository, targetRef);
        if (!targetHead || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(targetHead))
            throw new Error("Hosted target commit is unavailable.");
        const target = await this.historicalRepository(record);
        if (!await optionalGit(["cat-file", "-t", targetHead], target)) {
            await gitForGitHub(["fetch", "--no-tags", "--no-write-fetch-head", "--no-recurse-submodules",
                `https://github.com/${repository.fullName}.git`, targetRef], target);
        }
        return { target, targetHead };
    }
    async assertHostedTopicUnencumbered(record) {
        const scope = this.assertRetirementAuthorization(record).hosted;
        if (await this.hostedApproval(record) !== scope.approvalId) {
            throw new Error("Hosted retirement approval changed after integration.");
        }
        const head = await this.host.readTopicHead(scope.repository, scope.sourceRef);
        if (head !== null && head !== scope.approvedHead)
            throw new Error("Hosted source ref advanced after the verified squash.");
        const pending = await this.host.listOpenPullRequests(scope.repository);
        if (pending.some(pull => [pull.source, pull.target].some(binding => binding.repository?.id === scope.repository.id && binding.ref === scope.sourceRef))) {
            throw new Error("Hosted source ref has another open pull request.");
        }
    }
    async hostedApproval(record) {
        const lifecycle = new LifecycleStore(this.dataRoot, this.runner);
        const { receipts } = await lifecycle.userAuthorizations({ projectRoot: await this.historicalRepository(record),
            sessionId: record.session_id, sourceBranch: record.source_binding.branch, operation: "merge", targetBranch: record.target_branch });
        const latest = receipts.at(-1);
        if (!latest || latest.decision !== "approve")
            throw new Error("The exact hosted merge approval is unavailable or revoked.");
        return latest.id;
    }
    async status(args) {
        this.session(args.session_id);
        const record = await this.read(safeId(args.merge_id));
        this.match(record, args);
        if (record.state === "superseded")
            return this.output(record, false);
        const operation_lease = await this.operationLeaseStatus(record);
        if (record.state === "merged") {
            try {
                await this.assertHistoricalMerge(record);
                return { ...this.output(record, true), operation_lease };
            }
            catch (error) {
                const reason = error.message;
                return { ...this.output(record, false), stale_reason: reason, operation_lease,
                    retirement: { merge_id: record.merge_id, state: "blocked", reason,
                        next_action: "Resolve the invalid integration or retained proof before retrying retirement." } };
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
    async supersedeHistoricalPrep(args, authority) {
        if (!authority.operator)
            throw new Error("Historical Merge Prep supersession requires an authenticated operator transport.");
        this.session(args.session_id);
        this.session(args.operator_session_id);
        const id = safeId(args.merge_id);
        validateSupersessionArgs(args);
        const retainedWorktree = path.resolve(args.retained_worktree);
        const reason = args.reason.trim();
        const archive = args.archived_replacement;
        const selection = { mergeId: id, revision: args.expected_revision, integratedHead: args.integrated_head,
            ...(args.pull_request && args.repository ? { pullRequest: { number: args.pull_request, repository: args.repository } } : {}),
            ...(archive ? { archivedReplacement: { archivedRef: archive.archived_ref, archivedHead: archive.archived_head,
                    replacementHead: archive.replacement_head, historicalCommonGitDir: path.resolve(archive.historical_common_git_dir),
                    repositoryId: args.repository_id } } : {}) };
        const requestSha256 = digest([selection, args.session_id, args.operator_session_id, args.authorization_id,
            retainedWorktree, args.integration_branch, args.repository_id ?? null, reason]);
        const original = await this.read(id);
        this.match(original, args);
        const replay = (record) => {
            if (record.supersession?.request_sha256 !== requestSha256)
                throw new Error("Supersession replay requires the exact recorded authorization and selection.");
            return this.output(record, false);
        };
        if (original.state === "superseded")
            return replay(original);
        if (original.revision !== args.expected_revision)
            throw new Error("Signed Merge Prep revision changed; refresh the historical selection.");
        if (original.state !== "ready" || !original.ready_inputs || original.ready_inputs.source.status ||
            original.integration_inputs || original.retirement_authorization ||
            original.prepared_merge || original.prepared_commit || original.finalization_requests ||
            original.temporary_stashes?.some(stash => stash.state !== "restored") ||
            original.gates.length !== original.scopes.length || original.gates.some((gate, index) => gate.exitCode !== 0 || gate.scope !== original.scopes[index] ||
            !original.captured_policy.commands[gate.scope] || gate.commandSha256 !== hash(original.captured_policy.commands[gate.scope]))) {
            throw new Error("Supersession requires an exact standalone ready Merge Prep with complete signed gates and settled evidence.");
        }
        const leaseId = hash(`merge-operation\0${id}`);
        const released = await readAuthorizedLeaseSnapshotReadOnly(this.dataRoot, leaseId);
        if (!released || released.state !== "released" || released.legacy || released.revision === null) {
            throw new Error("Historical Merge Prep must have an exact released operation lease.");
        }
        this.assertMergeLease(released.payload, id, args.session_id, "integration");
        this.assertLeaseOwnerStopped(released.payload);
        return withReadOnlyGit(async () => {
            const historicalCommon = original.target_binding.commonGitDir;
            if (!samePath(original.source_binding.commonGitDir, historicalCommon) || !samePath(original.source_binding.topLevel, original.source_worktree) ||
                !samePath(original.target_binding.topLevel, original.target_worktree) || original.target_binding.branch !== original.target_branch) {
                throw new Error("Signed historical repository or worktree binding is ambiguous.");
            }
            if (archive && !samePath(archive.historical_common_git_dir, historicalCommon)) {
                throw new Error("Approved archived replacement does not bind the exact historical Git directory.");
            }
            const retained = await readOnlyBinding(retainedWorktree, args.integration_branch, archive ? undefined : historicalCommon);
            const common = retained.commonGitDir, differentClone = !samePath(common, historicalCommon);
            await primaryRepositoryRoot(retained.topLevel, common);
            const optionalMetadata = (file) => lstat(file).catch(error => { if (error.code === "ENOENT")
                return; throw error; });
            const assertRetiredClone = async () => {
                if (differentClone && (await Promise.all([historicalCommon, original.source_worktree, original.target_worktree,
                    original.source_binding.gitDir, original.target_binding.gitDir].map(optionalMetadata))).some(Boolean)) {
                    throw new Error("A different retained repository requires the exact historical disposable clone and its worktrees to be absent.");
                }
            };
            await assertRetiredClone();
            const preparedAt = Date.parse(original.recorded_at ?? "");
            const predatesPrep = (info) => !info.isSymbolicLink() &&
                info.birthtimeMs > 0 && info.birthtimeMs <= preparedAt;
            const commonDirectory = await lstat(common);
            if (!Number.isFinite(preparedAt) || preparedAt > Date.now() || !commonDirectory.isDirectory() ||
                (!differentClone && !predatesPrep(commonDirectory))) {
                throw new Error("Retained Git repository identity cannot be tied to the historical ready revision.");
            }
            const physicalIdentity = async (location) => {
                const info = await lstat(location, { bigint: true });
                if (!info.ino || info.isSymbolicLink())
                    throw new Error("Supersession requires a stable physical Git identity.");
                return `${info.dev}:${info.ino}:${info.birthtimeNs}`;
            };
            const retainedIdentity = await Promise.all([common, retained.gitDir, retained.topLevel].map(physicalIdentity));
            const sourceHead = original.ready_inputs.source.head;
            const assertAuthorization = async () => {
                const { receipts } = await userAuthorizationStatus(this.dataRoot, { projectRoot: retained.topLevel,
                    sessionId: args.operator_session_id, operation: "supersede-merge-prep", targetBranch: args.integration_branch });
                const approved = receipts.filter(receipt => receipt.supersession && digest(receipt.supersession) === digest(selection)).at(-1);
                if (approved?.id !== args.authorization_id || approved.decision !== "approve" ||
                    archive && approved.source !== "UserPromptSubmit") {
                    throw new Error("Exact signed supersession approval from the current operator session is unavailable or revoked.");
                }
            };
            const assertHistoricalBindings = async () => {
                const worktrees = (await gitRaw(["worktree", "list", "--porcelain", "-z"], retained.topLevel)).split("\0")
                    .filter(entry => entry.startsWith("worktree ")).map(entry => entry.slice(9));
                const identities = [];
                for (const [binding, head] of [[original.source_binding, sourceHead], [original.target_binding, original.target_binding.head]]) {
                    const existing = await lstat(binding.topLevel).catch(error => { if (error.code === "ENOENT")
                        return; throw error; });
                    const admin = await lstat(binding.gitDir).catch(error => { if (error.code === "ENOENT")
                        return; throw error; });
                    if (!existing) {
                        if (admin || worktrees.some(worktree => samePath(worktree, binding.topLevel))) {
                            throw new Error("Missing historical worktree still has an ambiguous Git registration.");
                        }
                        identities.push(null);
                        continue;
                    }
                    const gitMarker = path.join(binding.topLevel, ".git");
                    if (!existing.isDirectory() || !admin?.isDirectory() || !predatesPrep(existing) || !predatesPrep(admin) ||
                        !predatesPrep(await lstat(gitMarker))) {
                        throw new Error("Historical worktree identity cannot be verified or was replaced after Merge Prep.");
                    }
                    const live = await readOnlyBinding(binding.topLevel, binding.branch, common);
                    if (!samePath(live.gitDir, binding.gitDir) || !worktrees.some(worktree => samePath(worktree, live.topLevel)) ||
                        live.head !== (samePath(live.topLevel, retained.topLevel) ? retained.head : head)) {
                        throw new Error("Historical worktree identity or ref changed since Merge Prep.");
                    }
                    await assertNoOperation(live.topLevel);
                    identities.push(await Promise.all([live.topLevel, live.gitDir, gitMarker].map(physicalIdentity)));
                }
                const active = await new LifecycleStore(this.dataRoot, this.runner).doctor(historicalCommon);
                if (active.activeRuns.some(owner => [original.source_worktree, original.target_worktree].some(root => samePath(root, owner.worktreePath)))) {
                    throw new Error("Historical Merge Prep worktree still has an active Captain owner.");
                }
                const resources = new Map([[resourceId(historicalCommon, original.source_binding.branch), original.source_binding.branch],
                    [resourceId(historicalCommon, original.target_binding.branch), original.target_binding.branch],
                    [resourceId(common, retained.branch), retained.branch]]);
                for (const [resource, branch] of resources) {
                    if ((await readAuthorizedLeaseSnapshotReadOnly(this.dataRoot, resource))?.state === "held") {
                        throw new Error(`Supersession refuses an active branch lease for ${branch}.`);
                    }
                }
                return identities;
            };
            await assertAuthorization();
            const historicalIdentity = await assertHistoricalBindings();
            const verify = () => verifySupersedingIntegration(args, { cwd: retained.topLevel, commonGitDir: common, targetBranch: original.target_branch,
                targetBase: original.target_binding.head, sourceHead, retainedHead: retained.head, historicalHost: original.hosted_repository }, this.host);
            const proof = await verify();
            return this.lock(id, args.session_id, async (assertOperation, activity) => {
                const current = await this.read(id);
                if (current.state === "superseded")
                    return replay(current);
                if (digest(current) !== digest(original) || activity.operation.revision !== released.revision + 1) {
                    throw new Error("Signed Merge Prep revision or released lease generation changed during verification.");
                }
                const receipt = { schema_version: 1, merge_revision: current.revision,
                    merge_sha256: digest(current), request_sha256: requestSha256, operator_session_id: args.operator_session_id,
                    authorization_id: args.authorization_id, integrated_head: args.integrated_head, integration_branch: args.integration_branch,
                    retained_worktree: retained.topLevel, reason,
                    released_operation: { revision: released.revision, generation: digest(released) }, ...proof };
                const terminal = await this.update({ ...current, state: "superseded", supersession: receipt }, async () => {
                    if (archive && digest(await verify()) !== digest(proof))
                        throw new Error("Archive or replacement integration proof changed before terminal publication.");
                    if (digest(await readOnlyBinding(retained.topLevel, retained.branch, common)) !== digest(retained) ||
                        digest(await Promise.all([common, retained.gitDir, retained.topLevel].map(physicalIdentity))) !== digest(retainedIdentity)) {
                        throw new Error("Retained integration target changed during supersession verification.");
                    }
                    await assertAuthorization();
                    await assertRetiredClone();
                    if (digest(await assertHistoricalBindings()) !== digest(historicalIdentity)) {
                        throw new Error("Historical worktree identity changed during supersession verification.");
                    }
                    await assertOperation();
                });
                return this.output(terminal, false);
            });
        });
    }
    async assertHistoricalMerge(record) {
        const source = this.deliveryInputs(record)?.source;
        const hosted = record.hosted_integration;
        if (!source || record.integrated_head !== (hosted?.landed ?? source.head) || record.gates.length !== record.scopes.length ||
            record.gates.some((gate, index) => gate.exitCode !== 0 || gate.scope !== record.scopes[index] || gate.commandSha256 !== hash(record.captured_policy.commands[gate.scope])))
            throw new Error("signed merged operation has no complete integration proof");
        const lookup = await this.historicalRepository(record);
        if (hosted) {
            const authorization = this.assertRetirementAuthorization(record).hosted;
            if (!authorization || hosted.approvedHead !== source.head || hosted.approvedBase !== record.target_binding.head ||
                hosted.number !== authorization.number || hosted.sourceRef !== authorization.sourceRef || hosted.targetRef !== authorization.targetRef ||
                digest(hosted.repository) !== digest(authorization.repository) || !await ancestor(hosted.landed, hosted.targetHead, lookup)) {
                throw new Error("Signed hosted integration no longer matches the approved source and destination.");
            }
        }
        else {
            const targetHead = await git(["rev-parse", "--verify", `refs/heads/${record.target_branch}^{commit}`], lookup);
            if (!await ancestor(source.head, targetHead, lookup))
                throw new Error("integrated commit is no longer retained by the target");
        }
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
                if (!previous.hosted_integration && samePath(previous.target_worktree, candidate.registration.worktree_path)) {
                    const previousHead = previous.integrated_head;
                    if (previousHead && await ancestor(previousHead, candidate.head, lookup))
                        await add(previous.source_worktree, previousHead, await this.compactEvidence(previous), Object.values(previous.captured_policy.outputRetention?.roots ?? {}).flat());
                }
        }
        const pendingReferenceOwners = new Map(merged.filter(previous => previous.merge_id !== record.merge_id &&
            previous.reference_policy?.required && !previous.cleanup?.removed_worktrees.some(root => samePath(root, previous.source_worktree)))
            .map(previous => [storageRegistrationId(common, previous.source_worktree), previous.merge_id]));
        for (const [id, candidate] of candidates) {
            const referenceOwner = pendingReferenceOwners.get(id);
            if (referenceOwner) {
                candidate.retentionReason = `Worktree retirement belongs to ${referenceOwner}, which has a required reference archive.`;
                continue;
            }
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
    async cleanupMergedChain(record, activity, assertOperation, invocationWorktree) {
        let cleanup;
        try {
            const hosted = record.retirement_authorization?.hosted;
            if (hosted?.external_handoff && await this.hostedApproval(record) !== hosted.approvalId) {
                throw new Error("The external squash approval changed before retirement.");
            }
            record = await this.preserveReferenceForMerge(record, assertOperation);
            const candidates = (await this.cleanupCandidates(record)).map(candidate => invocationWorktree && samePath(candidate.registration.worktree_path, invocationWorktree)
                ? { ...candidate, retentionReason: "The predecessor is the invoking checkout. Retry from a retained checkout." }
                : candidate);
            const verify = record.hosted_integration ? async (candidate, target) => {
                if (samePath(candidate.registration.worktree_path, record.source_worktree) && candidate.head === record.hosted_integration?.approvedHead) {
                    const current = await this.verifyHosted(record);
                    if (current.landed !== record.integrated_head)
                        throw new Error("Hosted destination no longer verifies the signed integration.");
                    await this.assertHostedTopicUnencumbered(record);
                }
                else {
                    await git(["merge-base", "--is-ancestor", candidate.head, target.head], target.topLevel);
                }
            } : undefined;
            cleanup = candidates.length ? await cleanupRegisteredWorktrees(this.dataRoot, await this.historicalRepository(record), candidates, assertOperation, verify) :
                { removed_worktrees: [], retained_worktrees: [{ worktree: record.source_worktree, reason: "legacy or unregistered worktree; automatic cleanup applies only to new creation records" }] };
        }
        catch (error) {
            cleanup = { removed_worktrees: record.cleanup?.removed_worktrees ?? [], retained_worktrees: [{ worktree: record.source_worktree, reason: error.message }] };
        }
        try {
            await assertOperation();
            if (digest(cleanup) !== digest(record.cleanup ?? null))
                record = await this.update({ ...record, cleanup }, assertOperation);
            record = await this.pruneHostedRefs(record, assertOperation);
            await this.closeCompletedActivity(record, activity, assertOperation);
            return this.output(record, true);
        }
        catch (error) {
            return { ...this.output(record, true), retirement: { merge_id: record.merge_id, state: "blocked",
                    reason: error.message, next_action: "Recover the signed cleanup checkpoint from the retained repository." } };
        }
    }
    async preserveReferenceForMerge(record, assertOperation) {
        const policy = record.reference_policy;
        if (!policy)
            return record;
        try {
            let request = record.reference_archive?.request;
            if (!request) {
                const archiveRoot = process.env.CAPTAIN_REFERENCE_ARCHIVE_ROOT;
                if (!archiveRoot) {
                    if (policy.required)
                        throw new Error("Required reference preservation has no configured archive root.");
                    return record;
                }
                const sourceOid = this.deliveryInputs(record).source.head;
                const commonGitDir = record.source_binding.commonGitDir;
                const projectRoot = await primaryRepositoryRoot(await this.historicalRepository(record), commonGitDir);
                const controlRoots = [this.dataRoot, commonGitDir];
                const artifacts = await captureReferenceArtifacts(record.source_worktree, policy.files, controlRoots);
                request = { archiveRoot, projectKey: `captain-${hash(commonGitDir).slice(0, 16)}`, projectRoot, commonGitDir,
                    sourceWorktree: record.source_worktree, controlRoots, feature: "worktree-retirement", identity: record.merge_id,
                    artifacts, provenance: { sourceOid, targetOid: record.target_binding.head, testedOid: record.ready_inputs.source.head,
                        landedOid: record.integrated_head, pullRequest: record.hosted_integration?.number, disposition: "selected reference evidence" } };
                record = await this.update({ ...record, reference_archive: { request } }, assertOperation);
            }
            await assertOperation();
            const result = await publishReferenceArchive(request);
            if (record.reference_archive?.result && result.manifestSha256 !== record.reference_archive.result.manifestSha256) {
                throw new Error("Reference archive manifest differs from the original retirement receipt.");
            }
            if (!record.reference_archive?.result || record.reference_archive.failure) {
                record = await this.update({ ...record, reference_archive: { request, result } }, assertOperation);
            }
            return record;
        }
        catch (error) {
            if (policy.required)
                throw error;
            const failure = error.message;
            if (record.reference_archive && record.reference_archive.failure !== failure) {
                return this.update({ ...record, reference_archive: { ...record.reference_archive, failure } }, assertOperation);
            }
            return record;
        }
    }
    async pruneHostedRefs(record, assertOperation) {
        const policy = record.hosted_pruning;
        if (!record.hosted_integration || !policy || (!policy.local && !policy.remote) ||
            !record.cleanup?.removed_worktrees.some(root => samePath(root, record.source_worktree)))
            return record;
        const scope = this.assertRetirementAuthorization(record).hosted;
        const selection = { ref: scope.sourceRef, expectedHead: scope.approvedHead };
        const cwd = await this.historicalRepository(record);
        const registration = await readWorktreeRegistration(this.dataRoot, record.source_binding.commonGitDir, record.source_worktree);
        if (!registration || !await readWorktreeCleanupCompletion(this.dataRoot, registration, scope.approvedHead)) {
            throw new Error("Topic ref retirement needs the exact removed-worktree receipt.");
        }
        const branchLease = resourceId(record.source_binding.commonGitDir, record.source_binding.branch);
        const token = randomUUID();
        await assertOperation();
        await acquireAuthorizedLease(this.dataRoot, branchLease, { intentId: record.merge_id, leaseToken: token,
            sessionId: record.session_id, operation: "integration-branch", commonGitDir: record.source_binding.commonGitDir,
            targetBranch: record.source_binding.branch, targetOid: record.source_binding.head,
            ownerPid: process.pid, ownerHost: os.hostname() });
        const lease = await captureMergeLeaseGeneration(this.dataRoot, branchLease, record.merge_id, token);
        const assertAuthority = async () => {
            await assertOperation();
            const current = await captureMergeLeaseGeneration(this.dataRoot, branchLease, record.merge_id, token);
            if (current.generation !== lease.generation)
                throw new Error("Source ref retirement lease changed.");
        };
        const authorize = async () => {
            await assertAuthority();
            if (scope.sourceRef === scope.targetRef || !await readWorktreeCleanupCompletion(this.dataRoot, registration, scope.approvedHead)) {
                return { integrationVerified: false, allowed: false, detail: "Exact hosted source disposal proof is unavailable." };
            }
            const verified = await this.verifyHosted(record);
            await this.assertHostedTopicUnencumbered(record);
            if ((await gitRaw(["worktree", "list", "--porcelain", "-z"], cwd)).split("\0").includes(`branch ${scope.sourceRef}`)) {
                return { integrationVerified: true, allowed: false, detail: "Another checkout uses the topic ref." };
            }
            return { integrationVerified: verified.landed === record.integrated_head, allowed: true };
        };
        try {
            if (policy.local && (!record.ref_retirement?.local || record.ref_retirement.local.state === "blocked")) {
                const local = await retireLocalTopicRef(selection, authorize, await prepareGitTransaction(cwd));
                record = await this.update({ ...record, ref_retirement: { ...record.ref_retirement, local } }, assertAuthority);
            }
            if (policy.remote && record.ref_retirement?.local?.state !== "blocked" &&
                (!record.ref_retirement?.remote || record.ref_retirement.remote.state === "blocked")) {
                const remote = await retireRemoteTopicRef(selection, authorize, {
                    readHead: ref => this.host.readTopicHead(scope.repository, ref),
                    deleteWithLease: async ({ lease: expected, refspec }) => {
                        const temp = await realpath(os.tmpdir()), isolated = await mkdtemp(path.join(temp, "captain-topic-retirement-"));
                        try {
                            await git(["init", "--bare", "--template="], isolated);
                            await gitForGitHub(["push", expected, `https://github.com/${scope.repository.fullName}.git`, refspec], isolated);
                        }
                        finally {
                            if (path.dirname(isolated) === temp && path.basename(isolated).startsWith("captain-topic-retirement-")) {
                                await rm(isolated, { recursive: true });
                            }
                        }
                    }
                });
                record = await this.update({ ...record, ref_retirement: { ...record.ref_retirement, remote } }, assertAuthority);
            }
            return record;
        }
        finally {
            await this.releaseOwnGeneration(lease, record.merge_id, token);
        }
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
    async recoverStaleLease(args, retirementOnly = false) {
        this.session(args.session_id);
        safeId(args.merge_id);
        const leaseId = hash(`merge-operation\0${args.merge_id}`);
        if (this.activeOperations.has(leaseId))
            throw new Error("merge operation is active in this process and cannot be recovered");
        const record = await this.read(args.merge_id);
        this.match(record, args);
        if (record.revision !== args.expected_revision)
            throw new Error("signed merge revision changed; refresh status before recovery");
        if (record.state === "superseded")
            throw new Error("Superseded Merge Prep has no resumable integration lease.");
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
        const retirement = record.state === "merged" && record.retirement_authorization
            ? this.assertRetirementAuthorization(record) : undefined;
        const pending = record.state === "integrating" && record.retirement_authorization
            ? this.assertRetirementAuthorization(record) : undefined;
        let cleanupRecovery;
        if (retirement) {
            await this.assertHistoricalMerge(record);
            const target = await assertWorktreeBinding(record.target_worktree, record.target_branch, record.target_binding.commonGitDir, undefined, false, record.target_binding.gitDir);
            const registration = await readWorktreeRegistration(this.dataRoot, record.source_binding.commonGitDir, record.source_worktree);
            if (registration)
                cleanupRecovery = await readWorktreeCleanupRecovery(this.dataRoot, registration, retirement.source_head, target);
        }
        const resources = [];
        const lifecycle = new LifecycleStore(this.dataRoot, this.runner), active = (await lifecycle.doctor(record.source_binding.commonGitDir)).activeRuns;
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
                if (binding === record.source_binding && cleanupRecovery && existing.operation === "worktree-cleanup" &&
                    existing.intentId === cleanupRecovery.id)
                    continue;
                const owner = sourceOwners.find(candidate => candidate.intentId === existing.intentId);
                if (binding !== record.source_binding || !owner)
                    throw new Error("a branch lease is owned by another Captain operation; preserve it");
                const fullOwner = await lifecycle.status(owner.intentId);
                if (fullOwner.sessionId !== args.session_id || !samePath(fullOwner.worktreePath, record.source_worktree) || fullOwner.branch !== binding.branch || fullOwner.leaseId !== id || fullOwner.leaseToken !== existing.leaseToken)
                    throw new Error("a branch lease is owned by another Captain operation; preserve it");
            }
        }
        if (retirement) {
            if (!cleanupRecovery?.sourceMissing) {
                await assertWorktreeBinding(record.source_worktree, record.source_binding.branch, record.source_binding.commonGitDir, retirement.source_head, false, record.source_binding.gitDir);
            }
        }
        else if (record.state === "integrating" && record.lfs_fast_forward) {
            await this.inspectLfsBack(record, retirementOnly);
        }
        else if (pending?.hosted?.external_handoff && exactOpenHostedPull(await this.host.readPullRequest(pending.hosted.repository, pending.hosted.number), pending.hosted)) {
            const target = await assertWorktreeBinding(record.target_worktree, record.target_branch, record.target_binding.commonGitDir, undefined, true, record.target_binding.gitDir);
            await assertNoOperation(target.topLevel);
            if (!await ancestor(pending.target_head, target.head, target.topLevel)) {
                throw new Error("The local target no longer descends from the approved base.");
            }
            await assertWorktreeBinding(record.source_worktree, record.source_binding.branch, record.source_binding.commonGitDir, pending.source_head, true, record.source_binding.gitDir);
            await assertNoOperation(record.source_worktree);
            await this.assertOpenExternalHandoff(record, pending.hosted);
        }
        else if (pending &&
            await git(["rev-parse", "HEAD"], record.target_worktree) !== record.target_binding.head) {
            if (pending.hosted)
                await this.verifyHosted(record);
            else {
                await assertWorktreeBinding(record.target_worktree, record.target_branch, record.target_binding.commonGitDir, undefined, true, record.target_binding.gitDir);
                await this.assertHistoricalMerge({ ...record, state: "merged", integrated_head: pending.source_head });
            }
            await assertWorktreeBinding(record.source_worktree, record.source_binding.branch, record.source_binding.commonGitDir, pending.source_head, false, record.source_binding.gitDir);
        }
        else {
            const targetIntegrated = !!record.ready_inputs && await git(["rev-parse", "HEAD"], record.target_worktree) === record.ready_inputs.source.head;
            await this.bindings(record, targetIntegrated);
        }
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
    output(record, receipt_valid) {
        const retirement = recordedRetirement(record);
        const { retirement_authorization, ...visible } = record;
        return { ...visible, ...(!retirement_authorization?.hosted && retirement_authorization ? { retirement_authorization } : {}),
            ...(receipt_valid === undefined ? {} : { receipt_valid }),
            ...(retirement ? { retirement } : {}), captain_green: false };
    }
    async bindings(record, targetIntegrated) {
        await assertWorktreeBinding(record.source_worktree, record.source_binding.branch, record.source_binding.commonGitDir, undefined, false, record.source_binding.gitDir);
        await assertWorktreeBinding(record.target_worktree, record.target_branch, record.target_binding.commonGitDir, targetIntegrated ? this.deliveryInputs(record)?.source.head : record.target_binding.head, true, record.target_binding.gitDir);
    }
    async inspectLfsBack(record, retirementOnly = false) {
        if (record.state !== "integrating" || !record.lfs_fast_forward || !record.ready_inputs)
            throw new Error("signed Git LFS fast-forward has an invalid merge state");
        if (record.gates.length !== record.scopes.length || record.gates.some((gate, index) => gate.exitCode !== 0 ||
            gate.scope !== record.scopes[index] || gate.commandSha256 !== hash(record.captured_policy.commands[gate.scope]))) {
            throw new Error("signed Merge Prep has no complete ready gate receipt");
        }
        const sourceHead = this.deliveryInputs(record).source.head;
        const plan = await readAuthorizedReadOnly(this.dataRoot, "lfs-fastforward-plans", record.lfs_fast_forward.id);
        if (digest(plan) !== record.lfs_fast_forward.sha256 || !samePath(plan.root, record.target_worktree) ||
            !samePath(plan.git_dir, record.target_binding.gitDir) || !samePath(plan.common_git_dir, record.target_binding.commonGitDir) ||
            plan.branch !== record.target_branch || plan.old_head !== record.target_binding.head || plan.new_head !== sourceHead) {
            throw new Error("signed Git LFS fast-forward plan binding diverged");
        }
        const target = await assertWorktreeBinding(plan.root, plan.branch, plan.common_git_dir, undefined, false, plan.git_dir);
        if (retirementOnly && target.head === plan.old_head)
            throw new Error(pendingLfsBack);
        await assertWorktreeBinding(record.source_worktree, record.source_binding.branch, record.source_binding.commonGitDir, sourceHead, false, record.source_binding.gitDir);
        await assertNoOperation(record.source_worktree);
        await assertNoOperation(plan.root);
        const observation = await validateLfsFastForwardRecovery(plan, git, () => this.validateLfsFastForwardInputs(record, plan));
        if (retirementOnly && observation.state === "pending")
            throw new Error(pendingLfsBack);
        await assertWorktreeBinding(plan.root, plan.branch, plan.common_git_dir, observation.head, observation.state !== "pending", plan.git_dir);
        return { plan, observation };
    }
    async validateLfsFastForwardInputs(record, plan) {
        const snapshot = plan.excluded_registered_worktrees && await this.lfsTargetManifestPolicy(record, plan.excluded_registered_worktrees);
        const targetPolicy = snapshot?.policy ?? record.captured_policy;
        const changes = plan.changes.map(change => change.path);
        await assertJournalTrackedStatus(record.target_worktree, git, changes, targetPolicy);
        const target = await captureJournalInputManifest(record.target_worktree, targetPolicy, changes);
        if (target.manifest !== plan.input_manifest)
            throw new Error("target inputs changed during Git LFS fast-forward");
        const source = await captureJournalInputManifest(record.source_worktree, record.captured_policy, []);
        await this.assertInputs(record, this.deliveryInputs(record));
        await source.revalidate();
        await target.revalidate();
        if (snapshot)
            await this.lfsTargetManifestPolicy(record, snapshot.worktrees);
    }
    async lfsTargetManifestPolicy(record, expected = []) {
        const target = record.target_worktree, common = record.target_binding.commonGitDir;
        const canonical = path.join(target, ".captain-sdlc", "worktrees");
        const excludes = new Set(record.captured_policy.sourceManifestExcludes ?? []);
        const worktrees = [];
        const directoryId = async (file) => {
            const info = await lstat(file, { bigint: true });
            if (!info.isDirectory() || info.isSymbolicLink() || !info.ino)
                throw new Error("LFS nested registered worktree has no stable physical identity");
            return { dev: info.dev.toString(), ino: info.ino.toString() };
        };
        for (const field of (await gitRaw(["worktree", "list", "--porcelain", "-z"], target)).split("\0")) {
            if (!field.startsWith("worktree "))
                continue;
            const root = field.slice("worktree ".length);
            if (!samePath(path.dirname(root), canonical))
                continue;
            const registration = await readWorktreeRegistration(this.dataRoot, common, root);
            if (!registration || !samePath(registration.worktree_path, root) || !samePath(registration.project_root, target))
                continue;
            await assertWorktreeBinding(root, registration.branch, common, undefined, false, registration.git_dir);
            const relative = path.relative(target, root).replaceAll("\\", "/");
            const current = { relative, worktree_id: await directoryId(root), git_dir_id: await directoryId(registration.git_dir) };
            const prior = expected.find(item => samePath(path.join(target, item.relative), root));
            if (prior && digest(prior) !== digest(current))
                throw new Error(`LFS nested registered worktree was replaced: ${relative}`);
            worktrees.push(current);
            // A different, signed checkout owns files beneath this exact root.
            excludes.add(relative);
        }
        return { policy: { ...record.captured_policy, sourceManifestExcludes: [...excludes] }, worktrees };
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
        if (previous.lfs_fast_forward && digest(current.lfs_fast_forward ?? null) !== digest(previous.lfs_fast_forward)) {
            throw new Error("Signed Git LFS fast-forward plan changed between merge revisions.");
        }
        if (previous.state === "superseded")
            throw new Error("Signed superseded Merge Prep was advanced after its terminal receipt.");
        if (current.state === "superseded") {
            const { revision, previous_sha256, recorded_at, state, supersession, ...historical } = current;
            const { revision: priorRevision, previous_sha256: priorHash, recorded_at: priorTime, state: priorState, ...prior } = previous;
            if (priorState !== "ready" || !supersession || supersession.schema_version !== 1 ||
                supersession.merge_revision !== priorRevision || supersession.merge_sha256 !== digest(previous) ||
                supersession.prepared_head !== previous.ready_inputs?.source.head || digest(historical) !== digest(prior)) {
                throw new Error("Signed supersession receipt does not preserve its exact historical ready Merge Prep.");
            }
            const archive = supersession.archived_replacement;
            if (archive && (archive.archived_head !== supersession.prepared_head || archive.replacement_head === archive.archived_head ||
                archive.replacement_head !== supersession.hosted?.source_head ||
                !samePath(archive.historical_common_git_dir, previous.target_binding.commonGitDir))) {
                throw new Error("Signed archived replacement does not bind the preserved ready head and distinct hosted replacement.");
            }
        }
        else if (current.supersession) {
            throw new Error("Signed supersession evidence appears outside a terminal transition.");
        }
        if (previous.retirement_authorization &&
            digest(current.retirement_authorization ?? null) !== digest(previous.retirement_authorization)) {
            throw new Error("Signed retirement authorization changed between merge revisions.");
        }
        if (current.retirement_authorization && !previous.retirement_authorization) {
            if (!["ready", "integrating"].includes(previous.state) ||
                !["integrating", "merged"].includes(current.state) ||
                current.retirement_authorization.approved_revision !== previous.revision) {
                throw new Error("Signed retirement authorization has no corresponding Merge Back transition.");
            }
            this.assertRetirementAuthorization(current);
        }
        const identity = (r) => [r.session_id, r.source_worktree, r.target_worktree, r.target_branch,
            r.source_binding, { ...r.target_binding, head: undefined }, r.policy_sha256, r.captured_policy, r.strictness, r.scopes,
            r.hosted_repository, r.hosted_automation, r.hosted_external_handoff, r.hosted_checks, r.hosted_pruning, r.reference_policy];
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
            const lifecycle = new LifecycleStore(this.dataRoot, this.runner), active = (await lifecycle.doctor(record.source_binding.commonGitDir)).activeRuns;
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
            if (typeof current.session_id !== "string" || !current.session_id.trim() || typeof current.source_worktree !== "string" || typeof current.target_worktree !== "string" || typeof current.target_branch !== "string" || !["preparing", "needs_resolution", "needs_commit", "verifying", "failed", "ready", "integrating", "merged", "superseded"].includes(current.state))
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
    const [commonGitDir, gitDir] = await readGitPaths(owned, readGit, [["--git-common-dir"], ["--git-dir"]]);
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
    const names = ["CHERRY_PICK_HEAD", "REVERT_HEAD", "REBASE_HEAD", "BISECT_START", "rebase-merge", "rebase-apply", "sequencer"];
    if (!allowMerge)
        names.unshift("MERGE_HEAD");
    const files = await readGitPaths(cwd, git, names.map(name => ["--git-path", name]));
    for (const [index, name] of names.entries()) {
        const file = files[index];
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
