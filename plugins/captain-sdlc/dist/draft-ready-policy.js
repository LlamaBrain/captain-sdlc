import { createHash } from "node:crypto";
import { readdir } from "node:fs/promises";
import path from "node:path";
import { putAuthorizedOnceExact, readAuthorizedReadOnly } from "./authority.js";
const hash = (value) => createHash("sha256").update(value).digest("hex");
const digest = (value) => hash(JSON.stringify(value));
const hold = (reason) => ({ status: "hold", reason });
const ref = (name) => name.startsWith("refs/heads/") ? name : "refs/heads/" + name;
const selector = (run) => [run.intentId, run.runId, run.sessionId, run.revision];
export const readyEvidenceId = (run, key) => digest([selector(run), key.repository.id, key.repository.fullName, key.pullNumber]);
async function exactTail(data, kind, id, revision) {
    if (!/^[A-Za-z0-9_-]+$/.test(id) || !Number.isSafeInteger(revision) || revision < 0)
        return false;
    for (const bucket of [kind + "-revisions", kind + "-watermarks"]) {
        const prefix = id + "-";
        const entries = (await readdir(path.join(data, bucket))).filter(file => file.startsWith(prefix) &&
            /^\d+\.json$/.test(file.slice(prefix.length)));
        if (entries.length !== revision + 1)
            return false;
        const names = new Set(entries);
        for (let i = 0; i <= revision; i++)
            if (!names.has(prefix + i + ".json"))
                return false;
    }
    return true;
}
async function current(data, kind, id, revision) {
    if (!await exactTail(data, kind, id, revision))
        throw new Error("Changed revision");
    let prior;
    let current;
    for (let index = 0; index <= revision; index++) {
        const slot = id + "-" + index;
        const record = await readAuthorizedReadOnly(data, kind + "-revisions", slot);
        const mark = await readAuthorizedReadOnly(data, kind + "-watermarks", slot);
        const name = kind === "run" ? "intentId" : "merge_id";
        const previous = kind === "run" ? "previousRevisionSha256" : "previous_sha256";
        if (record[name] !== id || record.revision !== index || record[previous] !== prior ||
            mark[name] !== id || mark.revision !== index || mark[kind === "run" ? "runSha256" : "sha256"] !== digest(record) ||
            (kind === "run" && (mark.schemaVersion !== 1 || mark.runId !== record.runId || mark[previous] !== prior)))
            throw new Error("Invalid signed revision or watermark");
        current = record;
        prior = digest(record);
    }
    return current;
}
// The independent provider can update only remote observations, never the local
// proof, authority, required workflows, consent, recipient or transition plan.
async function providerSnapshot(data, id, policy, canReconcile = false) {
    const revisions = "ready-observation-revisions", marks = "ready-observation-watermarks";
    const count = async (name) => {
        const files = await readdir(path.join(data, name)).catch(error => {
            if (error.code === "ENOENT")
                return [];
            throw error;
        });
        return files.filter(file => file.startsWith(id + "-") && file.endsWith(".json")).length;
    };
    const size = await count(revisions);
    const marked = await count(marks);
    const interrupted = canReconcile && marked + 1 === size;
    if (size !== marked && !interrupted)
        throw new Error("Provider history incomplete");
    const fields = ["head", "base", "tree", "mergeHead", "draft", "marked", "draftRuns",
        "historyComplete", "deliverySettled", "runs"];
    const b = policy.view.binding;
    let previous, active;
    function validate(s) {
        if (Object.keys(s).length !== fields.length || !fields.every(name => Object.hasOwn(s, name)) ||
            ![b.sourceHead, b.finalHead].includes(s.head) || b.base !== s.base || b.tree !== s.tree ||
            typeof s.draft !== "boolean" || typeof s.marked !== "boolean" || typeof s.deliverySettled !== "boolean" ||
            s.historyComplete !== true || !Array.isArray(s.runs) || !Array.isArray(s.draftRuns))
            throw new Error("Invalid remote facts or changed observation binding");
        const baseline = active ?? policy.view;
        if (baseline.draftRuns.some(run => !s.draftRuns.includes(run)) ||
            baseline.runs.some(prior => !s.runs.some(run => run.id === prior.id && run.attempt === prior.attempt &&
                run.provider === prior.provider && run.workflow === prior.workflow && run.event === prior.event &&
                run.head === prior.head && run.base === prior.base && run.action === prior.action &&
                run.mergeHead === prior.mergeHead)))
            throw new Error("Previously observed hosted work disappeared");
    }
    for (let revision = 0; revision < size; revision++) {
        const slot = id + "-" + revision;
        const item = await readAuthorizedReadOnly(data, revisions, slot);
        // A crash may leave exactly one authenticated terminal revision without
        // its receipt. Check every predecessor and never infer a missing revision.
        const mark = revision < marked
            ? await readAuthorizedReadOnly(data, marks, slot)
            : undefined;
        const s = item.snapshot;
        if (item.schemaVersion !== 1 || item.evidenceId !== id || item.revision !== revision ||
            item.previousSha256 !== previous || item.policyDigest !== digest(policy) ||
            (revision < marked && (mark?.evidenceId !== id || mark.revision !== revision || mark.sha256 !== digest(item))))
            throw new Error("Invalid provider revision");
        validate(s);
        previous = digest(item);
        active = s;
    }
    if (size !== await count(revisions) || marked !== await count(marks))
        throw new Error("Provider history changed");
    return { active, validate, previous, size, interrupted };
}
async function liveEvidence(provider, id) {
    const [grant, approval] = await Promise.all([provider.grant(id), provider.review(id)]);
    if (!grant || !approval || grant.sessionId !== grant.policy.run.sessionId ||
        approval.sessionId !== approval.review.reviewer || grant.sessionId === approval.sessionId)
        throw new Error("Provider identities missing or inconsistent");
    // Detach each sample from mutable provider objects before the next await.
    return structuredClone({ policy: grant.policy, review: approval.review, snapshot: grant.snapshot });
}
// Revalidate authenticated dependencies each time the effect driver observes
// the candidate. Local signed state alone never supplies provider authority.
export async function loadHostedReadyObservation(dataRoot, owner, key, provider) {
    if (!provider)
        return hold("missing authenticated grant and independent review provider");
    return inspectEvidence(dataRoot, owner, key, provider);
}
export async function loadReadyObservation(dataRoot, owner, key) {
    return inspectEvidence(dataRoot, owner, key);
}
async function inspectEvidence(dataRoot, owner, key, provider) {
    const id = readyEvidenceId(owner, key);
    let stage = "upstream readiness grant and policy";
    try {
        const facts = provider && await liveEvidence(provider, id);
        const policy = facts?.policy ?? await readAuthorizedReadOnly(dataRoot, "ready-policy", id);
        const { view, mergeId, mergeRevision } = policy, b = view.binding;
        if (policy.schemaVersion !== 1 || policy.gatesBeforeReady !== true || view.localOnly !== false || view.policyVerified !== true ||
            typeof policy.reviewRequiredBeforeMerge !== "boolean" ||
            digest(selector(policy.run)) !== digest(selector(owner)) || digest(policy.key) !== digest(key) ||
            b.owner !== owner.sessionId || b.pullNumber !== key.pullNumber || digest(b.repository) !== digest(key.repository) ||
            !view.grant || !Array.isArray(view.grant.effects) || !Array.isArray(view.grant.hostedChecks) ||
            !view.grant.effects.every(action => ["ready", "push", "restore", "dispatch"].includes(action)) ||
            digest(view.grant.binding) !== digest(b))
            return hold("unbound, local-only or incomplete readiness grant");
        stage = "independent review";
        const review = facts?.review ?? await readAuthorizedReadOnly(dataRoot, "ready-reviews", id);
        if (review.schemaVersion !== 1 || digest(selector(review.run)) !== digest(selector(owner)) ||
            digest(review.binding) !== digest(b) || review.policyDigest !== digest(policy) || !review.reviewer?.trim() ||
            review.reviewer === owner.sessionId || review.approved !== true || review.blockers !== 0)
            return hold("missing or blocked independent review on this exact candidate");
        stage = "current signed local qualification";
        const run = await current(dataRoot, "run", owner.intentId, owner.revision);
        // An adopted implementation target names the PR source branch.
        if (run.targetBranch !== undefined && ref(run.targetBranch) !== b.sourceRef)
            return hold("adopted implementation branch differs from the selected source");
        if (digest(selector(run)) !== digest(selector(owner)) || run.status !== "green" || run.phase !== "complete" ||
            ref(run.branch) !== b.sourceRef || run.committedState?.head !== b.finalHead ||
            run.committedState.tree !== b.tree || run.committedState.status !== "" ||
            !run.evidence.some(e => e.kind === "proof_passed" && e.head === b.finalHead && e.tree === b.tree))
            return hold("local qualification is not current for the selected final head and tree");
        stage = "signed proposed merge and required gates";
        const prep = await current(dataRoot, "merge", mergeId, mergeRevision);
        const repository = prep.hosted_repository;
        if (repository !== undefined && (repository.id !== key.repository.id || repository.fullName !== key.repository.fullName))
            return hold("signed proposed merge belongs to another hosted repository");
        if (prep.target_binding.branch !== undefined && prep.target_binding.branch !== prep.target_branch)
            return hold("signed proposed merge destination differs from its checkout");
        const tested = prep.ready_inputs?.source;
        if (prep.session_id !== owner.sessionId || prep.state !== "ready" || prep.source_worktree !== run.worktreePath ||
            prep.source_binding.commonGitDir !== run.commonGitDir || prep.source_binding.branch !== run.branch ||
            prep.source_binding.head !== b.finalHead || ref(prep.target_branch) !== b.targetRef ||
            prep.target_binding.head !== b.base || tested?.head !== b.finalHead || tested.status !== "" ||
            tested.tree !== view.landing.tree || prep.integration_inputs || prep.retirement_authorization ||
            prep.prepared_commit || prep.prepared_merge || !prep.scopes.length || prep.scopes.length !== prep.gates.length ||
            prep.gates.some((g, i) => g.exitCode !== 0 || g.scope !== prep.scopes[i] || !prep.captured_policy.commands[g.scope] ||
                g.commandSha256 !== hash(prep.captured_policy.commands[g.scope])))
            return hold("proposed merge does not match the current destination and proof");
        stage = "provider observation revisions";
        const history = await providerSnapshot(dataRoot, id, policy, !!facts?.snapshot);
        const snapshot = history.active;
        if (provider && facts) {
            if (snapshot && !facts.snapshot)
                return hold("missing current provider observation");
            if (facts.snapshot)
                history.validate(facts.snapshot);
            stage = "current grant and independent review provider";
            if (digest(facts) !== digest(await liveEvidence(provider, id)))
                return hold("grant, review, or observation changed during verification");
        }
        stage = "final ownership and withdrawal check";
        if (!await exactTail(dataRoot, "run", owner.intentId, owner.revision) || !await exactTail(dataRoot, "merge", mergeId, mergeRevision))
            return hold("owner or merge evidence moved");
        try {
            await readAuthorizedReadOnly(dataRoot, "ready-withdrawals", id);
            return hold("readiness grant withdrawn");
        }
        catch (error) {
            if (error.code !== "ENOENT" || path.resolve(error.path) !== path.resolve(dataRoot, "ready-withdrawals", id + ".json"))
                throw error;
        }
        if (provider && facts) {
            // Only verified host evidence reaches the journal. Exact writes are
            // idempotent on concurrent delivery and never replace a conflicting fact.
            stage = "signed upstream grant and independent review";
            await putAuthorizedOnceExact(dataRoot, "ready-policy", id, policy);
            await putAuthorizedOnceExact(dataRoot, "ready-reviews", id, review);
            if (history.interrupted) {
                const revision = history.size - 1;
                await putAuthorizedOnceExact(dataRoot, "ready-observation-watermarks", id + "-" + revision, { evidenceId: id, revision, sha256: history.previous });
            }
            if (facts.snapshot && (!snapshot || digest(snapshot) !== digest(facts.snapshot))) {
                const item = {
                    schemaVersion: 1, evidenceId: id, revision: history.size,
                    ...(history.previous ? { previousSha256: history.previous } : {}),
                    policyDigest: digest(policy), snapshot: facts.snapshot,
                };
                const slot = id + "-" + history.size;
                await putAuthorizedOnceExact(dataRoot, "ready-observation-revisions", slot, item);
                await putAuthorizedOnceExact(dataRoot, "ready-observation-watermarks", slot, { evidenceId: id, revision: history.size, sha256: digest(item) });
            }
            if (digest(facts) !== digest(await liveEvidence(provider, id)))
                return hold("provider observation changed before signed readback");
            const saved = await loadReadyObservation(dataRoot, owner, key);
            if (saved.status === "ready" && facts.snapshot) {
                for (const field of Object.keys(facts.snapshot)) {
                    if (digest(saved.observation[field]) !== digest(facts.snapshot[field]))
                        return hold("provider history changed during readback");
                }
            }
            return saved;
        }
        return { status: "ready", observation: { ...view, ...snapshot, proof: {
                    head: b.finalHead, tree: b.tree, base: b.base, local: true, reviewed: true, blockers: 0,
                    beforeReview: true, beforeMerge: policy.reviewRequiredBeforeMerge === false, proposedMerge: true,
                } } };
    }
    catch {
        return hold("missing or invalid " + stage);
    }
}
/** During the signed Merge Back transition the original Prep is no longer the
 * tail. Recheck the independent principals, unchanged run and signed readiness
 * evidence here. The integration writer checks the Prep and transition itself. */
