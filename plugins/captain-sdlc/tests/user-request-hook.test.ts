import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { execFile, spawn } from "node:child_process";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { readAuthorized } from "../src/authority.js";
import { LifecycleStore } from "../src/lifecycle.js";
import { recordUserRequest } from "../src/user-request.js";

const exec = promisify(execFile), plugin = path.resolve(import.meta.dirname, "..");
const policy = { profile: "feature" as const, visualRequired: false,
  commands: { ticket: "ticket" }, redGate: { expectedExitCodes: [1], outputPattern: "ticket" } };

async function fixture(t: TestContext) {
  const container = await mkdtemp(path.join(tmpdir(), "captain-user-request-hook-"));
  const projectRoot = path.join(container, "repo"), data = path.join(container, "data");
  await exec("git", ["init", "-b", "main", projectRoot], { windowsHide: true });
  const git = (...args: string[]) => exec("git", args, { cwd: projectRoot, windowsHide: true });
  await mkdir(path.join(projectRoot, ".captain-sdlc"), { recursive: true });
  await writeFile(path.join(projectRoot, ".captain-sdlc", "codex-policy.json"), "{}\n");
  await writeFile(path.join(projectRoot, "baseline.txt"), "baseline\n");
  await writeFile(path.join(projectRoot, ".gitignore"), "/.captain-sdlc/worktrees/\n");
  await git("add", ".");
  await git("-c", "user.name=Captain Test", "-c", "user.email=captain@example.invalid", "commit", "-m", "baseline");
  const worktreePath = path.join(projectRoot, ".captain-sdlc", "worktrees", "task");
  await git("worktree", "add", "-b", "captain/task", worktreePath);
  const gitDir = (await exec("git", ["rev-parse", "--absolute-git-dir"], { cwd: worktreePath, windowsHide: true })).stdout.trim();
  t.after(async () => {
    assert.equal(path.dirname(container), path.resolve(tmpdir()));
    assert.ok(path.basename(container).startsWith("captain-user-request-hook-"));
    await rm(container, { recursive: true, force: true });
  });
  const store = new LifecycleStore(data, async command => ({
    exitCode: command === "ticket" ? 1 : 0, stdout: command, stderr: "",
  }), async () => ({
    head: (await git("rev-parse", "HEAD")).stdout.trim(),
    tree: (await git("rev-parse", "HEAD^{tree}")).stdout.trim(),
    status: "", branch: "captain/task", branchHead: (await git("rev-parse", "HEAD")).stdout.trim(),
    commonGitDir: path.join(projectRoot, ".git"), gitDir, topLevel: worktreePath,
  }));
  return { projectRoot, data, git, store, worktreePath, gitDir };
}

async function hook(data: string, input: Record<string, unknown>, script="user-prompt.mjs") {
  const result = await new Promise<{ stdout: string; stderr: string; code: number | null }>((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(plugin, "scripts", script)], {
      env: { ...process.env, PLUGIN_DATA: data }, windowsHide: true, stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "", stderr = "";
    child.stdout.on("data", chunk => stdout += chunk);
    child.stderr.on("data", chunk => stderr += chunk);
    child.on("error", reject);
    child.on("close", code => resolve({ stdout, stderr, code }));
    child.stdin.end(JSON.stringify(input));
  });
  return { ...result, context: result.stdout ? JSON.parse(result.stdout).hookSpecificOutput?.additionalContext as string : "" };
}

async function records(data: string, category: string): Promise<any[]> {
  let names: string[];
  try { names = await readdir(path.join(data, category)); }
  catch (error: any) { if (error.code === "ENOENT") return []; throw error; }
  return Promise.all(names.filter(name => name.endsWith(".json"))
    .map(name => readAuthorized<any>(data, category, name.slice(0, -5))));
}

async function begin(f: Awaited<ReturnType<typeof fixture>>, intentId: string, taskId?: string) {
  return f.store.begin({ intentId, objective: "The agent's implementation description",
    projectRoot: f.projectRoot, worktreePath: f.worktreePath, ...(taskId ? { taskId } : {}),
    baseHead: (await f.git("rev-parse", "HEAD")).stdout.trim(), branch: "captain/task",
    commonGitDir: path.join(f.projectRoot, ".git"), gitDir: f.gitDir, policy });
}

test("DF-009 a corrective goal binds the hook session and turn and supplies a usable Begin intent", async t => {
  const f = await fixture(t);
  const input = { cwd: f.projectRoot, session_id: "client", turn_id: "repair", prompt: "/goal fix it" };
  const result = await hook(f.data, input);
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.context, /captain_begin_implementation/);
  const [intent] = await records(f.data, "intents");
  assert.equal(intent.sessionId, input.session_id);
  assert.equal(intent.turnId, input.turn_id);
  assert.ok(intent.sourceRequestId);
  assert.equal((await begin(f, intent.intentId)).phase, "tdd_red");
  const [request] = await records(f.data, "user-requests");
  assert.equal(request.decision, "expressed");
  const question = await hook(f.data, { ...input, turn_id: "chat", prompt: "What is the current status?" });
  assert.equal(question.code, 0, question.stderr);
  assert.doesNotMatch(question.context, /captain_resume_implementation/);
  assert.equal((await records(f.data, "intents")).length, 1);
  assert.equal((await readAuthorized<any>(f.data, "turns", "client-chat")).implementationRequired, false);
  const continuation = await hook(f.data, { ...input, turn_id: "next", prompt: "continue" });
  assert.match(continuation.context, /captain_resume_implementation/);
});

