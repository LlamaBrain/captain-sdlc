import { recordUserRequestSource } from "../src/user-request-source.js";
import assert from "node:assert/strict";
import test from "node:test";
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { acquireAuthorizedLease, putAuthorizedOnceExact, readAuthorized } from "../dist/authority.js";
import { MergeWorkflowStore } from "../dist/merge-workflow.js";

const exec = promisify(execFile);
const pluginRoot = path.resolve(import.meta.dirname, "..");
const serverPath = path.join(pluginRoot, "dist", "server.js");
const git = async (cwd: string, ...args: string[]) =>
  (await exec("git", args, { cwd, windowsHide: true })).stdout.trim();

function objectKeysDeep(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(objectKeysDeep);
  if (value === null || typeof value !== "object") return [];
  return Object.entries(value as Record<string, unknown>)
    .flatMap(([key, nested]) => [key, ...objectKeysDeep(nested)]);
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), "captain-merge-diagnostics-"));
  const target = path.join(root, "target");
  const source = path.join(target, ".captain-sdlc", "worktrees", "task");
  const data = path.join(root, "authority");
  const sessionId = "merge-diagnostics-" + randomUUID();
  await mkdir(target, { recursive: true });
  await git(target, "init", "-b", "main");
  await git(target, "config", "core.autocrlf", "false");
  await git(target, "config", "core.longpaths", "true");
  await git(target, "config", "user.name", "Captain Diagnostic Fixture");
  await git(target, "config", "user.email", "captain@example.invalid");
  await mkdir(path.join(target, ".captain-sdlc"), { recursive: true });
  await writeFile(path.join(target, ".captain-sdlc", "codex-policy.json"), JSON.stringify({
    profile: "low",
    visualRequired: false,
    commands: { build: "node fixture-gate.cjs", ticket: "node fixture-gate.cjs", "feature-smoke": "node fixture-gate.cjs", "affected-regression": "node fixture-gate.cjs" },
    sourceManifestExcludes: ["Temp"],
    commit: {
      conventional: true,
      require_version_suffix: false,
      require_task_trailer: false,
      version_file: "VERSION",
      version_surfaces: [],
      changelog_files: ["CHANGELOG.md"],
    },
  }));
  await writeFile(path.join(target, ".captain-sdlc", "merge-policy.json"), JSON.stringify({
    schema_version: 1,
    strictness: "low",
  }));
  await writeFile(path.join(target, ".gitignore"), "Temp/\n.captain-sdlc/worktrees/\n");
  await writeFile(path.join(target, "VERSION"), "1.0.0\n");
  await writeFile(path.join(target, "CHANGELOG.md"), "fixture baseline\n");
  await writeFile(path.join(target, "fixture-gate.cjs"), "process.exit(0);\n");
  await git(target, "add", ".");
  await git(target, "commit", "-m", "chore(test): diagnostic baseline");
  await git(target, "worktree", "add", "-b", "task", source);
  await writeFile(path.join(source, "task.txt"), "prepared task\n");
  await git(source, "add", "task.txt");
  await git(source, "commit", "-m", "fix(test): diagnostic task");

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [serverPath],
    env: { CAPTAIN_PLUGIN_DATA: data },
    cwd: pluginRoot,
    stderr: "pipe",
  });
  const client = new Client({ name: "captain-merge-diagnostics-transport-test", version: "1" });
  await client.connect(transport);
  return {
    root,
    target,
    source,
    data,
    sessionId,
    args: {
      session_id: sessionId,
      source_worktree: source,
      target_worktree: target,
      target_branch: "main",
    },
    client,
  };
}

async function closeFixture(f: Fixture) {
  await f.client.close();
  await rm(f.root, { recursive: true, force: true });
}

function requireTool(tools: Array<{ name: string; inputSchema: Record<string, any> }>, name: string) {
  const tool = tools.find(candidate => candidate.name === name);
  assert.ok(tool, "public MCP server must advertise " + name);
  return tool;
}

async function persistedMergeRecords(data: string) {
  let names: string[];
  try {
    names = await readdir(path.join(data, "merge-revisions"));
  } catch (error: any) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
  return Promise.all(names.filter(name => /\.json$/.test(name)).map(async name => ({
    name,
    payload: await readAuthorized<any>(data, "merge-revisions", name.slice(0, -5)),
  })));
}

