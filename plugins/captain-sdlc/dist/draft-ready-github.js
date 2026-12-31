import { draftDefinitions, draftEvents, possibleDraftEvent } from "./draft-actions.js";
function requireFact(value, message) {
    if (!value)
        throw Error("Readiness unverified: " + message);
}
const oid = (value) => /^[a-f0-9]{40}$/.test(value);
const validId = (value) => Number.isSafeInteger(value) && value > 0;
const same = (a, b) => a.length === b.length && new Set(a).size === a.length &&
    new Set(b).size === b.length && a.every(x => b.includes(x));
// The GitHub API supplies run identity and attempts, but not the webhook action or
// authorization. Match those to independent trusted evidence before adopting a run.
async function verifyJobs(get, run) {
    const reply = await get("/actions/runs/" + run.id + "/attempts/1/jobs?per_page=100");
    requireFact(Array.isArray(reply?.jobs) && reply.jobs.length < 100 && reply.total_count === reply.jobs.length &&
        same(reply.jobs.map((j) => j.name), Object.keys(run.checks)), "job coverage " + run.id);
    for (const job of reply.jobs) {
        const path = job.check_run_url?.match(/\/check-runs\/([1-9]\d*)$/);
        requireFact(path && String(job.run_id) === run.id && job.run_attempt === 1 &&
            [run.head, run.mergeHead].includes(job.head_sha), "job identity " + run.id);
        const check = await get("/check-runs/" + path[1]);
        requireFact(String(check?.id) === path[1] && String(check.app?.id) === run.provider && check.name === job.name &&
            check.head_sha === job.head_sha && check.status === job.status && check.conclusion === job.conclusion, "check source " + run.id);
        const result = job.status === "completed" ? job.conclusion :
            job.status === "in_progress" ? "running" : job.status === "queued" ? "queued" : undefined;
        requireFact(Boolean(result) && result === run.checks[job.name], "check result " + run.id);
    }
}
async function verifyHistory(get, s, workflows) {
    const heads = new Set([s.binding.sourceHead, s.binding.finalHead, s.head, s.mergeHead]);
    const seen = new Set();
    // Enumerate runs by source branch as well as exact head. Some events are bound to
    // a merge ref or the target. The caller also supplies the durable time-window ledger.
    const queries = new Set(["branch=" + encodeURIComponent(s.binding.sourceRef.slice(11)),
        "head_sha=" + s.head, "head_sha=" + s.mergeHead]);
    for (const query of queries) {
        const page = await get("/actions/runs?per_page=100&" + query);
        requireFact(Array.isArray(page?.workflow_runs) && page.total_count === page.workflow_runs.length &&
            page.total_count < 100, "run history");
        for (const item of page.workflow_runs) {
            requireFact(validId(item?.id) && oid(item.head_sha) && Array.isArray(item.pull_requests), "history coverage");
            const attached = item.pull_requests.find((p) => p.number === s.binding.pullNumber);
            // A PR may retain the same source after requalification on a new base.
            // Only a completed run with an explicit, different base is historical.
            if (attached && item.event === "pull_request" && item.status === "completed" &&
                oid(attached.base?.sha) && attached.base.sha !== s.base && attached.head?.sha === item.head_sha &&
                item.head_sha !== s.mergeHead && !s.runs.some(r => r.id === String(item.id)))
                continue;
            if (!heads.has(item.head_sha)) {
                // A previous failure belongs to its original candidate. Keep ambiguous PR
                // merge runs in scope until their head association can be established.
                if (!attached || (oid(attached.head?.sha) && !heads.has(attached.head.sha) &&
                    item.head_sha === attached.head.sha))
                    continue;
            }
            const run = s.runs.find(x => x.id === String(item.id));
            requireFact(run && run.attempt === 1 && item.run_attempt === run.attempt && item.event === run.event &&
                item.path === run.workflow && item.workflow_id === workflows.get(item.path) &&
                (item.head_sha === run.head || item.head_sha === run.mergeHead) && run.head === s.head &&
                run.base === s.base && run.mergeHead === s.mergeHead, "unreconciled run " + item.id);
            if (run.event === "push" || run.event === "workflow_dispatch")
                requireFact(item.head_branch === s.binding.sourceRef.slice(11), "wrong source branch " + item.id);
            if (run.event === "pull_request" || run.event === "pull_request_target")
                requireFact(attached?.base?.sha === s.base && attached.head?.sha === run.head, "stale test merge " + item.id);
            if (Object.values(run.checks).every(status => status === "success"))
                requireFact(item.status === "completed" && item.conclusion === "success", "incomplete run " + item.id);
            if (!seen.has(run.id))
                await verifyJobs(get, run);
            seen.add(run.id);
        }
    }
    requireFact(same([...seen], s.runs.map(r => r.id)), "missing or duplicate runs");
}
/** Additional remote fence for a trusted ReadyHost. No grant, policy or local proof
 * can be constructed by passing a PR number or user-supplied status to this reader. */