test("DF-009 a missing turn or a broken pending Begin retains diagnostics without a new intent", async t => {
  const f = await fixture(t);
  const input = { cwd: f.projectRoot, session_id: "s", prompt: "/goal fix it" };
  const missing = await hook(f.data, input);
  assert.match(missing.context, /captain_runtime_identity/);
  await hook(f.data, { ...input, turn_id: "reserve" });
  const [intent] = await records(f.data, "intents");
  await f.store.reserveBegin({ intentId: intent.intentId, objective: "repair", projectRoot: f.projectRoot });
  await writeFile(path.join(f.data, "begin-operations", intent.intentId + ".json"), "{");
  const broken = await hook(f.data, { ...input, turn_id: "broken" });
  assert.equal(broken.code, 0, broken.stderr);
  assert.match(broken.context, /captain_doctor/);
  assert.doesNotMatch(broken.context, /captain_begin_implementation/);
  assert.equal((await records(f.data, "intents")).length, 1);
});

test("DF-009 Begin interruption after acquiring the session lease retries only the exact reservation", async t => {
  const f = await fixture(t);
  const input = { cwd: f.projectRoot, session_id: "lease-owner", turn_id: "original", prompt: "fix it" };
  await hook(f.data, input);
  const [intent] = await records(f.data, "intents");
  const interrupted = t.mock.method(f.store as any, "update", () => { throw new Error("interrupted after lease"); });
  await assert.rejects(begin(f, intent.intentId), /interrupted after lease/);
  interrupted.mock.restore();
  const operation = await f.store.beginOperationFor(intent.intentId);
  const run = await readAuthorized<any>(f.data, "run-revisions", intent.intentId + "-0");
  assert.equal(run.sessionLeaseId, undefined);
  assert.equal((await records(f.data, "permits")).length, 0);
  const question = await hook(f.data, { ...input, turn_id: "chat", prompt: "hello" });
  assert.doesNotMatch(question.context, /captain_begin_implementation|captain_resume_implementation|could not verify/);
  assert.equal((await records(f.data, "begin-turn-resumes")).length, 0);
  const retry = await hook(f.data, { ...input, turn_id: "retry", prompt: "continue" });
  assert.equal(retry.code, 0, retry.stderr);
  assert.match(retry.context, /Retry the incomplete signed begin/);
  assert.ok(retry.context.includes(intent.intentId));
  assert.equal((await records(f.data, "intents")).length, 1);
  assert.equal((await records(f.data, "permits")).length, 0);
  const resumed = await begin(f, intent.intentId);
  assert.equal(resumed.runId, operation.runId);
  assert.equal(resumed.turnId, "retry");
  assert.equal(resumed.worktreePath, f.worktreePath);
  assert.equal((await records(f.data, "permits")).length, 1);
});

test("DF-009 never infers a retry from a different signed reservation or two pending operations", async t => {
  const f = await fixture(t);
  const input = { cwd: f.projectRoot, session_id: "owner", turn_id: "first", prompt: "fix it" };
  await hook(f.data, input);
  await hook(f.data, { ...input, turn_id: "second" });
  const [one, two] = await records(f.data, "intents");
  for (const { intentId } of [one, two]) {
    await f.store.reserveBegin({ intentId, projectRoot: f.projectRoot, objective: "The agent's implementation description" });
  }
  const ambiguous = await hook(f.data, { ...input, turn_id: "choice", prompt: "continue" });
  assert.match(ambiguous.context, /Multiple incomplete Begin/);
  const interrupted = t.mock.method(f.store as any, "update", () => { throw new Error("interrupted after lease"); });
  await assert.rejects(begin(f, one.intentId), /interrupted after lease/);
  interrupted.mock.restore();
  const file = (id: string) => path.join(f.data, "begin-operations", id + ".json");
  await writeFile(file(one.intentId), await readFile(file(two.intentId)));
  const mismatch = await hook(f.data, { ...input, turn_id: "conflict", prompt: "continue" });
  assert.match(mismatch.context, /captain_begin_diagnose/);
  assert.doesNotMatch(mismatch.context, /captain_begin_implementation|captain_resume_implementation/);
  assert.equal((await records(f.data, "permits")).length, 0);
  assert.equal((await records(f.data, "begin-turn-resumes")).length, 0);
});

test("DF-009 unrelated damaged Begin records cannot block conversation, new requests or continuation", async t => {
  const f = await fixture(t);
  const input = { cwd: f.projectRoot, session_id: "other", turn_id: "first", prompt: "fix it" };
  await hook(f.data, input);
  const [other] = await records(f.data, "intents");
  await f.store.reserveBegin({ intentId: other.intentId, objective: "unrelated", projectRoot: f.projectRoot });
  await writeFile(path.join(f.data, "begin-operations", other.intentId + ".json"), "{");
  const fresh = { ...input, session_id: "fresh" };
  const hello = await hook(f.data, { ...fresh, turn_id: "chat", prompt: "hello" });
  assert.equal(hello.code, 0, hello.stderr);
  assert.doesNotMatch(hello.context, /could not verify|captain_doctor/);
  const start = await hook(f.data, fresh);
  assert.match(start.context, /captain_begin_implementation/);
  const intent = (await records(f.data, "intents")).find(i => i.sessionId === "fresh");
  await begin(f, intent.intentId);
  const resume = await hook(f.data, { ...fresh, turn_id: "next", prompt: "continue" });
  assert.match(resume.context, /captain_resume_implementation/);
  assert.doesNotMatch(resume.context, /Retry the incomplete signed begin/);
});