async function authoritySnapshot(root: string): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  async function visit(directory: string, prefix: string) {
    let entries;
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch (error: any) {
      if (error.code === "ENOENT") return;
      throw error;
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const absolute = path.join(directory, entry.name);
      const relative = path.posix.join(prefix, entry.name);
      if (entry.isDirectory()) await visit(absolute, relative);
      else if (entry.isFile()) {
        result[relative] = createHash("sha256").update(await readFile(absolute)).digest("hex");
      }
    }
  }
  await visit(root, "");
  return result;
}

async function gitSnapshot(f: Fixture) {
  return {
    sourceHead: await git(f.source, "rev-parse", "HEAD"),
    sourceBranch: await git(f.source, "branch", "--show-current"),
    targetHead: await git(f.target, "rev-parse", "HEAD"),
    targetBranch: await git(f.target, "branch", "--show-current"),
    mainHead: await git(f.target, "rev-parse", "refs/heads/main"),
  };
}

async function reserveForeignTargetLease(f: Fixture) {
  const commonGitDir = await git(f.target, "rev-parse", "--path-format=absolute", "--git-common-dir");
  const targetOid = await git(f.target, "rev-parse", "refs/heads/main");
  const leaseId = createHash("sha256")
    .update((path.resolve(commonGitDir) + "\0refs/heads/main").toLowerCase())
    .digest("hex");
  const foreignSession = "foreign-session-secret-" + randomUUID();
  const leaseToken = "foreign-token-secret-" + randomUUID();
  const intentId = "foreign-merge-" + randomUUID();
  await acquireAuthorizedLease(f.data, leaseId, {
    intentId,
    leaseToken,
    sessionId: foreignSession,
    operation: "integration-branch",
    commonGitDir,
    targetBranch: "main",
    targetOid,
    ownerPid: 1,
    ownerHost: "foreign-host.invalid",
  });
  return { foreignSession, leaseToken, intentId };
}

test("public MCP advertises the bound merge diagnosis schema", async () => {
  const f = await fixture();
  try {
    const tools = (await f.client.listTools()).tools as Array<{ name: string; inputSchema: Record<string, any> }>;
    const diagnose = requireTool(tools, "captain_merge_diagnose");
    for (const name of ["session_id", "source_worktree", "target_worktree", "target_branch"]) {
      assert.equal(diagnose.inputSchema.properties?.[name]?.type, "string", name + " is a public string binding");
      assert.ok(diagnose.inputSchema.required?.includes(name), name + " is required for exact diagnosis binding");
    }
  } finally {
    await closeFixture(f);
  }
});

