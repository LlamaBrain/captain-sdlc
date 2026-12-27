import path from "node:path";
import { readAuthorizedLeaseSnapshotReadOnly } from "./authority.js";
import { branchLeaseGeneration, branchLeaseResourceId, readAuthorityInventory, readLeaseInventory } from "./branch-lease-recovery.js";
import { formatIntentDisplay } from "./intent-display.js";
import { git, primaryRepositoryRoot } from "./workspace.js";
const pathKey = (value) => process.platform === "win32" ? path.resolve(value).toLowerCase() : path.resolve(value);
const samePath = (left, right) => typeof left === "string" && pathKey(left) === pathKey(right);
export async function lookupRepositoryIntent(dataRoot, { checkout, query }, operator) {
    if (!operator)
        return { read_only: true, repository: null, status: "access_restricted", candidates: null,
            next_step: { command: "Use the absolute installed scripts/repository-diagnostics.mjs path with node, lookup-intent, --checkout, and --query.",
                arguments: { checkout, query } } };
    const topLevel = await git(["--no-optional-locks", "rev-parse", "--show-toplevel"], checkout);
    const common = path.resolve(await git(["--no-optional-locks", "rev-parse", "--path-format=absolute", "--git-common-dir"], topLevel));
    const primary = await primaryRepositoryRoot(topLevel, common);
    const repository = { primary_checkout: primary, common_git_dir: common };
    const result = (status, candidates = null) => ({ read_only: true, repository, status, candidates });
    const text = query.trim().toLowerCase();
    if (!text || text.length > 512 || /[\x00-\x1f]/.test(text))
        throw new Error("supply a full intent ID, unique prefix, task label, branch, or worktree");
    try {
        await readAuthorizedLeaseSnapshotReadOnly(dataRoot, branchLeaseResourceId(common, "refs/heads/captain/lookup-probe"));
        const [entries, leases, refs] = await Promise.all([
            readAuthorityInventory(dataRoot), readLeaseInventory(dataRoot),
            git(["--no-optional-locks", "for-each-ref", "--format=%(refname)", "refs/heads"], topLevel),
        ]);
        const branchResources = new Map(refs.split(/\r?\n/).filter(Boolean).map(ref => [branchLeaseResourceId(common, ref), ref]));
        const current = entries.filter(entry => !entry.historical);
        const runs = new Map(current.filter(entry => ["runs", "run-revisions"].includes(entry.bucket) && samePath(entry.value.commonGitDir, common))
            .map(entry => [entry.value.intentId, entry]));
        const merges = new Map(current.filter(entry => entry.bucket === "merge-revisions" && samePath(entry.value.source_binding?.commonGitDir, common))
            .map(entry => [entry.value.merge_id, entry]));
        const localLeases = leases.filter(({ id, snapshot }) => snapshot.state === "held" &&
            (branchResources.has(id) || samePath(snapshot.payload.commonGitDir ?? snapshot.payload.common_git_dir, common) ||
                runs.has(snapshot.payload.intentId) || merges.has(snapshot.payload.intentId)));
        const intents = new Map();
        for (const entry of current.filter(entry => entry.bucket === "intents" && entry.id === entry.value.intentId)) {
            if (!samePath(entry.value.projectRoot, primary) && !runs.has(entry.id)) {
                let projectCommon;
                try {
                    projectCommon = await git(["--no-optional-locks", "rev-parse", "--path-format=absolute", "--git-common-dir"], entry.value.projectRoot);
                }
                catch {
                    continue;
                }
                if (!samePath(projectCommon, common))
                    continue;
            }
            intents.set(entry.id, entry);
        }
        const ids = new Set([...intents.keys(), ...runs.keys(), ...merges.keys(), ...localLeases.map(entry => entry.snapshot.payload.intentId)]);
        const candidates = [...ids].sort().map(id => {
            const intent = intents.get(id), run = runs.get(id), merge = merges.get(id);
            const held = localLeases.filter(item => item.snapshot.payload.intentId === id);
            const branch = run?.value.branch ?? merge?.value.source_binding?.branch ?? null;
            const worktree = run?.value.worktreePath ?? merge?.value.source_worktree ?? null;
            return {
                ...formatIntentDisplay({ intentId: id, projectRoot: primary, taskId: run?.value.taskId ?? intent?.value.taskId,
                    taskTitle: intent?.value.taskTitle ?? (merge ? "Merge preparation" : undefined), milestone: intent?.value.milestone }),
                branch, worktree, phase: run?.value.phase ?? merge?.value.state ?? null,
                evidence: [intent, run, merge].flatMap(entry => entry ? [{ bucket: entry.bucket, id: entry.id }] : []),
                held_resources: held.map(({ id, snapshot }) => ({ resource_id: id, ref: branchResources.get(id) ?? null, revision: snapshot.revision,
                    generation: branchLeaseGeneration(id, snapshot) })),
                coverage_gap: !intent && !run && !merge ? "No signed owning task or merge was found. Diagnose the held resource by its full ref." :
                    !intent ? "No original intent record is available. The display uses verified run or merge evidence." : null,
            };
        });
        const exact = candidates.find(candidate => candidate.intent_id.toLowerCase() === text);
        if (exact)
            return result("found", [exact]);
        const match = candidates.filter(candidate => candidate.intent_id.toLowerCase().startsWith(text) ||
            (text.length >= 4 && candidate.intent_id.replace(/^(?:intent|merge)-/i, "").toLowerCase().startsWith(text)) ||
            [candidate.title, candidate.label, candidate.branch, candidate.worktree, ...candidate.held_resources.map(item => item.ref)]
                .some(value => typeof value === "string" && value.toLowerCase().includes(text)));
        return result(match.length > 1 ? "ambiguous" : match.length === 1 ? "found" : "no_matching_record", match);
    }
    catch (error) {
        const code = error.code;
        return result(code === "EACCES" || code === "EPERM" ? "access_denied" : code === "ENOENT" ? "store_unavailable" : "unverified_authority");
    }
}