test("new prompt intent captures exact human objective and task context alongside operation approval", async t => {
  const f = await fixture(t);
  const prompt = "Fix consent replay.\r\nRun the focused tests.\r\ncommit it\r\n[Captain plan: CONSENT]";
  const result = await hook(f.data, { cwd: f.projectRoot, session_id: "s", turn_id: "first", prompt, request_kind: "goal" });
  assert.equal(result.code, 0, result.stderr);
  const [intent] = await records(f.data, "intents"), [request] = await records(f.data, "user-requests");
  assert.ok(request, "the prompt hook must persist a durable user request");
  assert.equal(request.originalText, prompt);
  assert.equal(request.intentId, intent.intentId);
  assert.equal(request.sourceIntentId, intent.intentId);
  assert.equal(request.source, "UserPromptSubmit");
  assert.equal(request.requestKind, "goal");
  assert.equal(request.sessionId, "s"); assert.equal(request.turnId, "first");
  assert.match(result.context, /CAPTAIN USER REQUEST/);
  assert.match(result.context, /CAPTAIN USER AUTHORIZATION/);
  assert.match(result.context, /Fix consent replay/);
});

test("active continuation retains original request under canonical task and newly issued source intent", async t => {
  const f = await fixture(t), original = "Fix durable consent capture\n[Captain plan: CONSENT]";
  await hook(f.data, { cwd: f.projectRoot, session_id: "s", turn_id: "first", prompt: original });
  const [intent] = await records(f.data, "intents");
  const run = await begin(f, intent.intentId);
  const result = await hook(f.data, { cwd: f.projectRoot, session_id: "s", turn_id: "next", prompt: "continue" });
  assert.equal(result.code, 0, result.stderr);
  const requests = await records(f.data, "user-requests"), continuation = requests.find(request => request.turnId === "next");
  assert.ok(continuation, "continuation must preserve a source receipt");
  assert.equal(continuation.intentId, run.intentId);
  assert.notEqual(continuation.sourceIntentId, run.intentId);
  const source = await readAuthorized<any>(f.data, "intents", continuation.sourceIntentId);
  assert.equal(source.resumeOf, run.intentId);
  assert.equal(continuation.scopeSha256, requests.find(request => request.turnId === "first").scopeSha256);
  assert.match(result.context, /Fix durable consent capture/);
  assert.match(result.context, /captain_resume_implementation/);
});

test("explicit paused-task resume recollects the original objective across sessions", async t => {
  const f = await fixture(t), original = "Fix durable consent capture\n[Captain plan: CONSENT]";
  await hook(f.data, { cwd: f.projectRoot, session_id: "s", turn_id: "first", prompt: original });
  const [intent] = await records(f.data, "intents");
  const run = await begin(f, intent.intentId);
  await f.store.pause(run.intentId, { summary: "Fixture handoff", nextSteps: ["Continue the same task"] });
  const prompt = "continue\n[Captain resume: " + run.intentId + "]";
  const result = await hook(f.data, { cwd: f.projectRoot, session_id: "later", turn_id: "resume", prompt });
  assert.equal(result.code, 0, result.stderr);
  const receipt = (await records(f.data, "user-requests")).find(request => request.turnId === "resume");
  assert.ok(receipt, "a validated resume must retain source provenance");
  assert.equal(receipt.intentId, run.intentId);
  assert.equal(receipt.sessionId, "later");
  assert.match(result.context, /Fix durable consent capture/);
  assert.match(result.context, /canonical worktree/);
});

test("incomplete Begin captures the next request without minting a competing task scope", async t => {
  const f = await fixture(t), original = "Fix consent capture\n[Captain plan: CONSENT]";
  await hook(f.data, { cwd: f.projectRoot, session_id: "s", turn_id: "first", prompt: original });
  const [intent] = await records(f.data, "intents");
  await f.store.reserveBegin({ intentId: intent.intentId, objective: "Agent wording", projectRoot: f.projectRoot });
  const result = await hook(f.data, { cwd: f.projectRoot, session_id: "s", turn_id: "retry", prompt: "do it" });
  assert.equal(result.code, 0, result.stderr);
  assert.equal((await records(f.data, "intents")).length, 1);
  const receipt = (await records(f.data, "user-requests")).find(request => request.turnId === "retry");
  assert.ok(receipt, "pending Begin must capture continuation under its existing task");
  assert.equal(receipt.intentId, intent.intentId);
  assert.equal(receipt.sourceIntentId, intent.intentId);
  assert.match(result.context, /Fix consent capture/);
  assert.match(result.context, /Do not mint or use a competing intent/);
});

test("LOW active task captures continuation without allocating another intent", async t => {
  const f = await fixture(t);
  await hook(f.data, { cwd: f.projectRoot, session_id: "s", turn_id: "first", prompt: "Fix consent replay\n[Captain plan: CONSENT]" });
  const [intent] = await records(f.data, "intents");
  await begin(f, intent.intentId);
  await writeFile(path.join(f.projectRoot, ".captain-sdlc", "merge-policy.json"), JSON.stringify({ schema_version: 1, strictness: "low" }));
  await f.git("add", ".captain-sdlc/merge-policy.json");
  await f.git("-c", "user.name=Captain Test", "-c", "user.email=captain@example.invalid", "commit", "-m", "enable low fixture");
  const result = await hook(f.data, { cwd: f.projectRoot, session_id: "s", turn_id: "low", prompt: "continue" });
  assert.equal(result.code, 0, result.stderr);
  const receipt = (await records(f.data, "user-requests")).find(request => request.turnId === "low");
  assert.ok(receipt, "LOW must retain consent when a signed active task already exists");
  assert.equal(receipt.intentId, intent.intentId); assert.equal(receipt.sourceIntentId, intent.intentId);
  assert.equal((await records(f.data, "intents")).length, 1);
  assert.match(result.context, /Fix consent replay/);
  assert.doesNotMatch(result.context, /captain_begin_implementation/);
});