test("target-only MCP diagnosis groups four waiting refs and distinguishes missing owner evidence from missing authority", async () => {
  const f = await fixture();
  try {
    const sources = ["materials", "rendering", "navigation", "controls"].map(name => `refs/heads/${name}`);
    for (const ref of sources) await git(f.target, "branch", ref.slice("refs/heads/".length));
    await mkdir(path.join(f.target, ".captain-sdlc", "notebook"), { recursive: true });
    await writeFile(path.join(f.target, ".captain-sdlc", "notebook", "notes.json"), "{}\n");
    await writeFile(path.join(f.target, ".captain-sdlc", "notebook", "history.jsonl"), "");
    await git(f.target, "add", ".captain-sdlc/notebook");
    await git(f.target, "commit", "-m", "chore(test): record notebook baseline");
    await writeFile(path.join(f.target, ".captain-sdlc", "notebook", "notes.json"), '{"id":"fixture-navigation-coverage"}\n');
    await writeFile(path.join(f.target, ".captain-sdlc", "notebook", "history.jsonl"), '{"noteId":"fixture-navigation-coverage","transport":"mcp"}\n');

    const args = { target_worktree: f.target, target_ref: "refs/heads/main", session_id: f.sessionId, source_refs: sources };
    const call = async (session_id: string) => {
      const response = await f.client.callTool({ name: "captain_merge_target_diagnose", arguments: { ...args, session_id } });
      assert.notEqual(response.isError, true, JSON.stringify(response));
      return response.structuredContent as Record<string, any>;
    };
    requireTool((await f.client.listTools()).tools, "captain_merge_target_diagnose");
    assert.equal((await call(f.sessionId)).lease.state, "store_unavailable");

    const foreign = await reserveForeignTargetLease(f);
    const authorityBefore = await authoritySnapshot(f.data);
    const gitBefore = await gitSnapshot(f);
    for (const session of [f.sessionId, "second-cv1-caller"]) {
      const legacy = await f.client.callTool({ name: "captain_merge_diagnose", arguments: { ...f.args, session_id: session } });
      assert.deepEqual(legacy.structuredContent?.operations, []);
      const report = await call(session);
      assert.equal(report.target.ref, "refs/heads/main");
      assert.deepEqual(report.affected_sources, sources);
      assert.equal(report.lease.state, "held");
      assert.equal(report.lease.holder_id, undefined);
      assert.match(report.lease.holder_key, /^[0-9a-f]{12}$/);
      assert.equal(report.lease.owner_match, "other");
      assert.equal(report.lease.ownership_evidence, "missing_record");
      assert.match(report.lease.generation, /^[0-9a-f]{64}$/);
      assert.deepEqual(report.blockers.map((blocker: { kind: string }) => blocker.kind), ["branch_lease", "target_dirt"]);
      assert.match(report.lease.next_step.command, /diagnose-target/);
      assert.ok(!JSON.stringify(report).includes(foreign.foreignSession));
      assert.ok(!JSON.stringify(report).includes(foreign.leaseToken));
    }
    const linked = await f.client.callTool({ name: "captain_merge_target_diagnose", arguments: {
      target_worktree: f.source, target_ref: "refs/heads/task",
    } });
    assert.equal((linked.structuredContent?.lease as any).state, "absent");
    const clone = path.join(f.root, "separate-clone");
    await git(f.root, "clone", "--no-hardlinks", "--single-branch", f.target, clone);
    const independent = await f.client.callTool({ name: "captain_merge_target_diagnose", arguments: {
      target_worktree: clone, target_ref: "refs/heads/main",
    } });
    assert.equal((independent.structuredContent?.lease as any).state, "absent");
    assert.deepEqual(await authoritySnapshot(f.data), authorityBefore);
    assert.deepEqual(await gitSnapshot(f), gitBefore);
  } finally {
    await closeFixture(f);
  }
});

