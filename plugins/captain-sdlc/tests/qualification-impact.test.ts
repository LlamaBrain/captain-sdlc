import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import test, { type TestContext } from "node:test";
import * as runner from "../scripts/package-test-runner.mjs";
import { loadPolicy } from "../src/workspace.js";
import { effectiveGateDisclosure, proofScopes, LifecycleStore, type Run } from "../src/lifecycle.js";

const plugin = path.resolve(import.meta.dirname, "..");
const executable = path.join(plugin, "scripts/package-test-runner.mjs");
const project = path.resolve(plugin, "../..");
const suite = ["tests/interaction.test.ts", "tests/left.test.ts", "tests/unrelated.test.ts"];

function fixture(t: TestContext, projectRoot?: string) {
  const scratch = projectRoot ? path.join(projectRoot, ".captain-sdlc/worktrees") : path.join(plugin, "Temp/automation-scratch");
  mkdirSync(scratch, { recursive: true });
  const repo = mkdtempSync(path.join(scratch, "i"));
  if (!projectRoot) t.after(() => rmSync(repo, { recursive: true }));
  const root = path.join(repo, "plugins/captain-sdlc");
  function put(name: string, text: string) {
    const file = path.join(root, name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
  mkdirSync(path.join(root, "Temp/automation-scratch"), { recursive: true });
  const env = { ...process.env, CAPTAIN_TEST_WORKERS: "1" };
  delete env.NODE_TEST_CONTEXT;
  function invoke(cmd: string, args: string[]) {
    const result = spawnSync(cmd, args, { cwd: root, env, windowsHide: true, encoding: "utf8" });
    if (result.error) throw result.error;
    return result;
  }
  function git(...args: string[]) {
    const r = invoke("git", args);
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  }
  function commit() {
    git("add", ".");
    git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "fixture");
    return git("rev-parse", "HEAD");
  }
  function execute(files: string[], queued = performance.now()) {
    const log = "Temp/automation-scratch/processes.ndjson";
    put(log, "");
    const started = performance.now();
    const result = invoke(process.execPath, [executable, ...files]);
    const elapsedMs = performance.now() - started;
    const names = [...result.stdout.matchAll(/^(?:not )?ok \d+ - (.+)$/gm)].map(match => match[1].trim()).sort();
    const workers: number[][] = readFileSync(path.join(root, log), "utf8").split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
    const processes = new Set([result.pid, ...workers.flat()]).size;
    const full = names.length > 0 && names.length === readdirSync(path.join(root, "tests")).filter(name => name.endsWith(".test.ts")).length;
    t.diagnostic(JSON.stringify({ selectors: files, cases: names, status: result.status, full, processes,
      queueMs: Math.round(started - queued), elapsedMs: Math.round(elapsedMs), runnerMinutes: elapsedMs / 60_000 }));
    return { names, status: result.status, stdout: result.stdout, stderr: result.stderr, processes };
  }
  git("init", "-q", "-b", "main", repo);
  put(".gitignore", "Temp/\n");
  put("package.json", '{"type":"module"}\n');
  put("src/left.ts", "export const left = 0;\n");
  put("src/right.ts", "export const right = 0;\n");
  put("src/combined.ts", "export { left } from './left.js'; export { right } from './right.js';\n");
  // Importing a case records its actual process and the Node test coordinator once.
  const preamble = "import test from 'node:test'; import assert from 'node:assert/strict';\n" +
    "import { appendFileSync } from 'node:fs'; appendFileSync('Temp/automation-scratch/processes.ndjson', JSON.stringify([process.pid, process.ppid]) + '\\n');\n";
  put(suite[0], preamble + "import { left, right } from '../src/combined.js'; test('interaction', () => assert.ok(left + right <= 1));\n");
  put(suite[1], preamble + "import { left } from '../src/left.js'; test('left', () => assert.ok(left <= 1));\n");
  put(suite[2], preamble + "test('unrelated', () => assert.ok(true));\n");
  const base = commit();
  return { root, repo, base, execute, put, commit, git, preamble };
}

test("file selectors replace discovery and the default still executes the entire suite", t => {
  const f = fixture(t);
  // Both requests arrive together. Reverse the queue to check the other order too.
  const requested = [suite[1], suite[1]];
  const first = performance.now();
  const baseline = f.execute([], first);
  const selected = f.execute(requested, first);
  const second = performance.now();
  const replay = f.execute(requested, second);
  const repeatedBaseline = f.execute([], second);
  assert.equal(baseline.status, 0, baseline.stderr);
  assert.deepEqual(baseline.names, ["interaction", "left", "unrelated"]);
  assert.equal(repeatedBaseline.status, 0, repeatedBaseline.stderr);
  assert.deepEqual(repeatedBaseline.names, baseline.names);
  assert.equal(replay.status, 0, replay.stderr);
  assert.deepEqual(replay.names, selected.names);
  assert.equal(selected.status, 0, selected.stderr);
  assert.deepEqual(selected.names, ["left"]);
  assert.ok(selected.processes < baseline.processes && replay.processes < repeatedBaseline.processes);
});

test("empty, missing or unsafe explicit selections never default to a successful full run", () => {
  for (const files of [[], [""], ["../foreign.test.ts"], ["tests/*.test.ts"], ["--test-only"]]) {
    assert.throws(() => runner.packageTestArguments("1", files), /select|test file/i);
  }
  const args = runner.packageTestArguments("1", [suite[0], suite[0]]);
  assert.deepEqual(args.filter(arg => arg.endsWith(".test.ts")), [suite[0]]);
});

test("changed dependencies reach consumers and an interaction is detected before promotion", async t => {
  const f = fixture(t);
  const select = () => runner.planPackageTests({ root: f.root, base: f.base });
  f.put("src/left.ts", "export const left = 1;\n");
  const left = await select();
  assert.deepEqual(left.files, suite.slice(0, 2));
  assert.equal(f.execute(left.files).status, 0);
  f.put("src/left.ts", "export const left = 0;\n");
  f.put("src/right.ts", "export const right = 1;\n");
  const right = await select();
  assert.deepEqual(right.files, [suite[0]]);
  assert.equal(f.execute(right.files).status, 0);
  const moved = f.commit();
  f.put("src/left.ts", "export const left = 1;\n");
  const combined = await select();
  assert.equal(combined.base, f.base);
  assert.deepEqual(combined.files, suite.slice(0, 2));
  assert.equal(f.execute(combined.files).status, 1);
  const retargeted = await runner.planPackageTests({ root: f.root, base: moved });
  assert.equal(retargeted.base, moved);
  assert.deepEqual(retargeted.files, combined.files);
  f.put("src/right.ts", "export const right = 0;\n");
  assert.equal(f.execute((await select()).files).status, 0);
});

test("docs require validation, unknown impact and mandatory policy widen, empty input is inconclusive", async t => {
  const f = fixture(t);
  const select = (full = false) => runner.planPackageTests({ root: f.root, base: f.base, full });
  assert.equal((await select()).mode, "inconclusive");
  f.put("README.md", "See [module](src/left.ts).\n");
  assert.equal((await select()).mode, "docs");
  assert.equal((await select(true)).mode, "full");
  f.put("src/no-consumers.ts", "export const newEntry = 1;\n");
  const unknown = await select();
  assert.equal(unknown.mode, "full");
  assert.match(unknown.reason, /unmapped|unknown|consumer/i);
  f.put("package.json", '{"type":"module","version":"2.0.0"}\n');
  assert.equal((await select()).mode, "full");
});

test("new Captain project gates do not schedule the same build, package suite and smokes twice", () => {
  const policy = JSON.parse(readFileSync(path.join(project, ".captain-sdlc/codex-policy.json"), "utf8"));
  assert.doesNotMatch(policy.commands["super-smoke"], /(?:^|\s)test(?:\s|$)|run typecheck|run smoke(?:\s|$)/);
  assert.match(policy.commands.ticket, /impact/);
  assert.equal(policy.commands.build, "npm --prefix plugins/captain-sdlc run build");
});

test("a named missing selector fails before unrelated test processes can launch", t => {
  const f = fixture(t);
  const missing = f.execute(["tests/absent.test.ts"]);
  assert.notEqual(missing.status, 0);
  assert.deepEqual(missing.names, []);
});

test("deletion cannot hide an old consumer and a rename cannot leave a stale green selection", async t => {
  const f = fixture(t);
  const select = () => runner.planPackageTests({ root: f.root, base: f.base });
  unlinkSync(path.join(f.root, "src/right.ts"));
  const removed = await select();
  assert.equal(removed.mode, "full");
  assert.match(removed.reason, /delet|remov|missing|unresolved/i);
  const missing = f.execute(["--impact", f.base]);
  assert.equal(missing.status, 1);
  assert.match(missing.stdout + missing.stderr, /(?:Cannot find module|ERR_MODULE_NOT_FOUND).*right\.js/i);
  f.put("src/right.ts", "export const right = 0;\n");
  renameSync(path.join(f.root, "src/right.ts"), path.join(f.root, "src/renamed.ts"));
  f.commit();
  const renamed = await select();
  assert.equal(renamed.mode, "full");
  assert.match(renamed.reason, /renam|delet|remov|missing|unresolved/i);
  assert.equal(f.execute(["--impact", f.base]).status, 1);
  f.put("src/combined.ts", "export { left } from './left.js'; export { right } from './renamed.js';\n");
  assert.equal(f.execute(["--impact", f.base]).status, 0);
});

test("literal dynamic import reaches its consumer and a computed import cannot silently narrow", async t => {
  const f = fixture(t);
  const dynamic = "tests/dynamic.test.ts";
  f.put(dynamic, f.preamble + "test('dynamic', async () => assert.equal((await import('../src/right.js')).right, 0));\n");
  const base = f.commit();
  f.put("src/right.ts", "export const right = 1;\n");
  const literal = await runner.planPackageTests({ root: f.root, base });
  assert.deepEqual(literal.files, [dynamic, suite[0]]);
  const broken = f.execute(literal.files);
  assert.equal(broken.status, 1);
  assert.deepEqual(broken.names, ["dynamic", "interaction"]);
  f.put("src/right.ts", "export const right = 0;\n");
  f.put(dynamic, f.preamble + "const source = '../src/right.js'; test('dynamic', async () => assert.equal((await import(source)).right, 0));\n");
  const unknownBase = f.commit();
  f.put("src/right.ts", "export const right = 1;\n");
  const computed = await runner.planPackageTests({ root: f.root, base: unknownBase });
  assert.equal(computed.mode, "full");
  assert.match(computed.reason, /dynamic|computed|unresolved|unknown/i);
});

test("unmapped generated output widens an otherwise narrow delta and exposes a broken consumer", async t => {
  const f = fixture(t);
  f.put("dist/output.js", "export const version = 1;\n");
  f.put("tests/output.test.ts", f.preamble + "import { version } from '../dist/output.js'; test('generated', () => assert.equal(version, 1));\n");
  const base = f.commit();
  f.put("src/left.ts", "export const left = 1;\n");
  const narrow = await runner.planPackageTests({ root: f.root, base });
  assert.deepEqual(narrow.files, suite.slice(0, 2));
  f.put("dist/output.js", "export const version = 2;\n");
  const changed = await runner.planPackageTests({ root: f.root, base });
  assert.equal(changed.mode, "full");
  assert.match(changed.reason, /generated|output|dist/i);
  const result = f.execute(["--impact", base]);
  assert.equal(result.status, 1);
  assert.deepEqual(result.names, ["generated", "interaction", "left", "unrelated"]);
});

test("mandatory full policy covers an unrelated failing consumer even for an isolated change", async t => {
  const f = fixture(t);
  f.put(suite[2], f.preamble + "test('unrelated', () => assert.fail('contract violation'));\n");
  const base = f.commit();
  f.put("src/right.ts", "export const right = 1;\n");
  const focused = await runner.planPackageTests({ root: f.root, base });
  assert.deepEqual(focused.files, [suite[0]]);
  assert.equal(f.execute(focused.files).status, 0);
  const mandated = await runner.planPackageTests({ root: f.root, base, full: true });
  assert.equal(mandated.mode, "full");
  assert.match(mandated.reason, /policy|mandat|required/i);
  const widened = f.execute(["--impact", base, "--full"]);
  assert.equal(widened.status, 1);
  assert.deepEqual(widened.names, ["interaction", "left", "unrelated"]);
});

test("policy capture keeps legacy full gates exact while new impact commands bind the compared base", async t => {
  const f = fixture(t);
  const current = JSON.parse(readFileSync(path.join(project, ".captain-sdlc/codex-policy.json"), "utf8"));
  const legacy = {
    ...current.commands,
    ticket: "npm --prefix plugins/captain-sdlc test",
    "super-smoke": "npm --prefix plugins/captain-sdlc test && npm --prefix plugins/captain-sdlc run typecheck && npm --prefix plugins/captain-sdlc run smoke",
  };
  async function capture(commands: Record<string, string>, profile: string) {
    f.put("../../.captain-sdlc/codex-policy.json", JSON.stringify({ profile, visualRequired: false, commands, qualificationImpact: commands === legacy ? undefined : current.qualificationImpact }));
    f.git("add", "../../.captain-sdlc/codex-policy.json");
    const baseHead = f.commit();
    const policy = await loadPolicy(f.repo, baseHead);
    const run = { baseHead, policy, profile: policy.profile, evidence: [], visualRequired: false } as Run;
    return { run, gates: effectiveGateDisclosure(run).gates };
  }
  const old = await capture(legacy, "pre-release");
  assert.deepEqual(old.run.policy.commands, legacy);
  assert.deepEqual(proofScopes(old.run), ["build", "ticket", "feature-smoke", "affected-regression", "super-smoke"]);
  const fresh = await capture(current.commands, "feature");
  const ticket = fresh.gates.find(g => g.scope === "ticket")!.command!;
  assert.match(ticket, /impact/);
  assert.ok(ticket.includes(fresh.run.baseHead));
  const mandatory = await capture(current.commands, "pre-release");
  assert.match(mandatory.gates.find(g => g.scope === "ticket")!.command!, /--full\b/);
  assert.deepEqual(proofScopes(mandatory.run), proofScopes(old.run));
  assert.deepEqual(effectiveGateDisclosure(old.run).gates, old.gates);
  assert.deepEqual((await loadPolicy(f.repo, old.run.baseHead)).commands, legacy);
});

test("untracked repository inputs and ignored generated outputs cannot escape the comparison", async t => {
  const f = fixture(t);
  f.put("src/right.ts", "export const right = 1;\n");
  f.put("../../toolchain.config", "changed");
  const select = () => runner.planPackageTests({ root: f.root, base: f.base });
  const outside = await select();
  assert.equal(outside.mode, "full");
  assert.ok(outside.changed.includes("toolchain.config"));
  unlinkSync(path.join(f.repo, "toolchain.config"));
  f.put("../../.git/info/exclude", "plugins/captain-sdlc/dist/\n");
  f.put("dist/untracked.js", "export default 1;\n");
  const ignored = await select();
  assert.equal(ignored.mode, "full");
  assert.ok(ignored.changed.includes("plugins/captain-sdlc/dist/untracked.js"));
});

test("the native docs path checks local links, examples and formatting without scheduling tests", t => {
  const f = fixture(t);
  const check = () => f.execute(["--impact", f.base]);
  const manual = "# Usage\n\n[Input](src/left.ts)\n\n~~~json\n{\"left\":1}\n~~~\n";
  f.put("README.md", manual);
  const valid = check();
  assert.equal(valid.status, 0, valid.stderr);
  assert.deepEqual(valid.names, []);
  for (const invalid of [
    manual.replace("left.ts", "missing.ts"), manual.replace(":1", ":"), manual.replace("Usage", "Usage\t"),
  ]) {
    f.put("README.md", invalid);
    const result = check();
    assert.notEqual(result.status, 0);
    assert.deepEqual(result.names, []);
  }
});

test("standard merge compares the actual target and strict merge requires full coverage", async t => {
  const f = fixture(t);
  const policy = JSON.parse(readFileSync(path.join(project, ".captain-sdlc/codex-policy.json"), "utf8"));
  f.put("../../.captain-sdlc/codex-policy.json", JSON.stringify({ profile: "feature", visualRequired: false, commands: policy.commands, qualificationImpact: policy.qualificationImpact }));
  f.git("add", "../../.captain-sdlc/codex-policy.json");
  const head = f.commit();
  const standard = await loadPolicy(f.repo, head, undefined, undefined, { targetHead: f.base, strictness: "standard" });
  assert.ok(standard.commands.ticket.includes(f.base));
  assert.doesNotMatch(standard.commands.ticket, /--full/);
  const strict = await loadPolicy(f.repo, head, undefined, undefined, { targetHead: f.base, strictness: "strict" });
  assert.match(strict.commands.ticket, /--full/);
  assert.ok(strict.commands.ticket.includes(f.base));
  assert.doesNotMatch(strict.commands["super-smoke"], /run typecheck|run smoke(?:\s|$)|\btest\b/);
});

test("Captain executes the disclosed ticket through Red, iteration and release proof, then adopts completion", async t => {
  // Keep Git's object:path lookup below the Windows path limit.
  const projectRoot = mkdtempSync(path.join(plugin, "Temp/automation-scratch/p"));
  t.after(() => rmSync(projectRoot, { recursive: true }));
  const data = path.join(projectRoot, "authority");
  const f = fixture(t, projectRoot);
  const config = JSON.parse(readFileSync(path.join(project, ".captain-sdlc/codex-policy.json"), "utf8"));
  const scripts = JSON.parse(readFileSync(path.join(plugin, "package.json"), "utf8")).scripts;
  assert.equal(scripts["test:impact"], "node scripts/package-test-runner.mjs --impact");
  f.put("../../.gitignore", "/build.zip\n/smoke.json\n");
  f.git("add", "../../.gitignore");
  const raw = { profile: "feature", profiles: ["feature", "pre-release"], visualRequired: false,
    commands: config.commands, qualificationImpact: config.qualificationImpact, redGate: config.redGate, artifactPaths: { build: "build.zip", smoke: "smoke.json" } };
  f.put("../../.captain-sdlc/codex-policy.json", JSON.stringify(raw));
  f.git("add", "../../.captain-sdlc/codex-policy.json");
  f.put("package.json", JSON.stringify({ type: "module", scripts: { build: "node --check src/left.ts" } }));
  const baseHead = f.commit();
  const policy = await loadPolicy(f.repo, baseHead);
  const branch = "captain/impact";
  const binding = { branch, commonGitDir: path.join(projectRoot, ".git"), gitDir: path.join(projectRoot, ".git/worktrees/impact") };
  const source = { ...binding, head: baseHead, tree: f.git("rev-parse", "HEAD^{tree}"), status: "", branchHead: baseHead, topLevel: f.repo };
  const observed: string[] = [];
  // This fixture records each actual lifecycle dispatch and runs only its disposable package tests.
  const store = new LifecycleStore(data, async command => {
    observed.push(command);
    if (command.startsWith("npm --prefix plugins/captain-sdlc run test:impact -- ")) {
      const args = command.split(" -- ")[1].split(" ");
      const r = f.execute(["--impact", ...args]);
      assert.deepEqual(r.names, ["interaction", "left", "unrelated"]);
      return { exitCode: r.status!, stdout: r.stdout, stderr: r.stderr };
    }
    if (command === config.commands.build) f.put("../../build.zip", "artifact");
    if (command === config.commands["feature-smoke"]) f.put("../../smoke.json", "{}");
    return { exitCode: 0, stdout: "", stderr: "" };
  }, async () => ({ ...source }));
  const intentId = "impact";
  await store.markIntent({ intentId, sessionId: "fixture-owner", turnId: "start", projectRoot, prompt: "release", requestedProfile: "pre-release" });
  const started = await store.begin({ intentId, objective: "release", projectRoot, worktreePath: f.repo, baseHead, ...binding, policy });
  const disclosed = effectiveGateDisclosure(started);
  assert.match(disclosed.ticketCommand!, /--full\b/);
  assert.ok(disclosed.ticketCommand!.includes(baseHead));
  f.put("src/left.ts", "export const left = 2;\n");
  await store.recordRed(intentId);
  f.put("src/left.ts", "export const left = 1;\n");
  const green = await store.runCheck(intentId, "ticket");
  assert.equal(green.evidence.at(-1)!.exitCode, 0);
  assert.deepEqual(observed, [disclosed.ticketCommand, disclosed.ticketCommand]);
  const head = f.commit(), tree = f.git("rev-parse", "HEAD^{tree}");
  Object.assign(source, { head, branchHead: head, tree });
  await store.recordCommit(intentId, { head, tree, commitCount: 1, clean: true, subject: "fix(impact): cover consumers (v0.1.1)",
    versionChanged: true, changelogChanged: true, preparedMergesValid: true, phaseCommitsValid: true }, true);
  const complete = await store.prove(intentId);
  assert.equal(complete.status, "green");
  assert.deepEqual(observed.slice(2), disclosed.gates.map(g => g.command));
  assert.equal(observed.slice(2).filter(c => c.includes("test:impact")).length, 1);
  const count = observed.length;
  await store.prove(intentId);
  assert.equal(observed.length, count);
});

test("a document consumed as data cannot take the standalone docs route", async t => {
  const f = fixture(t);
  f.put("docs/guide.md", "accepted\n");
  f.put("tests/guide.test.ts", f.preamble + "import {readFileSync} from 'node:fs'; test('guide', () => assert.equal(readFileSync('docs/guide.md','utf8').trim(),'accepted'));\n");
  const base = f.commit();
  f.put("docs/guide.md", "rejected\n");
  const plan = await runner.planPackageTests({ root: f.root, base });
  assert.equal(plan.mode, "full");
  assert.match(plan.reason, /document|contract|consum/i);
  const rejected = f.execute(["--impact", base]);
  assert.equal(rejected.status, 1);
  assert.ok(rejected.names.includes("guide"));
});

test("computed require and undeclared aliases force a documented wider selection", async t => {
  const f = fixture(t);
  for (const edge of ["const target = '../src/right.js'; require(target);", "import '@local/right';"]) {
    f.put("tests/alias.test.ts", f.preamble + edge + "\n");
    const base = f.commit();
    f.put("src/right.ts", "export const right = 1;\n");
    const plan = await runner.planPackageTests({ root: f.root, base });
    assert.equal(plan.mode, "full", edge);
    assert.match(plan.reason, /alias|unresolved|computed|unknown/i);
    f.put("src/right.ts", "export const right = 0;\n");
  }
});

test("matching version-only bookkeeping and a paired generated module retain a focused command", async t => {
  const f = fixture(t);
  function release(version: string) {
    f.put("package.json", JSON.stringify({ type: "module", version }));
    f.put("package-lock.json", JSON.stringify({ version, packages: { "": { version } } }));
    f.put(".codex-plugin/plugin.json", JSON.stringify({ name: "captain-sdlc", version }));
    f.put("src/server.ts", 'const server = new McpServer({ name: "captain-sdlc", version: "' + version + '" });\n');
    f.put("dist/server.js", 'var server = new McpServer({ name: "captain-sdlc", version: "' + version + '" });\n');
    f.put("CHANGELOG.md", "# Changes\n\n- Explain the new behavior (" + version + ").\n");
  }
  release("1.0.0");
  f.put("dist/right.js", "export const right = 0;\n");
  f.put("tests/dist.test.ts", f.preamble + "import { right } from '../dist/right.js'; test('built', () => assert.equal(right, 1));\n");
  const base = f.commit();
  release("1.0.1");
  f.put("src/right.ts", "export const right = 1;\n");
  f.put("dist/right.js", "export const right = 1;\n");
  f.commit();
  const plan = await runner.planPackageTests({ root: f.root, base });
  assert.deepEqual(plan.files, ["tests/dist.test.ts", "tests/interaction.test.ts"]);
  const checked = f.execute(["--impact", base]);
  assert.equal(checked.status, 0, checked.stderr);
  assert.deepEqual(checked.names, ["built", "interaction"]);
  f.put("package.json", JSON.stringify({ type: "module", version: "1.0.1", scripts: { build: "different" } }));
  assert.equal((await runner.planPackageTests({ root: f.root, base })).mode, "full");
});

test("import cache keys do not hide a literal module path or force unrelated coverage", async t => {
  const f = fixture(t);
  f.put("tests/live.test.ts", f.preamble +
    "test('live', async () => { await import(\x60../src/right.js?live=\x24{Date.now()}\x60); });\n");
  f.put("tests/snapshot.test.ts", f.preamble +
    "test('snapshot', async () => { await import(new URL('../src/right.js?snapshot', import.meta.url).href); });\n");
  const base = f.commit();
  f.put("src/right.ts", "export const right = 1;\n");
  const selected = await runner.planPackageTests({ root: f.root, base });
  assert.deepEqual(selected.files, [suite[0], "tests/live.test.ts", "tests/snapshot.test.ts"]);
});

test("an explicit entry with no passing cases remains inconclusive", t => {
  const f = fixture(t);
  f.put("tests/empty.test.ts", "// regression removed\n");
  f.put("tests/skipped.test.ts", f.preamble + "test.skip('inactive', () => {});\n");
  for (const file of ["tests/empty.test.ts", "tests/skipped.test.ts"]) {
    const attempt = f.execute([file]);
    assert.notEqual(attempt.status, 0, file);
    assert.match(attempt.stderr, /inconclusive|no passing|no test/i);
  }
});

test("a passing neighbour cannot conceal a skipped or todo-only explicit file", t => {
  const f = fixture(t);
  for (const kind of ["skip", "todo"]) {
    const file = "tests/missing.test.ts";
    f.put(file, f.preamble + "test." + kind + "('later', () => {});\n");
    const run = f.execute([suite[1], file]);
    assert.notEqual(run.status, 0);
    assert.match(run.stderr, /missing\.test\.ts/);
  }
});

test("a document read through a variable still requires consumer proof", async t => {
  const f = fixture(t);
  f.put("docs/guide.md", "old\n");
  f.put("src/doc.ts", "import {readFileSync} from 'node:fs';\nconst name = 'guide.md';\nexport const guide = readFileSync('docs/' + name, 'utf8');\n");
  const base = f.commit();
  f.put("docs/guide.md", "replacement\n");
  const plan = await runner.planPackageTests({ root: f.root, base });
  assert.equal(plan.mode, "full");
  assert.match(plan.reason, /doc\.ts/);
});

test("Markdown reference definitions and surviving inbound links must resolve", t => {
  const f = fixture(t);
  f.put("docs/target.md", "ok\n");
  f.put("README.md", "[Target][here]\n\n[here]: docs/target.md\n");
  const base = f.commit();
  f.put("README.md", "[Target][here]\n\n[here]: docs/missing.md\n");
  const broken = f.execute(["--impact", base]);
  assert.notEqual(broken.status, 0);
  assert.match(broken.stderr, /missing\.md/);
  f.put("README.md", "[Target][here]\n\n[here]: docs/target.md\n");
  renameSync(path.join(f.root, "docs/target.md"), path.join(f.root, "docs/moved.md"));
  const moved = f.execute(["--impact", base]);
  assert.notEqual(moved.status, 0);
  assert.match(moved.stderr, /target\.md/);
  assert.deepEqual(moved.names, []);
});

test("script consumers reached by a child process cannot be omitted by import-only selection", async t => {
  const f = fixture(t);
  f.put("scripts/read.mjs", "import { right } from '../src/right.js'; process.exitCode = right;\n");
  f.put("tests/spawn.test.ts", f.preamble + "import { spawnSync } from 'node:child_process'; test('process', () => assert.equal(spawnSync(process.execPath, ['--import','tsx','scripts/read.mjs'],{windowsHide:true}).status,0));\n");
  const base = f.commit();
  f.put("src/right.ts", "export const right = 1;\n");
  const plan = await runner.planPackageTests({ root: f.root, base });
  assert.equal(plan.mode, "full");
  assert.match(plan.reason, /script|process/);
  const run = f.execute(["--impact", base]);
  assert.notEqual(run.status, 0);
  assert.match(run.stdout, /not ok \d+ - process/);
});

test("impact-like legacy policy commands remain exact without explicit opt-in", async t => {
  const f = fixture(t);
  const config = JSON.parse(readFileSync(path.join(project, ".captain-sdlc/codex-policy.json"), "utf8"));
  const ticket = config.commands.ticket + " -- " + f.base;
  const commands = { ...config.commands, ticket };
  f.put("../../.captain-sdlc/codex-policy.json", JSON.stringify({ profile: "feature", visualRequired: false, commands }));
  f.git("add", "../../.captain-sdlc/codex-policy.json");
  const policy = await loadPolicy(f.repo, f.commit());
  const legacy = { baseHead: f.base, policy, profile: policy.profile, evidence: [], visualRequired: false } as Run;
  assert.equal(effectiveGateDisclosure(legacy).ticketCommand, ticket);
  assert.equal(config.qualificationImpact, 1);
});

test("signed Red regression must pass on widening, never disappear or be replaced by a sibling", async t => {
  const projectRoot = mkdtempSync(path.join(plugin, "Temp/automation-scratch/p"));
  t.after(() => rmSync(projectRoot, { recursive: true }));
  const f = fixture(t, projectRoot);
  const config = JSON.parse(readFileSync(path.join(project, ".captain-sdlc/codex-policy.json"), "utf8"));
  const raw = { profile: "feature", visualRequired: false, qualificationImpact: config.qualificationImpact,
    commands: config.commands, redGate: config.redGate };
  f.put("../../.captain-sdlc/codex-policy.json", JSON.stringify(raw));
  f.git("add", "../../.captain-sdlc/codex-policy.json");
  f.put("package.json", JSON.stringify({ type: "module", scripts: { build: "node --check src/left.ts" } }));
  const baseHead = f.commit(), policy = await loadPolicy(f.repo, baseHead);
  const intentId = "continuity";
  const store = new LifecycleStore(path.join(projectRoot, "authority"), async command => {
    const result = f.execute(["--impact", ...command.split(" -- ")[1].split(" ")]);
    return { exitCode: result.status!, stdout: result.stdout, stderr: result.stderr };
  });
  await store.markIntent({ intentId, sessionId: "fixture", turnId: "a", projectRoot, prompt: "repair" });
  await store.begin({ intentId, objective: "repair", projectRoot, worktreePath: f.repo, baseHead,
    branch: "captain/continuity", commonGitDir: path.join(projectRoot, ".git"),
    gitDir: path.join(projectRoot, ".git/worktrees/continuity"), policy });
  const entry = "tests/regression.test.ts";
  const original = f.preamble + "import {left} from '../src/left.js'; test('repair', () => assert.equal(left,1));\n";
  f.put(entry, original);
  const red = await store.recordRed(intentId);
  unlinkSync(path.join(f.root, entry));
  f.put("README.md", "replacement\n");
  await assert.rejects(store.runCheck(intentId, "ticket"), /regression/i);
  f.put(entry, original.replace("test('repair'", "test.skip('repair'") + "test('different', () => {});\n");
  await assert.rejects(store.runCheck(intentId, "ticket"), /regression/i);
  f.put(entry, original.replace("left,1", "left,0"));
  await assert.rejects(store.runCheck(intentId, "ticket"), /regression/i);
  f.put(entry, original + "test('sibling', () => {});\n");
  f.put("src/left.ts", "export const left = 1;\n");
  const green = await store.runCheck(intentId, "ticket");
  assert.equal(green.evidence.at(-1)!.exitCode, 0);
  assert.ok(red.evidence.at(-1)!.impactSelection);
  assert.ok(green.evidence.at(-1)!.impactSelection);
});

test("mandatory full fallback cannot mask an empty changed test entry", t => {
  const f = fixture(t);
  f.put("tests/blank.test.ts", f.preamble + "test.skip('lost', () => {});\n");
  const attempt = f.execute(["--impact", f.base, "--full"]);
  assert.notEqual(attempt.status, 0);
  assert.match(attempt.stderr, /blank\.test\.ts/);
});

test("dynamic names remain distinct inside suites and ambiguous Red is rejected", t => {
  const f = fixture(t);
  const run = () => f.execute(["--impact", f.base]);
  const entry = "tests/nested.test.ts";
  const nested = f.preamble + "import {describe,it} from 'node:test';\n" +
    "for(const group of ['a','b']) describe(group, () => { for(const key of ['x','y']) it(key, () => assert.ok(group !== 'a' || key !== 'x')); });\n";
  f.put(entry, nested);
  const red = run();
  assert.equal(red.status, 1);
  const binding = JSON.parse(red.stdout.split(/\r?\n/).find(line => line.startsWith("CAPTAIN_IMPACT="))!.split("=")[1]);
  assert.equal(binding.failed.length, 1);
  assert.equal(new Set(binding.passed).size, 3);
  f.put(entry, nested.replace("['x','y']", "['x','x']"));
  const ambiguous = run();
  assert.equal(ambiguous.status, 2);
  assert.match(ambiguous.stderr, /ambiguous/i);
});

test("impact decisions identify reached consumers, exclusions and separate native obligations", t => {
  const f = fixture(t);
  f.put("src/left.ts", "export const left = 1;\n");
  const attempt = f.execute(["--impact", f.base]);
  const plan = JSON.parse(attempt.stdout.split(/\r?\n/)[0]);
  assert.equal(attempt.status, 0, attempt.stderr);
  assert.deepEqual(plan.files, suite.slice(0, 2));
  assert.deepEqual(plan.consumers["src/left.ts"], ["src/combined.ts", ...suite.slice(0, 2)]);
  assert.deepEqual(plan.omitted, [suite[2]]);
  assert.match(plan.omissionReason, /reach|consumer/);
  assert.deepEqual(plan.outstanding, []);
  f.put("tests/windows-launcher.test.mjs", "throw new Error('separate test');\n");
  const native = f.execute(["--impact", f.base]);
  const fallback = JSON.parse(native.stdout.split(/\r?\n/)[0]);
  assert.equal(fallback.mode, "full");
  assert.deepEqual(fallback.outstanding, ["npm --prefix plugins/captain-sdlc run test:windows"]);
  assert.notEqual(native.status, 0);
});

test("malformed and missing dynamic consumer mappings widen to a full run", async t => {
  const f = fixture(t);
  const key = "tests/dynamic.test.ts";
  f.put(key, f.preamble + "let path = '../src/right.js'; test('consumer', () => import(path));\n");
  for (const dynamicTests of [key, ["tests/missing.test.ts", key]]) {
    f.put("package.json", JSON.stringify({ type: "module", impact: { dynamicTests } }));
    const base = f.commit();
    f.put("src/right.ts", "export const right = 1;\n");
    const plan = await runner.planPackageTests({ root: f.root, base });
    assert.equal(plan.mode, "full");
    assert.match(plan.reason, /mapping/i);
    f.put("src/right.ts", "export const right = 0;\n");
  }
});

test("an applicable Windows entry runs exactly once in the ticket using a portable script fixture",
    { skip: process.platform !== "win32" }, t => {
  const f = fixture(t);
  f.put("package.json", JSON.stringify({ type: "module", scripts: { "test:windows": "node --test tests/windows-launcher.test.mjs" } }));
  f.put("tests/windows-launcher.test.mjs", f.preamble + "test('launcher fixture', () => {});\n");
  const base = f.commit();
  f.put("scripts/windows-hook-launcher.cs", "// changed\n");
  const attempt = f.execute(["--impact", base]);
  assert.equal(attempt.status, 0, attempt.stderr);
  assert.deepEqual(attempt.names, ["interaction", "launcher fixture", "left", "unrelated"]);
  assert.equal(attempt.stdout.match(/CAPTAIN_IMPACT=/g)!.length, 1);
});

test("an imported server also has direct Stdio consumers outside the import graph", async t => {
  const f = fixture(t);
  f.put("package.json", JSON.stringify({ type: "module", dependencies: { "@modelcontextprotocol/sdk": "*" } }));
  f.put("src/server.ts", "export const version = 1;\n");
  const bundle = (version: number) => "console.log(JSON.stringify({jsonrpc:'2.0',method:'notifications/version',params:{version:" +
    version + "}}));\n";
  f.put("dist/server.js", bundle(1));
  f.put("tests/import.test.ts", f.preamble +
    "import {version} from '../src/server.js'; test('static', () => assert.ok(version));\n");
  f.put("tests/stdio.test.ts", f.preamble +
    "import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';\n" +
    "test('host boundary', {timeout:10000}, async () => {\n" +
    "const transport = new StdioClientTransport({command:process.execPath,args:['dist/server.js']});\n" +
    "const message = new Promise(resolve => {transport.onmessage = resolve;});\n" +
    "await transport.start(); try {assert.equal((await message).params.version,1);} finally {await transport.close();}\n" +
    "});\n");
  const base = f.commit();
  f.put("src/server.ts", "export const version = 2;\n");
  f.put("dist/server.js", bundle(2));
  const plan = await runner.planPackageTests({ root: f.root, base });
  assert.equal(plan.mode, "full");
  assert.match(plan.reason, /server|executable/);
  const result = f.execute(["--impact", base]);
  assert.equal(result.status, 1);
  assert.match(result.stdout, /not ok \d+ - host boundary/);
  assert.match(result.stdout, /2 !== 1/);
});
