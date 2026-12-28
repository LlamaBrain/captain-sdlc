import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { assertSafeGitAttributesInWorktree, assertWorktreeBinding, git, gitRaw } from "./workspace.js";
const invoke = promisify(execFile);
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const missing = (error) => error?.code === "ENOENT";
const normalizeEol = (text) => text.replace(/\r\n/g, "\n");
const pathKey = (file) => process.platform === "win32" ? path.resolve(file).toLowerCase() : path.resolve(file);
export function npmPackageRoot(value) {
    if (value === ".")
        return value;
    if (typeof value !== "string" || !/^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/.test(value)
        || value.split("/").some(segment => [".", "..", ".git", "node_modules"].includes(segment.toLowerCase()))) {
        throw new Error("Dependency preparation requires a canonical repository-relative npm package root");
    }
    return value;
}
async function assertRegularPath(root, relative, file) {
    const target = path.resolve(root, relative);
    const info = await lstat(target);
    if (info.isSymbolicLink() || (file ? !info.isFile() : !info.isDirectory())
        || pathKey(await realpath(target)) !== pathKey(target)) {
        throw new Error("Dependency preparation path must be a regular file or directory within the owned worktree");
    }
    return target;
}
async function committedText(root, head, relative) {
    const file = await assertRegularPath(root, relative, true);
    if ((await lstat(file)).size > 16 * 1024 * 1024)
        throw new Error("Dependency input exceeds the bounded lockfile size");
    const committed = await gitRaw(["show", head + ":" + relative], root);
    const working = await readFile(file, "utf8");
    if (normalizeEol(working) !== normalizeEol(committed)) {
        throw new Error("Dependency manifest or lockfile differs from the committed worktree input");
    }
    return committed;
}
async function checkLockSources(run, packageRoot, packages) {
    if (!packages || typeof packages !== "object" || Array.isArray(packages)) {
        throw new Error("Dependency preparation requires an npm lockfile with a packages inventory");
    }
    const prefix = packageRoot === "." ? "" : packageRoot + "/";
    for (const [location, input] of Object.entries(packages)) {
        if (location && (location.includes("\\") || location.includes(":") ||
            location.split("/").some(segment => !segment || segment === "." || segment === ".."))) {
            throw new Error("Invalid npm lockfile package location");
        }
        if (!input || typeof input !== "object" || Array.isArray(input))
            throw new Error("Invalid locked npm package entry");
        const entry = input;
        if (!location.split("/").includes("node_modules"))
            continue;
        if (entry.inBundle === true)
            continue;
        const resolved = typeof entry.resolved === "string" ? entry.resolved : "";
        if (entry.link === true || resolved.startsWith("file:")) {
            const relative = prefix + npmPackageRoot(resolved.replace(/^file:/, ""));
            await assertRegularPath(run.worktreePath, relative, entry.link !== true);
            const tree = await git(["ls-tree", run.baseHead, "--", relative], run.worktreePath);
            const dirty = await git(["status", "--porcelain", "--untracked-files=all", "--ignored=matching", "--", relative], run.worktreePath);
            if (!tree || dirty)
                throw new Error("Local locked npm sources must be committed and unchanged within the owned package");
        }
        else if (!resolved.startsWith("https://") || typeof entry.integrity !== "string"
            || !/^sha(?:256|384|512)-[A-Za-z0-9+/=]+(?: |$)/.test(entry.integrity)) {
            throw new Error("Locked npm registry dependencies must have HTTPS URLs and integrity pins");
        }
    }
}
export async function dependencyPreparationInput(run, selection) {
    const packageRoot = npmPackageRoot(selection);
    if (!run.policy.dependencyPreparation?.npmPackageRoots.includes(packageRoot)) {
        throw new Error("The captured base policy does not authorize npm preparation at this package root");
    }
    const binding = await assertWorktreeBinding(run.worktreePath, run.branch, run.commonGitDir, run.baseHead, false, run.gitDir);
    const directory = await assertRegularPath(run.worktreePath, packageRoot, false);
    for (const name of ["npm-shrinkwrap.json", ".npmrc"]) {
        try {
            await lstat(path.join(directory, name));
        }
        catch (error) {
            if (missing(error))
                continue;
            throw error;
        }
        throw new Error("Dependency preparation refuses npm input override " + name);
    }
    const prefix = packageRoot === "." ? "" : packageRoot + "/";
    const manifest = prefix + "package.json", lock = prefix + "package-lock.json", modules = prefix + "node_modules";
    await assertSafeGitAttributesInWorktree(run.worktreePath, [manifest, lock]);
    const packageJson = await committedText(run.worktreePath, binding.head, manifest);
    const lockfile = await committedText(run.worktreePath, binding.head, lock);
    if (JSON.parse(packageJson).workspaces !== undefined)
        throw new Error("Choose an independently locked npm package without workspaces");
    const locked = JSON.parse(lockfile);
    if (![2, 3].includes(locked.lockfileVersion))
        throw new Error("Dependency preparation requires an npm v2 or v3 lockfile");
    await checkLockSources(run, packageRoot, locked.packages);
    try {
        await assertRegularPath(run.worktreePath, modules, false);
    }
    catch (error) {
        if (!missing(error))
            throw error;
    }
    if (await git(["ls-files", "--", modules], run.worktreePath))
        throw new Error("Dependency preparation cannot replace tracked node_modules");
    try {
        await git(["check-ignore", "--quiet", "--", modules + "/"], run.worktreePath);
    }
    catch {
        throw new Error("The owned worktree must ignore its node_modules directory");
    }
    return {
        package_root: packageRoot, directory, head: binding.head,
        manifest_sha256: digest(normalizeEol(packageJson)), lockfile_sha256: digest(normalizeEol(lockfile)),
    };
}
async function findNpm() {
    const node = path.dirname(await realpath(process.execPath));
    for (const relative of [
        "node_modules/npm/bin/npm-cli.js",
        "../lib/node_modules/npm/bin/npm-cli.js",
        "../share/nodejs/npm/bin/npm-cli.js",
    ]) {
        const file = path.resolve(node, relative);
        try {
            if ((await lstat(file)).isFile())
                return file;
        }
        catch (error) {
            if (!missing(error))
                throw error;
        }
    }
    throw new Error("Dependency infrastructure unavailable: npm CLI is missing from the installed Node toolchain");
}
async function npm(input, args) {
    const cli = await findNpm();
    const env = { ...process.env };
    for (const key of Object.keys(env)) {
        if (/^(?:npm_config_|node_options$|node_path$|node_env$)/i.test(key)
            || key === "PLUGIN_DATA" || key === "CAPTAIN_PLUGIN_DATA")
            delete env[key];
    }
    return invoke(process.execPath, [cli, "--prefix", input.directory, "--global=false", ...args], {
        cwd: input.directory, env, windowsHide: true, timeout: 120_000, maxBuffer: 4 * 1024 * 1024,
    });
}
export function matchesDependencyInput(receipt, input) {
    return receipt.head === input.head && receipt.package_root === input.package_root
        && receipt.manifest_sha256 === input.manifest_sha256 && receipt.lockfile_sha256 === input.lockfile_sha256;
}
export async function verifyPreparedDependencies(input) {
    try {
        const lock = await readFile(path.join(input.directory, "package-lock.json"), "utf8");
        if (digest(normalizeEol(lock)) !== input.lockfile_sha256)
            throw new Error("Lockfile changed");
        const packages = JSON.parse(lock).packages;
        for (const location of Object.keys(packages)) {
            if (!location.startsWith("node_modules/"))
                continue;
            const entry = packages[location];
            const expected = entry.link ? packages[entry.resolved] : entry;
            let installed;
            try {
                if (entry.link) {
                    const target = await realpath(path.join(input.directory, location));
                    if (pathKey(target) !== pathKey(path.join(input.directory, entry.resolved)))
                        throw new Error("Unexpected link");
                    installed = await assertRegularPath(target, "package.json", true);
                }
                else {
                    installed = await assertRegularPath(input.directory, location + "/package.json", true);
                }
            }
            catch (error) {
                if (missing(error) && (entry.optional || entry.devOptional))
                    continue;
                throw error;
            }
            if (!expected?.version || JSON.parse(await readFile(installed, "utf8")).version !== expected.version)
                throw new Error("Installed package version differs from lockfile");
        }
        await npm(input, ["ls", "--all", "--include=dev", "--json", "--offline", "--ignore-scripts"]);
    }
    catch {
        throw new Error("Dependency infrastructure unavailable: installed npm dependencies failed verification");
    }
}
export async function prepareLockedDependencies(run, input) {
    const snapshot = async () => JSON.stringify(await Promise.all([
        gitRaw(["diff", "--no-ext-diff", "--no-textconv", "--binary", "HEAD", "--"], run.worktreePath),
        gitRaw(["diff", "--cached", "--no-ext-diff", "--no-textconv", "--binary", "--"], run.worktreePath),
        gitRaw(["status", "--porcelain", "--untracked-files=all"], run.worktreePath),
    ]));
    const before = await snapshot();
    const flags = ["ci", "--include=dev", "--ignore-scripts", "--no-audit", "--no-fund", "--fetch-retries=0", "--fetch-timeout=30000"];
    let cache = "offline";
    try {
        try {
            await npm(input, [...flags, "--offline"]);
        }
        catch (error) {
            const reason = error;
            if (reason.code !== "ENOTCACHED" && !/\bENOTCACHED\b/.test(reason.stderr ?? "")) {
                throw new Error("Dependency infrastructure unavailable: offline npm ci failed");
            }
            cache = "prefer-offline";
            try {
                await npm(input, [...flags, "--prefer-offline"]);
            }
            catch {
                throw new Error("Dependency infrastructure unavailable: locked npm packages could not be installed");
            }
        }
        await verifyPreparedDependencies(input);
    }
    finally {
        const after = await dependencyPreparationInput(run, input.package_root);
        if (await snapshot() !== before || after.head !== input.head || after.lockfile_sha256 !== input.lockfile_sha256
            || after.manifest_sha256 !== input.manifest_sha256) {
            throw new Error("Dependency preparation detected a change to the owned source or lockfile");
        }
    }
    return {
        status: "verified", package_root: input.package_root, head: input.head,
        manifest_sha256: input.manifest_sha256, lockfile_sha256: input.lockfile_sha256, cache,
    };
}