test("MCP names a durable intent before its branch exists and reuses its exact mapping", async () => {
  const f = await fixture();
  try {
    const args = {
      session_id: f.sessionId, turn_id: "named-intent", project_root: f.target,
      prompt: "Implement the synthetic water crest fixture", task_title: "LIN Water Crest", task_id: "LIN",
      action: "start",
    };
    const call = async (name: string, args: Record<string, unknown>) => {
      if (name === "captain_issue_intent") await recordUserRequestSource(f.data, { projectRoot: String(args.project_root),
        sessionId: String(args.session_id), turnId: String(args.turn_id), prompt: String(args.prompt), source: "UserPromptSubmit" });
      const response = await f.client.callTool({ name, arguments: args });
      assert.notEqual(response.isError, true, JSON.stringify(response));
      return response.structuredContent as Record<string, any>;
    };
    const [first, second] = await Promise.all([call("captain_issue_intent", args), call("captain_issue_intent", args)]);
    assert.deepEqual(second.intent, first.intent);
    assert.equal(first.intent.title, "LIN Water Crest");
    assert.equal(first.intent.intent_id, first.intent_id);
    assert.equal(first.intent.branch, undefined);
    const before = await readAuthorized<Record<string, unknown>>(f.data, "intents", first.intent_id);
    assert.equal(before.taskTitle, "LIN Water Crest");
    await git(f.target, "branch", String(before.generatedBranch));
    const beginArgs = { intent_id: first.intent_id, objective: args.prompt, project_root: f.target, task_id: "LIN" };
    const begun = await call("captain_begin_implementation", beginArgs);
    assert.match(begun.branch, /^captain\/lin-water-crest-[a-f0-9]{12}-2$/);
    assert.equal((await call("captain_begin_implementation", beginArgs)).branch, begun.branch);
    assert.equal((await call("captain_status", { intent_id: first.intent_id })).intent.label, first.intent.label);
    const tasks = await call("captain_doctor", {});
    assert.equal(tasks.activeRuns.find((run: Record<string, unknown>) => run.intentId === first.intent_id)?.intent.label, first.intent.label);
    const after = await readAuthorized<Record<string, unknown>>(f.data, "intents", first.intent_id);
    assert.deepEqual({ ...after, consumed: undefined }, { ...before, consumed: undefined });
    const unsafe = await f.client.callTool({ name: "captain_issue_intent", arguments: {
      ...args, turn_id: "invalid-title", task_title: "Secret: C:\\private\\fixture",
    } });
    assert.equal(unsafe.isError, true);
    const duplicate = await call("captain_issue_intent", { ...args, session_id: "named-intent-duplicate" });
    assert.equal(duplicate.intent_id, first.intent_id);
    assert.equal(duplicate.existing_owner, true);
    assert.equal(duplicate.begin_instruction, undefined);
    const independentTarget = "feature/independent-water";
    await git(f.target, "branch", independentTarget);
    const independent = await call("captain_issue_intent", { ...args, session_id: "named-intent-duplicate",
      turn_id: "independent-target", prompt: args.prompt + " on branch " + independentTarget, target_branch: independentTarget });
    assert.notEqual(independent.intent_id, first.intent_id);
    assert.ok(independent.begin_instruction);
    assert.equal((await readAuthorized<Record<string, unknown>>(f.data, "intents", independent.intent_id)).targetBranch, independentTarget);
    const legacyId = "intent-legacy-exact-owner";
    await putAuthorizedOnceExact(f.data, "intents", legacyId, { intentId: legacyId, projectRoot: f.target,
      sessionId: "legacy-owner", turnId: "legacy-start", prompt: "Retain the previous mapping", taskId: "LEGACY-EXACT" });
    const legacy = await call("captain_issue_intent", { ...args, task_id: "LEGACY-EXACT", turn_id: "reuse-legacy" });
    assert.equal(legacy.intent_id, legacyId);
    assert.equal(legacy.existing_owner, true);
    assert.equal((await call("captain_intent_lookup", { checkout: f.target, query: first.intent_id })).status, "access_restricted");
    for (const intentId of ["intent-deadbeef-first", "intent-deadbeef-second"]) {
      await putAuthorizedOnceExact(f.data, "intents", intentId, { intentId, projectRoot: f.target, taskId: "Legacy" });
    }
    const lookup = async (query: string) => JSON.parse((await exec(process.execPath,
      [path.join(pluginRoot, "scripts", "repository-diagnostics.mjs"), "lookup-intent", "--checkout", f.target, "--query", query],
      { env: { ...process.env, CAPTAIN_PLUGIN_DATA: f.data }, cwd: pluginRoot, windowsHide: true })).stdout);
    assert.equal((await lookup(begun.branch)).candidates[0].intent_id, first.intent_id);
    assert.equal((await lookup("LIN Water Crest")).status, "ambiguous");
    assert.equal((await lookup("deadbeef")).status, "ambiguous");
  } finally {
    await closeFixture(f);
  }
});

