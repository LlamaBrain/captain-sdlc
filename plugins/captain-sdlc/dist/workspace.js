import { assertReleaseIntentChecker, releaseIntentCommand } from "./release-intent.js";
import { AsyncLocalStorage } from "node:async_hooks";
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { constants, createReadStream, lstatSync, rmdirSync, unlinkSync } from "node:fs";
import { copyFile, cp, lstat, mkdtemp, open, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { approvedPlanDigest } from "./lifecycle.js";
import { isNamedIntentBranch } from "./intent-display.js";
import { npmPackageRoot } from "./dependency-preparation.js";
import { compileSafeRegex, parseStrictSemVer, subjectVersion } from "./validation.js";
import { bookkeepingCaptured, bookkeepingPathAllowedCore, bookkeepingSubjectAllowed, bookkeepingTextAllowed, validateBookkeepingPolicy } from "./bookkeeping.js";
import { captureOutputRetention, outputPathExcluded } from "./output-retention.js";
import { captureRetainedReferencePaths, captureRetainedStorage } from "./lifecycle-storage.js";
import { listIndexedLfs, safeGitStatus, safeGitDiffNames, safeGitDiffRaw, safeGitDiffHeadRaw, safeGitDiagnosticStatusRaw, safeGitJournalStatusRaw, safeGitUnmergedNames } from "./git-safe-status.js";
import { populateLfsWorktree } from "./git-lfs-checkout.js";
import { assertVisibleFastForwardIndex } from "./git-lfs-fastforward.js";
import { readGitPaths } from "./git-paths.js";
import { stageLfsSelection } from "./git-lfs-stage.js";
import { formatLfsPointer, verifyLfsObject } from "./lfs.js";
import { completeWorktreeCreation, readWorktreeCreation, readWorktreeRegistration, reserveWorktreeCreation, storageRegistrationId } from "./worktree-storage.js";
import { readRepositoryNativePolicy } from "./repository-native-policy.js";
const exec = promisify(execFile), maxGitBuffer = 10 * 1024 * 1024, maxPolicyInput = 1024 * 1024;
const defaultCommitPolicy = { conventional: true, require_version_suffix: true, version_file: "VERSION", version_surfaces: [{ path: "VERSION", pattern: "(?m)^(?<version>[0-9]+\\.[0-9]+\\.[0-9]+)\\s*$" }], changelog_files: ["CHANGELOG.md"] };
const ignoredNativeGeneratedPaths = new Set(["saved", "binaries", "intermediate", "deriveddatacache", "scripts/__pycache__", "scripts/tests/__pycache__"]);
const approvedGeneratedPaths = new Set([
    ...ignoredNativeGeneratedPaths,
    "library", "temp", "logs", "artifacts", "build", "builds", "obj", "bin", "dist", "coverage", "generated", ".captain-proof",
    "usersettings", ".vs", ".idea", ".gradle", "exportedobj", ".consulo", "profilercaptures", "dirigibles",
    "assets/packages-merged-link", "assets/packages-merged-link.meta", "assets/_dirigible/temp", "assets/_dirigible/temp.meta",
    "assets/streamingassets/dirigiblebuildprovenance.json", "assets/streamingassets/dirigiblebuildprovenance.json.meta",
    "assets/addressableassetsdata/link.xml", "assets/addressableassetsdata/link.xml.meta",
    "assets/addressableassetsdata/windows/addressables_content_state.bin", "assets/addressableassetsdata/windows/addressables_content_state.bin.meta",
    "assets/thirdparty/gameanalytics/resources/gameanalytics/settings.asset",
    "assets/textmesh pro/resources/fonts & materials/liberationsans sdf - fallback.asset",
    "assets/resources/performancetestruninfo.json", "assets/resources/performancetestrunsettings.json", ".captain-sdlc/unity-relaunch.log",
    "doxygen/dirigibles", "doxygen/doxygen_warnings.log",
    "plugins/captain-sdlc/bin", "plugins/captain-sdlc/temp/automation-scratch", "plugins/captain-sdlc/.captain-proof",
]);
const approvedGeneratedRootFilePatterns = new Set(["*.csproj", "*.unityproj", "*.sln", "*.suo", "*.tmp", "*.user", "*.userprefs", "*.pidb", "*.booproj", "*.svd", "*.pdb", "*.mdb", "*.opendb", "*.vc.db", "*.dotsettings", "*.dotsettings.user", "sysinfo.txt", "crashlytics-build.properties", "doxygen_warnings.log"]);
let isolatedGitControlRoot;
function scrubbedEnvironment() { const env = { ...process.env }; for (const name of Object.keys(env))
    if (/^(?:GIT_(?:DIR|WORK_TREE|COMMON_DIR|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|QUARANTINE_PATH|SHALLOW_FILE|NAMESPACE|EXEC_PATH|CEILING_DIRECTORIES|DISCOVERY_ACROSS_FILESYSTEM|ATTR_SOURCE|CONFIG|CONFIG_GLOBAL|CONFIG_SYSTEM|CONFIG_NOSYSTEM|CONFIG_COUNT|CONFIG_PARAMETERS|EXTERNAL_DIFF|DIFF_OPTS|(?:LITERAL|GLOB|NOGLOB|ICASE)_PATHSPECS)|GIT_CONFIG_(?:KEY|VALUE)_\d+)$/i.test(name) || /^(?:PLUGIN_DATA|CAPTAIN_PLUGIN_DATA|CODEX_PLUGIN_DATA|CAPTAIN_SIGNED_WINDOWS_PROGRESS|CAPTAIN_SIGNED_WINDOWS_BUILD)$/i.test(name))
        delete env[name]; return { ...env, GIT_TERMINAL_PROMPT: "0", GIT_PAGER: "cat", GIT_NO_REPLACE_OBJECTS: "1", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null", GIT_ATTR_NOSYSTEM: "1" }; }
async function createGitControls() {
    const root = await mkdtemp(path.resolve(tmpdir(), "captain-git-controls-"));
    const attributes = path.join(root, "attributes");
    const directory = await lstat(root, { bigint: true });
    const sameEntry = (before, after) => !after.isSymbolicLink() && before.dev === after.dev && before.ino === after.ino &&
        before.birthtimeNs === after.birthtimeNs;
    let owned;
    // The exit event only permits synchronous cleanup. Never scan the temp directory,
    // follow a replacement path, remove unknown files or mask a Git failure.
    const cleanup = () => {
        try {
            if (!sameEntry(directory, lstatSync(root, { bigint: true })))
                return;
            if (owned) {
                const current = lstatSync(attributes, { bigint: true });
                if (!sameEntry(owned, current) || !current.isFile() || current.size !== 0n || current.nlink !== 1n)
                    return;
                unlinkSync(attributes);
            }
            if (sameEntry(directory, lstatSync(root, { bigint: true })))
                rmdirSync(root);
        }
        catch { /* Retain inaccessible, missing or nonempty directories. */ }
    };
    try {
        const file = await open(attributes, "wx", 0o600);
        try {
            owned = await file.stat({ bigint: true });
        }
        finally {
            await file.close();
        }
        process.once("exit", cleanup);
        return root;
    }
    catch (error) {
        cleanup();
        throw error;
    }
}
function gitControls() {
    return isolatedGitControlRoot ??= createGitControls().catch(error => {
        isolatedGitControlRoot = undefined;
        throw error;
    });
}
const readOnlyGit = new AsyncLocalStorage();
/** Keep nested Git readers offline and avoid optional index refreshes. */
export function withReadOnlyGit(read) {
    return readOnlyGit.run(true, read);
}
async function gitInvocation(args, cwd, temporaryIndex, timeout, retirementAttributeHead) {
    const controls = await gitControls(), env = scrubbedEnvironment();
    if (temporaryIndex)
        env.GIT_INDEX_FILE = temporaryIndex;
    if (timeout)
        env.GH_PROMPT_DISABLED = "1";
    if (readOnlyGit.getStore()) {
        env.GIT_NO_LAZY_FETCH = "1";
        env.GIT_OPTIONAL_LOCKS = "0";
    }
    if (retirementAttributeHead) {
        env.GIT_ATTR_SOURCE = retirementAttributeHead;
        env.GIT_ALLOW_PROTOCOL = "";
        for (const key of Object.keys(env))
            if (/^NODE_/i.test(key))
                delete env[key];
    }
    const command = args[0] === "--no-optional-locks" ? args[1] : args[0];
    const lfsControls = command === "config" ? [] : [
        "-c", "filter.lfs.required=false", "-c", "filter.lfs.process=", "-c", "filter.lfs.clean=",
        "-c", "filter.lfs.smudge=", "-c", "merge.lfs.driver=false",
    ];
    return exec("git", [...gitControlArgs(controls), ...lfsControls, ...args], { cwd, windowsHide: true, env, maxBuffer: maxGitBuffer, timeout });
}
function gitControlArgs(controls) {
    return ["-c", `core.hooksPath=${controls}`, "-c", `core.attributesFile=${path.join(controls, "attributes")}`,
        "-c", "merge.default=text", "-c", "core.fsmonitor=false", "-c", "pager.diff=false"];
}
export async function gitForGitHub(args, cwd) {
    try {
        await gitInvocation(["-c", "credential.helper=", "-c", "credential.helper=!gh auth git-credential",
            "-c", "http.lowSpeedLimit=1", "-c", "http.lowSpeedTime=10", ...args], cwd, undefined, 30_000);
    }
    catch (error) {
        if (error?.killed) {
            throw Object.assign(new Error(`GitHub Git ${args[0]} timed out; verify the remote result on recovery.`), { code: "ETIMEDOUT" });
        }
        throw error;
    }
}
export function retirementLfsFilterCommand(executable, script) {
    if (executable.includes("%") || script.includes("%"))
        throw new Error("Git LFS retirement driver paths cannot contain a percent character.");
    const quote = (value) => "'" + (process.platform === "win32" ? value.replaceAll("\\", "/") : value)
        .replaceAll("'", "'\\''") + "'";
    return quote(executable) + " " + quote(script);
}
async function verifiedLfsRetirementDriver(root, common) {
    const storage = await git(["config", "--get-all", "lfs.storage"], root).catch(error => {
        if (error.code === 1)
            return undefined;
        throw error;
    });
    if (storage !== undefined)
        throw new Error("Explicit lfs.storage is unsupported for Git LFS retirement.");
    const selected = await listIndexedLfs(root, git), verified = new Set();
    const objects = path.join(common, "lfs", "objects");
    for (const item of selected) {
        if (!item.pointer.equals(formatLfsPointer(item)))
            throw new Error("Git LFS retirement requires canonical indexed pointers.");
        const identity = item.oid + ":" + item.size;
        if (item.size && !verified.has(identity)) {
            await verifyLfsObject(objects, item);
            verified.add(identity);
        }
    }
    const script = fileURLToPath(new URL("../scripts/lfs-retirement-clean.mjs", import.meta.url));
    const scriptInfo = await lstat(script);
    if (!scriptInfo.isFile() || scriptInfo.isSymbolicLink() || path.relative(script, await realpath(script))) {
        throw new Error("Git LFS retirement requires Captain's packaged clean driver.");
    }
    return retirementLfsFilterCommand(process.execPath, script);
}
/** Retire through Git's native cleanliness, lock and worktree checks. */
export async function removeVerifiedWorktree(registration, head, validate) {
    const { worktree_path: root, branch, common_git_dir: common, git_dir: gitDir, project_root: primary } = registration;
    return withReadOnlyGit(async () => {
        await assertWorktreeBinding(root, branch, common, head, false, gitDir);
        const usesLfs = await assertSafeGitAttributesAtCommit(root, head);
        await assertSafeGitAttributesInWorktree(root, await trackedWorktreePaths(root));
        const clean = usesLfs ? await verifiedLfsRetirementDriver(root, common) : undefined;
        await validate();
        const names = await gitRaw(["config", "--null", "--name-only", "--get-regexp", "^filter\\..*\\.(clean|smudge|process)$"], root)
            .catch(error => { if (error.code === 1)
            return ""; throw error; });
        const overrides = [...new Set(names.split("\0").filter(Boolean))].flatMap(key => [
            "-c", key + "=", "-c", key.replace(/\.(clean|smudge|process)$/, ".required") + "=false",
        ]);
        if (clean)
            overrides.push("-c", "filter.lfs.required=true", "-c", "filter.lfs.process=" + clean);
        await assertVisibleFastForwardIndex(root, gitRaw, "Worktree retirement");
        await assertSafeGitMetadataAttributes(primary);
        await assertSafeGitAttributesInWorktree(root, await trackedWorktreePaths(root));
        await gitInvocation([...overrides, "worktree", "remove", root], primary, undefined, undefined, head);
    });
}
export async function prepareGitTransaction(cwd) {
    const controls = gitControlArgs(await gitControls());
    return {
        run: (args) => git(args, cwd),
        start: (args) => spawn("git", [...controls, ...args], {
            cwd, env: scrubbedEnvironment(), stdio: ["pipe", "pipe", "pipe"], windowsHide: true
        })
    };
}
export const gateRunner = async (command, cwd, signedTicket) => {
    const env = scrubbedEnvironment();
    delete env.NODE_TEST_CONTEXT;
    if (signedTicket) {
        env.CAPTAIN_SIGNED_WINDOWS_PROGRESS = signedTicket.progress;
        env.CAPTAIN_QUALIFICATION_PRODUCER = signedTicket.producerId;
        env.CAPTAIN_SIGNED_WINDOWS_BUILD = signedTicket.buildSha256;
    }
    try {
        const result = await exec(process.platform === "win32" ? "cmd.exe" : "/bin/sh", process.platform === "win32" ? ["/d", "/s", "/c", command] : ["-c", command], { cwd, windowsHide: true, env, maxBuffer: maxGitBuffer });
        return { exitCode: 0, stdout: result.stdout, stderr: result.stderr };
    }
    catch (error) {
        return { exitCode: Number(error.code) || 1, stdout: error.stdout ?? "", stderr: error.stderr ?? error.message };
    }
};
async function hasIndexedGitAttributes(cwd) {
    return Boolean((await gitInvocation(["ls-files", "--cached", "-z", "--", ":(icase,glob)**/.gitattributes"], cwd)).stdout);
}
export async function git(args, cwd) {
    const command = args[0] === "--no-optional-locks" ? args.slice(1) : args;
    const invocation = command.join("\0");
    const ordinaryStatus = command[0] === "status" && command[1] === "--porcelain"
        && (command.length === 2 || command.length === 3 && command[2] === "--untracked-files=normal");
    const names = invocation === ["diff", "--no-ext-diff", "--no-textconv", "--name-only"].join("\0");
    const fromHead = invocation === ["diff", "--no-ext-diff", "--no-textconv", "--name-only", "-z", "HEAD"].join("\0");
    const unmerged = invocation === ["diff", "--name-only", "--diff-filter=U"].join("\0")
        || invocation === ["diff", "--no-ext-diff", "--no-textconv", "--name-only", "--diff-filter=U"].join("\0");
    if (ordinaryStatus)
        return safeGitStatus(cwd, git);
    if (names)
        return safeGitDiffNames(cwd, git);
    if (fromHead)
        return (await safeGitDiffHeadRaw(cwd, git)).toString("utf8");
    if (unmerged)
        return safeGitUnmergedNames(cwd, git);
    if (args.length === 3 && args[0] === "merge" && args[1] === "--ff-only") {
        const current = await git(["rev-parse", "--verify", "HEAD^{commit}"], cwd);
        const incoming = await git(["rev-parse", "--verify", `${args[2]}^{commit}`], cwd);
        if (await assertSafeGitAttributesAtCommit(cwd, current) || await assertSafeGitAttributesAtCommit(cwd, incoming))
            throw new Error("Git LFS fast-forward requires a safe checkout implementation");
    }
    return (await gitInvocation(args, cwd)).stdout.trim();
}
/** Preserve exact path bytes for NUL-delimited Git output. */
export async function gitRaw(args, cwd) {
    const prefix = ["diff", "--no-ext-diff", "--no-textconv", "--no-renames", "--name-only", "-z"];
    if (args.length === 8 && args.slice(0, 6).join("\0") === prefix.join("\0") && args[7] === "--")
        return (await safeGitDiffRaw(cwd, git, args[6])).toString("utf8");
    return (await gitInvocation(args, cwd)).stdout;
}
async function readOnlyStatusUsesLfs(worktree) {
    if (!await hasIndexedGitAttributes(worktree))
        return false;
    const head = await optionalGit(["rev-parse", "--verify", "HEAD^{commit}"], worktree);
    if (!head)
        return false;
    const attributes = await committedGitAttributes(worktree, head);
    return attributes.some(({ content }) => hasLfsGitAttributes(content))
        && attributes.every(({ content }) => !hasExecutableGitAttributes(content, true));
}
/** Inspect files without executing repository-local clean filters. */
export function readOnlyWorktreeStatus(worktree, includeIgnored = false, ignoreSubmodules = "dirty") {
    return withReadOnlyGit(async () => {
        const [usesLfs, entries] = await Promise.all([
            readOnlyStatusUsesLfs(worktree),
            gitRaw(["ls-files", "-v", "--stage", "-z"], worktree),
        ]);
        const uninspected = [...new Set(entries.split("\0").filter(row => /^[a-zS] |^\S 160000 /.test(row))
                .map(row => row.slice(row.indexOf("\t") + 1)))].sort();
        if (usesLfs) {
            const status = (await safeGitDiagnosticStatusRaw(worktree, git, includeIgnored, ignoreSubmodules)).toString("utf8");
            return { status, uninspected };
        }
        const config = await gitRaw(["config", "--null", "--name-only", "--get-regexp", "^filter\\..*\\.(clean|process)$"], worktree).catch(error => {
            if (Number(error.code) === 1)
                return "";
            throw error;
        });
        const overrides = [...new Set(config.split("\0").filter(Boolean))].flatMap(key => ["-c", key + "=", "-c", key.replace(/\.(clean|process)$/, ".required") + "=false"]);
        const status = await gitRaw([...overrides, "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all",
            "--ignore-submodules=" + ignoreSubmodules, ...(includeIgnored ? ["--ignored=matching"] : [])], worktree);
        return { status, uninspected };
    });
}
export async function loadPolicy(projectRoot, baseHead, planPaths, hitlChecks) {
    const text = await boundedGitShow(projectRoot, `${baseHead}:.captain-sdlc/codex-policy.json`, "trusted Codex policy"), raw = parseObject(text, "trusted Codex policy"), profile = raw.profile;
    if (profile !== "low" && profile !== "feature" && profile !== "pre-release")
        throw new Error("trusted base policy has an invalid profile");
    if (typeof raw.visualRequired !== "boolean")
        throw new Error("trusted base policy must configure visualRequired");
    const commands = stringRecord(raw.commands, "trusted policy commands");
    for (const scope of ["build", "ticket", "feature-smoke", "affected-regression", ...(raw.visualRequired ? ["visual"] : [])])
        if (!commands[scope])
            throw new Error(`trusted base policy is missing ${scope}`);
    const parsed = { profile, visualRequired: raw.visualRequired, commands };
    const repositoryNative = readRepositoryNativePolicy(raw.repositoryNative);
    if (repositoryNative)
        parsed.repositoryNative = repositoryNative;
    if (raw.hitlChecks !== undefined || hitlChecks !== undefined) {
        const checks = new Map();
        for (const source of [raw.hitlChecks ?? [], hitlChecks ?? []]) {
            if (!Array.isArray(source))
                throw new Error("HITL checks must be an array");
            for (const check of source) {
                const fields = ["id", "criterionId", "setup", "action", "expected", "evidence"];
                if (!check || fields.some(field => typeof check[field] !== "string" || !check[field].trim()))
                    throw new Error("HITL checks require id, criterionId, setup, action, expected and evidence goals");
                const normalized = Object.fromEntries(fields.map(field => [field, check[field]]));
                if (checks.has(normalized.id) && JSON.stringify(checks.get(normalized.id)) !== JSON.stringify(normalized))
                    throw new Error(`conflicting frozen HITL check: ${normalized.id}`);
                checks.set(normalized.id, normalized);
            }
        }
        parsed.hitlChecks = [...checks.values()].sort((a, b) => a.id.localeCompare(b.id));
    }
    if (raw.approvedPlanPaths !== undefined || planPaths !== undefined) {
        if ((raw.approvedPlanPaths !== undefined && (!Array.isArray(raw.approvedPlanPaths) || raw.approvedPlanPaths.some((value) => typeof value !== "string"))) || (planPaths !== undefined && (!Array.isArray(planPaths) || planPaths.some(value => typeof value !== "string"))))
            throw new Error("approvedPlanPaths must be an array of repository paths");
        parsed.approvedPlans = [];
        const seen = new Set();
        for (const value of [...(raw.approvedPlanPaths ?? []), ...(planPaths ?? [])]) {
            const relative = safeRepositoryPath(value, "approved plan");
            if (seen.has(relative.toLowerCase()))
                continue;
            seen.add(relative.toLowerCase());
            const mode = await git(["ls-tree", baseHead, "--", relative], projectRoot);
            if (!/^100(?:644|755) blob /.test(mode))
                throw new Error(`approved plan must be a tracked regular file: ${relative}`);
            const result = await gitInvocation(["show", `${baseHead}:${relative}`], projectRoot);
            if (Buffer.byteLength(result.stdout) > maxPolicyInput)
                throw new Error(`approved plan exceeds the bounded input limit: ${relative}`);
            parsed.approvedPlans.push({ path: relative, sha256: approvedPlanDigest(result.stdout) });
        }
        parsed.approvedPlans.sort((a, b) => a.path.localeCompare(b.path));
    }
    if (raw.profiles !== undefined) {
        if (!Array.isArray(raw.profiles) || raw.profiles.some((value) => value !== "low" && value !== "feature" && value !== "pre-release"))
            throw new Error("trusted policy profiles are invalid");
        parsed.profiles = [...new Set(raw.profiles)];
    }
    if (raw.artifactPaths !== undefined)
        parsed.artifactPaths = stringRecord(raw.artifactPaths, "trusted artifact paths");
    if (raw.redGate !== undefined) {
        const red = objectValue(raw.redGate, "trusted red gate");
        if (!Array.isArray(red.expectedExitCodes) || red.expectedExitCodes.length === 0 || red.expectedExitCodes.some((value) => !Number.isInteger(value)))
            throw new Error("trusted red gate exit codes are invalid");
        if (typeof red.outputPattern !== "string")
            throw new Error("trusted red gate output pattern is invalid");
        compileSafeRegex(red.outputPattern, "i", "trusted red gate pattern");
        parsed.redGate = { expectedExitCodes: red.expectedExitCodes, outputPattern: red.outputPattern };
    }
    if (raw.dependencyPreparation !== undefined) {
        const preparation = objectValue(raw.dependencyPreparation, "trusted dependency preparation policy");
        if (Object.keys(preparation).some(key => key !== "npmPackageRoots")
            || !Array.isArray(preparation.npmPackageRoots) || preparation.npmPackageRoots.length === 0
            || preparation.npmPackageRoots.length > 32)
            throw new Error("Trusted dependency preparation requires 1–32 npm package roots");
        const npmPackageRoots = preparation.npmPackageRoots.map(npmPackageRoot);
        if (new Set(npmPackageRoots.map(root => root.toLowerCase())).size !== npmPackageRoots.length) {
            throw new Error("Trusted dependency preparation package roots must be unique");
        }
        parsed.dependencyPreparation = { npmPackageRoots };
    }
    Object.assign(parsed, await captureCommittedCommitPolicy(projectRoot, baseHead, raw));
    if (parsed.commit?.mode === "branch_driven") {
        if (!raw.releaseIntentChecker)
            throw new Error("branch-driven policy requires a trusted release-intent checker");
        const checker = objectValue(raw.releaseIntentChecker, "release-intent checker");
        parsed.releaseIntentChecker = checker.kind === "native"
            ? { kind: "native", path: checker.path, sha256: checker.sha256, executable: checker.executable, executableSha256: checker.executableSha256, dependencies: checker.dependencies, args: checker.args }
            : { ...(checker.kind !== undefined ? { kind: checker.kind } : {}), path: checker.path, sha256: checker.sha256, ...(checker.args !== undefined ? { args: checker.args } : {}) };
        await assertReleaseIntentChecker(parsed.releaseIntentChecker, [projectRoot, await primaryRepositoryRoot(projectRoot)]);
        const command = releaseIntentCommand(parsed.releaseIntentChecker);
        if (parsed.commands["release-intent"] && parsed.commands["release-intent"] !== command)
            throw new Error("release-intent command must use the pinned installed checker");
        parsed.commands["release-intent"] = command;
    }
    const trackedBasePaths = splitLines(await git(["ls-tree", "-r", "--name-only", baseHead], projectRoot));
    if (raw.sourceManifestExcludes !== undefined && !Array.isArray(raw.sourceManifestExcludes))
        throw new Error("source manifest exclusions must be an array");
    parsed.sourceManifestExcludes = [];
    for (const value of (raw.sourceManifestExcludes ?? [])) {
        if (typeof value !== "string")
            throw new Error("source manifest exclusion must be a string");
        const relative = safeRepositoryPath(value, "source manifest exclusion"), key = relative.toLowerCase();
        if (!approvedGeneratedPaths.has(key))
            throw new Error(`${relative} is not an approved generated-output path`);
        if (trackedBasePaths.some(candidate => candidate.toLowerCase() === key || candidate.toLowerCase().startsWith(`${key}/`)))
            throw new Error(`${relative} contains tracked base files and cannot be excluded`);
        if (ignoredNativeGeneratedPaths.has(key)) {
            try {
                await git(["check-ignore", "--no-index", "--quiet", "--", relative + "/"], projectRoot);
            }
            catch (error) {
                if (error.code !== 1)
                    throw error;
                throw new Error(`${relative} must be Git-ignored before generated-output exclusion`);
            }
        }
        parsed.sourceManifestExcludes.push(relative);
    }
    if (raw.sourceManifestRootFileExcludes !== undefined && !Array.isArray(raw.sourceManifestRootFileExcludes))
        throw new Error("source manifest root-file exclusions must be an array");
    parsed.sourceManifestRootFileExcludes = [];
    const trackedRootFiles = trackedBasePaths.filter(value => !value.includes("/"));
    for (const value of (raw.sourceManifestRootFileExcludes ?? [])) {
        if (typeof value !== "string" || !approvedGeneratedRootFilePatterns.has(value.toLowerCase()))
            throw new Error(`${String(value)} is not an approved generated root-file pattern`);
        if (trackedRootFiles.some(file => rootFilePatternMatches(file, value)))
            throw new Error(`${value} matches a tracked base file and cannot be excluded`);
        parsed.sourceManifestRootFileExcludes.push(value);
    }
    if (parsed.hitlChecks?.length && !parsed.approvedPlans?.length)
        throw new Error("HITL checks require an approved plan selected at begin");
    parsed.outputRetention = await captureOutputRetention(projectRoot, baseHead, raw.outputRetention, parsed.artifactPaths, trackedBasePaths, parsed.sourceManifestExcludes);
    for (const scope of Object.keys(parsed.outputRetention.roots))
        if (!parsed.commands[scope])
            throw new Error(`output retention scope has no trusted command: ${scope}`);
    if (raw.retainedStorage !== undefined) {
        const retained = captureRetainedStorage(raw.retainedStorage, parsed.outputRetention, raw.outputRetention !== undefined, parsed.commands);
        const mergePolicyPath = ".captain-sdlc/merge-policy.json";
        const mergePolicyEntry = await git(["ls-tree", baseHead, "--", mergePolicyPath], projectRoot);
        if (mergePolicyEntry) {
            if (!/^100(?:644|755) blob /.test(mergePolicyEntry))
                throw new Error("Retained reference policy requires a committed regular merge policy.");
            const trustedMerge = parseObject(await boundedGitShow(projectRoot, `${baseHead}:${mergePolicyPath}`, "trusted merge policy"), "trusted merge policy");
            const referencePaths = captureRetainedReferencePaths(trustedMerge.retirement_reference);
            if (referencePaths.length)
                retained.referencePaths = referencePaths;
        }
        parsed.retainedStorage = retained;
    }
    return parsed;
}
/** Resolve the registered primary checkout, validating it against Git's common directory. */
export async function primaryRepositoryRoot(projectRoot, expectedCommonGitDir) {
    const common = path.resolve(await git(["rev-parse", "--path-format=absolute", "--git-common-dir"], projectRoot));
    if (expectedCommonGitDir && pathKey(common) !== pathKey(expectedCommonGitDir))
        throw new Error("primary worktree common Git directory binding diverged");
    const primary = (await worktreeEntries(projectRoot))[0]?.worktree;
    if (!primary)
        throw new Error("primary worktree could not be resolved");
    const root = path.resolve(primary);
    if (await git(["rev-parse", "--is-bare-repository"], root) !== "false" ||
        pathKey(await git(["rev-parse", "--absolute-git-dir"], root)) !== pathKey(common) ||
        pathKey(await git(["rev-parse", "--show-toplevel"], root)) !== pathKey(root) ||
        pathKey(await realpath(root)) !== pathKey(root) || pathKey(await realpath(common)) !== pathKey(common))
        throw new Error("primary worktree must be a non-bare checkout with the exact common Git directory binding");
    return root;
}
const pathKey = (value) => process.platform === "win32" ? path.resolve(value).toLowerCase() : path.resolve(value);
/** Read the committed path policy without requiring the local release checker. */
export async function loadCommittedBookkeepingPolicy(projectRoot, baseHead) {
    const raw = await boundedGitShow(projectRoot, `${baseHead}:.captain-sdlc/codex-policy.json`, "trusted Codex policy");
    return captureCommittedCommitPolicy(projectRoot, baseHead, parseObject(raw, "trusted Codex policy"));
}
async function captureCommittedCommitPolicy(projectRoot, baseHead, raw) {
    const captured = {};
    if (raw.commitPolicyPath !== undefined && raw.commit !== undefined)
        throw new Error("trusted policy cannot configure both inline and external commit policy");
    if (raw.commitPolicyPath !== undefined) {
        if (typeof raw.commitPolicyPath !== "string")
            throw new Error("commit policy path must be a string");
        captured.commitPolicyPath = safeRepositoryPath(raw.commitPolicyPath, "commit policy");
        const repositoryText = await boundedGitShow(projectRoot, `${baseHead}:${captured.commitPolicyPath}`, "trusted repository policy");
        const repositoryPolicy = parseObject(repositoryText, "trusted repository policy");
        if (repositoryPolicy.schema_version !== 1)
            throw new Error("trusted repository policy schema_version must be 1");
        captured.commit = validateCommitPolicy(repositoryPolicy.commit);
        captured.commitPolicySha256 = digest(repositoryText);
    }
    else if (raw.commit !== undefined) {
        captured.commit = validateCommitPolicy(raw.commit);
        captured.commitPolicySha256 = digest(JSON.stringify(raw.commit));
    }
    if (captured.commit?.bookkeeping) {
        const relative = captured.commit.bookkeeping.path_file, listing = await git(["ls-tree", "-z", baseHead, "--", relative], projectRoot);
        if (!/^100644 blob [0-9a-f]{40,64}\t/.test(listing) || listing.split("\0").filter(Boolean).length !== 1)
            throw new Error("bookkeeping rule file must be a regular non-executable committed file");
        const patterns = (await gitInvocation(["show", `${baseHead}:${relative}`], projectRoot)).stdout;
        if (!bookkeepingTextAllowed(patterns))
            throw new Error("bookkeeping rule file must be bounded text");
        captured.commit.bookkeeping = { path_file: relative, patterns, sha256: digest(patterns) };
    }
    return captured;
}
export async function verifiedHostedBase(root, selection) {
    const { ref, expected_oid: expected } = selection;
    if (!ref.startsWith("refs/heads/") || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(expected))
        throw new Error("Supply the exact hosted branch ref and verified full commit ID");
    await validateTargetBranch(root, ref.slice("refs/heads/".length));
    const remote = await git(["remote", "get-url", "--all", "origin"], root);
    const local = path.isAbsolute(remote) && !/^[\\/]{2}/.test(remote);
    if (/[\r\n]/.test(remote) || (!local && !/^https:\/\/github\.com\/[a-z0-9_.-]+\/[a-z0-9_.-]+\/?$/i.test(remote)))
        throw new Error("Hosted bootstrap requires one configured HTTPS GitHub or local origin");
    const fixed = ["-c", "protocol.allow=never", "-c", local ? "protocol.file.allow=always" : "protocol.https.allow=always",
        "-c", "credential.helper=", ...(!local ? ["-c", "credential.helper=!gh auth git-credential"] : [])];
    const lookup = async () => {
        try {
            const result = await gitInvocation([...fixed, "ls-remote", "--exit-code", "--refs", "origin", ref], root, undefined, 30000);
            return result.stdout.trim();
        }
        catch {
            throw new Error("Cannot verify hosted branch. Check origin access and the exact branch, then retry issuance.");
        }
    };
    if (await lookup() !== expected + "\t" + ref)
        throw new Error("Hosted branch changed. Refresh the hosted commit and request the current base.");
    if (await optionalGit(["cat-file", "-t", expected], root) !== "commit") {
        try {
            await gitInvocation([...fixed, "fetch", "--no-tags", "--no-write-fetch-head", "--no-recurse-submodules",
                "--no-auto-maintenance", "--no-prune", "--no-write-commit-graph", "--refmap=", "origin", expected], root, undefined, 90000);
        }
        catch {
            throw new Error("Hosted object unavailable. Check origin access and refresh the exact hosted pin.");
        }
        if (await lookup() !== expected + "\t" + ref)
            throw new Error("Hosted branch changed while fetching. Refresh the base.");
    }
    if (await git(["cat-file", "-t", expected], root) !== "commit")
        throw new Error("Hosted base must be a commit");
    await assertSafeGitAttributesAtCommit(root, expected);
    return expected;
}
export async function repositoryIdentity(projectRoot, targetBranch, targetOid) {
    const root = path.resolve(await git(["rev-parse", "--show-toplevel"], projectRoot)), commonGitDir = path.resolve(await git(["rev-parse", "--path-format=absolute", "--git-common-dir"], root)), primaryProjectRoot = await primaryRepositoryRoot(root, commonGitDir);
    if (targetBranch)
        await validateTargetBranch(root, targetBranch);
    if (!targetBranch && targetOid && !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(targetOid))
        throw new Error("Invalid signed base commit");
    const baseHead = await git(["rev-parse", "--verify", targetBranch ? `refs/heads/${targetBranch}^{commit}` : targetOid ? targetOid + "^{commit}" : "HEAD^{commit}"], root);
    if (targetBranch && (!targetOid || baseHead.toLowerCase() !== targetOid.toLowerCase()))
        throw new Error("signed target branch oid does not match the current ref");
    await assertSafeGitAttributesAtCommit(root, baseHead);
    return { projectRoot: root, baseHead, commonGitDir, primaryProjectRoot, ...(pathKey(root) !== pathKey(primaryProjectRoot) ? { invocationWorktree: root } : {}) };
}
async function hydrateIgnoredUnityPlugins(root, worktree) {
    for (const parent of ["Assets", "Packages"]) {
        const sourceParent = path.join(root, parent);
        let entries;
        try {
            entries = await readdir(sourceParent, { withFileTypes: true });
        }
        catch (error) {
            if (error.code === "ENOENT")
                continue;
            throw error;
        }
        for (const entry of entries) {
            if (!entry.isDirectory())
                continue;
            const relative = parent + "/" + entry.name;
            if (await optionalGit(["check-ignore", "--", relative], root) === null)
                continue;
            await cp(path.join(sourceParent, entry.name), path.join(worktree, relative), { recursive: true, force: false, errorOnExist: false });
            const siblingMeta = relative + ".meta";
            try {
                const metadata = await lstat(path.join(root, siblingMeta));
                if (metadata.isFile())
                    await cp(path.join(root, siblingMeta), path.join(worktree, siblingMeta), { force: false, errorOnExist: false });
            }
            catch (error) {
                if (error.code !== "ENOENT")
                    throw error;
            }
        }
    }
}
export async function ensureWorktree(projectRoot, baseHead, intentId, targetBranch, expectedCommonGitDir, storageDataRoot, invocationWorktree, generatedBranch) {
    const invocationRoot = path.resolve(projectRoot), commonGitDir = path.resolve(await git(["rev-parse", "--path-format=absolute", "--git-common-dir"], invocationRoot)), root = await primaryRepositoryRoot(invocationRoot, expectedCommonGitDir ?? commonGitDir);
    const safe = intentId.replace(/[^a-zA-Z0-9_-]/g, ""), container = path.join(root, ".captain-sdlc", "worktrees"), proposedPath = path.join(container, safe);
    if (!safe || storageDataRoot && safe !== intentId)
        throw new Error("intent id must produce an exact safe worktree name");
    const hasLfs = await assertSafeGitAttributesAtCommit(invocationRoot, baseHead);
    await assertSafeGitMetadataAttributes(root);
    await rejectReparseAncestors(root, container);
    if (targetBranch) {
        await validateTargetBranch(root, targetBranch);
        if (await git(["rev-parse", "--verify", `refs/heads/${targetBranch}^{commit}`], root) !== baseHead)
            throw new Error("target branch moved after its base was captured");
    }
    const entries = await worktreeEntries(root);
    const existing = entries.find(value => targetBranch ? value.branch === `refs/heads/${targetBranch}` : pathKey(value.worktree) === pathKey(proposedPath));
    const worktreePath = existing ? path.resolve(existing.worktree) : proposedPath;
    if (!sameDirectory(container, path.dirname(worktreePath)))
        throw new Error("target branch is checked out outside the canonical worktree container");
    const priorCreation = storageDataRoot ? await readWorktreeCreation(storageDataRoot, commonGitDir, worktreePath) : undefined;
    let branch = targetBranch ?? `captain/${safe}`;
    if (!targetBranch && generatedBranch) {
        if (!/^captain\/[a-z0-9][a-z0-9-]{0,35}-[a-f0-9]{12}$/.test(generatedBranch))
            throw new Error("invalid signed generated branch");
        if (priorCreation?.intent_id === intentId) {
            branch = priorCreation.branch;
            if (!isNamedIntentBranch(branch, generatedBranch)) {
                throw new Error("generated branch differs from its signed worktree reservation");
            }
        }
        else {
            branch = generatedBranch;
            if (!existing) {
                const occupied = new Set((await git(["for-each-ref", "--format=%(refname)", "refs/heads"], root)).toLowerCase().split(/\r?\n/));
                if (occupied.has("refs/heads/captain"))
                    throw new Error("the captain branch namespace is occupied");
                const conflicts = (candidate) => [...occupied].some(ref => ref === `refs/heads/${candidate}` || ref.startsWith(`refs/heads/${candidate}/`));
                for (let attempt = 2; conflicts(branch); attempt++) {
                    if (attempt > 99)
                        throw new Error("generated branch collision range is occupied");
                    branch = `${generatedBranch}-${attempt}`;
                }
            }
        }
    }
    const branchRef = `refs/heads/${branch}`;
    const expected = { schema_version: 1, intent_id: intentId, project_root: root, common_git_dir: commonGitDir, worktree_path: worktreePath, branch, base_head: baseHead };
    const assertCreationIdentity = (prior) => {
        if (prior.intent_id !== intentId || [prior.project_root, prior.common_git_dir, prior.worktree_path].some((value, index) => pathKey(value) !== pathKey([root, commonGitDir, worktreePath][index])) || prior.branch !== branch || prior.base_head !== baseHead)
            throw new Error("worktree creation retry changed its signed binding");
        return prior;
    };
    let reserved;
    if (existing) {
        if (existing.branch !== branchRef)
            throw new Error("canonical worktree path belongs to a different branch");
        if (storageDataRoot) {
            if (priorCreation && priorCreation.intent_id === intentId)
                reserved = assertCreationIdentity(priorCreation);
        }
    }
    else {
        await assertMissingWorktreePath(worktreePath);
        if (storageDataRoot) {
            if (priorCreation)
                reserved = assertCreationIdentity(priorCreation);
            else {
                const parentPath = path.resolve(invocationWorktree ?? invocationRoot);
                if (pathKey(parentPath) !== pathKey(root)) {
                    const parent = await readWorktreeRegistration(storageDataRoot, commonGitDir, parentPath);
                    if (parent) {
                        try {
                            await assertWorktreeBinding(parentPath, parent.branch, commonGitDir, baseHead, false, parent.git_dir);
                        }
                        catch (cause) {
                            throw new Error("parent worktree HEAD or Git identity changed before successor creation", { cause });
                        }
                        expected.parent_worktree = { registration_id: storageRegistrationId(commonGitDir, parentPath), worktree_path: parentPath, branch: parent.branch, git_dir: parent.git_dir, head: baseHead };
                    }
                }
                reserved = await reserveWorktreeCreation(storageDataRoot, expected);
            }
        }
        await git(targetBranch ? ["worktree", "add", ...(hasLfs ? ["--no-checkout"] : []), worktreePath, targetBranch] : ["worktree", "add", ...(hasLfs ? ["--no-checkout"] : []), worktreePath, "-b", branch, baseHead], root);
        if (hasLfs)
            await populateLfsWorktree(root, worktreePath, baseHead, git);
    }
    await assertSafeGitAttributesInWorktree(worktreePath, await trackedWorktreePaths(worktreePath));
    const binding = await assertWorktreeBinding(worktreePath, branch, commonGitDir, baseHead, true);
    if (reserved && storageDataRoot)
        await completeWorktreeCreation(storageDataRoot, reserved, binding.gitDir);
    await hydrateIgnoredUnityPlugins(root, worktreePath);
    return { projectRoot: invocationRoot, worktreePath, baseHead, ...(targetBranch ? { targetBranch } : {}), branch, commonGitDir, gitDir: binding.gitDir, primaryProjectRoot: root };
}
const sameDirectory = (left, right) => pathKey(left) === pathKey(right);
export async function commitEvidence(worktree, baseHead, policy, taskId, preparedMerges = [], previousPhaseHead) {
    const commitPolicy = policy?.commit ?? defaultCommitPolicy, head = await git(["rev-parse", "--verify", "HEAD^{commit}"], worktree), initialStatus = await git(["--no-optional-locks", "status", "--porcelain", "--untracked-files=normal"], worktree), tree = await git(["rev-parse", `${head}^{tree}`], worktree);
    const hashes = splitLines(await git(["rev-list", "--first-parent", "--reverse", `${baseHead}..${head}`], worktree)), subject = await git(["show", "-s", "--format=%s", head], worktree), trailers = await git(["show", "-s", "--format=%(trailers:only,unfold)", head], worktree), changed = splitLines(await git(["diff", "--no-ext-diff", "--no-textconv", "--name-only", baseHead, head], worktree));
    let phaseCommitsValid = true, preparedMergesValid = true, expectedParent = baseHead;
    const matchedPrepared = new Set();
    for (const hash of hashes) {
        const parents = (splitLines(await git(["rev-list", "--parents", "-n", "1", hash], worktree))[0] ?? "").split(" "), parent = parents[1], phaseSubject = await git(["show", "-s", "--format=%s", hash], worktree), phaseTrailers = await git(["show", "-s", "--format=%(trailers:only,unfold)", hash], worktree), phaseChanged = splitLines(await git(["diff", "--no-ext-diff", "--no-textconv", "--name-only", parent, hash], worktree));
        if (parents.length > 2) {
            const index = preparedMerges.findIndex((prepared, candidate) => !matchedPrepared.has(candidate) && prepared.preMergeHead === parent && prepared.targetOid === parents[2]), prepared = index >= 0 ? preparedMerges[index] : undefined, bookkeeping = new Set([commitPolicy.version_file, ...commitPolicy.changelog_files, ...(commitPolicy.version_surfaces ?? []).map(surface => surface.path)]);
            if (!prepared || parents.length !== 3 || (prepared.strategy === "ours" && phaseChanged.some(changedPath => !bookkeeping.has(changedPath))))
                preparedMergesValid = false;
            else
                matchedPrepared.add(index);
        }
        const bookkeeping = await bookkeepingCommitValid(worktree, parent, hash, phaseSubject, commitPolicy);
        if (parent !== expectedParent || (commitPolicy.require_task_trailer && !hasTaskTrailer(phaseTrailers, taskId)) || (!bookkeeping && (!(await implementationCommitValid(worktree, parent, hash, phaseSubject, phaseChanged, commitPolicy, parents.length === 3 ? parents[2] : undefined)))))
            phaseCommitsValid = false;
        expectedParent = hash;
    }
    if (matchedPrepared.size !== preparedMerges.length)
        preparedMergesValid = false;
    phaseCommitsValid &&= preparedMergesValid;
    const finalHead = await git(["rev-parse", "--verify", "HEAD^{commit}"], worktree), finalStatus = await git(["--no-optional-locks", "status", "--porcelain", "--untracked-files=normal"], worktree);
    const previousPhaseRetained = !previousPhaseHead || hashes.includes(previousPhaseHead);
    const headParent = splitLines(await git(["rev-list", "--parents", "-n", "1", head], worktree))[0]?.split(" ")[1], bookkeepingOnly = Boolean(headParent && await bookkeepingCommitValid(worktree, headParent, head, subject, commitPolicy));
    const taskTrailerPresent = hasTaskTrailer(trailers, taskId);
    return { head, tree, firstParent: headParent, changedPaths: changed, commitCount: hashes.length, clean: initialStatus === "" && finalStatus === "" && finalHead === head, subject, versionChanged: changed.includes(commitPolicy.version_file), changelogChanged: commitPolicy.changelog_files.some(value => changed.includes(value)), taskTrailerValid: !commitPolicy.require_task_trailer || taskTrailerPresent, taskTrailerPresent, versionSurfacesValid: bookkeepingOnly || (commitPolicy.mode === "branch_driven" ? phaseCommitsValid : await versionSurfacesMatch(worktree, head, subject, commitPolicy)), ...(commitPolicy.bookkeeping ? { bookkeepingOnly } : {}), preparedMergesValid, phaseCommitsValid, previousPhaseHead, previousPhaseRetained };
}
export class PreparedCommitCleanError extends Error {
    candidate;
    pending;
    constructor(candidate, pending) {
        super(`Git wrote ${candidate}. The checkout diverged from the clean postcondition (clean=false). Reconcile the exact preparation before starting another commit.`);
        this.candidate = candidate;
        this.pending = pending;
    }
}
export async function pendingCommitChanges(worktree) {
    const status = (await safeGitJournalStatusRaw(worktree, git)).toString("utf8");
    const entries = status.split("\0").filter(Boolean);
    const pending = { staged: [], unstaged: [], untracked: [] };
    for (const entry of entries) {
        const [index, worktree] = entry;
        const relative = entry.slice(3);
        if (index === "?" && worktree === "?")
            pending.untracked.push(relative);
        else {
            if (index !== " ")
                pending.staged.push({ path: relative, status: index });
            if (worktree !== " ")
                pending.unstaged.push({ path: relative, status: worktree });
        }
    }
    return pending;
}
export const hasPendingCommitChanges = (pending) => Boolean(pending.staged.length || pending.unstaged.length || pending.untracked.length);
const selectedPath = (paths, file) => paths.some(selected => file === selected || file.startsWith(selected + "/"));
const literalPaths = (paths) => paths.map(file => ":(literal)" + file);
async function scopedIndexTree(worktree, base, paths) {
    const index = await git(["rev-parse", "--path-format=absolute", "--git-path", "index"], worktree);
    const temporary = await mkdtemp(path.join(tmpdir(), "captain-intermediate-index-"));
    const temporaryIndex = path.join(temporary, "index");
    try {
        const info = await lstat(index);
        if (!info.isFile() || info.isSymbolicLink())
            throw new Error("scoped commit requires a regular index");
        await copyFile(index, temporaryIndex);
        const exclude = paths.map(file => ":(exclude,literal)" + file);
        await gitInvocation(["reset", "--quiet", base, "--", ".", ...exclude], worktree, temporaryIndex);
        return (await gitInvocation(["write-tree"], worktree, temporaryIndex)).stdout.trim();
    }
    finally {
        await rm(temporary, { recursive: true, force: true });
    }
}
export async function assertPreparedScope(worktree, prepared) {
    if (!prepared.scopedPaths?.length || prepared.mergeHead || await optionalGit(["rev-parse", "--verify", "MERGE_HEAD"], worktree)) {
        throw new Error("scoped intermediate commit requires a non-merge selection");
    }
    const paths = prepared.scopedPaths.map(file => safeRepositoryPath(file, "scoped commit"));
    const scope = literalPaths(paths);
    await assertSafeGitAttributesInWorktree(worktree, paths);
    const entries = await gitRaw(["--no-optional-locks", "ls-files", "-v", "-z", "--", ...scope], worktree);
    if (entries.split("\0").some(entry => entry && !entry.startsWith("H "))) {
        throw new Error("scoped intermediate commit has hidden or unresolved selected index entries");
    }
    const changed = await gitRaw(["diff-tree", "-r", "--no-commit-id", "--no-renames", "--name-only", "-z",
        prepared.preCommitHead, prepared.candidate], worktree);
    if (!changed || changed.split("\0").some(file => file && !selectedPath(paths, file))) {
        throw new Error("scoped intermediate commit has changes outside its signed selection");
    }
    const staged = await gitRaw(["--no-optional-locks", "diff", "--cached", "--no-ext-diff", "--no-textconv", "--name-only", "-z",
        prepared.candidate, "--", ...scope], worktree);
    const pending = await pendingCommitChanges(worktree);
    if (staged || pending.unstaged.some(item => selectedPath(paths, item.path)) ||
        pending.untracked.some(file => selectedPath(paths, file))) {
        throw new Error("scoped intermediate commit selected index or worktree paths diverged");
    }
    const deleted = await gitRaw(["diff-tree", "-r", "--no-commit-id", "--no-renames", "--diff-filter=D", "--name-only", "-z",
        prepared.preCommitHead, prepared.candidate], worktree);
    for (const file of deleted.split("\0").filter(Boolean)) {
        const entry = await lstat(path.join(worktree, file)).catch((error) => {
            if (error.code !== "ENOENT")
                throw error;
            return undefined;
        });
        if (entry)
            throw new Error("scoped intermediate commit selected deletion reappeared");
    }
}
export async function commitAtomic(worktree, paths, subject, taskOutcome, taskId, commitPolicy = defaultCommitPolicy, preparedMerges = [], expectedBranch, expectedCommonGitDir, expectedHead, expectedGitDir, authorize, revoke, afterRefUpdate, validateAuthority, breakingDescription, requireCleanPreflight = false, captainRunId, allowUnrelatedIntermediate = false) {
    if (!paths.length)
        throw new Error("commit paths must be explicit safe repository-relative paths");
    if (/\r|\n/.test(subject))
        throw new Error("commit subject must be a single line");
    if (breakingDescription !== undefined && (typeof breakingDescription !== "string" || !breakingDescription.trim() || breakingDescription !== breakingDescription.trim() || breakingDescription.length > 2000 || /[\r\n\x00-\x1f\x7f]/.test(breakingDescription)))
        throw new Error("breaking description must be a nonempty single line of at most 2000 characters");
    if (captainRunId !== undefined && (typeof captainRunId !== "string" || !/^[A-Za-z0-9._-]{1,200}$/.test(captainRunId)))
        throw new Error("Captain run trailer must be one trusted run identifier");
    const safePaths = paths.map(value => safeRepositoryPath(value, "commit"));
    if (safePaths.some((value, index) => value !== paths[index].replaceAll("\\", "/")))
        throw new Error("commit paths must be canonical safe repository-relative paths");
    if (!validSubject(subject, commitPolicy) && !(bookkeepingCaptured(commitPolicy) && bookkeepingSubjectAllowed(subject)))
        throw new Error("commit subject does not satisfy repository policy");
    const taskTrailer = taskOutcome && taskId ? `${taskOutcome}: ${taskId}` : undefined;
    if ((taskOutcome && !taskId) || (!taskOutcome && taskId && commitPolicy.require_task_trailer) || (taskTrailer && !hasTaskTrailer(taskTrailer, taskId)) || (commitPolicy.require_task_trailer && !taskTrailer))
        throw new Error("commit must include the governed run task trailer");
    const binding = await assertWorktreeBinding(worktree, expectedBranch, expectedCommonGitDir, expectedHead, false, expectedGitDir);
    await assertSafeGitAttributesInWorktree(worktree, safePaths);
    const head = binding.head, mergeHead = await optionalGit(["rev-parse", "--verify", "MERGE_HEAD"], worktree);
    await stageLfsSelection(worktree, safePaths, git);
    const pending = await pendingCommitChanges(worktree);
    const canScope = allowUnrelatedIntermediate && !mergeHead && authorize && validateAuthority;
    const stagedOutsideScope = pending.staged.some(({ path }) => !selectedPath(safePaths, path));
    if (!pending.staged.some(({ path }) => selectedPath(safePaths, path)) || (!canScope && stagedOutsideScope)) {
        throw new Error("commit preflight found staged paths outside the explicit selection");
    }
    const scoped = canScope && (stagedOutsideScope || pending.unstaged.length || pending.untracked.length);
    if (requireCleanPreflight && !scoped) {
        if (pending.unstaged.length || pending.untracked.length)
            throw new Error(`Commit preflight found edits outside the staged selection. Preserve or scope them before committing. ${JSON.stringify({ unstaged: pending.unstaged, untracked: pending.untracked })}`);
    }
    await assertWorktreeBinding(worktree, binding.branch, binding.commonGitDir, binding.head, false, binding.gitDir);
    const tree = scoped && stagedOutsideScope ? await scopedIndexTree(worktree, head, safePaths) : await git(["write-tree"], worktree);
    const candidateArgs = ["commit-tree", tree, "-p", head];
    if (mergeHead) {
        if (splitLines(mergeHead).length !== 1)
            throw new Error("commit preflight rejects octopus merge state");
        candidateArgs.push("-p", mergeHead);
    }
    candidateArgs.push("-m", subject);
    if (breakingDescription !== undefined)
        candidateArgs.push("-m", `BREAKING CHANGE: ${breakingDescription}`);
    const trailers = [taskTrailer, captainRunId && `Captain-Run: ${captainRunId}`].filter(Boolean).join("\n");
    if (trailers)
        candidateArgs.push("-m", trailers);
    const candidate = await git(candidateArgs, worktree);
    await assertSafeGitAttributesAtCommit(worktree, candidate);
    if (!(await candidateCommitValid(worktree, candidate, head, commitPolicy, taskId, preparedMerges)))
        throw new Error("commit preflight rejected semantic version, changelog, trailer, or prepared merge evidence");
    const prepared = { preCommitHead: head, candidate, tree, ...(mergeHead ? { mergeHead } : {}),
        ...(scoped ? { scopedPaths: safePaths } : {}) };
    if (scoped)
        await assertPreparedScope(worktree, prepared);
    if (authorize)
        await authorize(prepared);
    try {
        if ((!scoped && await git(["write-tree"], worktree) !== tree) ||
            (await optionalGit(["rev-parse", "--verify", "MERGE_HEAD"], worktree)) !== mergeHead) {
            throw new Error("commit preflight state changed before commit");
        }
        await assertWorktreeBinding(worktree, binding.branch, binding.commonGitDir, head, false, binding.gitDir);
        if (validateAuthority)
            await validateAuthority(prepared);
        if (scoped)
            await assertPreparedScope(worktree, prepared);
        await git(["update-ref", "-m", subject, `refs/heads/${binding.branch}`, candidate, head], worktree);
        if (afterRefUpdate)
            await afterRefUpdate();
        if (mergeHead)
            await git(["reset", "--mixed", "--no-refresh", candidate], worktree);
        const actual = await git(["rev-parse", "--verify", "HEAD^{commit}"], worktree), actualValid = await candidateCommitValid(worktree, actual, head, commitPolicy, taskId, preparedMerges), actualTree = await git(["rev-parse", `${actual}^{tree}`], worktree);
        if (actual !== candidate || !actualValid || actualTree !== tree)
            throw new Error(`created commit diverged from validated preflight evidence (head=${actual === candidate}, semantic=${actualValid}, tree=${actualTree === tree})`);
        if (scoped)
            await assertPreparedScope(worktree, prepared);
        else {
            const pending = await pendingCommitChanges(worktree);
            if (hasPendingCommitChanges(pending))
                throw new PreparedCommitCleanError(candidate, pending);
        }
        await assertWorktreeBinding(worktree, binding.branch, binding.commonGitDir, candidate, false, binding.gitDir);
        return prepared;
    }
    catch (error) {
        const current = await optionalGit(["rev-parse", "--verify", "HEAD^{commit}"], worktree);
        if (current === prepared.preCommitHead && revoke)
            await revoke(prepared);
        throw error;
    }
}
export async function reconcilePreparedCommit(worktree, prepared, expectedBranch, expectedCommonGitDir, expectedGitDir, readOnly = false) {
    await assertWorktreeBinding(worktree, expectedBranch, expectedCommonGitDir, prepared.candidate, false, expectedGitDir);
    const tree = await git(["rev-parse", `${prepared.candidate}^{tree}`], worktree);
    const parents = (await git(["rev-list", "--parents", "-n", "1", prepared.candidate], worktree)).split(" ").slice(1);
    const expectedParents = [prepared.preCommitHead, ...(prepared.mergeHead ? [prepared.mergeHead] : [])];
    if (tree !== prepared.tree || parents.length !== expectedParents.length || parents.some((parent, i) => parent !== expectedParents[i]))
        throw new Error("prepared commit recovery found a candidate tree or parent vector outside signed evidence");
    const mergeHead = await optionalGit(["rev-parse", "--verify", "MERGE_HEAD"], worktree);
    if (readOnly && mergeHead)
        throw new Error("prepared commit recovery found unfinished MERGE_HEAD after the ref update; retain its index and use the signed merge operation diagnostic");
    if (prepared.mergeHead) {
        if (mergeHead && mergeHead.toLowerCase() !== prepared.mergeHead.toLowerCase())
            throw new Error("prepared commit recovery found an unexpected MERGE_HEAD");
        if (mergeHead)
            await git(["reset", "--mixed", "--no-refresh", prepared.candidate], worktree);
    }
    else if (mergeHead)
        throw new Error("non-merge prepared commit recovery found MERGE_HEAD");
    const pending = await pendingCommitChanges(worktree);
    if (!readOnly && hasPendingCommitChanges(pending))
        throw new Error("prepared commit recovery does not match the signed clean candidate tree");
    await assertWorktreeBinding(worktree, expectedBranch, expectedCommonGitDir, prepared.candidate, false, expectedGitDir);
    return pending;
}
export async function applyPreparedCommit(worktree, prepared, expectedBranch, expectedCommonGitDir, expectedGitDir, validateAuthority) {
    const binding = await assertWorktreeBinding(worktree, expectedBranch, expectedCommonGitDir, prepared.preCommitHead, false, expectedGitDir);
    const candidateTree = await git(["rev-parse", `${prepared.candidate}^{tree}`], worktree), parents = (splitLines(await git(["rev-list", "--parents", "-n", "1", prepared.candidate], worktree))[0] ?? "").split(" ").slice(1), expectedParents = [prepared.preCommitHead, ...(prepared.mergeHead ? [prepared.mergeHead] : [])];
    if (candidateTree !== prepared.tree || JSON.stringify(parents) !== JSON.stringify(expectedParents))
        throw new Error("signed prepared candidate object does not match its tree and parent binding");
    if (!prepared.scopedPaths) {
        const indexTree = await git(["write-tree"], worktree);
        const mergeHead = await optionalGit(["rev-parse", "--verify", "MERGE_HEAD"], worktree);
        const unstaged = await git(["diff", "--no-ext-diff", "--no-textconv", "--name-only"], worktree);
        const untracked = await git(["ls-files", "--others", "--exclude-standard"], worktree);
        if (indexTree !== prepared.tree || mergeHead !== (prepared.mergeHead ?? null) || unstaged || untracked) {
            throw new Error("worktree and index no longer match the signed prepared candidate");
        }
    }
    await assertWorktreeBinding(worktree, binding.branch, binding.commonGitDir, prepared.preCommitHead, false, binding.gitDir);
    await validateAuthority(prepared);
    if (prepared.scopedPaths)
        await assertPreparedScope(worktree, prepared);
    await git(["update-ref", "-m", "Captain signed prepared commit recovery", `refs/heads/${binding.branch}`, prepared.candidate, prepared.preCommitHead], worktree);
    if (prepared.mergeHead)
        await git(["reset", "--mixed", "--no-refresh", prepared.candidate], worktree);
    await reconcilePreparedCommit(worktree, prepared, expectedBranch, expectedCommonGitDir, expectedGitDir, Boolean(prepared.scopedPaths));
}
export async function prepareMerge(worktree, commitOid, strategy = "ort", authorize, revoke, expectedBranch, expectedCommonGitDir, expectedHead, expectedGitDir, afterMerge, operationToken, validateAuthority) {
    await assertWorktreeBinding(worktree, expectedBranch, expectedCommonGitDir, expectedHead, false, expectedGitDir);
    if (!/^[0-9a-f]{40,64}$/i.test(commitOid))
        throw new Error("merge target must be a full commit object id");
    if (await optionalGit(["rev-parse", "--verify", "MERGE_HEAD"], worktree))
        throw new Error("merge preparation refuses a preexisting merge state");
    const preMergeHead = await git(["rev-parse", "--verify", "HEAD^{commit}"], worktree), resolved = await git(["rev-parse", "--verify", `${commitOid}^{commit}`], worktree);
    if (resolved.toLowerCase() !== commitOid.toLowerCase() || await git(["cat-file", "-t", commitOid], worktree) !== "commit")
        throw new Error("merge target is not the pinned commit object");
    const existingLfs = await assertSafeGitAttributesAtCommit(worktree, preMergeHead);
    const incomingLfs = await assertSafeGitAttributesAtCommit(worktree, resolved);
    if (existingLfs || incomingLfs)
        throw new Error("Git LFS merge requires a safe merge implementation");
    const mergePaths = splitLines(await git(["diff", "--no-ext-diff", "--no-textconv", "--name-only", preMergeHead, resolved], worktree));
    await assertSafeGitAttributesInWorktree(worktree, mergePaths);
    if (await git(["status", "--porcelain"], worktree))
        throw new Error("merge preparation requires a clean worktree");
    const prepared = { preMergeHead, targetOid: resolved, strategy, ...(operationToken ? { operationToken } : {}) };
    if (authorize)
        await authorize(prepared);
    try {
        try {
            await assertWorktreeBinding(worktree, expectedBranch, expectedCommonGitDir, preMergeHead, true, expectedGitDir);
            if (validateAuthority)
                await validateAuthority(prepared);
            await gitInvocation(["merge", "--no-ff", "--no-commit", ...(strategy === "ours" ? ["-s", "ours"] : []), resolved], worktree);
            if (afterMerge)
                await afterMerge();
        }
        catch (error) {
            const mergeHead = await optionalGit(["rev-parse", "--verify", "MERGE_HEAD"], worktree), currentHead = await git(["rev-parse", "--verify", "HEAD^{commit}"], worktree), conflicts = splitLines(await git(["diff", "--no-ext-diff", "--no-textconv", "--name-only", "--diff-filter=U"], worktree));
            if (mergeHead?.toLowerCase() === resolved.toLowerCase() && currentHead === preMergeHead && conflicts.length)
                return { commitOid: resolved, preMergeHead, strategy, status: "conflicts", conflicts };
            throw error;
        }
        const mergeHead = await git(["rev-parse", "--verify", "MERGE_HEAD"], worktree), currentHead = await git(["rev-parse", "--verify", "HEAD^{commit}"], worktree);
        if (mergeHead.toLowerCase() !== resolved.toLowerCase() || currentHead !== preMergeHead)
            throw new Error("prepared merge state does not match the pinned commit and pre-merge HEAD");
        return { commitOid: resolved, preMergeHead, strategy, status: "ready", conflicts: [] };
    }
    catch (error) {
        let cleanupError;
        try {
            const mergeHead = await optionalGit(["rev-parse", "--verify", "MERGE_HEAD"], worktree);
            if (mergeHead?.toLowerCase() === prepared.targetOid.toLowerCase()) {
                await gitInvocation(["merge", "--abort"], worktree);
                await reconcilePreparedMerge(worktree, prepared);
            }
            else if (!mergeHead)
                await reconcilePreparedMerge(worktree, prepared);
            else
                throw new Error("rejected prepared merge contains an unexpected MERGE_HEAD");
        }
        catch (cleanup) {
            cleanupError = cleanup;
        }
        if (cleanupError)
            throw new Error(`prepared merge failed and cleanup could not be proven; signed authorization was retained for recovery: ${cleanupError.message}`, { cause: error });
        if (revoke)
            await revoke(prepared);
        throw error;
    }
}
export async function abortMerge(worktree, prepared, validateAuthority) { const mergeHead = await optionalGit(["rev-parse", "--verify", "MERGE_HEAD"], worktree), currentHead = await git(["rev-parse", "--verify", "HEAD^{commit}"], worktree); if (mergeHead?.toLowerCase() !== prepared.targetOid.toLowerCase() || currentHead !== prepared.preMergeHead)
    throw new Error("current merge state does not match the pinned prepared merge"); if (await assertSafeGitAttributesAtCommit(worktree, currentHead) || await assertSafeGitAttributesAtCommit(worktree, prepared.targetOid))
    throw new Error("Git LFS merge abort requires a safe recovery implementation"); if (validateAuthority)
    await validateAuthority(prepared); await gitInvocation(["merge", "--abort"], worktree); if (await optionalGit(["rev-parse", "--verify", "MERGE_HEAD"], worktree) || await git(["rev-parse", "--verify", "HEAD^{commit}"], worktree) !== prepared.preMergeHead || await git(["status", "--porcelain"], worktree))
    throw new Error("audited merge abort did not restore the clean pre-merge state"); }
export async function preparedMergeState(worktree, prepared) { const mergeHead = await optionalGit(["rev-parse", "--verify", "MERGE_HEAD"], worktree), currentHead = await optionalGit(["rev-parse", "--verify", "HEAD^{commit}"], worktree); if (currentHead !== prepared.preMergeHead)
    return "diverged"; if (mergeHead?.toLowerCase() === prepared.targetOid.toLowerCase())
    return "pinned"; if (mergeHead)
    return "diverged"; return await git(["status", "--porcelain"], worktree) ? "diverged" : "clean"; }
export async function reconcilePreparedMerge(worktree, prepared) { if (await optionalGit(["rev-parse", "--verify", "MERGE_HEAD"], worktree) || await git(["rev-parse", "--verify", "HEAD^{commit}"], worktree) !== prepared.preMergeHead || await git(["status", "--porcelain"], worktree))
    throw new Error("stale merge authorization can be discarded only from its clean unchanged pre-merge state"); }
const normalizeSourceStatus = (status) => status.split(/\r?\n/).filter(line => line && !(line.startsWith("?? ") && line.slice(3).trim().toLowerCase().endsWith(".meta"))).join("\n");
async function readWorktreeIdentity(worktree) {
    const branch = await optionalGit(["symbolic-ref", "--quiet", "--short", "HEAD"], worktree) ?? undefined;
    const selectors = [["--show-toplevel"], ["--git-dir"], ["--git-common-dir"]];
    if (process.platform !== "win32") {
        // Git paths can contain literal newlines on these systems.
        const [topLevel, gitDir, commonGitDir] = await readGitPaths(worktree, git, selectors);
        const head = await git(["rev-parse", "--verify", "HEAD^{commit}"], worktree);
        const branchHead = branch ? await git(["rev-parse", "--verify", `refs/heads/${branch}^{commit}`], worktree) : undefined;
        return { topLevel, gitDir, commonGitDir, head, branch, branchHead };
    }
    // Windows paths cannot contain newlines. Validate each answer and resolve HEAD's
    // symbolic name again to catch a switch even when the two branches share an OID.
    const ref = branch ? `refs/heads/${branch}` : undefined;
    const lines = (await git([
        "rev-parse", "--path-format=absolute", ...selectors.flat(), "--revs-only",
        "HEAD^{commit}", ...(ref ? [`${ref}^{commit}`] : []), "--symbolic-full-name", "HEAD", "--",
    ], worktree)).split(/\r?\n/);
    const paths = lines.slice(0, 3), commits = lines.slice(3, -1);
    if (lines.length !== (ref ? 6 : 5) || !paths.every(value => path.isAbsolute(value))
        || !commits.every(value => /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value))) {
        throw new Error("invalid Git worktree identity");
    }
    if (lines.at(-1) !== (ref ?? "HEAD"))
        throw new Error("worktree symbolic target branch binding diverged");
    const [topLevel, gitDir, commonGitDir] = paths.map(value => path.resolve(value));
    return { topLevel, gitDir, commonGitDir, head: commits[0], branch, branchHead: commits[1] };
}
export async function sourceState(worktree, policy) {
    const { topLevel, gitDir, commonGitDir, head, branch, branchHead } = await readWorktreeIdentity(worktree);
    const initialStatus = normalizeSourceStatus(await git(["--no-optional-locks", "status", "--porcelain"], worktree));
    const tree = await git(["rev-parse", `${head}^{tree}`], worktree);
    const manifests = await sourceManifest(worktree, policy?.sourceManifestExcludes ?? [], policy?.sourceManifestRootFileExcludes ?? [], policy?.commit && bookkeepingCaptured(policy.commit) ? policy.commit : undefined, policy);
    const finalHead = await git(["rev-parse", "--verify", "HEAD^{commit}"], worktree), finalStatus = normalizeSourceStatus(await git(["--no-optional-locks", "status", "--porcelain"], worktree));
    return { head, tree, status: initialStatus || finalStatus || (head === finalHead ? "" : "HEAD changed during source-state capture"), ...manifests, branch, branchHead, commonGitDir, topLevel, gitDir };
}
export async function assertWorktreeBinding(worktree, expectedBranch, expectedCommonGitDir, expectedHead, requireClean = false, expectedGitDir) {
    const real = await realpath(worktree), owned = path.resolve(worktree);
    if (path.resolve(real).toLowerCase() !== owned.toLowerCase())
        throw new Error("worktree path resolves through a reparse point");
    const { topLevel, gitDir, commonGitDir, head, branch, branchHead } = await readWorktreeIdentity(worktree);
    if (topLevel.toLowerCase() !== owned.toLowerCase())
        throw new Error("Git top-level does not match the owned worktree");
    if (!branch || (expectedBranch && branch !== expectedBranch))
        throw new Error("worktree symbolic target branch binding diverged");
    if (expectedCommonGitDir && commonGitDir.toLowerCase() !== path.resolve(expectedCommonGitDir).toLowerCase())
        throw new Error("worktree common Git directory binding diverged");
    if (expectedGitDir && gitDir.toLowerCase() !== path.resolve(expectedGitDir).toLowerCase())
        throw new Error("linked worktree Git directory binding diverged");
    if (head !== branchHead || (expectedHead && head !== expectedHead))
        throw new Error("worktree target branch ref binding diverged");
    if (requireClean && await git(["status", "--porcelain"], worktree))
        throw new Error("target branch worktree must be clean before Captain uses it");
    return { branch, commonGitDir, gitDir, topLevel, head };
}
async function optionalGit(args, cwd) { try {
    return await git(args, cwd);
}
catch {
    return null;
} }
async function validateTargetBranch(root, branch) { if (!/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(branch) || branch.includes("..") || branch.includes("//") || branch.includes("@{") || branch.endsWith("/") || branch.endsWith(".") || branch.toLowerCase().endsWith(".lock"))
    throw new Error("target branch name is unsafe"); await git(["check-ref-format", "--branch", branch], root); }
async function worktreeEntries(root) { const fields = (await git(["worktree", "list", "--porcelain", "-z"], root)).split("\0"), result = []; let current; for (const field of fields) {
    if (!field) {
        if (current)
            result.push(current);
        current = undefined;
        continue;
    }
    if (field.startsWith("worktree "))
        current = { worktree: field.slice(9) };
    else if (current && field.startsWith("HEAD "))
        current.head = field.slice(5);
    else if (current && field.startsWith("branch "))
        current.branch = field.slice(7);
} if (current)
    result.push(current); return result; }
function isPathInside(parent, candidate) { const relative = path.relative(path.resolve(parent), path.resolve(candidate)); return relative !== "" && !relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative); }
async function assertMissingWorktreePath(worktreePath) { try {
    await lstat(worktreePath);
    throw new Error(`canonical worktree path already exists: ${worktreePath}`);
}
catch (error) {
    if (error.code !== "ENOENT")
        throw error;
} }
async function boundedGitShow(cwd, object, label) { const value = await git(["show", object], cwd); if (Buffer.byteLength(value) > maxPolicyInput)
    throw new Error(`${label} exceeds the bounded input limit`); return value; }
async function committedGitAttributes(cwd, commit) {
    const names = (await gitRaw(["ls-tree", "-r", "-z", "--name-only", commit], cwd)).split("\0")
        .filter(value => value.toLowerCase() === ".gitattributes" || value.toLowerCase().endsWith("/.gitattributes"));
    const attributes = [];
    for (const file of names) {
        const content = await boundedGitShow(cwd, commit + ":" + file, "Git attributes");
        attributes.push({ file, content });
    }
    return attributes;
}
export async function assertSafeGitAttributesAtCommit(cwd, commit) {
    let hasLfs = false;
    for (const { file, content } of await committedGitAttributes(cwd, commit)) {
        if (hasExecutableGitAttributes(content, true)) {
            throw new Error("Git attributes may not configure clean filters or merge drivers: " + file);
        }
        hasLfs ||= hasLfsGitAttributes(content);
    }
    return hasLfs;
}
async function assertSafeGitMetadataAttributes(cwd) { const raw = await git(["rev-parse", "--git-path", "info/attributes"], cwd), file = path.resolve(cwd, raw); try {
    const info = await lstat(file);
    if (info.isSymbolicLink() || !info.isFile())
        throw new Error("Git metadata attributes must be a regular file");
    const content = await readFile(file, "utf8");
    if (Buffer.byteLength(content) > maxPolicyInput || hasExecutableGitAttributes(content))
        throw new Error("Git metadata attributes may not configure clean filters or merge drivers");
}
catch (error) {
    if (error.code !== "ENOENT")
        throw error;
} }
async function trackedWorktreePaths(cwd) { return (await gitRaw(["ls-files", "-z"], cwd)).split("\0").filter(Boolean); }
export async function assertSafeGitAttributesInWorktree(cwd, selectedPaths) {
    await assertSafeGitMetadataAttributes(cwd);
    const files = new Set();
    const collect = async (target) => {
        let info;
        try {
            info = await lstat(target);
        }
        catch (error) {
            if (error.code === "ENOENT")
                return;
            throw error;
        }
        if (!info.isDirectory() || info.isSymbolicLink())
            return;
        for (const entry of await readdir(target, { withFileTypes: true })) {
            const name = entry.name.toLowerCase();
            if (name === ".git")
                continue;
            const child = path.join(target, entry.name);
            if (name === ".gitattributes")
                files.add(child);
            else if (entry.isDirectory())
                await collect(child);
        }
    };
    for (const selected of selectedPaths.length ? selectedPaths : ["."]) {
        const segments = selected.replaceAll("\\", "/").split("/").filter(value => value && value !== ".");
        for (let index = 0; index < segments.length; index++)
            files.add(path.join(cwd, ...segments.slice(0, index), ".gitattributes"));
        files.add(path.join(cwd, ".gitattributes"));
        const target = path.resolve(cwd, selected);
        if (path.basename(target).toLowerCase() === ".gitattributes")
            files.add(target);
        await collect(target);
    }
    for (const file of files) {
        try {
            const info = await lstat(file);
            const relative = path.relative(cwd, file);
            if (info.isSymbolicLink() || !info.isFile())
                throw new Error(`Git attributes must be a regular file: ${relative}`);
            const content = await readFile(file, "utf8");
            if (Buffer.byteLength(content) > maxPolicyInput)
                throw new Error(`Git attributes exceeds the bounded input limit: ${relative}`);
            if (hasExecutableGitAttributes(content, true))
                throw new Error(`Git attributes may not configure clean filters or merge drivers: ${relative}`);
        }
        catch (error) {
            if (error.code !== "ENOENT")
                throw error;
        }
    }
}
function hasLfsGitAttributes(content) { return content.split(/\r?\n/).some(line => /(?:^|\s)(?:filter|merge)=lfs(?=\s|$)/.test(line.replace(/\s+#.*$/, "").trim())); }
function hasExecutableGitAttributes(content, allowLfs = false) { return content.split(/\r?\n/).some(line => { let value = line.replace(/\s+#.*$/, "").trim(); if (allowLfs)
    value = value.replace(/(^|\s)(?:filter|merge)=lfs(?=\s|$)/g, "$1"); return Boolean(value && /(?:^|\s)(?:filter|merge)(?:\s|=|$)/i.test(value)); }); }
async function rejectReparseAncestors(root, target) { for (let cursor = path.resolve(target); cursor.startsWith(path.resolve(root)); cursor = path.dirname(cursor)) {
    try {
        if ((await lstat(cursor)).isSymbolicLink())
            throw new Error(`canonical worktree container crosses a reparse point: ${cursor}`);
    }
    catch (error) {
        if (error.code !== "ENOENT")
            throw error;
    }
    if (cursor === path.resolve(root))
        break;
} }
function safeRepositoryPath(value, label) { const normalized = value.replaceAll("\\", "/"), segments = normalized.split("/"); if (path.isAbsolute(value) || segments.some(segment => segment === "" || segment === "." || segment === "..") || !/^[A-Za-z0-9._/& -]+$/.test(value))
    throw new Error(`${label} path must be a safe repository-relative path`); return normalized; }
function objectValue(value, label) { if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error(`${label} must be an object`); return value; }
function parseObject(text, label) { try {
    return objectValue(JSON.parse(text), label);
}
catch (error) {
    if (error.message.includes(label))
        throw error;
    throw new Error(`${label} is not valid JSON`);
} }
function stringRecord(value, label) { const record = objectValue(value, label), result = {}; for (const [key, item] of Object.entries(record)) {
    if (typeof item !== "string" || !item.trim())
        throw new Error(`${label} must contain nonempty strings`);
    result[key] = item;
} return result; }
function validateCommitPolicy(input) { const value = objectValue(input, "trusted repository commit policy"); for (const key of ["conventional", "require_version_suffix", "require_task_trailer"])
    if (value[key] !== undefined && typeof value[key] !== "boolean")
        throw new Error(`${key} must be boolean`); const mode = value.mode ?? "per_commit"; if (!["per_commit", "branch_driven"].includes(mode))
    throw new Error("unsupported commit policy mode"); const conventional = value.conventional ?? true, requireVersionSuffix = value.require_version_suffix ?? (mode !== "branch_driven"); if (mode === "branch_driven" && (!conventional || requireVersionSuffix))
    throw new Error("branch-driven policy requires Conventional Commits without version suffixes"); if (!conventional && requireVersionSuffix)
    throw new Error("unsupported commit policy: deterministic version suffixes require Conventional Commit types"); if (typeof value.version_file !== "string")
    throw new Error("trusted repository commit policy must configure version_file"); const versionFile = safeRepositoryPath(value.version_file, "version file"); if (!Array.isArray(value.changelog_files) || value.changelog_files.length === 0 || value.changelog_files.some((item) => typeof item !== "string"))
    throw new Error("trusted repository commit policy must configure changelog files"); const changelogFiles = value.changelog_files.map((item) => safeRepositoryPath(item, "changelog")); if (new Set(changelogFiles).size !== changelogFiles.length)
    throw new Error("trusted changelog paths must be unique"); if (!Array.isArray(value.version_surfaces) || ((requireVersionSuffix || mode === "branch_driven") && value.version_surfaces.length === 0) || (!requireVersionSuffix && mode !== "branch_driven" && value.version_surfaces.length > 0))
    throw new Error("unsupported commit policy: version surfaces must be nonempty exactly when version suffixes are required"); const versionSurfaces = value.version_surfaces.map((inputSurface) => { const surface = objectValue(inputSurface, "version surface"); if (typeof surface.path !== "string" || typeof surface.pattern !== "string")
    throw new Error("version surface path and pattern are required"); const surfacePath = safeRepositoryPath(surface.path, "version surface"); compilePattern(surface.pattern); if (!surface.pattern.includes("?<version>") && !/(^|[^\\])\((?!\?)/.test(surface.pattern.replace(/^\(\?m\)/, "")))
    throw new Error("version surface pattern must capture the version"); if (surface.json_pointers !== undefined && (mode !== "branch_driven" || !Array.isArray(surface.json_pointers) || !surface.json_pointers.length || surface.json_pointers.some((pointer) => typeof pointer !== "string" || !pointer.startsWith("/") || pointer.length > 512 || /~(?![01])/.test(pointer))))
    throw new Error("invalid branch version JSON pointers"); return { path: surfacePath, pattern: surface.pattern, ...(surface.json_pointers !== undefined ? { json_pointers: [...surface.json_pointers] } : {}) }; }); if (new Set(versionSurfaces.map((surface) => surface.path)).size !== versionSurfaces.length)
    throw new Error("version surface paths must be unique"); if ((requireVersionSuffix || mode === "branch_driven") && !versionSurfaces.some((surface) => surface.path === versionFile))
    throw new Error("version surfaces must include version_file"); let typeImpacts; if (value.type_impacts !== undefined) {
    const impacts = objectValue(value.type_impacts, "commit type impacts");
    typeImpacts = {};
    for (const [name, impact] of Object.entries(impacts)) {
        if (!/^[a-z][a-z0-9-]*$/.test(name) || !["none", "patch", "minor"].includes(String(impact)))
            throw new Error("invalid nonbreaking commit type impact");
        typeImpacts[name] = impact;
    }
} return { ...(value.mode !== undefined ? { mode } : {}), ...(typeImpacts ? { type_impacts: typeImpacts } : {}), conventional, require_version_suffix: requireVersionSuffix, require_task_trailer: value.require_task_trailer ?? false, version_file: versionFile, version_surfaces: versionSurfaces, changelog_files: changelogFiles, ...(value.bookkeeping !== undefined ? { bookkeeping: validateBookkeepingPolicy(value.bookkeeping) } : {}) }; }
function validSubject(subject, policy) { if (policy.mode === "branch_driven") {
    const match = /^([a-z][a-z0-9-]*)(?:\([A-Za-z0-9][A-Za-z0-9._/-]*\))?!?: \S[^\r\n]*$/.exec(subject);
    return Boolean(match && (["feat", "fix", "perf", "docs", "refactor", "test", "chore", "ci", "build"].includes(match[1]) || Object.hasOwn(policy.type_impacts ?? {}, match[1])));
} const conventional = /^(feat|fix|refactor|perf|test|docs|build|ci|chore)(\([^)]+\))?!?: .+/.test(subject), versioned = subjectVersion(subject) !== null; return (!(policy.conventional ?? true) || conventional) && (!(policy.require_version_suffix ?? true) || versioned); }
async function implementationCommitValid(worktree, parent, hash, subject, changed, policy, incomingParent) {
    if (policy.mode !== "branch_driven")
        return validSubject(subject, policy) && changed.includes(policy.version_file) && policy.changelog_files.some(value => changed.includes(value)) && await versionSurfacesMatch(worktree, hash, subject, policy) && await versionTransitionValid(worktree, parent, hash, subject, policy, incomingParent) && await changelogAddsVersion(worktree, parent, hash, subject, policy);
    if (!validSubject(subject, policy))
        return false;
    // Import protected changelogs only from the authenticated incoming parent.
    if (incomingParent) {
        for (const file of policy.changelog_files) {
            try {
                await git(["diff", "--no-ext-diff", "--no-textconv", "--quiet", incomingParent, hash, "--", file], worktree);
            }
            catch {
                return false;
            }
        }
    }
    else if (policy.changelog_files.some(value => changed.includes(value)))
        return false;
    const message = await git(["show", "-s", "--format=%B", hash], worktree);
    // Captain requires a compatibility description even when CC's ! shorthand is used.
    if ((/^[^:\n]*!:/.test(subject) || /^BREAKING(?: CHANGE|-CHANGE):/m.test(message)) &&
        !/^BREAKING(?: CHANGE|-CHANGE):[ \t]*\S[^\r\n]*$/m.test(message))
        return false;
    if (!policy.version_surfaces?.length)
        return false;
    for (const surface of policy.version_surfaces) {
        try {
            const capture = (text) => {
                const pattern = compilePattern(surface.pattern);
                const matches = [...text.matchAll(new RegExp(pattern.source, pattern.flags + "g"))];
                return matches.length === 1 ? matches[0].groups?.version ?? matches[0][1] : undefined;
            };
            const beforeText = await boundedGitShow(worktree, parent + ":" + surface.path, "version surface");
            const afterText = await boundedGitShow(worktree, hash + ":" + surface.path, "version surface");
            const incomingText = incomingParent ? await boundedGitShow(worktree, incomingParent + ":" + surface.path, "incoming version surface") : undefined;
            const before = capture(beforeText), after = capture(afterText), incoming = incomingText === undefined ? undefined : capture(incomingText);
            if (!before || !after || (incomingParent ? after !== incoming : before !== after))
                return false;
            if (surface.json_pointers) {
                const pointerValue = (content, pointer) => {
                    let node = JSON.parse(content);
                    for (const token of pointer.slice(1).split("/").map(value => value.replaceAll("~1", "/").replaceAll("~0", "~"))) {
                        if (!node || typeof node !== "object" || !Object.hasOwn(node, token))
                            return undefined;
                        node = node[token];
                    }
                    return node;
                };
                for (const pointer of surface.json_pointers) {
                    const oldValue = pointerValue(beforeText, pointer), newValue = pointerValue(afterText, pointer), incomingValue = incomingText === undefined ? undefined : pointerValue(incomingText, pointer);
                    if (typeof oldValue !== "string" || typeof newValue !== "string" || (incomingParent ? newValue !== incomingValue : oldValue !== newValue))
                        return false;
                }
            }
        }
        catch {
            return false;
        }
    }
    return true;
}
function hasTaskTrailer(message, taskId) { if (!taskId || !/^[A-Za-z0-9._#-]+$/.test(taskId))
    return false; const matches = [...message.matchAll(/(?:^|\r?\n)(?:Implements|Completes|Needs-QA):[ \t]+([^\r\n]+)(?:\r?\n|$)/g)].map(match => match[1].trim()); return matches.length === 1 && matches[0] === taskId; }
async function candidateCommitValid(worktree, hash, expectedParent, policy, taskId, preparedMerges) { const parents = (splitLines(await git(["rev-list", "--parents", "-n", "1", hash], worktree))[0] ?? "").split(" "), parent = parents[1], subject = await git(["show", "-s", "--format=%s", hash], worktree), trailers = await git(["show", "-s", "--format=%(trailers:only,unfold)", hash], worktree), changed = splitLines(await git(["diff", "--no-ext-diff", "--no-textconv", "--name-only", parent, hash], worktree)); let mergeValid = parents.length === 2; if (parents.length === 3) {
    const prepared = preparedMerges.find(value => value.preMergeHead === parent && value.targetOid === parents[2]), bookkeeping = new Set([policy.version_file, ...policy.changelog_files, ...(policy.version_surfaces ?? []).map(surface => surface.path)]);
    mergeValid = Boolean(prepared) && (prepared.strategy !== "ours" || changed.every(changedPath => bookkeeping.has(changedPath)));
} return parent === expectedParent && mergeValid && (!policy.require_task_trailer || hasTaskTrailer(trailers, taskId)) && (await bookkeepingCommitValid(worktree, parent, hash, subject, policy) || (await implementationCommitValid(worktree, parent, hash, subject, changed, policy, parents.length === 3 ? parents[2] : undefined))); }
export async function bookkeepingPathAllowed(relative, policy) { return bookkeepingPathAllowedCore(relative, policy, git); }
/** Blob validation preserves raw bytes at whitespace/control boundaries. */
export async function bookkeepingBlobAllowed(worktree, oid) {
    if (!/^[0-9a-f]{40,64}$/.test(oid) || /^0+$/.test(oid))
        return false;
    return Number(await git(["cat-file", "-s", oid], worktree)) <= maxPolicyInput && bookkeepingTextAllowed((await gitInvocation(["cat-file", "blob", oid], worktree)).stdout);
}
/** Classifies the real first-parent tree delta, including rename source paths and modes. */
export async function bookkeepingCommitValid(worktree, parent, hash, subject, policy) {
    if (!bookkeepingCaptured(policy) || !bookkeepingSubjectAllowed(subject))
        return false;
    const parents = (await git(["rev-list", "--parents", "-n", "1", hash], worktree)).split(" ");
    if (parents[1] !== parent || parents.length < 2 || parents.length > 3 || await git(["show", "-s", "--format=%s", hash], worktree) !== subject)
        return false;
    const raw = (await git(["diff-tree", "--no-commit-id", "--raw", "--no-renames", "--no-ext-diff", "--no-textconv", "-r", "-z", parent, hash, "--"], worktree)).split("\0");
    if (!raw[0])
        return false;
    for (let index = 0; index < raw.length && raw[index]; index += 2) {
        const match = /^:(000000|100644) (000000|100644) ([0-9a-f]{40,64}) ([0-9a-f]{40,64}) ([AMD])$/.exec(raw[index]), relative = raw[index + 1];
        if (!match || !relative || !await bookkeepingPathAllowed(relative, policy))
            return false;
        for (const oid of [match[3], match[4]]) {
            if (/^0+$/.test(oid))
                continue;
            if (!await bookkeepingBlobAllowed(worktree, oid))
                return false;
        }
    }
    return true;
}
/** Proof extension admits only descendant record commits; old proof stays at base. */
export async function bookkeepingHistoryValid(worktree, base, head, policy) {
    if (!bookkeepingCaptured(policy) || base === head)
        return false;
    const hashes = splitLines(await git(["rev-list", "--first-parent", "--reverse", `${base}..${head}`], worktree));
    if (!hashes.length || hashes.at(-1) !== head)
        return false;
    let parent = base;
    for (const hash of hashes) {
        const subject = await git(["show", "-s", "--format=%s", hash], worktree);
        if (!await bookkeepingCommitValid(worktree, parent, hash, subject, policy))
            return false;
        if (policy.require_task_trailer) {
            const trailers = await git(["show", "-s", "--format=%(trailers:only,unfold)", hash], worktree);
            const matches = [...trailers.matchAll(/(?:^|\r?\n)(?:Implements|Completes|Needs-QA):[ \t]+([A-Za-z0-9._#-]+)(?:\r?\n|$)/g)];
            if (matches.length !== 1)
                return false;
        }
        parent = hash;
    }
    return true;
}
function compilePattern(pattern) { const multiline = pattern.startsWith("(?m)"), body = multiline ? pattern.slice(4) : pattern; return compileSafeRegex(body, multiline ? "m" : "", "version surface pattern"); }
async function versionSurfacesMatch(worktree, hash, subject, policy) { const surfaces = policy.version_surfaces ?? []; if (!surfaces.length)
    return !(policy.require_version_suffix ?? true); const expected = subjectVersion(subject); if (!expected)
    return false; for (const surface of surfaces) {
    try {
        const content = await boundedGitShow(worktree, `${hash}:${surface.path}`, "version surface"), expression = compilePattern(surface.pattern), matches = [...content.matchAll(new RegExp(expression.source, `${expression.flags}g`))];
        if (matches.length !== 1 || (matches[0].groups?.version ?? matches[0][1]) !== expected)
            return false;
    }
    catch {
        return false;
    }
} return true; }
async function versionAt(worktree, hash, policy) { const values = []; for (const surface of policy.version_surfaces ?? []) {
    try {
        const content = await boundedGitShow(worktree, `${hash}:${surface.path}`, "version surface"), expression = compilePattern(surface.pattern), matches = [...content.matchAll(new RegExp(expression.source, `${expression.flags}g`))], value = matches.length === 1 ? (matches[0].groups?.version ?? matches[0][1]) : undefined;
        if (!value || !parseStrictSemVer(value))
            return null;
        values.push(value);
    }
    catch {
        return null;
    }
} return values.length > 0 && values.every(value => value === values[0]) ? values[0] : null; }
/** Missing incoming metadata is valid only for a newly introduced component. */
async function introducedVersionedComponent(worktree, parent, incoming, policy) {
    const paths = [...new Set((policy.version_surfaces ?? []).map(surface => surface.path))];
    if (!paths.length)
        return false;
    try {
        const bases = splitLines(await git(["merge-base", "--all", parent, incoming], worktree));
        if (!bases.length)
            return false;
        for (const revision of [incoming, ...bases]) {
            // Any tracked entry, including a tree or symlink, is existing metadata.
            if (await git(["ls-tree", "-z", revision, "--", ...paths], worktree))
                return false;
        }
        return true;
    }
    catch {
        return false;
    }
}
async function versionTransitionValid(worktree, parent, hash, subject, policy, incomingParent) {
    if (!(policy.require_version_suffix ?? true))
        return true;
    const parsedSubject = /^(feat|fix|refactor|perf|test|docs|build|ci|chore)(?:\([^)]+\))?(!)?: .+/.exec(subject), suffix = subjectVersion(subject);
    // The configured version_file owns the prior release number. Stale companion
    // metadata must be repairable in the new commit without rewriting its parent.
    // The candidate still has to synchronize EVERY configured version surface.
    const canonical = policy.version_surfaces?.filter(surface => surface.path === policy.version_file) ?? [];
    const beforeValue = canonical.length === 1 ? await versionAt(worktree, parent, { ...policy, version_surfaces: canonical }) : null;
    const afterValue = await versionAt(worktree, hash, policy);
    if (!parsedSubject || !suffix || !beforeValue || !afterValue || suffix !== afterValue)
        return false;
    let before = parseStrictSemVer(beforeValue);
    // Merge callers separately authenticate both actual parents against prepared-merge authority.
    // The imported canonical version can be newer than this retained task's first parent.
    if (incomingParent) {
        const incomingValue = canonical.length === 1 ? await versionAt(worktree, incomingParent, { ...policy, version_surfaces: canonical }) : null;
        if (!incomingValue) {
            if (!await introducedVersionedComponent(worktree, parent, incomingParent, policy))
                return false;
        }
        else {
            const incoming = parseStrictSemVer(incomingValue);
            if (incoming.major > before.major || (incoming.major === before.major &&
                (incoming.minor > before.minor || (incoming.minor === before.minor && incoming.patch > before.patch))))
                before = incoming;
        }
    }
    const breakingFooter = /^BREAKING(?: CHANGE|-CHANGE):[ \t]*\S[^\r\n]*$/m.test(await git(["show", "-s", "--format=%B", hash], worktree));
    if (parsedSubject[2] || breakingFooter)
        return before.major < Number.MAX_SAFE_INTEGER && afterValue === `${before.major + 1}.0.0`;
    if (parsedSubject[1] === "feat")
        return before.minor < Number.MAX_SAFE_INTEGER && afterValue === `${before.major}.${before.minor + 1}.0`;
    return before.patch < Number.MAX_SAFE_INTEGER && afterValue === `${before.major}.${before.minor}.${before.patch + 1}`;
}
async function changelogAddsVersion(worktree, parent, hash, subject, policy) { if (!(policy.require_version_suffix ?? true))
    return true; const version = subjectVersion(subject); if (!version)
    return false; const diff = await git(["diff", "--no-ext-diff", "--no-textconv", "--unified=0", parent, hash, "--", ...policy.changelog_files], worktree), marker = new RegExp(`(?:^|[^0-9])v?${version.replaceAll(".", "\\.")}(?:[^0-9]|$)`, "i"); return diff.split(/\r?\n/).some(line => /^\+(?!\+\+)/.test(line) && marker.test(line.slice(1))); }
async function sourceManifest(root, configuredExcludes, rootFileExcludes, bookkeepingPolicy, policy, journalPaths = new Set(), includeModes = false) {
    const lines = [], productLines = [], excludes = configuredExcludes.map(item => safeRepositoryPath(item, "source manifest exclusion").replace(/\/$/, "")), tracked = new Set((await git(["ls-files", "--cached", "-z"], root)).split("\0").filter(Boolean).map(item => item.replaceAll("\\", "/")));
    const witnesses = [];
    const sameWitness = (a, b) => a.isFile() === b.isFile() && a.isDirectory() === b.isDirectory() && !b.isSymbolicLink() &&
        a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mode === b.mode && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
    for (const excluded of excludes) {
        const prefix = excluded.toLowerCase();
        if ([...tracked].some(item => item.toLowerCase() === prefix || item.toLowerCase().startsWith(prefix + "/")))
            throw new Error("source manifest exclusion contains tracked files: " + excluded);
    }
    async function walk(dir) {
        if (includeModes) {
            const info = await lstat(dir, { bigint: true });
            if (!info.isDirectory() || info.isSymbolicLink())
                throw new Error("journal input snapshot directory changed");
            witnesses.push({ path: dir, info });
        }
        for (const entry of (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
            const relative = path.relative(root, path.join(dir, entry.name)).replaceAll("\\", "/");
            if (policy && outputPathExcluded(relative, policy, tracked))
                continue;
            if (excludes.some(item => relative.toLowerCase() === item.toLowerCase() || relative.toLowerCase().startsWith(`${item.toLowerCase()}/`)) || (!relative.includes("/") && rootFileExcludes.some(pattern => rootFilePatternMatches(relative, pattern))) || (relative.toLowerCase().endsWith(".meta") && !tracked.has(relative)) || relative === ".git" || relative.startsWith(".captain-sdlc/trace/") || relative.startsWith(".captain-proof/") || relative === "node_modules" || relative.includes("/node_modules/"))
                continue;
            const full = path.join(dir, entry.name), info = await lstat(full);
            if (info.isSymbolicLink())
                throw new Error(`source manifest crosses reparse point: ${relative}`);
            if (journalPaths.has(process.platform === "win32" ? relative.toLowerCase() : relative)) {
                if (!info.isFile())
                    throw new Error(`journal input exclusion must be a regular file: ${relative}`);
                continue;
            }
            if (info.isDirectory())
                await walk(full);
            else if (info.isFile()) {
                const hash = createHash("sha256");
                let modeBits = info.mode;
                if (includeModes) {
                    const before = await lstat(full, { bigint: true });
                    if (!before.isFile() || before.isSymbolicLink())
                        throw new Error("journal input snapshot file changed");
                    modeBits = Number(before.mode);
                    const handle = await open(full, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
                    try {
                        if (!sameWitness(before, await handle.stat({ bigint: true })))
                            throw new Error("journal input snapshot changed before hashing");
                        for await (const chunk of createReadStream(full, { fd: handle.fd, autoClose: false }))
                            hash.update(chunk);
                        if (!sameWitness(before, await handle.stat({ bigint: true })) || !sameWitness(before, await lstat(full, { bigint: true })))
                            throw new Error("journal input snapshot changed while hashing");
                        witnesses.push({ path: full, info: before });
                    }
                    finally {
                        await handle.close();
                    }
                }
                else {
                    for await (const chunk of createReadStream(full))
                        hash.update(chunk);
                }
                const mode = includeModes && process.platform !== "win32" ? `:${modeBits & 0o777}` : "";
                const value = `${relative}${mode}:${hash.digest("hex")}`;
                lines.push(value);
                if (bookkeepingPolicy && info.size <= maxPolicyInput && (info.mode & 0o111) === 0 && bookkeepingTextAllowed(await readFile(full)) && await bookkeepingPathAllowed(relative, bookkeepingPolicy))
                    continue;
                productLines.push(value);
            }
        }
    }
    await walk(root);
    const revalidate = async () => {
        for (let offset = 0; offset < witnesses.length; offset += 64) {
            await Promise.all(witnesses.slice(offset, offset + 64).map(async (witness) => {
                let current;
                try {
                    current = await lstat(witness.path, { bigint: true });
                }
                catch {
                    throw new Error("journal input snapshot changed during the walk");
                }
                if (!sameWitness(witness.info, current))
                    throw new Error("journal input snapshot changed during the walk");
            }));
        }
    };
    if (includeModes)
        await revalidate();
    return { manifest: digest(lines.join("\n")), ...(bookkeepingPolicy ? { productManifest: digest(productLines.join("\n")) } : {}), ...(includeModes ? { revalidate } : {}) };
}
/** Bind normal inputs, then permit a final recheck after another worktree is scanned. */
export async function captureJournalInputManifest(root, policy, exactJournalPaths) {
    if (!Array.isArray(exactJournalPaths) || exactJournalPaths.length > 200000)
        throw new Error("journal input paths must be a bounded array");
    const paths = new Set();
    for (const value of exactJournalPaths) {
        if (typeof value !== "string" || !value || value.includes("\\") || /[\x00-\x1f\x7f]/.test(value) || path.posix.isAbsolute(value) ||
            value.split("/").some(part => !part || part === "." || part === ".." || part.toLowerCase() === ".git"))
            throw new Error("journal input path must be a safe repository-relative file");
        const key = process.platform === "win32" ? value.toLowerCase() : value;
        if (paths.has(key))
            throw new Error("journal input paths must be unique");
        paths.add(key);
    }
    const captured = await sourceManifest(path.resolve(root), policy.sourceManifestExcludes ?? [], policy.sourceManifestRootFileExcludes ?? [], undefined, policy, paths, true);
    if (!captured.revalidate)
        throw new Error("journal input snapshot lacks witnesses");
    return { manifest: captured.manifest, revalidate: captured.revalidate };
}
/** Bind every normal source input except the exact regular files owned by a signed transaction. */
export async function sourceManifestExcludingJournal(root, policy, exactJournalPaths) {
    return (await captureJournalInputManifest(root, policy, exactJournalPaths)).manifest;
}
function rootFilePatternMatches(file, pattern) { const lower = file.toLowerCase(), expected = pattern.toLowerCase(); return expected.startsWith("*.") ? lower.endsWith(expected.slice(1)) : lower === expected; }
const digest = (text) => createHash("sha256").update(text).digest("hex"), splitLines = (value) => value.split(/\r?\n/).filter(Boolean);