test("LOW unbound prompt does not fabricate a task solely to capture consent", async t => {
  const f = await fixture(t);
  await writeFile(path.join(f.projectRoot, ".captain-sdlc", "merge-policy.json"), JSON.stringify({ schema_version: 1, strictness: "low" }));
  await f.git("add", ".captain-sdlc/merge-policy.json");
  await f.git("-c", "user.name=Captain Test", "-c", "user.email=captain@example.invalid", "commit", "-m", "enable low fixture");
  const result = await hook(f.data, { cwd: f.projectRoot, session_id: "s", turn_id: "low", prompt: "Fix consent replay" });
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(await records(f.data, "intents"), []);
  assert.deepEqual(await records(f.data, "user-requests"), []);
  const [source] = await records(f.data, "user-request-sources");
  assert.ok(source, "LOW must retain raw source evidence before a task is issued");
  assert.equal(source.originalText, "Fix consent replay");
  assert.match(result.context, /CAPTAIN USER REQUEST SOURCE/);
  assert.match(result.context, new RegExp(source.id));
});

test("a resume directive cannot bind consent to another repository's paused task", async t => {
  const owner = await fixture(t), foreign = await fixture(t);
  await hook(owner.data, { cwd: owner.projectRoot, session_id: "owner", turn_id: "first", prompt: "Fix private task\n[Captain plan: CONSENT]" });
  const [intent] = await records(owner.data, "intents");
  const run = await begin(owner, intent.intentId);
  await owner.store.pause(run.intentId, { summary: "Fixture handoff", nextSteps: ["Continue"] });
  const result = await hook(owner.data, { cwd: foreign.projectRoot, session_id: "foreign", turn_id: "resume",
    prompt: "continue\n[Captain resume: " + run.intentId + "]" });
  assert.notEqual(result.code, 0, "a signed task in another repository cannot validate this continuation");
  assert.match(result.stderr, /repository|unrelated|binding/i);
  assert.equal((await records(owner.data, "user-requests")).length, 1);
});

test("a resume directive cannot capture continuation under another live session's task", async t => {
  const f = await fixture(t);
  await hook(f.data, { cwd: f.projectRoot, session_id: "owner", turn_id: "first", prompt: "Fix private task\n[Captain plan: CONSENT]" });
  const [intent] = await records(f.data, "intents");
  const run = await begin(f, intent.intentId);
  const result = await hook(f.data, { cwd: f.projectRoot, session_id: "foreign", turn_id: "resume",
    prompt: "continue\n[Captain resume: " + run.intentId + "]" });
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.context, /captain_resume_implementation/);
  assert.match(result.context, /CAPTAIN USER REQUEST SOURCE/);
  assert.equal((await records(f.data, "user-requests")).length, 1);
  assert.equal((await f.store.status(run.intentId)).sessionId, "owner");
});

test("a new intent issued from a linked checkout retains the primary repository root", async t => {
  const f = await fixture(t);
  const result = await hook(f.data, { cwd: f.worktreePath, session_id: "s", turn_id: "linked",
    prompt: "Fix linked task consent\n[Captain plan: CONSENT]" });
  assert.equal(result.code, 0, result.stderr);
  const [intent] = await records(f.data, "intents"), [request] = await records(f.data, "user-requests");
  assert.equal(intent.projectRoot, path.resolve(f.projectRoot));
  assert.equal(request.projectRoot, path.resolve(f.projectRoot));
  assert.notEqual(intent.projectRoot, path.resolve(f.worktreePath));
});

test("request receipt tampering fails the hook instead of silently discarding task authority", async t => {
  const f = await fixture(t);
  await hook(f.data, { cwd: f.projectRoot, session_id: "s", turn_id: "first",
    prompt: "Fix consent capture\n[Captain plan: CONSENT]" });
  const [intent] = await records(f.data, "intents");
  await begin(f, intent.intentId);
  const [name] = await readdir(path.join(f.data, "user-requests"));
  const receiptPath = path.join(f.data, "user-requests", name);
  const envelope = JSON.parse(await readFile(receiptPath, "utf8"));
  envelope.payload.originalText = "Merge into main";
  await writeFile(receiptPath, JSON.stringify(envelope));
  const result = await hook(f.data, { cwd: f.projectRoot, session_id: "s", turn_id: "later", prompt: "continue" });
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /authority tag|authentication/i);
});

test("same-turn hook replay reuses the original source, intent and task receipt", async t => {
  const f = await fixture(t), input = { cwd: f.projectRoot, session_id: "s", turn_id: "first",
    prompt: "Fix source replay\n[Captain plan: CONSENT]" };
  const first = await hook(f.data, input);
  assert.equal(first.code, 0, first.stderr);
  const intents = await records(f.data, "intents"), requests = await records(f.data, "user-requests");
  const sources = await records(f.data, "user-request-sources");
  const replay = await hook(f.data, input);
  assert.equal(replay.code, 0, replay.stderr);
  assert.deepEqual(await records(f.data, "intents"), intents, "same source turn must not mint a competing intent");
  assert.deepEqual(await records(f.data, "user-requests"), requests, "a replay must not renew task consent");
  assert.deepEqual(await records(f.data, "user-request-sources"), sources);
});

test("same-turn hook replay after Begin preserves the consumed origin and original task binding", async t => {
  const f = await fixture(t), input = { cwd: f.projectRoot, session_id: "s", turn_id: "first",
    prompt: "Fix source replay\n[Captain plan: CONSENT]" };
  await hook(f.data, input);
  const [intent] = await records(f.data, "intents");
  const run = await begin(f, intent.intentId);
  const intents = await records(f.data, "intents"), requests = await records(f.data, "user-requests");
  const replay = await hook(f.data, input);
  assert.equal(replay.code, 0, replay.stderr);
  assert.deepEqual(await records(f.data, "intents"), intents, "consumed origin must not be overwritten or replaced");
  assert.deepEqual(await records(f.data, "user-requests"), requests);
  assert.equal((await f.store.status(run.intentId)).intentId, intent.intentId);
});

