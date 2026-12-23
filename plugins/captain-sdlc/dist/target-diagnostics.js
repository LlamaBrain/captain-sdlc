import path from "node:path";
import { createHash } from "node:crypto";
import { BranchLeaseRecoveryStore, branchLeaseGeneration, branchLeaseResourceId, readAuthorityInventory, } from "./branch-lease-recovery.js";
import { formatIntentDisplay } from "./intent-display.js";
import { isPendingPlanReview } from "./lifecycle.js";
import { inspectTargetDirt } from "./target-dirt.js";
import { assertWorktreeBinding, git, primaryRepositoryRoot, withReadOnlyGit } from "./workspace.js";
const samePath = (a, b) => typeof a === "string" && (process.platform === "win32"
    ? path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase()
    : path.resolve(a) === path.resolve(b));
const safeId = (value) => typeof value === "string" && /^[A-Za-z0-9_-]{1,160}$/.test(value);
const action = (tool, args, guidance) => ({ tool, arguments: args, guidance });
const validTime = (time) => typeof time === "string" && /^\d{4}-\d{2}-\d{2}T\d\d:\d\d:\d\d\.\d{3}Z$/.test(time) ? time : null;
function restrictHolderEvidence(value) {
    const { holder_id, ...summary } = value;
    const holder_key = safeId(holder_id) ? createHash("sha256").update(holder_id).digest("hex").slice(0, 12) : undefined;
    return { ...summary, ...(holder_key ? { holder_key } : {}) };
}
async function verifyRef(worktree, fullRef) {
    if (!fullRef.startsWith("refs/heads/"))
        throw new Error("expected a full local branch ref under refs/heads/");
    await git(["--no-optional-locks", "check-ref-format", fullRef], worktree);
}
function ownerRecords(entries, lease) {
    const owner = lease.payload;
    const match = (entry) => entry.id === owner.intentId ||
        entry.value.intentId === owner.intentId || entry.value.merge_id === owner.intentId ||
        entry.value.finalization_id === owner.intentId ||
        (typeof owner.operationToken === "string" && entry.value.operationToken === owner.operationToken);
    return entries.filter(entry => !entry.historical && match(entry));
}
function errorClass(error) {
    const e = error;
    if (e.code === "EACCES" || e.code === "EPERM")
        return "access_denied";
    if (e.code === "ENOENT" && path.basename(e.path ?? "") === "authority.key")
        return "store_unavailable";
    if (e.code === "ENOENT")
        return "record_changed";
    return "unverified_authority";
}
function activeWorktreeOwners(entries, binding) {
    return entries.filter(entry => !entry.historical && ["runs", "run-revisions"].includes(entry.bucket) &&
        samePath(entry.value.worktreePath, binding.topLevel) && safeId(entry.value.intentId) &&
        (entry.value.status !== "green" || isPendingPlanReview(entry.value)));
}
async function describeHolder(input, binding, root, store, lease, records, operator) {
    const payload = lease.payload;
    const ownerId = payload.intentId;
    if (!safeId(ownerId))
        throw new Error("invalid branch lease holder id");
    const id = branchLeaseResourceId(binding.commonGitDir, input.target_ref);
    const record = (...buckets) => records.find(entry => buckets.includes(entry.bucket));
    const intent = record("intents");
    const run = record("run-revisions", "runs");
    const begin = record("begin-operations");
    const beginRepository = record("begin-repositories");
    const beginLease = record("begin-leases");
    const beginWorktree = record("begin-workspaces");
    const merge = record("merge-revisions");
    const bookkeeping = record("bookkeeping-revisions");
    const handoff = records.find(entry => entry.bucket === "pause-handoffs" &&
        entry.value.intentId === ownerId && entry.value.runId === run?.value.runId && entry.value.revision === run?.value.revision);
    const boundRun = run && run.value.intentId === ownerId && run.value.leaseId === id &&
        run.value.leaseToken === payload.leaseToken && samePath(run.value.commonGitDir, binding.commonGitDir) &&
        run.value.branch === binding.branch;
    const boundBegin = begin && begin.value.intentId === ownerId && begin.value.leaseToken === payload.leaseToken &&
        begin.value.operationToken === payload.operationToken && begin.value.targetBranch === binding.branch &&
        begin.value.targetOid === payload.targetOid && beginRepository?.value.operationToken === begin.value.operationToken &&
        samePath(beginRepository?.value.commonGitDir, binding.commonGitDir) &&
        (!beginLease || beginLease.value.leaseId === id && beginLease.value.leaseToken === payload.leaseToken &&
            beginLease.value.leaseRevision === lease.revision);
    const mergeSide = merge && [merge.value.target_binding, merge.value.source_binding].find(side => side?.branch === binding.branch &&
        samePath(side.commonGitDir, binding.commonGitDir) && side.head === payload.targetOid);
    const boundMerge = merge && payload.operation === "integration-branch" && mergeSide &&
        merge.value.merge_id === ownerId && merge.value.session_id === payload.sessionId;
    const exact = boundRun ? run : boundBegin ? begin : boundMerge ? merge : undefined;
    const contradictory = (payload.commonGitDir !== undefined && !samePath(payload.commonGitDir, binding.commonGitDir)) ||
        (payload.targetBranch !== undefined && payload.targetBranch !== binding.branch) ||
        Boolean((run || begin || merge) && !exact) || Boolean(boundMerge && (boundRun || boundBegin));
    const session = exact?.value.sessionId ?? exact?.value.session_id ?? payload.sessionId;
    const ownerMatch = typeof session !== "string" || !input.session_id ? "unknown" : session === input.session_id ? "same" : "other";
    const activePhase = boundRun ? run?.value.phase : boundMerge ? merge?.value.state : boundBegin ? "reservation" : undefined;
    const lastEvidence = boundRun ? run?.value.evidence?.at(-1) : undefined;
    const lastAt = validTime(lastEvidence?.recordedAt ?? lastEvidence?.at ??
        (boundMerge ? merge?.value.recorded_at : boundBegin && !boundRun ? begin?.value.startedAt : run?.value.revision === 0 ? run.value.startedAt : undefined));
    const knownOperation = ["integration-branch", "worktree-storage", "begin"].includes(String(payload.operation))
        ? payload.operation : undefined;
    const diagnosticArgs = { project_root: root, target_worktree: binding.topLevel, target_branch: binding.branch, session_id: input.session_id };
    const command = "node plugins/captain-sdlc/scripts/repository-diagnostics.mjs diagnose-target --checkout <target-worktree> --target-ref <full-ref>";
    let next = { command, arguments: { checkout: binding.topLevel, target_ref: input.target_ref },
        guidance: "An authorized local operator should inspect this resource in the same Captain authority store and correlate the holder, generation and last durable progress before any decision." };
    if (!contradictory && operator && !input.session_id) {
        if (!exact || boundBegin && !boundRun && !beginWorktree) {
            const tool = boundBegin ? "captain_failed_begin_lease_diagnose" : "captain_branch_lease_diagnose";
            next = { ...action(tool, diagnosticArgs, "Supply the authenticated operator's current session ID to verify the exact generation and any existing recovery selection."), requires_operator_session: true };
        }
        else {
            next = { ...next, guidance: "Use the verified holder's own workflow to resume or finish this operation. Supply your current session ID to compare ownership." };
        }
    }
    if (!contradictory && input.session_id && operator) {
        if (exact && ownerMatch === "same" && boundMerge)
            next = action("captain_merge_status", { merge_id: ownerId, session_id: input.session_id }, "Read the same operation's status and its supported continuation; recover a lease only from the exact eligible selectors.");
        else if (exact && ownerMatch === "same" && boundRun)
            next = run?.value.phase === "complete" && run.value.status === "green"
                ? action("captain_prove", { intent_id: ownerId }, "The terminal proof path reconciles the completed owner's leases.")
                : action("captain_status", { intent_id: ownerId }, "Resume or finish this same run through its signed status and handoff.");
        else if (!exact || (boundBegin && !boundRun && !beginWorktree)) {
            try {
                const diagnosis = boundBegin ? await store.diagnoseFailedBegin({ ...diagnosticArgs, session_id: input.session_id }) :
                    await store.diagnose({ ...diagnosticArgs, session_id: input.session_id });
                const tool = boundBegin ? "captain_failed_begin_lease_diagnose" : "captain_branch_lease_diagnose";
                const selection = diagnosis.recovery?.args;
                next = { ...action(tool, diagnosticArgs, diagnosis.recovery
                        ? "The operator may decide whether to revoke only this exact resource generation. Existing evidence and worktrees are retained."
                        : "The authenticated diagnostic refused this recovery. Preserve the holder and consult the recorded refusal before any action."),
                    reason: diagnosis.reason, eligible: diagnosis.eligible, ...(selection ? { operator_selection: {
                            project_root: selection.project_root, target_worktree: selection.target_worktree, target_branch: selection.target_branch,
                            session_id: selection.session_id, old_intent_id: selection.old_intent_id,
                            expected_lease_revision: selection.expected_lease_revision, resource_generation: selection.resource_generation,
                            expected_head: selection.expected_head,
                        } } : {}) };
            }
            catch (error) {
                next = { ...next, diagnostic_status: errorClass(error) };
            }
        }
        else if (exact) {
            next = { ...next, guidance: "The holder's verified owner must complete or hand off the same operation. Use the actual owner session and supported lifecycle; no stopped-owner evidence was established." };
        }
    }
    const display = operator && !contradictory && exact ? formatIntentDisplay({
        intentId: ownerId, projectRoot: root, taskId: run?.value.taskId ?? begin?.value.taskId ?? intent?.value.taskId,
        taskTitle: intent?.value.taskTitle ?? (boundMerge ? "Merge preparation" : undefined), milestone: intent?.value.milestone,
    }) : undefined;
    return {
        state: "held", resource_id: id, holder_id: ownerId, revision: lease.revision,
        generation: branchLeaseGeneration(id, lease), legacy_storage: lease.legacy, owner_match: ownerMatch,
        ownership_evidence: contradictory ? "contradictory" : exact ? operator ? "verified" : "verified_restricted" :
            bookkeeping || intent ? "incomplete_record" : "missing_record",
        operation: knownOperation ?? (boundBegin ? "begin-reservation" : null),
        explanation: contradictory ? "Signed owner records disagree with the held resource." : exact
            ? operator ? "Current holder is linked to a signed operation." : "The holder has a signed operation. Private task details require the local operator diagnostic."
            : "No signed operation could be bound to this held generation. This lease is a blocker and owner activity is unknown.",
        ...(operator && !contradictory && exact ? {
            holder: display, owner_branch: run?.value.branch ?? beginWorktree?.value.branch ?? merge?.value.source_binding?.branch ?? null,
            owner_worktree: run?.value.worktreePath ?? beginWorktree?.value.worktreePath ?? merge?.value.source_worktree ?? null,
            phase: activePhase ?? null, status: run?.value.status ?? null, last_durable_action: boundRun ? "run revision" :
                boundMerge ? "merge revision" : "Begin reservation", last_durable_at: lastAt,
            prepared_commit: Boolean(run?.value.preparedCommit), retained_handoff: Boolean(handoff || run?.value.status === "paused"),
            evidence: records.filter(entry => ["intents", "begin-operations", "begin-leases", "begin-workspaces", "merge-revisions", "runs", "run-revisions", "pause-handoffs"].includes(entry.bucket))
                .map(entry => ({ bucket: entry.bucket, id: entry.bucket.startsWith("begin-") ? ownerId : entry.bucket === "pause-handoffs" ? ownerId : entry.id })),
        } : {}),
        next_step: next,
    };
}
export function diagnoseMergeTarget(dataRoot, input, access, checkedInventory) {
    return withReadOnlyGit(() => diagnoseBoundTarget(dataRoot, input, access, checkedInventory));
}
async function diagnoseBoundTarget(dataRoot, input, { operator }, checkedInventory) {
    await verifyRef(input.target_worktree, input.target_ref);
    const binding = await assertWorktreeBinding(input.target_worktree, input.target_ref.slice("refs/heads/".length));
    const primary = await primaryRepositoryRoot(binding.topLevel, binding.commonGitDir);
    const sources = [...new Set(input.source_refs ?? [])];
    await Promise.all(sources.map(async (ref) => {
        await verifyRef(binding.topLevel, ref);
        if (ref === input.target_ref)
            throw new Error("a waiting source must differ from its target");
        await git(["--no-optional-locks", "rev-parse", "--verify", `${ref}^{commit}`], binding.topLevel);
    }));
    const store = new BranchLeaseRecoveryStore(dataRoot);
    const snapshot = () => store.readBranchLeaseSnapshot(binding.commonGitDir, input.target_ref);
    const dirt = await inspectTargetDirt(binding);
    let changed = dirt.changed_during_inspection;
    let lease;
    let worktree_ownership = { state: "unverified" };
    const escalation = { command: "node plugins/captain-sdlc/scripts/repository-diagnostics.mjs diagnose-target --checkout <target-worktree> --target-ref <full-ref>",
        arguments: { checkout: binding.topLevel, target_ref: input.target_ref } };
    try {
        const candidate = await snapshot();
        let inventory;
        try {
            inventory = checkedInventory ?? await readAuthorityInventory(dataRoot);
        }
        catch (error) {
            worktree_ownership = { state: errorClass(error), next_step: escalation };
            if (candidate?.state === "held") {
                lease = { state: "held", ...(safeId(candidate.payload.intentId) ? { holder_id: candidate.payload.intentId } : {}), revision: candidate.revision,
                    generation: branchLeaseGeneration(branchLeaseResourceId(binding.commonGitDir, input.target_ref), candidate),
                    ownership_evidence: errorClass(error), next_step: escalation };
            }
        }
        if (inventory) {
            const owners = activeWorktreeOwners(inventory, binding);
            const valid = owners.length === 1 && owners[0].value.branch === binding.branch &&
                samePath(owners[0].value.commonGitDir, binding.commonGitDir) && samePath(owners[0].value.gitDir, binding.gitDir);
            worktree_ownership = owners.length === 0 ? { state: "absent" } : {
                state: valid ? "held" : "contradictory",
                ...(valid ? { holder_id: owners[0].value.intentId } : {}),
                ...(valid && operator ? { phase: owners[0].value.phase, status: owners[0].value.status } : {}),
                next_step: escalation,
            };
            const holder = candidate?.state === "held" ? ownerRecords(inventory, candidate) : [];
            inventory = undefined;
            if (candidate?.state === "held")
                lease = await describeHolder(input, binding, primary, store, candidate, holder, operator);
            // Repository audit verifies its shared snapshot again before returning.
            if (!checkedInventory) {
                const refreshed = await readAuthorityInventory(dataRoot);
                if (JSON.stringify(owners) !== JSON.stringify(activeWorktreeOwners(refreshed, binding)) ||
                    candidate?.state === "held" && JSON.stringify(holder) !== JSON.stringify(ownerRecords(refreshed, candidate)))
                    changed = true;
            }
        }
        if (candidate?.state !== "held")
            lease = { state: candidate ? "released" : "absent", ownership_evidence: "authoritative" };
        if (JSON.stringify(candidate) !== JSON.stringify(await snapshot()))
            changed = true;
    }
    catch (error) {
        lease = { state: errorClass(error), ownership_evidence: "inaccessible", next_step: escalation };
    }
    lease ??= { state: "unverified_authority", next_step: escalation };
    try {
        await assertWorktreeBinding(binding.topLevel, binding.branch, binding.commonGitDir, binding.head, false, binding.gitDir);
    }
    catch {
        changed = true;
    }
    if (changed) {
        lease = { ...lease, ownership_evidence: "changed_during_inspection", next_step: escalation };
        worktree_ownership = { ...worktree_ownership, state: "changed_during_inspection", next_step: escalation };
    }
    const separateWorktreeBlocker = worktree_ownership.state === "contradictory" ||
        worktree_ownership.state === "held" && worktree_ownership.holder_id !== lease.holder_id ||
        ["absent", "released"].includes(String(lease.state)) && !["absent", "held"].includes(String(worktree_ownership.state));
    const blockers = [
        ...(!["absent", "released"].includes(String(lease.state)) ? [{ kind: "branch_lease", affected_sources: sources }] : []),
        ...(separateWorktreeBlocker ? [{ kind: "worktree_owner", affected_sources: sources }] : []),
        ...(dirt.changes.length ? [{ kind: "target_dirt", affected_sources: sources }] : []),
        ...(dirt.uninspected_paths.length ? [{ kind: "target_worktree_coverage", affected_sources: sources }] : []),
        ...(dirt.git_operations.length ? [{ kind: "unfinished_git_operation", affected_sources: sources }] : []),
        ...(changed ? [{ kind: "changed_during_inspection", affected_sources: sources }] : []),
    ];
    return { read_only: true, captain_green: false, inspected_at: new Date().toISOString(),
        repository: { primary_checkout: primary, common_git_dir: binding.commonGitDir },
        target: { worktree: binding.topLevel, ref: input.target_ref, head: binding.head },
        affected_sources: sources, blockers, lease: operator ? lease : restrictHolderEvidence(lease),
        worktree_ownership: operator ? worktree_ownership : restrictHolderEvidence(worktree_ownership),
        dirt, changed_during_inspection: changed };
}
