import path from "node:path";
import { tmpdir } from "node:os";
import { existsSync, lstatSync, realpathSync } from "node:fs";
const inspect = { kind: "inspect" };
const block = (reason) => ({ kind: "blocked", reason });
const gitMutation = block("Git operation changes or may change repository state. Use the matching Captain operation for authorized Git changes");
const opaque = block("Unclassified shell command or indirect execution. Use literal commands or a governed project check");
function statements(command) {
    const rows = [];
    let word = "", quote = "", words = [];
    const flush = () => { if (word)
        words.push(word); word = ""; };
    if (/[\u2018-\u201f]/.test(command) || command.length > 32768 || /[\x00-\x08\x0b\x0c\x0e-\x1f\x60$^!]/.test(command))
        return;
    for (let i = 0; i < command.length; i++) {
        const ch = command[i];
        if (quote) {
            if (ch === quote) {
                if (!word || word.endsWith("\\") || (command[i + 1] && !/[\s;|&]/.test(command[i + 1])))
                    return;
                quote = "";
                flush();
            }
            else {
                if (/[\r\n"'\\]/.test(ch) && (ch !== "\\" || command[i + 1] === quote))
                    return;
                word += ch;
            }
        }
        else if (ch === "'" || ch === '"') {
            if (word || !words.length)
                return;
            quote = ch;
        }
        else if (/[\n;|&]/.test(ch)) {
            if (ch === "&" && command[i + 1] !== "&")
                return;
            flush();
            if (words.length)
                rows.push(words);
            else if (ch !== "\n")
                return;
            words = [];
            if ((ch === "|" || ch === "&") && command[i + 1] === ch)
                i++;
        }
        else if (/\s/.test(ch))
            flush();
        else if (/[(){}<>#@]/.test(ch) || ch === "\\" && /[\s;|&]/.test(command[i + 1] ?? ""))
            return;
        else
            word += ch;
    }
    if (quote)
        return;
    flush();
    if (words.length)
        rows.push(words);
    return rows.length ? rows : undefined;
}
function gitEffect(argv) {
    const args = argv.slice();
    while (args[0] === "--no-pager" || args[0] === "--no-optional-locks" || args[0] === "--no-replace-objects")
        args.shift();
    if (args[0] === "-C" && args[1] && !args[1].startsWith("-"))
        args.splice(0, 2);
    while (["--no-pager", "--no-optional-locks", "--no-replace-objects"].includes(args[0]))
        args.shift();
    const sub = args.shift();
    if (sub === "cat-file" && args.length === 2 && ["-e", "-p", "-s", "-t"].includes(args[0]) && !args[1].startsWith("-"))
        return inspect;
    if (!sub)
        return gitMutation;
    // Positional arguments can be writes for branch, config, remote and tag.
    if (sub === "branch" || sub === "tag")
        return args.length === 0 ||
            args.every(a => ["--show-current", "--list", "-a", "-r", "-v", "-vv", "--all", "--remotes"].includes(a)) ||
            args[0] === "--list" && args.slice(1).every(a => !a.startsWith("-")) ? inspect : gitMutation;
    if (sub === "config")
        return ["--get", "--get-all", "--get-regexp", "--list", "-l"].includes(args[0]) &&
            args.slice(1).every(a => !a.startsWith("-")) ? inspect : gitMutation;
    if (sub === "remote")
        return !args.length || args.length === 1 && args[0] === "-v" ||
            args.length === 2 && args[0] === "get-url" && !args[1].startsWith("-") ? inspect : gitMutation;
    if (sub === "worktree")
        return args[0] === "list" && args.slice(1).every(a => ["--porcelain", "-z", "-v"].includes(a)) ? inspect : gitMutation;
    if (sub === "ls-remote")
        return args.every(a => ["--heads", "--tags", "--refs", "--exit-code", "--symref"].includes(a) ||
            /^[\w.*/-]+$/.test(a) && !a.startsWith("-")) ? inspect : gitMutation;
    if (!["status", "diff", "diff-tree", "log", "show", "rev-parse", "rev-list", "ls-tree", "ls-files", "cat-file",
        "merge-base", "show-ref", "for-each-ref", "describe", "blame", "shortlog", "--version", "version"].includes(sub))
        return gitMutation;
    // Only known non-executing options, including no output files, pagers or external drivers.
    const flag = /^--(?:|short|branch|porcelain(?:=v?[12])?|untracked-files(?:=no|=all|=normal)?|stat|shortstat|numstat|name-only|name-status|summary|check|cached|staged|stage|raw|no-renames|no-ext-diff|no-textconv|no-color|oneline|decorate|abbrev-ref|abbrev-commit|no-abbrev|full-name|full-tree|show-toplevel|show-prefix|show-current|git-dir|git-common-dir|absolute-git-dir|is-inside-work-tree|is-shallow-repository|verify|quiet|exit-code|all|tags|heads|branches|list|left-right|count|is-ancestor|no-commit-id|no-merges|first-parent|graph|reverse|(?:max-count|skip|abbrev)=\d+|path-format=(?:absolute|relative)|(?:format|pretty|grep|author|since|until)=[^;&|<>]+)$/;
    if (args.some(a => a.startsWith("-") && !flag.test(a) && !/^-(?:[sbrupztvqa]+|n?\d+|n|U\d+)$/.test(a)))
        return gitMutation;
    return inspect;
}
const readers = new Set([
    "get-childitem", "get-content", "get-item", "get-itemproperty", "get-location", "get-command", "get-filehash",
    "get-date", "get-process", "get-psdrive", "test-path", "resolve-path", "join-path", "split-path", "select-string",
    "select-object", "sort-object", "measure-object", "group-object", "format-table", "format-list", "out-string",
    "convertfrom-json", "convertto-json", "where-object", "write-output", "pwd", "ls", "dir", "cat", "head", "tail", "wc", "stat", "which", "whoami",
]);
function segment([exe, ...args]) {
    const tool = exe.toLowerCase().replace(/\.exe$/, "");
    if (tool === "git")
        return gitEffect(args);
    if (readers.has(tool)) {
        if (tool === "get-command" && args.some(a => /^-(?:arg|module)/i.test(a)))
            return opaque;
        if (args.some(a => /^-(?:outv|ov|pv|pipelinev|wait|stream|verb|argument|inputobject)/i.test(a)))
            return opaque;
        return inspect;
    }
    if (tool === "rg" || tool === "grep") {
        return process.env.RIPGREP_CONFIG_PATH || args.some(a => /^--(?:pre|config|hostname|search-zip)|^-[^-]*z/i.test(a)) ? opaque : inspect;
    }
    if (tool === "gh" && ["pr", "issue", "repo", "run", "release"].includes(args[0]) &&
        ["list", "view", "status", "checks", "diff"].includes(args[1]) && args.every(a => !a.startsWith("--web")))
        return inspect;
    if (["node", "npm", "npm.cmd", "dotnet", "tsc", "python", "python3", "go", "cargo", "rustc"].includes(tool) &&
        args.length === 1 && ["--version", "-v", "--info"].includes(args[0]))
        return inspect;
    if (["set-content", "add-content", "out-file"].includes(tool) && ["-path", "-literalpath", "-filepath"].includes(args[0]?.toLowerCase()) &&
        args[1] && !args[1].startsWith("-") && (args.length === 2 || args.length === 4 && args[2].toLowerCase() === "-value" && !args[3].startsWith("-")))
        return { kind: "scratch", target: args[1] };
    const development = { kind: "develop", command: tool, args };
    if (["npm", "npm.cmd", "pnpm", "yarn"].includes(tool)) {
        const task = args[0] === "run" ? args.slice(1) : args;
        if (task.length === 1 && /^(?:test|build|typecheck|lint|check|smoke|compile)(?::[\w-]+)*$/.test(task[0]))
            return development;
    }
    if (tool === "node") {
        const options = args[0] === "--import" && args[1] === "tsx" ? args.slice(2) : args;
        if (options[0] === "--test" && options.slice(1).every(a => /^--test-(?:name-pattern=[\w.-]+|concurrency=\d+|reporter=(?:tap|spec))$/.test(a) ||
            /^(?:\.\/)?(?:tests?\/)[\w./*-]+\.(?:[cm]?[tj]s)$/.test(a) && !a.startsWith("-") && !a.includes("..")))
            return development;
    }
    if (tool === "tsc" && args.join(" ") === "--noEmit")
        return development;
    if (tool === "dotnet" && ["test", "build"].includes(args[0]) &&
        args.slice(1).every(a => ["--no-build", "--no-restore", "--nologo", "-c", "Debug", "Release"].includes(a)))
        return development;
    if (["cargo", "go"].includes(tool) && ["test", "build", "check"].includes(args[0]) && args.length === 1)
        return development;
    return opaque;
}
export function shellEffects(command) {
    // Treat an environment-rooted literal as an opaque argument to an
    // inspection command only. Never resolve variables into execution or writes.
    const projected = command
        .replace(/(\s")\$env:(?:TEMP|TMP|CODEX_HOME|USERPROFILE|LOCALAPPDATA|APPDATA)(?=[\\/"])/gi, "$1ROOT")
        .replace(/(\s[\w./-]+)\^\{(?:tree|commit|blob)\}(?=\s|$)/g, "$1");
    const rows = statements(projected);
    if (!rows)
        return [opaque];
    const effects = rows.map(segment);
    if (projected !== command && effects.some(x => x.kind !== "inspect"))
        return [opaque];
    // Never carry a previous stage's authority to a second writer.
    if (effects.length > 1 && effects.some(x => x.kind !== "inspect")) {
        return [effects.find(x => x.kind === "blocked") ?? block("Mixed shell effects require separate operations")];
    }
    return effects;
}
// The workspace sandbox remains authoritative. Exempt only ordinary disposable
// files outside repositories, Captain stores and existing links/hard links.
export function disposableFile(cwd, target, data) {
    const file = path.resolve(cwd, target);
    const inRoot = (root) => { const rel = path.relative(root, file); return !!rel && !rel.startsWith("..") && !path.isAbsolute(rel); };
    if (!inRoot(tmpdir()) || data && (inRoot(data) || file === path.resolve(data)) ||
        /(?:^|[\\/])(?:\.git|\.codex|\.captain-sdlc|captain-sdlc-personal|\.captain-proof|plugins|releases)(?:[\\/]|$)/i.test(file) ||
        !/\.(?:tmp|log|txt|json|tap|xml|csv)$/i.test(file) || /[:*?[\]]/.test(file.slice(path.parse(file).root.length)))
        return false;
    try {
        for (let cursor = file;; cursor = path.dirname(cursor)) {
            if (existsSync(path.join(cursor, ".git")))
                return false;
            try {
                const s = lstatSync(cursor);
                if (s.isSymbolicLink() || cursor === file && (s.nlink !== 1 || !s.isFile()) ||
                    path.relative(realpathSync(cursor), cursor) !== "")
                    return false;
            }
            catch (error) {
                if (error.code !== "ENOENT")
                    return false;
            }
            if (path.dirname(cursor) === cursor)
                return true;
        }
    }
    catch {
        return false;
    }
}