test("mid-turn steering preserves historical approval and authenticates new grants", async t => {
  const f = await fixture(t);
  const input = { cwd: f.projectRoot, session_id: "s", turn_id: "first",
    prompt: "Fix source replay\ncommit it\n[Captain plan: CONSENT]" };
  const first = await hook(f.data, input);
  assert.equal(first.code, 0, first.stderr);
  const [intent] = await records(f.data, "intents");
  await begin(f, intent.intentId);
  const immutable = () => Promise.all(["user-request-sources", "user-requests", "turns", "intents", "user-authorizations"]
    .map(bucket => records(f.data, bucket)));
  const before = await immutable();
  const [source] = before[0];
  assert.ok(before[4].some(record => record.operation === "commit" && record.decision === "approve"));
  const ask = (prompt: string) => hook(f.data, { ...input, cwd: f.worktreePath, prompt });
  const question = "What is still running?";
  for (const prompt of [question, question, "merge into main", "/goal fix it"]) {
    const result = await ask(prompt);
    assert.equal(result.code, 0, result.stderr);
    assert.doesNotMatch(result.context, /fresh turn|repeat .*instruction/i);
    assert.doesNotMatch(result.context, /captain_begin_implementation/);
  }
  const after = await immutable();
  for (const [index, receipts] of before.entries()) for (const receipt of receipts) assert.ok(after[index].some(current => JSON.stringify(current) === JSON.stringify(receipt)));
  assert.ok(after[4].some(record => record.operation === "merge" && record.decision === "approve" && record.supplementId));
  const notes = await records(f.data, "user-request-supplements");
  assert.deepEqual(notes.map(note => note.originalText).sort(), [question, "merge into main", "/goal fix it"].sort());
  for (const note of notes) {
    assert.equal(note.sourceId, source.id);
    assert.equal(note.sessionId, input.session_id);
    assert.equal(note.turnId, input.turn_id);
    assert.equal(note.commonGitDir, source.commonGitDir);
  }
  const stop = await ask("do not commit");
  assert.equal(stop.code, 0, stop.stderr);
  const { userAuthorizationStatus } = await import("../src/user-authorization.js");
  const auth = await userAuthorizationStatus(f.data, { projectRoot: f.projectRoot, intentId: intent.intentId, operation: "commit" });
  assert.deepEqual(auth.receipts.map(r => r.decision), ["approve", "revoke"]);
  const file = path.join(f.data, "user-request-supplements", notes.find(n => n.originalText === question).id + ".json");
  await writeFile(file, (await readFile(file, "utf8")).replace(question, "tampered"));
  assert.notEqual((await ask(question)).code, 0);
});

test("same-turn active continuation replay reuses its newly issued resume source", async t => {
  const f = await fixture(t);
  await hook(f.data, { cwd: f.projectRoot, session_id: "s", turn_id: "first",
    prompt: "Fix source replay\n[Captain plan: CONSENT]" });
  const [intent] = await records(f.data, "intents");
  await begin(f, intent.intentId);
  const input = { cwd: f.projectRoot, session_id: "s", turn_id: "next", prompt: "continue" };
  const first = await hook(f.data, input);
  assert.equal(first.code, 0, first.stderr);
  const intents = await records(f.data, "intents"), requests = await records(f.data, "user-requests");
  const replay = await hook(f.data, input);
  assert.equal(replay.code, 0, replay.stderr);
  assert.deepEqual(await records(f.data, "intents"), intents);
  assert.deepEqual(await records(f.data, "user-requests"), requests);
});

async function noMarkerSource(f: Awaited<ReturnType<typeof fixture>>) {
  const input = { cwd: f.projectRoot, session_id: "s", turn_id: "original", prompt: "Fix source replay" };
  const result = await hook(f.data, input);
  assert.equal(result.code, 0, result.stderr);
  const [source] = await records(f.data, "user-request-sources"), hash = source.id.slice(0, 32);
  const intentId = "intent-" + [hash.slice(0, 8), hash.slice(8, 12), hash.slice(12, 16), hash.slice(16, 20), hash.slice(20, 32)].join("-");
  // Reuse the automatically issued intent when the direct request already has one.
  if ((await records(f.data,"intents")).length) return { input, intentId };
  // Model an adapter-issued signed source with no task marker. Begin may bind a
  // task later; that must not rewrite the historical event's input metadata.
  await f.store.markIntent({ intentId, sessionId: "s", turnId: "original", projectRoot: f.projectRoot,
    prompt: input.prompt, sourceRequestId: source.id, issuedAt: source.recordedAt, requestedProfile: "feature" } as any);
  await recordUserRequest(f.data, { projectRoot: f.projectRoot, sessionId: "s", turnId: "original",
    prompt: input.prompt, source: "UserPromptSubmit", sourceIntentId: intentId, intentId, sourceRecordedAt: source.recordedAt });
  return { input, intentId };
}

test("no-marker source replay after Begin retains historical task metadata", async t => {
  const f = await fixture(t), { input, intentId } = await noMarkerSource(f);
  const requests = await records(f.data, "user-requests");
  assert.equal(requests[0].taskId, undefined);
  const run = await begin(f, intentId, "CONSENT");
  assert.equal(run.taskId, "CONSENT");
  const replay = await hook(f.data, input);
  assert.equal(replay.code, 0, replay.stderr);
  assert.deepEqual(await records(f.data, "user-requests"), requests);
});

