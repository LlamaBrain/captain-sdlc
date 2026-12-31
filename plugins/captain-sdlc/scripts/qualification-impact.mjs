import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { isBuiltin } from "node:module";
import { createHash } from "node:crypto";

const slash = value => value.split(path.sep).join("/");
const input = file => readFileSync(file, "utf8");
export const launcherTest = "tests/windows-launcher.test.mjs";
const testName = /^tests\/[a-zA-Z0-9_.-]+\.test\.ts$/;
const sourceName = /^(src|tests|scripts|skills|opencode)\/.+\.(?:[cm]?[jt]s|tsx)$/;
const docs = /^(?:README\.md|CHANGELOG\.md|docs\/.+\.md)$/i;
const oid = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;

export function testFiles(files) {
  if (!Array.isArray(files) || !files.length || files.some(file => typeof file !== "string" || !testName.test(file))) {
    throw new Error("Select one or more explicit tests/<name>.test.ts test files.");
  }
  return [...new Set(files)].sort();
}

function git(cwd, ...args) {
  return execFileSync("git", ["--no-optional-locks", ...args], { cwd, windowsHide: true, encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
}
const paths = output => output.split("\0").filter(Boolean);
const ordinary = (dir, relative) => {
  const file = path.join(dir, relative);
  return existsSync(file) && lstatSync(file).isFile() && realpathSync(file) === file;
};

// Release bookkeeping accompanies ordinary edits. Only discount an exact version
// substitution, never an arbitrary change to a manifest, dependency or bundle.
function releaseMetadata(repo, prefix, base, local) {
  if (!local.includes("package.json")) return new Set();
  const before = name => git(repo, "show", base + ":" + prefix + name);
  const after = name => input(path.join(repo, prefix, name));
  const metadata = new Set();
  const previous = JSON.parse(before("package.json")).version;
  const next = JSON.parse(after("package.json")).version;
  if (typeof previous !== "string" || previous === next || !/^\d+\.\d+\.\d+$/.test(next)) return metadata;
  for (const file of ["package.json", "package-lock.json", ".codex-plugin/plugin.json"]) {
    if (!local.includes(file)) continue;
    const prior = JSON.parse(before(file));
    if (prior.version !== previous) continue;
    prior.version = next;
    if (file === "package-lock.json") {
      if (prior.packages?.[""]?.version !== previous) continue;
      prior.packages[""].version = next;
    }
    if (isDeepStrictEqual(prior, JSON.parse(after(file)))) metadata.add(file);
  }
  for (const file of ["src/server.ts", "dist/server.js"]) {
    if (!local.includes(file)) continue;
    const old = 'new McpServer({ name: "captain-sdlc", version: "' + previous + '" })';
    const prior = before(file).replaceAll("\r\n", "\n");
    if (prior.includes(old) && prior.replace(old, old.replace(previous, next)) === after(file).replaceAll("\r\n", "\n")) {
      metadata.add(file);
    }
  }
  return metadata;
}

function loadedDocument(repo, names, modules) {
  if (!names.length) return;
  for (const file of modules) {
    if (!ordinary(repo, file)) return file;
    const source = input(path.join(repo, file));
    for (const doc of names) {
      const reads = /\b(?:readFileSync|readFile|open|import|require)\b/;
      if (reads.test(source) && source.includes(path.basename(doc))) return file;
      if (!doc.endsWith("/CHANGELOG.md") && source.includes(doc)) return file;
    }
  }
}

// Include committed and working changes in the same comparison.
// Listing dist separately also detects ignored artifacts that could shadow tracked output.
export async function planPackageTests({ root, base, full = false }) {
  if (!oid.test(base)) throw new Error("A pinned base commit is required for impact selection.");
  root = realpathSync(root);
  const repo = realpathSync(git(root, "rev-parse", "--show-toplevel").trim());
  const prefix = slash(path.relative(repo, root)) + "/";
  const head = git(repo, "rev-parse", "HEAD").trim();
  git(repo, "merge-base", "--is-ancestor", base, head);
  const removed = paths(git(repo, "diff", "--no-renames", "--no-ext-diff", "--name-only", "--diff-filter=D", "-z", base, "--"));
  const changed = [...new Set([
    ...paths(git(repo, "diff", "--no-renames", "--no-ext-diff", "--name-only", "-z", base, "--")),
    ...paths(git(repo, "ls-files", "--others", "--exclude-standard", "-z")),
    ...paths(git(repo, "ls-files", "--others", "-z", "--", prefix + "dist/")),
  ])].sort();
  const docsChanged = changed.filter(file => docs.test(file) || (file.startsWith(prefix) && docs.test(file.slice(prefix.length))));
  const files = changed.filter(file => !docsChanged.includes(file));
  const native = [launcherTest, "scripts/windows-hook-launcher.cs", "scripts/build-windows-launcher.mjs", "hooks/hooks.json"];
  const outstanding = native.some(file => files.includes(prefix + file)) ? ["npm --prefix plugins/captain-sdlc run test:windows"] : [];
  const inventory = paths(git(root, "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", "tests"))
    .filter(file => testName.test(file) && ordinary(root, file)).sort();
  const reached = {};
  const result = (mode, reason, tests = []) => ({ base, head, changed, mode, reason, files: tests,
    outstanding, consumers: reached,
    changedTests: files.filter(file => !removed.includes(file) && file.startsWith(prefix))
      .map(file => file.slice(prefix.length)).filter(file => testName.test(file)),
    docs: docsChanged.filter(file => !removed.includes(file)), removedDocs: docsChanged.filter(file => removed.includes(file)), reused: [],
    omitted: mode === "full" ? [] : inventory.filter(file => !tests.includes(file)),
    omissionReason: mode === "selected" ? "No consumer reached from these inputs." : reason });
  const wide = reason => result("full", reason);
  if (outstanding.length) return wide("Windows launcher changed. Include the separate native test entry.");
  if (full) return wide("Full suite required by captured policy.");
  if (!changed.length) return result("inconclusive", "No changed inputs at the compared revisions.");
  if (removed.length) return wide("Removed or renamed input may still have consumers in the original graph.");
  if (files.some(file => !file.startsWith(prefix))) return wide("Unmapped repository input outside the package.");
  const entries = files.map(file => file.slice(prefix.length));
  if (entries.some(file => !ordinary(root, file))) return wide("Unknown input or symbolic link.");
  const all = paths(git(root, "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", "src", "scripts", "tests", "skills", "opencode"))
    .filter(file => sourceName.test(file));
  if (all.some(file => !ordinary(root, file))) return wide("Unknown module type or symbolic link.");
  const metadata = releaseMetadata(repo, prefix, base, entries);
  // Ignore references to fixture changelogs only for a paired additive release note.
  const releaseLog = prefix + "CHANGELOG.md";
  const ancillary = metadata.has("package.json") && docsChanged.includes(releaseLog) &&
    git(repo, "diff", "--no-ext-diff", "--unified=0", base, "--", releaseLog)
      .split("\n").every(line => !/^-(?!--)/.test(line) && (!/^\+(?!\+\+)/.test(line) || /^\+(?:- [^\n]+)?$/.test(line)));
  const reader = loadedDocument(repo, docsChanged.filter(file => file !== releaseLog || !ancillary),
    all.map(file => prefix + file));
  if (reader) return wide("Document consumed by " + reader);
  if (!files.length) return result("docs", "Only documentation inputs changed. Validate links, examples and formatting.");
  const local = entries.filter(file => !metadata.has(file));
  if (!local.length) return wide("Release metadata alone requires release verification.");
  if (local.includes("dist/server.js") || local.includes("dist/metrics/cli.js")) {
    return wide("An executable bundle changed. Include direct process and transport consumers.");
  }
  for (const output of local.filter(file => file.startsWith("dist/"))) {
    const source = output.replace(/^dist\//, "src/").replace(/(?:\.d\.ts|\.js)$/, ".ts");
    if (!local.includes(source)) return wide("Unmapped generated output changed. Include compiled consumers.");
  }
  const modules = local.filter(file => !file.startsWith("dist/"));
  if (modules.some(file => !sourceName.test(file))) return wide("Unknown input, dependency or build setting.");
  if (modules.every(file => testName.test(file))) return result("selected", "Changed test entries.", testFiles(modules));
  const graph = await consumers(root, all, JSON.parse(input(path.join(root, "package.json"))));
  if (graph.reason) return wide(graph.reason);
  const selected = new Set(graph.uncertain);
  for (const file of modules) {
    const closure = new Set([file]);
    for (const item of closure) for (const importer of graph.reverse.get(item) ?? []) closure.add(importer);
    reached[file] = [...closure].filter(candidate => candidate !== file).sort();
    if (closure.has("src/server.ts") || closure.has("src/metrics/cli.ts")) {
      return wide("An executable entry point has process and transport consumers outside the import graph.");
    }
    if ([...closure].some(candidate => candidate.startsWith("scripts/") || candidate.startsWith("opencode/"))) {
      return wide("A script may have additional child process consumers.");
    }
    const tests = [...closure].filter(candidate => testName.test(candidate));
    if (!tests.length) return wide("Unmapped dependency has no known test consumer: " + file);
    for (const name of tests) selected.add(name);
  }
  return result("selected", "Changed modules, transitive consumers and known dynamic test hosts.", testFiles([...selected]));
}

async function consumers(root, files, pkg) {
  const { default: ts } = await import("typescript");
  const known = new Set(files), reverse = new Map(), uncertain = new Set(), gaps = [];
  const dynamicTests = pkg.impact?.dynamicTests ?? [];
  if (!Array.isArray(dynamicTests) || dynamicTests.some(file => !known.has(file) || !testName.test(file))) {
    return { reason: "Missing or invalid dynamic test mapping." };
  }
  const packages = new Set(Object.keys({ ...pkg.dependencies, ...pkg.devDependencies, ...pkg.optionalDependencies }));
  for (const file of known) {
    const source = ts.createSourceFile(file, input(path.join(root, file)), ts.ScriptTarget.Latest);
    if (source.parseDiagnostics.length) return { reason: "Unresolved syntax in " + file };
    let reason;
    const localRequire = source.statements.some(s => ts.isFunctionDeclaration(s) && s.name?.text === "require");
    function edge(specifier) {
      if (!specifier.startsWith(".")) {
        const dependency = specifier.split("/").slice(0, specifier.startsWith("@") ? 2 : 1).join("/");
        if (!isBuiltin(specifier) && !packages.has(dependency)) reason = "Unknown alias or dependency in " + file;
        return;
      }
      const resolved = path.posix.join(path.posix.dirname(file), specifier.split(/[?#]/, 1)[0]);
      const mapped = resolved.replace(/^dist\//, "src/").replace(/\.js$/, ".ts");
      if (resolved.startsWith("dist/") && !known.has(mapped) && ordinary(root, resolved)) return;
      const name = [resolved, mapped, resolved + ".ts", resolved + "/index.ts"].find(candidate => known.has(candidate));
      if (!name) { reason = "Unresolved import in " + file; return; }
      if (!reverse.has(name)) reverse.set(name, new Set());
      reverse.get(name).add(file);
    }
    function visit(node) {
      if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) {
        edge(node.moduleSpecifier.text);
      } else if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
          (!localRequire && ts.isIdentifier(node.expression) && node.expression.text === "require"))) {
        const argument = node.arguments[0];
        if (argument && ts.isStringLiteralLike(argument)) edge(argument.text);
        else if (argument && ts.isTemplateExpression(argument) && /[?#]/.test(argument.head.text)) edge(argument.head.text);
        else if (argument && ts.isPropertyAccessExpression(argument) && ts.isNewExpression(argument.expression) &&
            argument.expression.expression.getText(source) === "URL" && argument.expression.arguments?.length === 2 &&
            ts.isStringLiteralLike(argument.expression.arguments[0]) && argument.expression.arguments[1].getText(source) === "import.meta.url") {
          edge(argument.expression.arguments[0].text);
        } else if (argument && ts.isCallExpression(argument) && argument.expression.getText(source) === "pathToFileURL" &&
            ts.isCallExpression(argument.arguments[0]) && argument.arguments[0].expression.getText(source) === "path.join" &&
            argument.arguments[0].arguments.length === 2 && argument.arguments[0].arguments[0].getText(source) === "root" &&
            ts.isStringLiteralLike(argument.arguments[0].arguments[1])) {
          edge(path.posix.relative(path.posix.dirname(file), argument.arguments[0].arguments[1].text));
        } else if (testName.test(file) && dynamicTests.includes(file)) {
          // Known dynamic test hosts must always run when production code changes.
          uncertain.add(file);
        } else reason = "Computed dynamic import or require in " + file;
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
    if (reason) gaps.push(reason);
  }
  return { reverse, uncertain, reason: gaps.join("; ") };
}

const markdownLinks = /(?:\]\(|^\s{0,3}\[[^\]]+\]:\s+)<?([^\s)>]+)>?/gm;

// Examples are parsed without executing repository text or fetching external links.
export async function validateDocs(root, files, removed = []) {
  const repo = realpathSync(git(root, "rev-parse", "--show-toplevel").trim());
  if (removed.length) {
    const targets = new Set(removed.map(name => path.join(repo, name)));
    const candidates = paths(git(repo, "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", "*.md"));
    for (const name of candidates) {
      if (!ordinary(repo, name) || files.includes(name)) continue;
      const file = path.join(repo, name);
      for (const [, link] of input(file).matchAll(markdownLinks)) {
        const target = path.resolve(path.dirname(file), decodeURIComponent(link.split(/[?#]/, 1)[0]));
        if (targets.has(target)) throw new Error("Removed documentation target in " + name + ": " + link);
      }
    }
  }
  for (const name of files) {
    if (!ordinary(repo, name)) throw new Error("Missing or unsafe documentation: " + name);
    const file = path.join(repo, name);
    const text = input(file).replaceAll("\r\n", "\n");
    if (!text.trim() || /[\t ]+$/m.test(text) || !text.endsWith("\n")) throw new Error("Invalid formatting in " + name);
    let fence, language;
    const code = [];
    for (const line of text.split("\n")) {
      const open = line.match(/^\s*(`{3,}|~{3,})(\S*)/);
      if (fence) {
        if (line.trim() !== fence) { code.push(line); continue; }
        const example = code.join("\n");
        if (!example.trim()) throw new Error("Empty example in " + name);
        if (language === "json") JSON.parse(example);
        if (["js", "ts", "javascript", "typescript"].includes(language)) {
          const { default: ts } = await import("typescript");
          if (ts.createSourceFile("example.ts", example, ts.ScriptTarget.Latest).parseDiagnostics.length) {
            throw new Error("Invalid example in " + name);
          }
        }
        code.length = 0;
        fence = undefined;
      } else if (open) {
        fence = open[1]; language = open[2].toLowerCase();
      } else {
        for (const [, link] of line.matchAll(markdownLinks)) {
          if (/^(?:[a-z]+:|#)/i.test(link)) continue;
          const relative = decodeURIComponent(link.split(/[?#]/, 1)[0]);
          const resolved = path.resolve(path.dirname(file), relative);
          const within = candidate => !path.relative(repo, candidate).startsWith("..") && !path.isAbsolute(path.relative(repo, candidate));
          if (!within(resolved) || !existsSync(resolved) || !within(realpathSync(resolved))) {
            throw new Error("Missing or unsafe documentation link in " + name + ": " + link);
          }
        }
      }
    }
    if (fence) throw new Error("Unclosed example in " + name);
  }
}

export default async function* selectedCases(events) {
  const stack = [];
  for await (const { type, data } of events) {
    if (type === "test:start") {
      stack[data.nesting] = data.name;
    } else if ((type === "test:pass" || type === "test:fail") && data.file && data.line &&
        !data.skip && !data.todo && data.details?.type !== "suite") {
      const file = slash(path.relative(process.cwd(), data.file));
      if (testName.test(file) || file === launcherTest) {
        yield JSON.stringify({ file, names: [...stack.slice(0, data.nesting), data.name], ok: type === "test:pass" }) + "\n";
      }
    }
  }
}

const digest = value => createHash("sha256").update(value).digest("hex");

// tsx locations refer to transformed code. Prefer the literal source expression,
// falling back to the file digest when dynamic calls cannot be resolved uniquely.
async function testExpressions(files) {
  const { default: ts } = await import("typescript");
  const byFile = new Map();
  for (const file of files) {
    const text = input(file), fileHash = digest(text);
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest);
    const byName = new Map();
    function visit(node) {
      if (ts.isCallExpression(node) && node.arguments.length && ts.isStringLiteralLike(node.arguments[0]) &&
          /^(?:test|it|[a-zA-Z0-9_]+\.test)$/.test(node.expression.getText(source))) {
        const name = node.arguments[0].text;
        byName.set(name, byName.has(name) ? fileHash : digest(node.getText(source)));
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
    byFile.set(file, name => byName.get(name) ?? fileHash);
  }
  return byFile;
}

export async function impactReceipt(plan, cases) {
  const expressions = await testExpressions(new Set(cases.map(item => item.file)));
  const counts = new Map(), passed = [], failed = [];
  for (const { file, names, ok } of cases) {
    const key = digest(JSON.stringify([file, ...names]));
    counts.set(key, (counts.get(key) ?? 0) + 1);
    const id = digest(key + expressions.get(file)(names.at(-1)));
    (ok ? passed : failed).push({ key, id });
  }
  if (failed.some(({ key }) => counts.get(key) !== 1)) throw new Error("Ambiguous failed regression identity.");
  return { base: plan.base, selection: digest(JSON.stringify(plan)),
    passed: passed.filter(({ key }) => counts.get(key) === 1).map(({ id }) => id),
    failed: failed.map(({ id }) => id) };
}
