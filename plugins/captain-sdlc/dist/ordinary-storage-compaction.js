import { createHash } from "node:crypto";
import { lstat, mkdir, realpath } from "node:fs/promises";
import path from "node:path";
import { captureProducerOutputs, captureRetainedReferencePaths, captureRetainedStorage } from "./lifecycle-storage.js";
import { putAuthorizedOnceExact, readAuthorizedReadOnly, writeAuthorized } from "./authority.js";
import { captureOutputRetention, outputRoot } from "./output-retention.js";
import { captureReferenceArtifacts } from "./reference-archive.js";
import { captureOrdinaryActivity, withOrdinaryStorageMutation } from "./storage-activity.js";
import { enrollManagedClone, measureManagedClone } from "./temporary-clone-inventory.js";
import { WorktreeCompaction } from "./worktree-compaction.js";
import { readWorktreeRegistration, storageRegistrationId } from "./worktree-storage.js";
import { assertWorktreeBinding, gateRunner, git, gitRaw, withReadOnlyGit } from "./workspace.js";
const policyPath = ".captain-sdlc/ordinary-storage.json";
const checkpointBucket = "ordinary-storage-checkpoints";
const digest = (input) => createHash("sha256").update(input).digest("hex");
const idOf = (registration) => storageRegistrationId(registration.common_git_dir, registration.worktree_path);
const key = (value) => process.platform === "win32" ? value.toLowerCase() : value;
async function optional(dataRoot, bucket, id) {
    try {
        return await readAuthorizedReadOnly(dataRoot, bucket, id);
    }
    catch (error) {
        if (error.code !== "ENOENT")
            throw error;
    }
}
export async function loadOrdinaryCompactionPolicy(registration) {
    const root = registration.worktree_path, base = registration.base_head;
    return withReadOnlyGit(async () => {
        const entry = await git(["ls-tree", base, "--", policyPath], root);
        if (!entry)
            return;
        if (!/^100644 blob [a-f0-9]+\t/.test(entry))
            throw new Error("Ordinary storage policy must be a committed regular file.");
        const size = Number(await git(["cat-file", "-s", `${base}:${policyPath}`], root));
        if (!Number.isSafeInteger(size) || size <= 0 || size > 16 * 1024)
            throw new Error("Ordinary storage policy is too large or empty.");
        const raw = JSON.parse(await git(["show", `${base}:${policyPath}`], root));
        if (!raw || typeof raw !== "object" || Array.isArray(raw) || raw.schema_version !== 1 ||
            Object.keys(raw).some(name => !["schema_version", "outputRoot", "command", "manifest", "budgetBytes", "protectedPaths",
                "inventoryRoots", "retirement_reference"].includes(name)) ||
            typeof raw.command !== "string" || !raw.command.trim() || raw.command.length > 8192 || /[\0\r\n]/.test(raw.command)) {
            throw new Error("Invalid committed ordinary storage producer policy.");
        }
        const output = outputRoot(raw.outputRoot);
        const commands = { build: raw.command };
        const outputRetention = await captureOutputRetention(root, base, { schema_version: 1, roots: { build: [output] } });
        const retained = captureRetainedStorage({ schema_version: 1, budgetBytes: raw.budgetBytes,
            producerManifests: { build: raw.manifest }, protectedPaths: raw.protectedPaths, inventoryRoots: raw.inventoryRoots,
        }, outputRetention, true, commands);
        const referencePaths = captureRetainedReferencePaths(raw.retirement_reference);
        return { output, commands, outputRetention, retained, referencePaths };
    });
}
/** Validate the fixed slot without traversing or clearing its retained contents. */
export async function verifyOrdinaryOutputSlot(registration, output, create = false) {
    const worktree = registration.worktree_path;
    const root = outputRoot(output);
    await withReadOnlyGit(async () => {
        await git(["check-ignore", "--no-index", "--quiet", "--", root + "/"], worktree);
        if (await git(["ls-tree", "HEAD", "--", root], worktree) || await gitRaw(["ls-files", "-z", "--", root], worktree)) {
            throw new Error("Ordinary producer output slot overlaps committed or staged source.");
        }
    });
    let target = worktree;
    for (const component of root.split("/")) {
        target = path.join(target, component);
        let info;
        try {
            info = await lstat(target);
        }
        catch (error) {
            if (error.code !== "ENOENT")
                throw error;
            if (!create)
                return;
            await mkdir(target);
            info = await lstat(target);
        }
        if (!info.isDirectory() || info.isSymbolicLink() || key(await realpath(target)) !== key(target)) {
            throw new Error("Ordinary producer output slot crosses an unverified path.");
        }
        const nestedGit = await lstat(path.join(target, ".git")).catch(error => {
            if (error.code !== "ENOENT")
                throw error;
        });
        if (nestedGit)
            throw new Error("Ordinary producer output slot crosses a nested repository.");
    }
}
export async function setOrdinaryStoragePaused(dataRoot, registration, paused) {
    const prior = await optional(dataRoot, checkpointBucket, idOf(registration));
    if (!paused && !prior)
        return;
    if (prior && (prior.schema_version !== 1 || JSON.stringify(prior.registration) !== JSON.stringify(registration))) {
        throw new Error("Ordinary storage checkpoint identity changed.");
    }
    const activity = await captureOrdinaryActivity(dataRoot, registration);
    if (!activity)
        throw new Error("No exact ordinary task activity for its storage checkpoint.");
    const checkpoint = { schema_version: 1, registration, activity, paused };
    await writeAuthorized(dataRoot, checkpointBucket, idOf(registration), checkpoint);
}
async function assertScope(registration, head) {
    return withReadOnlyGit(async () => {
        const current = await assertWorktreeBinding(registration.worktree_path, registration.branch, registration.common_git_dir, head, false, registration.git_dir);
        if (await git(["ls-tree", current.head, "--", ".captain-sdlc/codex-policy.json"], current.topLevel)) {
            throw new Error("The worktree now uses enrolled Captain ownership.");
        }
        try {
            await git(["merge-base", "--is-ancestor", registration.base_head, current.head], current.topLevel);
        }
        catch (error) {
            if (error.code !== 1)
                throw error;
            throw new Error("Ordinary storage worktree advanced outside its registered base.");
        }
        return current;
    });
}
async function assertNoActiveDependency(dataRoot, registration) {
    const entries = await gitRaw(["worktree", "list", "--porcelain", "-z"], registration.worktree_path);
    for (const entry of entries.split("\0").filter(item => item.startsWith("worktree "))) {
        const checkout = entry.slice("worktree ".length);
        if (key(checkout) === key(registration.worktree_path))
            continue;
        const task = await readWorktreeRegistration(dataRoot, registration.common_git_dir, checkout);
        if (task?.parent_worktree?.registration_id === idOf(registration)) {
            throw new Error("A registered dependent worktree can resume against this parent. Retained compaction is blocked.");
        }
    }
}
function binding(registration, config) {
    return { registration, ownerId: registration.intent_id, policy: config, inventoryRoots: config.retained.inventoryRoots };
}
export async function ordinaryStorageProducer(dataRoot, registration, config, assertLease, revision) {
    const worktree = registration.worktree_path, live = await assertScope(registration);
    const slot = { schema_version: 1, worktree_path: worktree, roots: { build: [config.output] } };
    await verifyOrdinaryOutputSlot(registration, config.output);
    await assertNoActiveDependency(dataRoot, registration);
    const capture = await captureProducerOutputs(worktree, config.retained.producerManifests.build, [config.output]);
    const assertOwner = async () => { await assertLease(); await assertScope(registration, live.head); };
    await assertOwner();
    await putAuthorizedOnceExact(dataRoot, "ordinary-output-slots", idOf(registration), slot);
    const result = await gateRunner(config.commands.build, worktree);
    if (result.exitCode !== 0)
        throw new Error(`Ordinary storage producer exited ${result.exitCode}; its outputs have no compaction authority.`);
    await assertOwner();
    const produced = await capture(), provenance = { scope: "build", revision, sha256: digest(config.commands.build) };
    for (const clone of produced.clones ?? [])
        await enrollManagedClone(dataRoot, registration, clone, provenance, assertOwner);
    if (produced.files.length)
        await new WorktreeCompaction(dataRoot).recordGeneratedOutput(binding(registration, config), { generationId: `ordinary-${revision}`, revision, scope: "build", producerSha256: provenance.sha256, files: produced.files }, assertOwner);
}
export async function compactOrdinaryStorage(dataRoot, registration, config, mode = "lifecycle", terminalEvidence = []) {
    return withOrdinaryStorageMutation(dataRoot, registration, "compaction", async (assertLease, _revision, stoppedCompaction) => {
        const live = await assertScope(registration);
        const activity = await captureOrdinaryActivity(dataRoot, registration);
        const checkpoint = mode === "startup" && await optional(dataRoot, checkpointBucket, idOf(registration));
        const paused = checkpoint && checkpoint.schema_version === 1 && checkpoint.paused === true &&
            JSON.stringify(checkpoint.registration) === JSON.stringify(registration) &&
            !!activity && JSON.stringify(checkpoint.activity) === JSON.stringify(activity);
        if (mode === "startup" && activity && !paused && !stoppedCompaction) {
            throw new Error("The ordinary task is active. Resume its exact worktree to recover pending compaction.");
        }
        await assertNoActiveDependency(dataRoot, registration);
        const assertOwner = async () => {
            await assertLease();
            await assertScope(registration, live.head);
            const current = await captureOrdinaryActivity(dataRoot, registration);
            if (JSON.stringify(current) !== JSON.stringify(activity))
                throw new Error("Ordinary task activity changed during compaction.");
        };
        const archiveRoot = process.env.CAPTAIN_REFERENCE_ARCHIVE_ROOT;
        const references = new Set(config.referencePaths.map(key));
        const protectedPaths = [...config.retained.protectedPaths, config.retained.producerManifests.build, ...terminalEvidence,
            ...(archiveRoot ? [] : config.referencePaths)];
        const engine = new WorktreeCompaction(dataRoot);
        const result = await engine.compact(binding(registration, config), {
            budgetBytes: config.retained.budgetBytes ?? Number.MAX_SAFE_INTEGER, recoveryOnly: mode !== "lifecycle", protectedPaths,
            measureNestedClone: (root, limit) => measureManagedClone(dataRoot, registration, root, limit),
            ...(archiveRoot && references.size ? { referenceFor: async (planned) => {
                    const selected = planned.filter(file => references.has(key(file.path)));
                    if (!selected.length)
                        return;
                    const controlRoots = [dataRoot, registration.common_git_dir];
                    const artifacts = await captureReferenceArtifacts(registration.worktree_path, selected.map(file => file.path), controlRoots);
                    const provenance = { sourceOid: live.head, targetOid: registration.base_head, disposition: "selected historical generated reference" };
                    return { archiveRoot, projectKey: `captain-${digest(registration.common_git_dir).slice(0, 16)}`,
                        projectRoot: registration.project_root, sourceWorktree: registration.worktree_path, commonGitDir: registration.common_git_dir,
                        controlRoots, feature: "worktree-compaction", identity: `compact-${digest(JSON.stringify({ id: idOf(registration), provenance, artifacts })).slice(0, 48)}`,
                        provenance, artifacts };
                } } : {}),
        }, assertOwner);
        const blocked = result.operations.find(operation => operation.state === "blocked");
        return {
            ...result,
            ...(config.retained.budgetBytes === undefined ? { budgetBytes: undefined, overBudgetBytes: undefined } : {}),
            ...(blocked ? { blocker: blocked.reason, next_action: "Resolve the exact pending compaction blocker before retrying." } : {}),
        };
    });
}