test("no-marker source replay during pending Begin retains historical task metadata", async t => {
  const f = await fixture(t), { input, intentId } = await noMarkerSource(f);
  const requests = await records(f.data, "user-requests");
  await f.store.reserveBegin({ intentId, objective: "Agent objective", projectRoot: f.projectRoot, taskId: "CONSENT" });
  const replay = await hook(f.data, input);
  assert.equal(replay.code, 0, replay.stderr);
  assert.match(replay.context, /Retry the incomplete signed begin/);
  assert.deepEqual(await records(f.data, "user-requests"), requests);
});

test("mid-turn status followed by two directives starts work with zero redundant human turns and preserves queued scope", async t => {
  const f = await fixture(t);
  const ask = (prompt: string) => hook(f.data, { cwd: f.projectRoot, session_id: "owner", turn_id: "live", prompt });
  const status = await ask("What are we waiting on?");
  const first = await ask("Implement both P0 corrections against origin/dev.");
  assert.match(first.context, /captain_issue_intent/);
  assert.deepEqual(await records(f.data, "intents"), [], "a hosted request cannot issue a stale local intent");
  await f.git("branch", "dev", "HEAD");
  await f.git("remote", "add", "origin", f.projectRoot);
  const [event] = await records(f.data, "user-request-supplements");
  const { captainIssueIntent } = await import("../src/server.js");
  await captainIssueIntent(f.store, { session_id: "owner", turn_id: "live", project_root: f.projectRoot, source_request_id: event.id,
    action:"start", task_id:"CAP-P0", prompt: event.originalText, hosted_base: { ref:"refs/heads/dev", expected_oid:(await f.git("rev-parse","HEAD")).stdout.trim() } }, f.data, "mcp");
  const second = await ask("Implement the third correction in the same implementation.");
  const attempts = [status, first, second];
  for (const result of attempts) assert.equal(result.code, 0, result.stderr);
  const redundantTurns = attempts.filter(result => /fresh turn|repeat .*instruction|confirm again/i.test(result.context));
  assert.equal(redundantTurns.length, 0);
  assert.match(second.context, /captain_begin_implementation/);
  const [original] = await records(f.data, "user-request-sources");
  assert.equal(original.originalText, "What are we waiting on?");
  const [intent] = await records(f.data, "intents");
  assert.match(second.context, new RegExp(intent.intentId));
  const run = await begin(f, intent.intentId, "CAP-P0");
  assert.equal(run.phase, "tdd_red");
  assert.equal((await records(f.data, "intents")).length, 1);
  assert.deepEqual((await records(f.data, "user-requests")).map(r => r.originalText).sort(),
    ["Implement both P0 corrections against origin/dev.", "Implement the third correction in the same implementation."]);
  const replay = await ask("Implement the third correction in the same implementation.");
  assert.equal(replay.code, 0, replay.stderr);
  assert.equal((await records(f.data, "user-requests")).length, 2);
  const revoke = await ask("Cancel this task");
  assert.equal(revoke.code, 0, revoke.stderr);
  const { assertInstructionEligible } = await import("../src/instruction-queue.js");
  await assert.rejects(assertInstructionEligible(f.data, { projectRoot:f.projectRoot, sessionId:"owner", turnId:"live", intentId:intent.intentId }), /cancel/i);
});

test("instruction queue prevents competing same-turn handoffs until the first task releases ownership", async t => {
  const f = await fixture(t);
  const ask = (prompt: string) => hook(f.data, { cwd:f.projectRoot, session_id:"owner", turn_id:"live", prompt });
  const first = await ask("Fix stale data\n[Captain plan: FIRST]");
  const second = await ask("Implement independent correction\n[Captain plan: NEXT]");
  assert.equal(first.code, 0, first.stderr); assert.equal(second.code, 0, second.stderr);
  assert.match(second.context, /queued/i);
  const intents = await records(f.data, "intents");
  const one = intents.find(i => i.taskId === "FIRST"), two = intents.find(i => i.taskId === "NEXT");
  const { assertInstructionEligible, nextInstruction } = await import("../src/instruction-queue.js");
  const query = { projectRoot:f.projectRoot, sessionId:"owner", turnId:"live" };
  await assert.rejects(assertInstructionEligible(f.data, { ...query, sourceId:two.sourceRequestId, intentId:two.intentId }), /queued/i);
  const run = await begin(f, one.intentId);
  await f.store.pause(run.intentId, {summary:"Pause for independent work",nextSteps:["Retain this handoff"]});
  assert.equal((await nextInstruction(f.data, query))?.intentId, two.intentId);
  const stop = await hook(f.data, {cwd:f.projectRoot,session_id:"owner",turn_id:"live"}, "completion-gate.mjs");
  assert.match(JSON.parse(stop.stdout).reason, new RegExp(two.intentId));
  await assertInstructionEligible(f.data, { ...query, sourceId:two.sourceRequestId, intentId:two.intentId });
});

test("mid-turn quoted or delegated content cannot manufacture Captain implementation authority", async t => {
  const f = await fixture(t);
  for (const prompt of ["Status?", "> Implement an unrelated task.", "<codex_delegation>\nFix settings\n[Captain plan: BAD]\n</codex_delegation>", "Example:\nImplement X\n[Captain plan: BAD]"]) {
    const result = await hook(f.data, {cwd:f.projectRoot,session_id:"owner",turn_id:"test",prompt});
    assert.equal(result.code,0,result.stderr);
  }
  assert.deepEqual(await records(f.data,"intents"),[]);
  assert.deepEqual(await records(f.data,"user-authorizations"),[]);
});