export async function currentWorkerProof(data, run, key, provider, observed) {
    try {
        const id = readyEvidenceId(run, key);
        const facts = await liveEvidence(provider, id);
        const { policy, review, snapshot } = facts;
        const binding = observed.binding;
        const local = await current(data, "run", run.intentId, run.revision);
        if (local.phase !== "complete" || local.status !== "green" ||
            digest(selector(local)) !== digest(selector(run)) || run.sessionId !== binding.owner ||
            local.committedState?.head !== binding.finalHead || local.committedState.tree !== binding.tree ||
            local.committedState.status !== "" || !local.evidence.some(item => item.kind === "proof_passed" &&
            item.head === binding.finalHead && item.tree === binding.tree) ||
            digest(policy.key) !== digest(key) || digest(selector(policy.run)) !== digest(selector(run)) ||
            digest(selector(review.run)) !== digest(selector(run)) || review.policyDigest !== digest(policy) ||
            review.approved !== true || review.blockers !== 0 || !review.reviewer.trim() ||
            digest(review.binding) !== digest(binding) || policy.gatesBeforeReady !== true ||
            observed.proof.beforeMerge !== (policy.reviewRequiredBeforeMerge === false) ||
            digest(await readAuthorizedReadOnly(data, "ready-policy", id)) !== digest(policy) ||
            digest(await readAuthorizedReadOnly(data, "ready-reviews", id)) !== digest(review))
            return;
        const { proof: _proof, ...view } = observed;
        const history = await providerSnapshot(data, id, policy, false);
        if (digest(snapshot ?? null) !== digest(history.active ?? null) ||
            digest({ ...policy.view, ...snapshot }) !== digest(view) ||
            digest(facts) !== digest(await liveEvidence(provider, id)))
            return;
        try {
            await readAuthorizedReadOnly(data, "ready-withdrawals", id);
            return;
        }
        catch (error) {
            if (error.code !== "ENOENT" || path.resolve(error.path) !== path.resolve(data, "ready-withdrawals", id + ".json"))
                return;
        }
        if (!await exactTail(data, "run", run.intentId, run.revision))
            return;
        return { proofId: digest(local), reviewId: digest(review), mergeId: policy.mergeId, revision: policy.mergeRevision };
    }
    catch {
        return;
    }
}
