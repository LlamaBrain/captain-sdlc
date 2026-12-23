import { createHash } from "node:crypto";
import { executionHead } from "./lifecycle.js";
import { captureReferenceArtifacts } from "./reference-archive.js";
import { enrollManagedClone, measureManagedClone } from "./temporary-clone-inventory.js";
import { WorktreeCompaction } from "./worktree-compaction.js";
const digest = (value) => createHash("sha256").update(value).digest("hex");
const pathKey = (value) => process.platform === "win32" ? value.toLowerCase() : value;
function binding(run, registration) {
    return { registration, ownerId: run.intentId, policy: run.policy, inventoryRoots: run.policy.retainedStorage?.inventoryRoots };
}
export function createRetainedLifecycleStorage(dataRoot, engine = new WorktreeCompaction(dataRoot)) {
    return {
        pendingOwners: commonGitDir => engine.pendingOwners(commonGitDir),
        async recordProduced({ run, registration, generation, assertOwner }) {
            if (generation.clones?.length) {
                const { scope, revision, producerSha256 } = generation;
                const command = run.policy.commands[scope], roots = run.policy.outputRetention?.roots[scope] ?? [];
                if (!run.policy.retainedStorage?.producerManifests[scope] || revision !== run.revision || !command || digest(command) !== producerSha256 ||
                    generation.clones.some(clone => !roots.includes(clone.outputRoot))) {
                    throw new Error("Temporary clone manifest does not match the captured successful producer scope.");
                }
                for (const clone of generation.clones) {
                    await enrollManagedClone(dataRoot, registration, clone, { scope, revision, sha256: producerSha256 }, assertOwner);
                }
            }
            if (generation.files.length)
                await engine.recordGeneratedOutput(binding(run, registration), generation, assertOwner);
        },
        async compact({ run, registration, checkpoint, options, assertOwner }) {
            const archiveRoot = process.env.CAPTAIN_REFERENCE_ARCHIVE_ROOT;
            const selectedReferences = run.policy.retainedStorage?.referencePaths ?? [];
            const referencePaths = new Set(selectedReferences.map(pathKey));
            const result = await engine.compact(binding(run, registration), {
                budgetBytes: options.budgetBytes ?? Number.MAX_SAFE_INTEGER,
                recoveryOnly: checkpoint === "startup",
                measureNestedClone: (root, limit) => measureManagedClone(dataRoot, registration, root, limit),
                protectedPaths: archiveRoot ? options.protectedPaths : [...options.protectedPaths, ...selectedReferences],
                ...(archiveRoot && referencePaths.size ? { referenceFor: async (planned) => {
                        const required = planned.filter(file => referencePaths.has(pathKey(file.path)));
                        if (!required.length)
                            return undefined;
                        const controlRoots = [dataRoot, run.commonGitDir];
                        const artifacts = await captureReferenceArtifacts(run.worktreePath, required.map(file => file.path), controlRoots);
                        const sourceOid = executionHead(run), targetOid = run.baseHead;
                        return {
                            archiveRoot, projectKey: `captain-${digest(run.commonGitDir).slice(0, 16)}`, projectRoot: registration.project_root,
                            commonGitDir: run.commonGitDir, sourceWorktree: run.worktreePath, controlRoots, feature: "worktree-compaction",
                            identity: `compact-${digest(JSON.stringify({ owner: run.intentId, sourceOid, targetOid, artifacts })).slice(0, 48)}`,
                            provenance: { sourceOid, targetOid, disposition: "selected historical generated reference" },
                            artifacts,
                        };
                    } } : {}),
            }, assertOwner);
            const blocked = result.operations.find(operation => operation.state === "blocked");
            const report = { ...result, ...(options.budgetBytes === undefined ? { budgetBytes: undefined, overBudgetBytes: undefined } : {}) };
            return blocked ? { ...report, blocker: blocked.reason ?? "An exact compaction plan remains pending.",
                next_action: "Resolve the exact plan’s reported blocker before the next lifecycle checkpoint." } : report;
        },
    };
}