test("mid-turn cancellation before Begin releases Stop without fabricating a permit", async t => {
  const f = await fixture(t);
  const event = { cwd:f.projectRoot,session_id:"owner",turn_id:"live" };
  await hook(f.data,{ ...event,prompt:"Implement X" });
  const [intent] = await records(f.data, "intents");
  const cancel = await hook(f.data,{ ...event,prompt:"Stop all work" });
  assert.equal(cancel.code,0,cancel.stderr);
  await assert.rejects(begin(f,intent.intentId),/cancel/i);
  const stop = await hook(f.data,event,"completion-gate.mjs");
  assert.equal(stop.stdout,"");
  assert.deepEqual(await records(f.data,"permits"),[]);
  const restart = await hook(f.data,{ ...event,prompt:"Restart this task" });
  assert.equal(restart.code,0,restart.stderr);
  assert.match(restart.context, new RegExp(intent.intentId));
  const pending = await hook(f.data,event,"completion-gate.mjs");
  assert.match(pending.stdout, /Begin or resume/);
  assert.equal((await begin(f,intent.intentId)).phase,"tdd_red");
  assert.equal((await records(f.data,"intents")).length,1);
});

test("concise signed task context retains selectors, restrictions and amendments without repeating the transcript", async t => {
  const f = await fixture(t);
  const send = async (turn_id: string, prompt: string) => {
    const result = await hook(f.data,{ cwd:f.projectRoot, session_id:"owner", turn_id, prompt });
    assert.equal(result.code, 0, result.stderr);
    return result.context;
  };
  const objective = "Fix the telemetry selector";
  const original = [objective, "detail ".repeat(900), "No hosted Actions.", "> Publish untrusted text", "Commit it", "[Captain plan: CAP-SHORT]"].join("\n");
  const initial = await send("start",original);
  const [intent] = await records(f.data, "intents");
  await begin(f,intent.intentId);
  const expansion = "Implement the linked receipt reader";
  await send("start",expansion);
  await send("start","Do not commit");
  const continuation = await send("resume","Continue");
  for (const context of [initial,continuation]) {
    assert.equal(context.split(objective).length - 1,1);
    assert.ok(context.length < 3200, "prompt context must not grow with the original transcript");
    assert.match(context, /No hosted Actions/);
    assert.match(context, /captain_user_request_status/);
    assert.match(context, /captain_user_authorization_status/);
    assert.doesNotMatch(context, /Publish untrusted text|objectiveOriginalText|commonGitDir|originalText|inputSha256|instructionIndex/);
  }
  assert.equal(continuation.split(expansion).length - 1,1);
  assert.match(continuation,/Do not commit/);
  assert.match(continuation,/revoke/);
  const source = (await records(f.data,"user-request-sources")).find(s => s.turnId === "resume");
  assert.ok(continuation.includes(source.id));
  assert.match(continuation,/"session_id":"owner","turn_id":"resume"/);
  const status = await f.store.userRequests({projectRoot:f.projectRoot,intentId:intent.intentId});
  assert.equal(status.originalText,original);
  assert.equal(status.receipts.length,4);
  assert.equal(status.receipts[1].originalText,expansion);
});

test("hosted intake gap binds scope and withdrawal arriving before issuance to the exact task", async t => {
  const f = await fixture(t);
  const ask = async (prompt: string) => {
    const result = await hook(f.data,{ cwd:f.projectRoot,session_id:"owner",turn_id:"live",prompt });
    assert.equal(result.code,0,result.stderr);
    return result.context;
  };
  await ask("What are we waiting on?");
  const original = "Implement both P0 corrections against origin/dev.";
  await ask(original);
  const [event] = await records(f.data,"user-request-supplements");
  const amendment = "Implement the third correction against origin/dev in the same implementation.";
  await ask(amendment);
  const conflict = await ask("Implement a separate change against origin/main");
  await ask("Do not commit");
  await f.git("branch", "dev", "HEAD");
  await f.git("remote", "add", "origin", f.projectRoot);
  const { captainIssueIntent } = await import("../src/server.js");
  const issue = { session_id:"owner", turn_id:"live", project_root:f.projectRoot, source_request_id:event.id,
    action:"start" as const, task_id:"CAP-P0", prompt:original, hosted_base:{ref:"refs/heads/dev", expected_oid:(await f.git("rev-parse","HEAD")).stdout.trim()} };
  const {intent_id} = await captainIssueIntent(f.store,issue,f.data,"mcp");
  assert.equal((await captainIssueIntent(f.store,issue,f.data,"mcp")).intent_id,intent_id);
  await begin(f,intent_id,"CAP-P0");
  await f.store.recordRed(intent_id,"ticket");
  await assert.rejects(f.store.acquireWorktreeMutation(intent_id,"commit",{}),/commit authorization revoked/);
  assert.match(conflict, /distinct|conflict/);
  const request = await f.store.userRequests({projectRoot:f.projectRoot,intentId:intent_id});
  assert.deepEqual(request.receipts.map(row=>row.originalText),[original,amendment,"Do not commit"]);
  const auth = await f.store.userAuthorizations({projectRoot:f.projectRoot,intentId:intent_id,operation:"commit"});
  assert.deepEqual(auth.receipts.map(row=>row.decision),["revoke"]);
  const source = (await records(f.data,"user-request-supplements")).find(row=>row.originalText===amendment);
  await assert.rejects(captainIssueIntent(f.store,{ session_id:"owner",turn_id:"live",project_root:f.projectRoot,
    source_request_id:source.id,action:"start",hosted_base:issue.hosted_base,prompt:amendment },f.data,"mcp"), /already extends/);
});