test("operator diagnosis names a signed reservation before checkout creation and resolves a legacy branch", async t => {
  const f = await fixture();
  const operator = new Client({ name: "fixture-reservation-operator", version: "1" });
  try {
    await operator.connect(new StdioClientTransport({ command: process.execPath, args: [serverPath],
      env: { CAPTAIN_PLUGIN_DATA: f.data, CAPTAIN_DIAGNOSTIC_SCOPE: "operator" }, cwd: pluginRoot, stderr: "pipe" }));
    const call = (name: string, args: Record<string, unknown>) => operator.callTool({ name, arguments: args });
    const session_id = "fixture-reservation";
    const prompt = "Implement the synthetic navigation fixture on main";
    await recordUserRequestSource(f.data, { projectRoot: f.target, sessionId: session_id, turnId: "reserve", prompt, source: "UserPromptSubmit" });
    const issued = await call("captain_issue_intent", { session_id, turn_id: "reserve", project_root: f.target, prompt,
      task_id: "NAV", task_title: "Navigation fixture", target_branch: "main" });
    assert.notEqual(issued.isError, true, JSON.stringify(issued));
    const intent_id = issued.structuredContent?.intent_id as string;
    const begun = await call("captain_begin_implementation", { intent_id, objective: prompt, project_root: f.target, task_id: "NAV" });
    assert.equal(begun.isError, true, "this fixture keeps the target checked out outside the canonical container");
    const before = await authoritySnapshot(f.data);
    const report = (await call("captain_merge_target_diagnose", { target_worktree: f.target,
      target_ref: "refs/heads/main", session_id: f.sessionId })).structuredContent as Record<string, any>;
    assert.equal(report.lease.ownership_evidence, "verified");
    assert.equal(report.lease.holder_id, intent_id);
    assert.equal(report.lease.holder.title, "Navigation fixture");
    assert.equal(report.lease.phase, "reservation");
    assert.equal(report.lease.owner_branch, null);
    assert.equal(report.lease.owner_worktree, null);
    assert.deepEqual(await authoritySnapshot(f.data), before);

    const legacy = "intent-deadbeef-legacy";
    await putAuthorizedOnceExact(f.data, "intents", legacy, { intentId: legacy, sessionId: "fixture-legacy",
      turnId: "legacy", projectRoot: f.target, prompt: "Synthetic legacy task" });
    const old = await call("captain_begin_implementation", { intent_id: legacy, objective: "Synthetic legacy task",
      project_root: f.target, task_id: "LEGACY-1" });
    assert.notEqual(old.isError, true, JSON.stringify(old));
    assert.equal(old.structuredContent?.branch, `captain/${legacy}`);
    const match = (await call("captain_intent_lookup", { checkout: f.target, query: `captain/${legacy}` })).structuredContent as Record<string, any>;
    assert.equal(match.status, "found");
    assert.equal(match.candidates[0].intent_id, legacy);
    assert.equal(match.candidates[0].title, "LEGACY-1");
    t.diagnostic(JSON.stringify({ reservation: { title: report.lease.holder.title, phase: report.lease.phase,
      owner_branch: report.lease.owner_branch }, legacy: { title: match.candidates[0].title, branch: match.candidates[0].branch } }));
  } finally {
    await operator.close();
    await closeFixture(f);
  }
});

