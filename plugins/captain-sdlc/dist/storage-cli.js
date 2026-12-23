import { createHash } from "node:crypto";
import { lstat, readdir, realpath } from "node:fs/promises";
import path from "node:path";
import { putAuthorizedOnceExact, readAuthorized, readAuthorizedReadOnly, writeAuthorized } from "./authority.js";
import { recordExternalRetirement, resumeExternalRetirements } from "./external-retirement.js";
import { captureOutputRetention, outputRoot, prepareScopeOutputs, validateScopeOutputs } from "./output-retention.js";
import { captureOrdinaryActivity, finishExactOrdinaryActivity, markOrdinaryActive, readOrdinaryActivity, releaseStoppedOrdinaryTopicRetirement, withOrdinaryStorageMutation, withOrdinaryTopicRetirement } from "./storage-activity.js";
import { retireLocalTopicRef } from "./topic-ref-retirement.js";
import { cleanupRegisteredWorktrees, readWorktreeCleanupCompletion, readWorktreeCleanupRecovery } from "./worktree-cleanup.js";
import { WorktreeCompaction } from "./worktree-compaction.js";
import { readWorktreeRegistration, storageRegistrationId } from "./worktree-storage.js";
import { assertWorktreeBinding, ensureWorktree, git, gitRaw, prepareGitTransaction, primaryRepositoryRoot, repositoryIdentity, withReadOnlyGit } from "./workspace.js";
import { compactOrdinaryStorage, loadOrdinaryCompactionPolicy, ordinaryStorageProducer, setOrdinaryStoragePaused, verifyOrdinaryOutputSlot } from "./ordinary-storage-compaction.js";
const samePath = (a, b) => process.platform === "win32" ? path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase() : path.resolve(a) === path.resolve(b);
const externalOptions = ["source", "source-head", "target", "target-branch", "integrated-head", "authorization"];
const usage = "worktree-storage create --project <checkout> --task <id> [--base <commit>] | resume --worktree <registered-checkout> | checkpoint --worktree <registered-checkout> [--produce] | pause --worktree <registered-checkout> | prepare-output --worktree <checkout> [--root artifacts/active] [--detached-head <full-oid>] | cleanup --source <completed-worktree> --target <retained-checkout> [--evidence <relative-report>] [--prune-local-topic] | record-external-retirement --source <registered-checkout> --source-head <full-oid> --target <retained-checkout> --target-branch <branch> --integrated-head <full-oid> --authorization <original-direction> [--evidence <relative-report>]";
function parse(argv) {
    const command = argv[0];
    if (command !== "create" && command !== "resume" && command !== "checkpoint" && command !== "pause" &&
        command !== "prepare-output" && command !== "cleanup" && command !== "record-external-retirement")
        throw new Error(usage);
    const allowed = command === "create" ? new Set(["project", "task", "base"]) : command === "cleanup" ?
        new Set(["source", "target", "evidence"]) : command === "record-external-retirement" ?
        new Set([...externalOptions, "evidence"]) : command === "prepare-output" ?
        new Set(["worktree", "root", "detached-head"]) : new Set(["worktree"]);
    const values = {}, evidence = [];
    let pruneLocalTopic = false, produce = false;
    for (let index = 1; index < argv.length; index++) {
        const flag = argv[index];
        if (command === "cleanup" && flag === "--prune-local-topic" && !pruneLocalTopic) {
            pruneLocalTopic = true;
            continue;
        }
        if (command === "checkpoint" && flag === "--produce" && !produce) {
            produce = true;
            continue;
        }
        const key = flag.startsWith("--") ? flag.slice(2) : "", value = argv[++index];
        if (!allowed.has(key) || !value || value.startsWith("--") || value.includes("\0"))
            throw new Error(`Invalid storage argument ${flag}; ${usage}`);
        if (key === "evidence") {
            if (evidence.length >= 32)
                throw new Error("Too many evidence paths");
            evidence.push(value);
        }
        else {
            if (values[key] !== undefined)
                throw new Error(`Duplicate storage option --${key}`);
            values[key] = value;
        }
    }
    const required = command === "create" ? ["project", "task"] : command === "cleanup" ? ["source", "target"] :
        command === "record-external-retirement" ? externalOptions : ["worktree"];
    for (const key of required)
        if (!values[key])
            throw new Error(`Missing storage option --${key}; ${usage}`);
    return { command, values, evidence, pruneLocalTopic, produce };
}
async function ignored(cwd, relative) {
    try {
        await git(["check-ignore", "--no-index", "--quiet", "--", relative], cwd);
    }
    catch (error) {
        if (error.code !== 1)
            throw error;
        throw new Error(`Captain local storage must be Git-ignored: /${relative}`);
    }
}
/** Detached release previews receive output ownership only, never task/cleanup registration. */
async function pinnedDetachedBinding(invocation, expectedHead, expected) {
    if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(expectedHead))
        throw new Error("Detached output preparation requires an exact full HEAD OID pin");
    const topLevel = path.resolve(invocation);
    if (!samePath(topLevel, await realpath(topLevel)))
        throw new Error("Detached output worktree crosses a reparse point");
    // Output preparation uses read-only Git identity; SDK enrollment keeps its attribute guard.
    const gitTopLevel = path.resolve(await git(["rev-parse", "--show-toplevel"], topLevel)), commonGitDir = path.resolve(await git(["rev-parse", "--path-format=absolute", "--git-common-dir"], topLevel)), initialHead = await git(["rev-parse", "--verify", "HEAD^{commit}"], topLevel);
    if (!samePath(topLevel, gitTopLevel))
        throw new Error("Detached output Git top-level differs from the requested worktree");
    let branch;
    try {
        branch = await git(["symbolic-ref", "--quiet", "--short", "HEAD"], topLevel);
    }
    catch (error) {
        if (error.code !== 1)
            throw error;
    }
    if (branch)
        throw new Error("--detached-head is valid only for an actual detached worktree");
    const gitDir = path.resolve(await git(["rev-parse", "--path-format=absolute", "--git-dir"], topLevel));
    if (!samePath(gitDir, await realpath(gitDir)) || !samePath(commonGitDir, await realpath(commonGitDir)))
        throw new Error("Detached output Git directories must be canonical");
    const head = await git(["rev-parse", "--verify", "HEAD^{commit}"], topLevel);
    if (head.toLowerCase() !== expectedHead.toLowerCase() || initialHead.toLowerCase() !== expectedHead.toLowerCase())
        throw new Error("Detached output HEAD diverged from its exact revision pin");
    if (expected && (!samePath(topLevel, expected.topLevel) || !samePath(commonGitDir, expected.commonGitDir) || !samePath(gitDir, expected.gitDir)))
        throw new Error("Detached output worktree identity changed during preparation");
    return { topLevel, commonGitDir, gitDir, head, branch: "" };
}
async function context(invocation, detachedHead, requestedOutput) {
    const binding = detachedHead ? await pinnedDetachedBinding(invocation, detachedHead) : await assertWorktreeBinding(path.resolve(invocation)), primary = await primaryRepositoryRoot(binding.topLevel, binding.commonGitDir);
    let enrolled = false;
    for (const checkout of new Set([binding.topLevel, primary])) {
        if (await git(["ls-tree", "HEAD", "--", ".captain-sdlc/codex-policy.json"], checkout))
            enrolled = true;
    }
    if (enrolled) {
        if (!detachedHead || !requestedOutput)
            throw new Error("This repository is enrolled in Captain; use its MCP Begin/Prep/Back workflow and captured storage policy");
        const policyEntry = await git(["ls-tree", binding.head, "--", ".captain-sdlc/codex-policy.json"], binding.topLevel);
        if (!/^100644 blob [0-9a-f]+\t/.test(policyEntry))
            throw new Error("Enrolled detached preview must declare its captured build output root");
        const text = await git(["show", `${binding.head}:.captain-sdlc/codex-policy.json`], binding.topLevel);
        if (Buffer.byteLength(text, "utf8") > 1024 * 1024)
            throw new Error("Committed preview output policy is too large");
        let raw;
        try {
            raw = JSON.parse(text);
        }
        catch {
            throw new Error("Committed preview output policy is invalid JSON");
        }
        const retention = await captureOutputRetention(binding.topLevel, binding.head, raw?.outputRetention);
        if (!(retention.roots.build ?? []).some(root => samePath(path.resolve(binding.topLevel, root), path.resolve(binding.topLevel, requestedOutput))))
            throw new Error("Enrolled detached output root must be declared in committed outputRetention.roots.build");
    }
    const dataRoot = path.join(primary, ".captain-sdlc", "storage-authority");
    for (const relative of [".captain-sdlc", ".captain-sdlc/storage-authority"]) {
        try {
            const info = await lstat(path.join(primary, relative));
            if (info.isSymbolicLink() || !info.isDirectory())
                throw new Error("Captain storage authority crosses a reparse point or non-directory");
        }
        catch (error) {
            if (error.code !== "ENOENT")
                throw error;
        }
    }
    if (await git(["ls-files", "-z", "--", ".captain-sdlc/storage-authority"], primary))
        throw new Error("Captain storage authority contains tracked source files");
    await ignored(primary, ".captain-sdlc/storage-authority/");
    return { binding, primary, dataRoot };
}
async function prepareOutput(worktree, relative, detachedHead) {
    const current = await context(worktree, detachedHead, relative);
    const normalized = relative.replaceAll("\\", "/").replace(/\/$/, "");
    await ignored(current.binding.topLevel, normalized + "/");
    const id = storageRegistrationId(current.binding.commonGitDir, current.binding.topLevel);
    const slot = { schema_version: 1, worktree_path: current.binding.topLevel, roots: { build: [relative] },
        ...(detachedHead ? { detached: true, common_git_dir: current.binding.commonGitDir, git_dir: current.binding.gitDir } : {}) };
    const policy = { outputRetention: { schema_version: 1, roots: { build: [relative] } } };
    const registration = await readWorktreeRegistration(current.dataRoot, current.binding.commonGitDir, current.binding.topLevel);
    if (detachedHead) {
        if (registration)
            throw new Error("Detached output preparation cannot adopt a registered task; resume its original workflow");
        const pathKey = (value) => process.platform === "win32" ? value.toLowerCase() : value;
        const selected = pathKey(normalized);
        const tracked = (await Promise.all([
            gitRaw(["ls-files", "-z"], current.binding.topLevel),
            gitRaw(["ls-tree", "-r", "--name-only", "-z", current.binding.head], current.binding.topLevel),
        ])).flatMap(value => value.split("\0").filter(Boolean).map(pathKey));
        if (tracked.some(file => file === selected || file.startsWith(selected + "/") || selected.startsWith(file + "/")))
            throw new Error("Detached output root overlaps tracked source");
        await pinnedDetachedBinding(current.binding.topLevel, detachedHead, current.binding);
    }
    const prepare = async () => {
        const config = registration && await loadOrdinaryCompactionPolicy(registration);
        if (config && config.output !== relative)
            throw new Error("Use the exact output root of the committed ordinary producer policy.");
        if (!config)
            await validateScopeOutputs(current.binding.topLevel, policy, "build");
        else if (registration)
            await verifyOrdinaryOutputSlot(registration, config.output);
        // A worktree retains one chosen slot. A later attempt cannot quietly allocate a new folder.
        await putAuthorizedOnceExact(current.dataRoot, "ordinary-output-slots", id, slot);
        if (detachedHead)
            await pinnedDetachedBinding(current.binding.topLevel, detachedHead, current.binding);
        if (config && registration) {
            await verifyOrdinaryOutputSlot(registration, config.output, true);
        }
        else {
            await prepareScopeOutputs(current.binding.topLevel, policy, "build");
        }
        if (detachedHead)
            await pinnedDetachedBinding(current.binding.topLevel, detachedHead, current.binding);
    };
    if (registration) {
        await withOrdinaryStorageMutation(current.dataRoot, registration, "lifecycle", async (assertLease) => {
            await assertWorktreeBinding(current.binding.topLevel, registration.branch, registration.common_git_dir, current.binding.head, false, registration.git_dir);
            await reserveOrdinaryUse(current.dataRoot, registration);
            await assertLease();
            await prepare();
        });
    }
    else {
        await prepare();
    }
    return { schema_version: 1, command: "prepare-output", worktree_path: current.binding.topLevel,
        build_output_path: path.resolve(current.binding.topLevel, relative), ...(detachedHead ? { detached_head: current.binding.head } : {}) };
}
async function optionalCompletion(dataRoot, registration) {
    const id = storageRegistrationId(registration.common_git_dir, registration.worktree_path);
    let value;
    try {
        value = await readAuthorized(dataRoot, "ordinary-worktree-completions", id);
    }
    catch (error) {
        if (error.code === "ENOENT")
            return undefined;
        throw error;
    }
    if (value.schema_version !== 1 || value.registration_id !== id || !samePath(value.worktree_path, registration.worktree_path) ||
        value.branch !== registration.branch || !samePath(value.git_dir, registration.git_dir) || !/^[0-9a-f]{40,64}$/i.test(value.head) ||
        !Array.isArray(value.evidence_paths) || value.evidence_paths.some(item => typeof item !== "string") ||
        (value.prune_local_topic !== undefined && value.prune_local_topic !== true) ||
        (value.local_ref_receipt && (value.prune_local_topic !== true || value.local_ref_receipt.location !== "local" ||
            value.local_ref_receipt.ref !== `refs/heads/${registration.branch}` || value.local_ref_receipt.expectedHead !== value.head ||
            !["retired", "already-absent"].includes(value.local_ref_receipt.state))))
        throw new Error("Ordinary terminal completion binding is invalid");
    return value;
}
async function assertIntegrated(cwd, sourceHead, targetHead) {
    try {
        await git(["merge-base", "--is-ancestor", sourceHead, targetHead], cwd);
    }
    catch (error) {
        if (error.code !== 1)
            throw error;
        throw new Error("Worktree source has unmerged commits; complete integration before cleanup");
    }
}
async function reserveOrdinaryUse(dataRoot, registration) {
    const pending = await optionalCompletion(dataRoot, registration);
    await markOrdinaryActive(dataRoot, registration, pending?.activity_generation);
    await setOrdinaryStoragePaused(dataRoot, registration, false);
}
async function assessOrdinaryStorage(dataRoot, registration) {
    const id = storageRegistrationId(registration.common_git_dir, registration.worktree_path);
    let slot;
    try {
        slot = await readAuthorizedReadOnly(dataRoot, "ordinary-output-slots", id);
    }
    catch (error) {
        if (error.code === "ENOENT")
            return undefined;
        throw error;
    }
    if (slot?.schema_version !== 1 || typeof slot.worktree_path !== "string" || !samePath(slot.worktree_path, registration.worktree_path) ||
        slot.detached !== undefined || !Array.isArray(slot.roots?.build) || slot.roots.build.length !== 1) {
        throw new Error("Ordinary retained storage requires the exact signed attached output slot.");
    }
    // The slot defines what can be counted. Only a trusted producer can establish reclaimability.
    const { budgetBytes: _budgetBytes, overBudgetBytes: _overBudgetBytes, ...inventory } = await new WorktreeCompaction(dataRoot).inventory({
        registration, ownerId: registration.intent_id, policy: { commands: {} }, inventoryRoots: [outputRoot(slot.roots.build[0])],
    }, { budgetBytes: Number.MAX_SAFE_INTEGER });
    return { ...inventory, recoveredBytes: 0, blocker: "The ordinary output slot has no signed per-generation producer proof." };
}
async function inspectOrdinaryCompaction(current) {
    const { dataRoot, binding: { commonGitDir } } = current;
    const pending = await new WorktreeCompaction(dataRoot).pendingOperations(commonGitDir);
    const reports = [];
    const evaluated = new Set();
    for (const { id, ownerId, worktreePath } of pending) {
        if (evaluated.has(worktreePath))
            continue;
        evaluated.add(worktreePath);
        const scope = { id, owner_id: ownerId, worktree_path: worktreePath };
        try {
            const registration = await readWorktreeRegistration(dataRoot, commonGitDir, worktreePath);
            if (!registration || registration.intent_id !== ownerId)
                throw new Error("Compaction has no matching ordinary task registration.");
            const config = await loadOrdinaryCompactionPolicy(registration);
            if (!config)
                throw new Error("Ordinary compaction recovery requires committed producer policy.");
            const report = await compactOrdinaryStorage(dataRoot, registration, config, "startup");
            for (const operation of report.operations) {
                reports.push({ ...scope, ...operation, ...(operation.state === "blocked" ? {
                        next_action: "Resolve the recorded blocker and retry from the exact retained worktree.",
                    } : {}) });
            }
        }
        catch (error) {
            for (const operation of pending.filter(item => item.worktreePath === worktreePath)) {
                reports.push({ ...scope, id: operation.id, state: "blocked", reason: error.message,
                    next_action: "Preserve the checkout and pending custody and resolve the exact storage blocker." });
            }
        }
    }
    return reports;
}
async function ordinaryTopicBlocker(cwd, dataRoot, ref, registration) {
    if (await git(["remote"], cwd) ||
        await git(["for-each-ref", "--count=1", "--format=%(refname)", "refs/remotes"], cwd)) {
        return "A configured or previously tracked remote can have hosted dependencies.";
    }
    const upstreams = await gitRaw(["config", "--local", "--null", "--get-regexp", "^branch\\..*\\.merge$"], cwd)
        .catch(error => { if (error.code === 1)
        return ""; throw error; });
    if (upstreams.split("\0").some(entry => entry.endsWith("\n" + ref)))
        return "Another branch uses the topic as its configured upstream.";
    if ((await git(["stash", "list", "--format=%s"], cwd)).split(/\r?\n/).some(value => value.startsWith("On " + registration.branch + ":") || value.startsWith("WIP on " + registration.branch + ":"))) {
        return "A retained stash is associated with the topic.";
    }
    const selected = storageRegistrationId(registration.common_git_dir, registration.worktree_path);
    const entries = (await gitRaw(["worktree", "list", "--porcelain", "-z"], cwd)).split("\0");
    for (const entry of entries) {
        if (!entry.startsWith("worktree "))
            continue;
        let task = await readWorktreeRegistration(dataRoot, registration.common_git_dir, entry.slice("worktree ".length));
        const seen = new Set();
        while (task?.parent_worktree) {
            const parent = task.parent_worktree;
            if (parent.registration_id === selected)
                return "A registered worktree depends on the topic task.";
            if (seen.has(parent.registration_id))
                throw new Error("Registered ordinary worktree dependencies are cyclic.");
            seen.add(parent.registration_id);
            task = await readWorktreeRegistration(dataRoot, registration.common_git_dir, parent.worktree_path);
            if (!task || storageRegistrationId(task.common_git_dir, task.worktree_path) !== parent.registration_id ||
                task.branch !== parent.branch || !samePath(task.git_dir, parent.git_dir)) {
                throw new Error("A registered ordinary worktree dependency cannot be verified.");
            }
        }
    }
}
async function pruneOrdinaryTopic(dataRoot, registration, record) {
    if (!record.prune_local_topic || !record.retirement_target)
        return;
    const targetPin = record.retirement_target;
    const selection = { ref: `refs/heads/${registration.branch}`, expectedHead: record.head };
    const blocked = (detail) => ({ ...selection, location: "local", state: "blocked", reason: "authority-blocked", detail });
    if (registration.branch !== `captain/${registration.intent_id}` || targetPin.branch === registration.branch) {
        return blocked("Only the registered ordinary task topic can be pruned.");
    }
    try {
        const approval = JSON.stringify(record);
        const { local_ref_receipt: previousReceipt, ...approvedBinding } = record;
        const approvalId = createHash("sha256").update(JSON.stringify(approvedBinding)).digest("hex");
        const target = await assertWorktreeBinding(targetPin.topLevel, targetPin.branch, targetPin.commonGitDir, undefined, false, targetPin.gitDir);
        const validateApproval = async () => {
            if (JSON.stringify(await optionalCompletion(dataRoot, registration)) !== approval ||
                !await readWorktreeCleanupCompletion(dataRoot, registration, record.head)) {
                throw new Error("Exact ordinary completion or removed-worktree evidence is unavailable.");
            }
            try {
                await lstat(registration.worktree_path);
                throw new Error("The retired source path has been reused.");
            }
            catch (error) {
                if (error.code !== "ENOENT")
                    throw error;
            }
            const live = await assertWorktreeBinding(target.topLevel, target.branch, target.commonGitDir, target.head, false, target.gitDir);
            if (await git(["ls-tree", live.head, "--", ".captain-sdlc/codex-policy.json"], live.topLevel)) {
                throw new Error("The retirement destination now uses enrolled Captain ownership.");
            }
            await assertIntegrated(live.topLevel, targetPin.head, live.head);
            await assertIntegrated(live.topLevel, record.head, live.head);
        };
        if (previousReceipt) {
            await validateApproval();
            const refs = await git(["for-each-ref", "--format=%(refname)", "--", selection.ref], target.topLevel);
            if (refs.split(/\r?\n/).includes(selection.ref)) {
                return blocked("A local ref appeared after the signed retirement receipt; preserve its current identity.");
            }
            await releaseStoppedOrdinaryTopicRetirement(dataRoot, registration, approvalId, validateApproval);
            return previousReceipt;
        }
        return await withOrdinaryTopicRetirement(dataRoot, registration, approvalId, validateApproval, async (assertLease) => {
            const result = await retireLocalTopicRef(selection, async () => {
                await assertLease();
                await validateApproval();
                const detail = await ordinaryTopicBlocker(target.topLevel, dataRoot, selection.ref, registration);
                return { integrationVerified: true, allowed: !detail, detail };
            }, await prepareGitTransaction(target.topLevel));
            if (result.state !== "blocked") {
                await assertLease();
                await validateApproval();
                await writeAuthorized(dataRoot, "ordinary-worktree-completions", record.registration_id, { ...record, local_ref_receipt: result });
            }
            return result;
        });
    }
    catch (error) {
        return blocked(error.message);
    }
}
async function resumeOrdinaryRetirements(current, selectedTask) {
    const bucket = "ordinary-worktree-completions";
    let names;
    try {
        names = await readdir(path.join(current.dataRoot, bucket));
    }
    catch (error) {
        if (error.code === "ENOENT")
            return [];
        throw error;
    }
    const recovered = [];
    for (const name of names.filter(value => /^[0-9a-f]{64}\.json$/.test(value))) {
        const id = name.slice(0, -5);
        try {
            const record = await readAuthorizedReadOnly(current.dataRoot, bucket, id);
            const targetPin = record.retirement_target;
            if (!targetPin || !samePath(targetPin.commonGitDir, current.binding.commonGitDir))
                continue;
            const registration = await readWorktreeRegistration(current.dataRoot, current.binding.commonGitDir, record.worktree_path);
            if (!registration || id !== storageRegistrationId(registration.common_git_dir, registration.worktree_path)) {
                throw new Error("Ordinary retirement has no matching signed worktree registration.");
            }
            if (registration.intent_id === selectedTask || registration.branch === `captain/${selectedTask}`)
                continue;
            const completion = await optionalCompletion(current.dataRoot, registration);
            if (!completion || JSON.stringify(completion) !== JSON.stringify(record))
                throw new Error("Ordinary retirement changed during discovery.");
            if (await readWorktreeCleanupCompletion(current.dataRoot, registration, record.head)) {
                if (record.prune_local_topic && (!record.local_ref_receipt || await readOrdinaryActivity(current.dataRoot, registration) === "reserved")) {
                    recovered.push({ registration_id: id, ref_retirement: await pruneOrdinaryTopic(current.dataRoot, registration, record) });
                }
                continue;
            }
            if (samePath(current.binding.topLevel, registration.worktree_path)) {
                throw new Error("Pending source is the invoking checkout. Start from a retained checkout.");
            }
            const target = await assertWorktreeBinding(targetPin.topLevel, targetPin.branch, targetPin.commonGitDir, undefined, false, targetPin.gitDir);
            if (await git(["ls-tree", target.head, "--", ".captain-sdlc/codex-policy.json"], target.topLevel)) {
                throw new Error("The retirement destination now uses enrolled Captain ownership.");
            }
            await assertIntegrated(target.topLevel, targetPin.head, target.head);
            await assertIntegrated(target.topLevel, record.head, target.head);
            if (await readOrdinaryActivity(current.dataRoot, registration) === "active") {
                if (!record.activity_generation)
                    throw new Error("Pending source has an active ordinary task reservation.");
                const source = await assertWorktreeBinding(registration.worktree_path, registration.branch, registration.common_git_dir, record.head, false, registration.git_dir);
                if (await git(["ls-tree", source.head, "--", ".captain-sdlc/codex-policy.json"], source.topLevel)) {
                    throw new Error("The retirement source now uses enrolled Captain ownership.");
                }
                await withOrdinaryStorageMutation(current.dataRoot, registration, "lifecycle", async (assertLease) => {
                    await assertWorktreeBinding(source.topLevel, registration.branch, registration.common_git_dir, record.head, false, registration.git_dir);
                    await assertLease();
                    await finishExactOrdinaryActivity(current.dataRoot, registration, record.activity_generation);
                });
            }
            const cleanup = await cleanupRegisteredWorktrees(current.dataRoot, target.topLevel, [{ registration, head: record.head, evidencePaths: record.evidence_paths }], async () => {
                const currentCompletion = await optionalCompletion(current.dataRoot, registration);
                if (JSON.stringify(currentCompletion) !== JSON.stringify(record))
                    throw new Error("Ordinary retirement authorization was replaced.");
                const live = await assertWorktreeBinding(target.topLevel, target.branch, target.commonGitDir, target.head, false, target.gitDir);
                if (await git(["ls-tree", live.head, "--", ".captain-sdlc/codex-policy.json"], live.topLevel)) {
                    throw new Error("The retirement destination now uses enrolled Captain ownership.");
                }
            });
            const ref_retirement = record.prune_local_topic && cleanup.removed_worktrees.some(root => samePath(root, registration.worktree_path))
                ? await pruneOrdinaryTopic(current.dataRoot, registration, record) : undefined;
            recovered.push({ ...cleanup, ...(ref_retirement ? { ref_retirement } : {}) });
        }
        catch (error) {
            recovered.push({ registration_id: id, reason: error.message,
                next_action: "Resolve the recorded retirement blocker and start from the retained project." });
        }
    }
    return recovered;
}
/** Ordinary repositories use the same registered-worktree deletion safeguards as MCP Back. */
export async function runStorageCommand(argv) {
    if (argv.length === 1 && argv[0] === "--help")
        return { schema_version: 1, usage };
    const args = parse(argv), values = args.values;
    if (args.command === "record-external-retirement") {
        const target = await context(values.target);
        const sourceExists = await lstat(values.source).then(() => true).catch(error => {
            if (error.code === "ENOENT")
                return false;
            throw error;
        });
        if (sourceExists && !samePath(target.dataRoot, (await context(values.source)).dataRoot)) {
            throw new Error("External retirement source and destination must share ordinary authority.");
        }
        const obligation = await recordExternalRetirement(target.dataRoot, {
            source_worktree: values.source, source_head: values["source-head"], target_worktree: values.target,
            target_branch: values["target-branch"], integrated_head: values["integrated-head"],
            user_authorization: values.authorization, evidence_paths: args.evidence,
        });
        return { schema_version: 1, command: args.command, ...obligation };
    }
    if (args.command === "create") {
        if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,99}$/.test(values.task))
            throw new Error("Task id must contain 1-100 letters, digits, underscores or hyphens");
        const current = await context(values.project), identity = await repositoryIdentity(current.binding.topLevel);
        const compaction_recovery = await inspectOrdinaryCompaction(current).catch(error => [{ state: "blocked", reason: error.message }]);
        const external_retirement_recovery = await resumeExternalRetirements(current.dataRoot, current.binding.topLevel, current.binding.commonGitDir, values.task)
            .catch(error => [{ state: "blocked", reason: error.message }]);
        const retirement_recovery = await resumeOrdinaryRetirements(current, values.task)
            .catch(error => [{ reason: error.message }]);
        await ignored(current.primary, `.captain-sdlc/worktrees/${values.task}/`);
        const base = values.base ? await git(["rev-parse", "--verify", "--end-of-options", `${values.base}^{commit}`], current.binding.topLevel) : identity.baseHead;
        const allocate = async () => {
            const created = await ensureWorktree(current.binding.topLevel, base, values.task, undefined, current.binding.commonGitDir, current.dataRoot, current.binding.topLevel);
            const registration = await readWorktreeRegistration(current.dataRoot, created.commonGitDir, created.worktreePath);
            if (!registration)
                throw new Error("Existing worktree has no forward storage registration; resume it through its original workflow");
            await withOrdinaryStorageMutation(current.dataRoot, registration, "lifecycle", async () => reserveOrdinaryUse(current.dataRoot, registration));
            return created;
        };
        const parent = await readWorktreeRegistration(current.dataRoot, current.binding.commonGitDir, current.binding.topLevel);
        const created = parent && parent.intent_id !== values.task
            ? await withOrdinaryStorageMutation(current.dataRoot, parent, "lifecycle", async (assertLease) => {
                await assertWorktreeBinding(parent.worktree_path, parent.branch, parent.common_git_dir, current.binding.head, false, parent.git_dir);
                await assertLease();
                return allocate();
            })
            : await allocate();
        return { schema_version: 1, command: "create", project_root: current.primary, worktree_path: created.worktreePath, branch: created.branch, base_head: created.baseHead, storage_authority: current.dataRoot,
            ...(compaction_recovery.length ? { compaction_recovery } : {}),
            ...(external_retirement_recovery.length ? { external_retirement_recovery } : {}),
            ...(retirement_recovery.length ? { retirement_recovery } : {}) };
    }
    if (args.command === "resume" || args.command === "checkpoint" || args.command === "pause") {
        const current = await context(values.worktree), registration = await readWorktreeRegistration(current.dataRoot, current.binding.commonGitDir, current.binding.topLevel);
        if (!registration)
            throw new Error("Resume requires a new-worktree storage registration; legacy checkouts retain their original workflow");
        const config = await loadOrdinaryCompactionPolicy(registration);
        if (args.produce && !config)
            throw new Error("The ordinary producer requires a committed storage policy at its registered base.");
        await withOrdinaryStorageMutation(current.dataRoot, registration, args.produce ? "producer" : "lifecycle", async (assertLease, revision) => {
            await assertWorktreeBinding(current.binding.topLevel, registration.branch, registration.common_git_dir, current.binding.head, false, registration.git_dir);
            await assertLease();
            await reserveOrdinaryUse(current.dataRoot, registration);
            if (args.command === "pause")
                await setOrdinaryStoragePaused(current.dataRoot, registration, true);
            if (args.produce && config)
                await ordinaryStorageProducer(current.dataRoot, registration, config, assertLease, revision);
        });
        const assessment = config ? compactOrdinaryStorage(current.dataRoot, registration, config) :
            assessOrdinaryStorage(current.dataRoot, registration);
        const retained_storage = await assessment.catch(error => ({
            complete: false, recoveredBytes: 0, blocker: error.message,
        }));
        return { schema_version: 1, command: args.command, worktree_path: current.binding.topLevel,
            activity: args.command === "pause" ? "paused" : "active",
            ...(retained_storage ? { retained_storage } : {}) };
    }
    if (args.command === "prepare-output") {
        const detachedHead = values["detached-head"], relative = values.root ?? "artifacts/active";
        return detachedHead ? withReadOnlyGit(() => prepareOutput(values.worktree, relative, detachedHead)) : prepareOutput(values.worktree, relative);
    }
    const target = await context(values.target), source = path.resolve(values.source);
    if (samePath(source, target.binding.topLevel) || samePath(source, target.primary))
        throw new Error("Cleanup requires a distinct registered source; the primary checkout is retained");
    const registration = await readWorktreeRegistration(target.dataRoot, target.binding.commonGitDir, source);
    if (!registration)
        throw new Error("Source has no new-worktree creation registration; legacy worktrees are excluded from automatic cleanup");
    const previous = await optionalCompletion(target.dataRoot, registration);
    let head, sourcePresent = true;
    try {
        head = (await assertWorktreeBinding(source, registration.branch, registration.common_git_dir, undefined, false, registration.git_dir)).head;
        if (await git(["ls-tree", head, "--", ".captain-sdlc/codex-policy.json"], source))
            throw new Error("The source is enrolled in Captain; use its MCP ownership and Merge Back cleanup workflow");
    }
    catch (error) {
        if (error.code !== "ENOENT" || !previous)
            throw error;
        head = previous.head;
        sourcePresent = false;
    }
    await assertIntegrated(target.binding.topLevel, head, target.binding.head);
    if (!sourcePresent && previous && (previous.prune_local_topic || args.pruneLocalTopic) &&
        await readWorktreeCleanupCompletion(target.dataRoot, registration, head)) {
        const pin = previous.retirement_target;
        if (pin && (!samePath(pin.topLevel, target.binding.topLevel) || !samePath(pin.commonGitDir, target.binding.commonGitDir) ||
            !samePath(pin.gitDir, target.binding.gitDir) || pin.branch !== target.binding.branch)) {
            throw new Error("Ordinary topic retry must retain its exact approved destination.");
        }
        if (args.evidence.length && JSON.stringify(args.evidence) !== JSON.stringify(previous.evidence_paths)) {
            throw new Error("A pending cleanup must retain its exact approved evidence selection.");
        }
        let approval = previous;
        if (!approval.prune_local_topic) {
            if (await readOrdinaryActivity(target.dataRoot, registration) !== "inactive") {
                throw new Error("Source still has a foreign or active storage reservation; recover its original ownership.");
            }
            approval = { ...previous, retirement_target: pin ?? target.binding, prune_local_topic: true };
            await writeAuthorized(target.dataRoot, "ordinary-worktree-completions", approval.registration_id, approval);
        }
        const ref_retirement = await pruneOrdinaryTopic(target.dataRoot, registration, approval);
        return { schema_version: 1, command: "cleanup", removed_worktrees: [source], removed_heads: { [source]: head },
            evidence_root: path.join(target.dataRoot, "worktree-evidence"), retained_worktrees: [], ref_retirement };
    }
    const activity = await readOrdinaryActivity(target.dataRoot, registration);
    const cleanupRecovery = previous || activity === "reserved"
        ? await readWorktreeCleanupRecovery(target.dataRoot, registration, head, target.binding) : undefined;
    if ((activity === "reserved" && !cleanupRecovery) || (!sourcePresent && activity === "active")) {
        throw new Error("Source still has a foreign or active storage reservation; recover its original ownership.");
    }
    const evidencePaths = args.evidence.length ? args.evidence : previous?.head === head ? previous.evidence_paths : [];
    if (cleanupRecovery && (!previous || previous.head !== head || JSON.stringify(previous.evidence_paths) !== JSON.stringify(evidencePaths))) {
        throw new Error("A pending cleanup must retain its exact approved evidence selection.");
    }
    const config = sourcePresent ? await loadOrdinaryCompactionPolicy(registration) : undefined;
    const retained_storage = config ? await compactOrdinaryStorage(target.dataRoot, registration, config, cleanupRecovery ? "terminal-retry" : "lifecycle", evidencePaths)
        .catch(error => ({ complete: false, recoveredBytes: 0, blocker: error.message })) : undefined;
    const activity_generation = activity === "active" ? await captureOrdinaryActivity(target.dataRoot, registration) : undefined;
    const reusedApproval = previous?.head === head && (!activity_generation ||
        JSON.stringify(activity_generation) === JSON.stringify(previous.activity_generation));
    const keepApproval = reusedApproval && previous.prune_local_topic;
    const continueUnchanged = cleanupRecovery && previous && !activity_generation;
    const completion = continueUnchanged ? previous : { schema_version: 1,
        registration_id: storageRegistrationId(registration.common_git_dir, source), worktree_path: source,
        branch: registration.branch, git_dir: registration.git_dir, head, evidence_paths: evidencePaths,
        retirement_target: target.binding, ...(activity_generation ? { activity_generation } : {}),
        ...(args.pruneLocalTopic || keepApproval ? { prune_local_topic: true } : {}) };
    if (!cleanupRecovery || activity_generation) {
        await withOrdinaryStorageMutation(target.dataRoot, registration, "lifecycle", async (assertLease) => {
            await assertWorktreeBinding(source, registration.branch, registration.common_git_dir, head, false, registration.git_dir);
            const live = await captureOrdinaryActivity(target.dataRoot, registration);
            if (JSON.stringify(live) !== JSON.stringify(activity_generation))
                throw new Error("Ordinary task activity changed before terminal cleanup.");
            await assertLease();
            await writeAuthorized(target.dataRoot, "ordinary-worktree-completions", completion.registration_id, completion);
            if (activity_generation)
                await finishExactOrdinaryActivity(target.dataRoot, registration, activity_generation);
        });
    }
    const candidates = [{ registration, head, evidencePaths }], retainedParents = [], seen = new Set([completion.registration_id]);
    let parent = registration.parent_worktree;
    while (parent) {
        if (seen.has(parent.registration_id))
            throw new Error("Registered worktree chain is cyclic");
        seen.add(parent.registration_id);
        const registered = await readWorktreeRegistration(target.dataRoot, registration.common_git_dir, parent.worktree_path);
        if (!registered || storageRegistrationId(registered.common_git_dir, registered.worktree_path) !== parent.registration_id || registered.branch !== parent.branch || !samePath(registered.git_dir, parent.git_dir))
            throw new Error("Registered parent worktree identity changed");
        const terminal = await optionalCompletion(target.dataRoot, registered);
        if (await readOrdinaryActivity(target.dataRoot, registered) !== "inactive") {
            retainedParents.push({ worktree: parent.worktree_path, reason: "Predecessor is active or reserved by another storage operation" });
            break;
        }
        if (!terminal || terminal.head !== parent.head) {
            retainedParents.push({ worktree: parent.worktree_path, reason: "Predecessor has no terminal completion at the recorded chain revision" });
            break;
        }
        await assertIntegrated(target.binding.topLevel, terminal.head, target.binding.head);
        candidates.push({ registration: registered, head: terminal.head, evidencePaths: terminal.evidence_paths });
        parent = registered.parent_worktree;
    }
    const cleaned = await cleanupRegisteredWorktrees(target.dataRoot, target.binding.topLevel, candidates, async () => {
        if (JSON.stringify(await optionalCompletion(target.dataRoot, registration)) !== JSON.stringify(completion)) {
            throw new Error("Ordinary retirement authorization was replaced.");
        }
        const live = await assertWorktreeBinding(target.binding.topLevel, target.binding.branch, target.binding.commonGitDir, target.binding.head, false, target.binding.gitDir);
        if (await git(["ls-tree", live.head, "--", ".captain-sdlc/codex-policy.json"], live.topLevel)) {
            throw new Error("The retirement destination now uses enrolled Captain ownership.");
        }
    });
    const ref_retirement = completion.prune_local_topic && cleaned.removed_worktrees.some(root => samePath(root, source))
        ? await pruneOrdinaryTopic(target.dataRoot, registration, completion) : undefined;
    return { schema_version: 1, command: "cleanup", ...cleaned, retained_worktrees: [...cleaned.retained_worktrees, ...retainedParents],
        ...(retained_storage ? { retained_storage } : {}),
        ...(ref_retirement ? { ref_retirement } : {}) };
}