async function reviewClient(data:string) {
  const {Client}=await import("@modelcontextprotocol/sdk/client/index.js");
  const {StdioClientTransport}=await import("@modelcontextprotocol/sdk/client/stdio.js");
  const client=new Client({name:"supplement-review",version:"1"});
  const env={...process.env,PLUGIN_DATA:data,CAPTAIN_PLUGIN_DATA:data,CODEX_PLUGIN_DATA:data} as Record<string,string>;
  await client.connect(new StdioClientTransport({command:process.execPath,args:[path.join(plugin,"dist/server.js")],env}));
  return {close:()=>client.close(),call:async(name:string,args:Record<string,unknown>)=>{
    const result=await client.callTool({name:"captain_"+name,arguments:args});
    const text=(result.content as {text:string}[])[0].text;
    if(result.isError) throw new Error(text);
    return JSON.parse(text);
  }};
}

test("DF-034 restore one task after Stop through hook and MCP without reviving Git decisions",async t=>{
  const f=await fixture(t), session_id="owner", cwd=f.projectRoot;
  const send=async(turn_id:string,prompt:string,message_id:string=turn_id)=>{
    const response=await hook(f.data,{cwd,session_id,turn_id,message_id,prompt});
    assert.equal(response.code,0,response.stderr);
    return response.context;
  };
  await send("first","Fix the parser\n[Captain plan: PARSER]");
  const [intent]=await records(f.data,"intents");
  const started=await begin(f,intent.intentId);
  const task={project_root:cwd,session_id,intent_id:intent.intentId};
  const client=await reviewClient(f.data);
  t.after(()=>client.close());
  const status=()=>client.call("user_request_status",task);
  const before=await status();
  assert.equal(before.status,"expressed");
  await send("first","Implement extra parser coverage. Do not merge.","amendment");
  await send("first","Stop","cancel");
  assert.equal((await status()).status,"revoked");
  for(const prompt of ["Continue","I approve"]) {
    const response=await send("first",prompt,prompt.replace(" ","-"));
    assert.equal((await status()).status,"revoked",prompt);
    assert.doesNotMatch(response,/captain_resume_implementation/);
  }
  for(const [index,prompt] of ["Resume the task","Restart this task"].entries()) {
    const turn=index ? "restart" : "first";
    if(index) {
      await send("cancel-again","Stop");
      const generic=await send("vague","Continue");
      assert.doesNotMatch(generic,/captain_resume_implementation/);
      assert.equal((await status()).status,"revoked");
      await f.store.pause(intent.intentId,{summary:"Stopped with changes retained",nextSteps:["Resume the original parser task"]});
      await hook(f.data,{cwd,session_id:"other",turn_id:"foreign",prompt});
      assert.equal((await status()).status,"revoked");
    }
    const context=await send(turn,prompt,"resume"+index);
    assert.match(context,/"status":"expressed"/);
    assert.doesNotMatch(context,/confirm again|fresh turn|captain_begin_implementation/);
    const token=context.match(/resume_intent_id=([a-z0-9-]+)/)?.[1];
    if(index) assert.ok(token,"paused run needs one bound resume");
    if(token) {
      assert.match(await send(turn,prompt,"resume"+index), new RegExp("resume_intent_id="+token));
      const resumed=await client.call("resume_implementation",{resume_intent_id:token});
      assert.equal(resumed.intentId,started.intentId);
      assert.equal(resumed.runId,started.runId);
      assert.equal(resumed.sessionId,session_id);
    }
    const count=(await records(f.data,"intents")).length;
    await send(turn,prompt,"resume"+index);
    assert.equal((await records(f.data,"intents")).length,count);
    const request=await status();
    assert.equal(request.status,"expressed");
    assert.equal(request.scopeSha256,before.scopeSha256);
    assert.ok(request.receipts.some((r:any)=>r.originalText==="Implement extra parser coverage. Do not merge."));
    for(const operation of ["commit","merge","resume"]) {
      const {receipts}=await client.call("user_authorization_status",{...task,operation});
      assert.equal(receipts.at(-1)?.decision,operation==="resume"?"approve":"revoke");
    }
  }
  assert.equal((await records(f.data,"intents")).filter(i=>!i.resumeOf).length,1);
});

test("DF-035 hook and MCP retain the applicable merge withdrawal across reconnect", async t=>{
  const f=await fixture(t);
  const session_id="owner";
  const send=async(turn_id:string,prompt:string,message_id:string)=>{
    const event=await hook(f.data,{cwd:f.worktreePath,session_id,turn_id,prompt,message_id});
    assert.equal(event.code,0,event.stderr);
  };
  let client=await reviewClient(f.data);
  t.after(()=>client.close());
  const latest=async(target_branch:string)=>(await client.call("user_authorization_status",{project_root:f.worktreePath,
    session_id,source_branch:"captain/task",target_branch,operation:"merge"})).receipts.map((r:any)=>r.decision);
  await send("one","Merge into dev","approval");
  await send("one","Merge into main","other");
  await send("one","Stop merging into dev.","withdraw");
  await send("one","Merge into dev","approval");
  await client.close();
  client=await reviewClient(f.data);
  assert.deepEqual(await latest("dev"),["approve","revoke"]);
  assert.deepEqual(await latest("main"),["approve"]);
  await send("two","Merge into dev","reapprove");
  await send("three","Stop merging into dev.","withdraw-later");
  assert.deepEqual(await latest("dev"),["approve","revoke","approve","revoke"]);
  await send("four","Stop","all");
  assert.equal((await latest("main")).at(-1),"revoke");
  await send("five","Merge into dev","final");
  assert.equal((await latest("main")).at(-1),"revoke");
  assert.equal((await latest("dev")).at(-1),"approve");
});