test("an authorized operator resolves a real foreign merge outside the queued sources", { timeout: 120_000 }, async t => {
  const f = await fixture();
  const foreignSession = "fixture-foreign-owner";
  const sources = ["queue-a", "queue-b", "queue-c", "queue-d"].map(name => `refs/heads/${name}`);
  for (const source of sources) await git(f.target, "branch", source.slice("refs/heads/".length));
  const { promise: reached, resolve: enter } = Promise.withResolvers<void>();
  const { promise: waiting, resolve: leave } = Promise.withResolvers<void>();
  const merges = new MergeWorkflowStore(f.data, async () => {
    enter();
    await waiting;
    return { exitCode: 0, stdout: "", stderr: "" };
  });
  const prep = merges.prep({ ...f.args, session_id: foreignSession });
  void prep.catch(() => undefined);
  const operator = new Client({ name: "fixture-authorized-operator", version: "1" });
  const args = { target_worktree: f.target, target_ref: "refs/heads/main", session_id: f.sessionId, source_refs: sources };
  try {
    await Promise.race([reached, prep.then(() => { throw new Error("fixture never reached its integration gate"); })]);
    await operator.connect(new StdioClientTransport({ command: process.execPath, args: [serverPath],
      env: { CAPTAIN_PLUGIN_DATA: f.data, CAPTAIN_DIAGNOSTIC_SCOPE: "operator" }, cwd: pluginRoot, stderr: "pipe" }));
    const pair = await f.client.callTool({ name: "captain_merge_diagnose", arguments: f.args });
    assert.deepEqual(pair.structuredContent?.operations, []);
    const snapshot = await authoritySnapshot(f.data);
    const restricted = (await f.client.callTool({ name: "captain_merge_target_diagnose", arguments: args })).structuredContent as Record<string, any>;
    assert.equal(restricted.lease.ownership_evidence, "verified_restricted");
    assert.equal(restricted.lease.owner_worktree, undefined);
    assert.equal(restricted.lease.holder_id, undefined);

    const full = (await operator.callTool({ name: "captain_merge_target_diagnose", arguments: args })).structuredContent as Record<string, any>;
    assert.equal(full.lease.ownership_evidence, "verified");
    assert.equal(full.lease.owner_match, "other");
    assert.equal(full.lease.holder.title, "Merge preparation");
    assert.equal(full.lease.owner_branch, "task");
    assert.equal(full.lease.owner_worktree, f.source);
    assert.equal(full.lease.phase, "verifying");
    assert.match(full.lease.last_durable_at, /^\d{4}-\d{2}-\d{2}T/);
    assert.deepEqual(full.affected_sources, sources);
    assert.ok(!JSON.stringify(full).includes(foreignSession));
    const auditArgs = { checkout: f.target, target_ref: "refs/heads/main" };
    const audit = (await operator.callTool({ name: "captain_repository_audit", arguments: auditArgs })).structuredContent as Record<string, any>;
    assert.equal(audit.target.ref, "refs/heads/main");
    assert.ok(audit.resources.some((resource: Record<string, unknown>) => resource.owner_id === full.lease.holder_id));
    const restrictedAudit = (await f.client.callTool({ name: "captain_repository_audit", arguments: auditArgs })).structuredContent as Record<string, any>;
    assert.equal(restrictedAudit.coverage, "restricted");
    assert.equal(restrictedAudit.summary.total, null);
    const cli = await exec(process.execPath, [path.join(pluginRoot, "scripts", "repository-diagnostics.mjs"),
      "diagnose-target", "--checkout", f.target, "--target-ref", "refs/heads/main"], {
      env: { ...process.env, CAPTAIN_PLUGIN_DATA: f.data }, cwd: pluginRoot, windowsHide: true,
    });
    assert.equal(JSON.parse(cli.stdout).lease.holder_id, full.lease.holder_id);
    assert.deepEqual(await authoritySnapshot(f.data), snapshot);
    t.diagnostic(JSON.stringify({ before: { operations: pair.structuredContent?.operations },
      after: { state: full.lease.state, phase: full.lease.phase, task: full.lease.holder.title,
        owner_branch: full.lease.owner_branch, owner_match: full.lease.owner_match, affected_sources: full.affected_sources },
      restricted: { evidence: restricted.lease.ownership_evidence, command: restricted.lease.next_step.command } }));
  } finally {
    leave();
    try { await prep; } finally {
      await operator.close();
      await closeFixture(f);
    }
  }
});

test("initial prep conflict preserves its persisted merge id and same-session status step", async () => {
  const f = await fixture();
  try {
    await reserveForeignTargetLease(f);
    const reply = await f.client.callTool({ name: "captain_merge_prep", arguments: f.args });
    assert.equal(reply.isError, true, "the held target branch must block Merge Prep");
    const persisted = await persistedMergeRecords(f.data);
    assert.equal(persisted.length, 1, "the failed first attempt must have persisted one signed operation: " + JSON.stringify(reply));
    const record = persisted[0].payload;
    assert.equal(record.session_id, f.sessionId);
    assert.equal(record.source_worktree, path.resolve(f.source));
    assert.equal(record.target_worktree, path.resolve(f.target));

    const error = reply.structuredContent as Record<string, any>;
    assert.match(error.error, /target branch is already leased by another Captain operation/i, "the public failure must identify the actual target-branch lease conflict");
    assert.equal(error.merge_id, record.merge_id, "initial failure must return the operation actually written before lease conflict");
    assert.equal(error.next_step?.tool, "captain_merge_status");
    assert.deepEqual(error.next_step?.arguments, {
      merge_id: record.merge_id,
      session_id: f.sessionId,
    });
  } finally {
    await closeFixture(f);
  }
});