export async function observeReadyGitHub(trusted, deps) {
    const s = structuredClone(trusted);
    const { repository, sourceRef, targetRef, pullNumber, sourceHead, finalHead, base } = s.binding;
    const source = sourceRef.slice(11), target = targetRef.slice(11);
    requireFact(/^[\w.-]+\/[\w.-]+$/.test(repository.fullName) && validId(repository.id) && validId(pullNumber) &&
        [sourceRef, targetRef].every(r => /^refs\/heads\/[\w./-]+$/.test(r) && !r.includes("..")) &&
        [sourceHead, finalHead, base, s.head, s.tree].every(oid) && s.mergeHead && oid(s.mergeHead) &&
        s.historyComplete && s.policyVerified && s.otherTriggersExcluded, "policy and history");
    const get = async (path) => JSON.parse(await deps.gh(["api", "repos/" + repository.fullName + path]));
    const repo = await get("");
    requireFact(repo?.id === repository.id && repo.full_name === repository.fullName &&
        typeof repo.default_branch === "string", "repository");
    const readPull = async () => {
        const pr = await get("/pulls/" + pullNumber);
        requireFact(pr?.number === pullNumber && pr.state === "open" && pr.auto_merge === null && typeof pr.draft === "boolean" &&
            pr.head?.repo?.id === repository.id && pr.head.ref === source && pr.base?.repo?.id === repository.id &&
            pr.base.ref === target && pr.base.sha === base && pr.head.sha === s.head &&
            [sourceHead, finalHead].includes(pr.head.sha) && pr.merge_commit_sha === s.mergeHead && pr.mergeable === true, "head, base, draft or mergeability");
        return pr.draft;
    };
    s.draft = await readPull();
    if (s.draft !== trusted.draft)
        s.deliverySettled = false;
    const commit = await get("/git/commits/" + s.head);
    requireFact(commit?.sha === s.head && commit.tree?.sha === s.tree && typeof commit.message === "string" &&
        commit.message.includes("[skip ci]") === s.marked, "source tree or skip instruction");
    const merge = await get("/git/commits/" + s.mergeHead);
    requireFact(merge?.sha === s.mergeHead && Array.isArray(merge.parents) && merge.parents.length === 2 &&
        merge.parents[0]?.sha === base && merge.parents[1]?.sha === s.head &&
        oid(s.landing.tree) && merge.tree?.sha === s.landing.tree, "proposed merge parents or tree");
    const pulls = await get("/pulls?state=open&per_page=100");
    requireFact(Array.isArray(pulls) && pulls.length < 100 && pulls.every(p => p?.head && p?.base && p.base.ref !== source) &&
        pulls.filter(p => p.head.repo?.id === repository.id && p.head.ref === source).length === 1 &&
        pulls.some(p => p.number === pullNumber && p.head.sha === s.head && p.base.sha === base && p.draft === s.draft), "incomplete or shared branch");
    const feature = s.topology.feature;
    if (feature && feature.ref === targetRef) {
        const matches = pulls.filter(p => p.head.repo?.id === repository.id && p.head.ref === target);
        requireFact(feature.pull ? matches.length === 1 && matches[0].number === feature.pull.number &&
            matches[0].draft === true && matches[0].head.sha === base &&
            matches[0].base.ref === feature.destination.slice(11) : matches.length === 0, "feature draft drift");
    }
    const main = await get("/branches/" + encodeURIComponent(repo.default_branch));
    requireFact(oid(main?.commit?.sha) && main.name === repo.default_branch, "default branch");
    const files = await draftDefinitions(deps, new Set([main.commit.sha, base, sourceHead, finalHead]));
    const inventory = await get("/actions/workflows?per_page=100");
    requireFact(Array.isArray(inventory?.workflows) && inventory.workflows.length < 100 &&
        inventory.total_count === inventory.workflows.length, "workflow listing");
    const workflows = new Map();
    for (const w of inventory.workflows) {
        requireFact(w?.state === "active" && validId(w.id) && !workflows.has(w.path), "workflow activity");
        workflows.set(w.path, w.id);
    }
    requireFact(same(files.map(f => f.path), [...workflows.keys()]), "changed workflow versions or coverage");
    const matched = new Set();
    for (const file of files) {
        for (const { event, filters } of draftEvents(file.text)) {
            if (["schedule", "workflow_call"].includes(event))
                continue;
            const claims = s.workflows.filter(w => w.workflow === file.path && w.event === event);
            requireFact(claims.length === 1, "unmapped trigger " + file.path + " " + event);
            const claim = claims[0];
            const types = filters.types === undefined ? [] : Array.isArray(filters.types) ? filters.types : [filters.types];
            requireFact(same(claim.types ?? [], types) && /^\d+$/.test(claim.provider), "trigger actions or provider");
            if (event !== "workflow_dispatch") {
                const possible = possibleDraftEvent(event, filters, event === "push" ? source : target);
                requireFact(possible ? claim.branch !== "no" : claim.branch === "no", "branch filter drift");
            }
            matched.add(claim);
        }
    }
    requireFact(matched.size === s.workflows.length, "unavailable workflow");
    const providers = Object.create(null);
    for (const ref of [source, target]) {
        const branch = await get("/branches/" + encodeURIComponent(ref));
        // Rulesets do not describe classic branch protection. A protected ref requires
        // independent confirmation of the applicable classic policy before promotion.
        requireFact(branch?.name === ref && branch.commit?.sha === (ref === source ? s.head : base) &&
            typeof branch.protected === "boolean", "branch moved or protection unknown on " + ref);
        const rules = await get("/rules/branches/" + encodeURIComponent(ref));
        requireFact(Array.isArray(rules), "rules visibility");
        const summary = branch.protection?.required_status_checks;
        const rulesOnly = branch.protection?.enabled === false && summary?.enforcement_level === "off" &&
            Array.isArray(summary.checks) && !summary.checks.length && Array.isArray(summary.contexts) &&
            !summary.contexts.length && rules.length > 0 &&
            rules.every(rule => ["non_fast_forward", "deletion"].includes(rule?.type));
        if (branch.protected && !(rulesOnly && ref === target)) {
            requireFact(ref === target, "protected source branch " + ref);
            const protection = await get("/branches/" + encodeURIComponent(ref) + "/protection")
                .catch(() => { throw Error("Readiness unverified: branch protection unavailable on " + ref); });
            const status = protection?.required_status_checks;
            requireFact(Array.isArray(status?.contexts) && Array.isArray(status.checks) &&
                same(status.contexts, status.checks.map((c) => c?.context)), "incomplete branch protection " + ref);
            rules.push({ type: "required_status_checks", parameters: { required_status_checks: status.checks.map((c) => ({ context: c.context, integration_id: c.app_id })) } });
        }
        for (const rule of rules) {
            if (["non_fast_forward", "deletion"].includes(rule?.type))
                continue;
            requireFact(rule.type === "required_status_checks" && ref === target &&
                Array.isArray(rule.parameters?.required_status_checks), "unmapped rule on " + ref);
            for (const check of rule.parameters.required_status_checks) {
                const required = s.topology.feature?.ref === targetRef ? s.mandatoryWorker : s.required;
                const producers = s.workflows.filter(w => w.checks.includes(check.context));
                const provider = String(check.integration_id);
                requireFact(required.includes(check.context) && validId(check.integration_id) && producers.length > 0 &&
                    producers.every(w => w.provider === provider), "unaccounted required check " + check.context);
                providers[check.context] = provider;
            }
        }
    }
    const prior = s.requiredProviders ?? {};
    requireFact(Object.entries(prior).every(([context, provider]) => providers[context] === provider), "required provider drift");
    if (Object.keys(providers).length)
        Object.assign(s, { requiredProviders: providers });
    await verifyHistory(get, s, workflows);
    requireFact(await readPull() === s.draft, "concurrent PR change");
    return s;
}