test("diagnosis returns the existing operation and sanitized foreign lease without changing authority or Git", async () => {
  const f = await fixture();
  try {
    const foreign = await reserveForeignTargetLease(f);
    const prep = await f.client.callTool({ name: "captain_merge_prep", arguments: f.args });
    assert.equal(prep.isError, true);
    const persistedBefore = await persistedMergeRecords(f.data);
    assert.equal(persistedBefore.length, 1, JSON.stringify(prep));
    const mergeId = persistedBefore[0].payload.merge_id;
    const authorityBefore = await authoritySnapshot(f.data);
    const gitBefore = await gitSnapshot(f);

    const tools = (await f.client.listTools()).tools as Array<{ name: string; inputSchema: Record<string, any> }>;
    requireTool(tools, "captain_merge_diagnose");
    const diagnosis = await f.client.callTool({ name: "captain_merge_diagnose", arguments: f.args });
    assert.notEqual(diagnosis.isError, true, JSON.stringify(diagnosis));
    const value = (diagnosis.structuredContent ?? JSON.parse(diagnosis.content.find(item => item.type === "text")!.text)) as Record<string, any>;

    assert.equal(value.read_only, true);
    assert.equal(value.captain_green, false);
    assert.equal(value.operations.length, 1, "diagnosis must return the existing matching operation without allocating another one");
    const operation = value.operations.find((item: Record<string, any>) => item.merge_id === mergeId);
    assert.ok(operation);
    assert.equal(operation.revision, persistedBefore[0].payload.revision);
    assert.equal(operation.state, persistedBefore[0].payload.state);
    assert.equal(operation.source_worktree, path.resolve(f.source));
    assert.equal(operation.target_worktree, path.resolve(f.target));
    assert.equal(operation.target_branch, "main");
    assert.equal(operation.source_head, gitBefore.sourceHead);
    assert.equal(operation.target_head, gitBefore.targetHead);

    const targetLease = value.target_lease as Record<string, any>;
    assert.ok(targetLease, "diagnosis must expose the held target lease owner needed to understand the conflict");
    assert.equal(targetLease.state, "held");
    assert.equal(targetLease.intent_id, foreign.intentId);
    assert.equal(targetLease.operation, "integration-branch");
    assert.equal(targetLease.session_match, "other");
    assert.equal(targetLease.owner?.state, "foreign_host");
    assert.deepEqual(Object.keys(targetLease).sort(), ["intent_id", "operation", "owner", "session_match", "state"].sort());

    const encoded = JSON.stringify(value);
    assert.equal(encoded.includes(foreign.foreignSession), false, "diagnosis must not return a foreign raw session id");
    assert.equal(encoded.includes(foreign.leaseToken), false, "diagnosis must not return a lease token");
    const keys = objectKeysDeep(value).map(key => key.toLowerCase());
    for (const forbidden of ["leasetoken", "lease_token", "sessionid", "session_id", "recovery", "next_tool", "confirm_owner_stopped", "transfer"]) {
      assert.equal(keys.includes(forbidden), false, "diagnosis must not expose " + forbidden);
    }
    assert.equal(encoded.includes("captain_recover_merge_lease"), false);

    const afterPersisted = await persistedMergeRecords(f.data);
    assert.deepEqual(afterPersisted.map(item => item.name).sort(), persistedBefore.map(item => item.name).sort());
    assert.deepEqual(await authoritySnapshot(f.data), authorityBefore, "diagnosis must not write authority records or watermarks");
    assert.deepEqual(await gitSnapshot(f), gitBefore, "diagnosis must leave all observed refs and worktree identities unchanged");
  } finally {
    await closeFixture(f);
  }
});

test("pre-persistence validation failure exposes no merge id or status continuation", async () => {
  const f = await fixture();
  try {
    const before = await persistedMergeRecords(f.data);
    const reply = await f.client.callTool({
      name: "captain_merge_prep",
      arguments: { ...f.args, source_worktree: f.target },
    });
    assert.equal(reply.isError, true);
    const error = (reply.structuredContent ?? {}) as Record<string, any>;
    assert.equal(error.merge_id, undefined, "validation before the signed initial checkpoint must not invent an operation id");
    assert.equal(error.next_step, undefined, "there is no persisted operation to inspect after pre-validation failure");
    assert.equal((await persistedMergeRecords(f.data)).length, before.length);
  } finally {
    await closeFixture(f);
  }
});
