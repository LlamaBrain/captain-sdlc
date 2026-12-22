import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { LifecycleStore } from "../src/lifecycle.js";
import { captainCommit, captainResume } from "../src/server.js";
import { applyPreparedCommit, assertWorktreeBinding, commitAtomic, commitEvidence, git, gitRaw, reconcilePreparedCommit, sourceState } from "../src/workspace.js";

const author = ["-c", "user.name=Captain Fixture", "-c", "user.email=captain@example.invalid"];
const cleanPolicy = { profile: "feature" as const, visualRequired: false, commands: { ticket: "ticket" }, redGate: { expectedExitCodes: [1], outputPattern: "ticket" } };
const runner = async () => ({ exitCode: 1, stdout: "ticket", stderr: "" });

async function fixture(t: TestContext) {
  const top = await mkdtemp(path.join(tmpdir(), "captain-prepared-commit-"));
  t.after(() => rm(top, { recursive: true, force: true }));
  const root = path.join(top, "repo"), worktree = path.join(root, ".captain-sdlc", "worktrees", "implementation"), data = path.join(top, "authority");
  const branch = "captain/implementation";
  await git(["init", "-b", "main", root], top);
  await git(["config", "user.name", "Captain Fixture"], root);
  await git(["config", "user.email", "captain@example.invalid"], root);
  await git(["config", "core.autocrlf", "false"], root);
  await mkdir(path.join(root, ".captain-sdlc"));
  await writeFile(path.join(root, ".gitignore"), ".captain-sdlc/worktrees/\n");
  await writeFile(path.join(root, ".captain-sdlc", "codex-policy.json"), JSON.stringify({
    profile: "feature", visualRequired: false,
    commands: { build: "node --version", ticket: "node --version", "feature-smoke": "node --version", "affected-regression": "node --version" },
  }));
  await writeFile(path.join(root, "VERSION"), "1.0.0\n");
  await writeFile(path.join(root, "CHANGELOG.md"), "# Changelog\n");
  await writeFile(path.join(root, "product.txt"), "initial\n");
  await writeFile(path.join(root, "texture.bin"), Buffer.from([0, 1, 2, 3]));
  await git(["add", "."], root);
  await git([...author, "commit", "-m", "fixture baseline"], root);
  const baseHead = await git(["rev-parse", "HEAD"], root);
  await git(["worktree", "add", "-b", branch, worktree], root);
  const binding = await assertWorktreeBinding(worktree);
  const store = new LifecycleStore(data, runner, sourceState);
  await store.markIntent({ intentId: "fixture-task", sessionId: "session-one", turnId: "start", projectRoot: root, prompt: "Resume and checkpoint the fixture task" });
  await store.begin({ intentId: "fixture-task", objective: "Checkpoint the fixture task", projectRoot: root, worktreePath: worktree, baseHead, branch, commonGitDir: binding.commonGitDir, gitDir: binding.gitDir, policy: cleanPolicy });
  await store.recordRed("fixture-task", "ticket");
  const request = (version: string, final: boolean) => ({
    intent_id: "fixture-task",
    paths: ["product.txt", "VERSION", "CHANGELOG.md"],
    subject: `fix(test): phase ${version} (v${version})`,
    final,
  });
  async function edit(version: string) {
    await writeFile(path.join(worktree, "product.txt"), `product phase ${version}\n`);
    await writeFile(path.join(worktree, "VERSION"), `${version}\n`);
    await writeFile(path.join(worktree, "CHANGELOG.md"), `# Changelog\n\n## ${version}\n- Fixture phase\n`);
  }
  return { top, root, worktree, data, branch, baseHead, store, request, edit };
}

function interruptAfterRef(action: () => Promise<void>) {
  return {
    applyPreparedCommit, assertWorktreeBinding, commitEvidence, reconcilePreparedCommit,
    commitAtomic: async (...args: Parameters<typeof commitAtomic>) => {
      args[13] = action;
      return commitAtomic(...args);
    },
  };
}

async function snapshot(worktree: string) {
  const current = (...args: string[]) => gitRaw(["--no-optional-locks", ...args], worktree);
  const index = await git(["rev-parse", "--path-format=absolute", "--git-path", "index"], worktree);
  return Promise.all([
    current("rev-parse", "HEAD"),
    current("show-ref"),
    current("ls-files", "-s", "-z"),
    current("diff", "--cached", "--binary"),
    current("diff", "--binary"),
    readFile(index),
    readFile(path.join(worktree, "unrelated.bin")),
  ]);
}

async function mcp(data: string) {
  const cwd = path.resolve(import.meta.dirname, "..");
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["--import", "tsx", path.join(cwd, "src", "server.ts")],
    env: { CAPTAIN_PLUGIN_DATA: data },
    cwd,
  });
  const client = new Client({ name: "captain-prepared-commit-fixture", version: "1" });
  await client.connect(transport);
  return client;
}

test("the exact prepared retry accounts for A with a failed clean check and preserves staged, unstaged, and untracked bytes", async t => {
  const f = await fixture(t), checkpoint = f.request("1.0.1", true);
  await writeFile(path.join(f.worktree, "product.txt"), "previous unrelated stash\n");
  await git(["stash", "push", "-m", "existing fixture stash"], f.worktree);
  await f.edit("1.0.1");
  await assert.rejects(() => captainCommit(f.store, checkpoint, interruptAfterRef(async () => {
    await writeFile(path.join(f.worktree, "product.txt"), "later staged bytes\n");
    await git(["add", "product.txt"], f.worktree);
    await writeFile(path.join(f.worktree, "product.txt"), "later unstaged bytes\n");
    await writeFile(path.join(f.worktree, "texture.bin"), Buffer.from([0, 3, 4, 5]));
    await git(["add", "texture.bin"], f.worktree);
    await writeFile(path.join(f.worktree, "texture.bin"), Buffer.from([0, 5, 6, 7]));
    await writeFile(path.join(f.worktree, "unrelated.bin"), Buffer.from([0, 255, 2, 7]));
  })), /clean=false/);
  const originalRun = await f.store.status("fixture-task");
  const a = await git(["rev-parse", "HEAD"], f.worktree);
  assert.equal(originalRun.preparedCommit?.candidate, a);
  const before = await snapshot(f.worktree);
  const bare = path.join(f.top, "independent-publication.git");
  await git(["init", "--bare", bare], f.top);
  await git(["push", bare, `HEAD:refs/heads/${f.branch}`], f.worktree);
  assert.equal(await git(["rev-parse", `refs/heads/${f.branch}`], bare), a);
  const client = await mcp(f.data);
  let recovered: any;
  try {
    assert.ok((await client.listTools()).tools.some(tool => tool.name === "captain_commit"));
    const status = await client.callTool({ name: "captain_status", arguments: { intent_id: checkpoint.intent_id } });
    assert.equal((status.structuredContent as any).commit_recovery.git_write_observed, true);
    const refused = await client.callTool({ name: "captain_commit", arguments: f.request("1.0.2", true) });
    assert.equal(refused.isError, true);
    const blocked = (refused.structuredContent as any).commit_recovery;
    assert.equal(blocked.candidate, a);
    assert.equal(blocked.transaction, "prepared");
    assert.equal(blocked.original_clean_check, "failed");
    assert.deepEqual(blocked.next_action.arguments, checkpoint);
    const response = await client.callTool({ name: "captain_commit", arguments: checkpoint });
    assert.equal(response.isError, true);
    recovered = response.structuredContent;
    assert.equal(recovered.commit_recovery.transaction, "git_write_accounted");
    assert.equal(recovered.commit_recovery.closeout_eligible, false);
    assert.deepEqual(recovered.commit_recovery.pending_changes.staged.map((item: any) => item.path), ["product.txt", "texture.bin"]);
    assert.deepEqual(recovered.commit_recovery.pending_changes.unstaged.map((item: any) => item.path), ["product.txt", "texture.bin"]);
    assert.deepEqual(recovered.commit_recovery.pending_changes.untracked, ["unrelated.bin"]);
    t.diagnostic(JSON.stringify({ before: blocked, after: recovered.commit_recovery }));
    const merge = await client.callTool({ name: "captain_merge_prep", arguments: {
      source_worktree: f.worktree, target_worktree: f.root, target_branch: "main", session_id: "session-one",
    } });
    assert.equal(merge.isError, true);
    assert.match(JSON.stringify(merge.content), /outstanding clean commit gate/);
  } finally { await client.close(); }
  assert.equal(recovered.phase, "implement");
  assert.equal(recovered.preparedCommit, undefined);
  assert.ok(recovered.evidence.some(item => item.kind === "prepared_commit_clean_check" && item.result === "failed" && item.candidate === a));
  assert.ok(recovered.evidence.some(item => item.kind === "dirty_prepared_commit_recovered" && item.candidate === a && item.originalCleanCheck === "failed"));
  assert.deepEqual(await snapshot(f.worktree), before);
  const restarted = new LifecycleStore(f.data, runner, sourceState);
  const repeat = await captainCommit(restarted, checkpoint);
  assert.equal(repeat.revision, recovered.revision);
  assert.equal((await readdir(path.join(f.data, "commit-outcomes"))).length, 1);
  await assert.rejects(() => restarted.prove("fixture-task"), /prove phase/);
});

test("ordinary resume accounts for a legacy preparation interrupted after A, then the authorized B commits normally", async t => {
  const f = await fixture(t), checkpoint = f.request("1.0.1", false);
  await f.edit("1.0.1");
  await assert.rejects(() => captainCommit(f.store, checkpoint, interruptAfterRef(async () => {
    throw new Error("fixture crash immediately after ref update");
  })), /fixture crash/);
  const a = await git(["rev-parse", "HEAD"], f.worktree);
  await f.edit("1.0.2");
  await f.store.pause("fixture-task", { summary: "Retain the pending checkpoint", nextSteps: ["Continue fixture phase"] });
  const restarted = new LifecycleStore(f.data, runner, sourceState);
  await restarted.markIntent({ intentId: "resume", resumeOf: "fixture-task", sessionId: "session-two", turnId: "continue", projectRoot: f.root, prompt: "Resume the fixture task" });
  const client = await mcp(f.data);
  let resumed: any;
  try {
    const response = await client.callTool({ name: "captain_resume_implementation", arguments: { resume_intent_id: "resume" } });
    assert.equal(response.isError, undefined);
    resumed = response.structuredContent;
    assert.equal(resumed.commit_recovery.transaction, "git_write_accounted");
    assert.equal(resumed.commit_recovery.original_clean_check, "unobserved");
  } finally { await client.close(); }
  assert.equal(resumed.preparedCommit, undefined);
  assert.ok(resumed.evidence.some(item => item.kind === "dirty_prepared_commit_recovered" && item.candidate === a && item.originalCleanCheck === "unobserved"));
  const repeated = await captainResume(new LifecycleStore(f.data, runner, sourceState), "resume");
  assert.equal(repeated.revision, resumed.revision);
  const b = await captainCommit(restarted, f.request("1.0.2", true));
  assert.equal(b.phase, "prove");
  assert.equal(await git(["rev-parse", "HEAD^"], f.worktree), a);
  assert.equal(await git(["rev-list", "--count", `${f.baseHead}..HEAD`], f.worktree), "2");
  assert.equal(await git(["status", "--porcelain"], f.worktree), "");
  assert.equal((await readdir(path.join(f.data, "commit-outcomes"))).length, 2);
  assert.ok(b.evidence.some(item => item.kind === "dirty_prepared_commit_recovered" && item.candidate === a && item.originalCleanCheck === "unobserved"));
});

test("unexpected HEAD and missing clean evidence cannot adopt another commit or apply the original request again", async t => {
  const f = await fixture(t), checkpoint = f.request("1.0.1", false);
  await f.edit("1.0.1");
  await assert.rejects(() => captainCommit(f.store, checkpoint, interruptAfterRef(async () => {
    throw new Error("fixture interruption");
  })), /fixture interruption/);
  const a = await git(["rev-parse", "HEAD"], f.worktree);
  const tree = await git(["rev-parse", "HEAD^{tree}"], f.worktree);
  const other = await git(["commit-tree", tree, "-p", f.baseHead, "-m", checkpoint.subject, "-m", "different commit with the same subject and tree"], f.worktree);
  await git(["update-ref", `refs/heads/${f.branch}`, other, a], f.worktree);
  await assert.rejects(() => captainCommit(f.store, checkpoint), /outside the signed transition/);
  assert.equal((await f.store.status(checkpoint.intent_id)).preparedCommit?.candidate, a);
  assert.equal(await git(["rev-parse", "HEAD"], f.worktree), other);
  await git(["update-ref", `refs/heads/${f.branch}`, a, other], f.worktree);
  await git(["config", "status.showUntrackedFiles", "no"], f.worktree);
  await writeFile(path.join(f.worktree, "unrelated.bin"), Buffer.from([0, 255, 2, 7]));
  const restarted = () => new LifecycleStore(f.data, runner, sourceState);
  const attempts = await Promise.allSettled([captainCommit(restarted(), checkpoint), captainCommit(restarted(), checkpoint)]);
  assert.ok(attempts.some(result => result.status === "fulfilled"), JSON.stringify(attempts));
  const receipt = await captainCommit(restarted(), checkpoint);
  assert.equal(receipt.accountedCommit?.head, a);
  assert.equal(receipt.evidence.filter(item => item.kind === "dirty_prepared_commit_recovered").length, 1);
  assert.deepEqual(receipt.evidence.find(item => item.kind === "dirty_prepared_commit_recovered")?.pending,
    { staged: [], unstaged: [], untracked: ["unrelated.bin"] });
  assert.equal((await readdir(path.join(f.data, "commit-outcomes"))).length, 1);
});

test("preflight blocks residual work and exact replay returns the clean receipt after an interrupted final acknowledgment", async t => {
  const f = await fixture(t), checkpoint = f.request("1.0.1", true);
  await f.edit("1.0.1");
  const unrelated = path.join(f.worktree, "unrelated.bin");
  await writeFile(unrelated, Buffer.from([0, 255, 2, 7]));
  await assert.rejects(() => captainCommit(f.store, checkpoint), /preflight found edits outside the staged selection/);
  assert.equal(await git(["rev-parse", "HEAD"], f.worktree), f.baseHead);
  assert.equal((await f.store.status(checkpoint.intent_id)).preparedCommit, undefined);
  assert.deepEqual(await readFile(unrelated), Buffer.from([0, 255, 2, 7]));
  // The fixture owner explicitly adds the fourth path to the selected scope.
  const expanded = { ...checkpoint, paths: [...checkpoint.paths, "unrelated.bin"] };
  const crashed = new LifecycleStore(f.data, runner, sourceState, {
    afterRunRevision: async run => {
      if (run.evidence.at(-1)?.kind === "commit_operation_finalized") throw new Error("fixture lost the client acknowledgment");
    },
  });
  await assert.rejects(() => captainCommit(crashed, expanded), /lost the client acknowledgment/);
  const first = await f.store.status(expanded.intent_id);
  assert.equal(first.phase, "prove");
  assert.equal(first.preparedCommit, undefined);
  const recovered = await captainCommit(new LifecycleStore(f.data, runner, sourceState), expanded);
  assert.equal(recovered.revision, first.revision);
  assert.equal(await git(["rev-list", "--count", `${f.baseHead}..HEAD`], f.worktree), "1");
  assert.equal(await git(["status", "--porcelain"], f.worktree), "");
  assert.equal((await readdir(path.join(f.data, "commit-outcomes"))).length, 1);
});

test("the first signed intermediate commit preserves unrelated staged, unstaged, and untracked bytes", async t => {
  const f = await fixture(t), checkpoint = f.request("1.0.1", false);
  const texture = path.join(f.worktree, "texture.bin");
  await writeFile(texture, Buffer.from([1, 4, 6, 8]));
  await git(["add", "texture.bin"], f.worktree);
  await writeFile(texture, Buffer.from([2, 5, 7, 9]));
  const unrelated = path.join(f.worktree, "unrelated.bin");
  await writeFile(unrelated, Buffer.from([255, 0, 11]));
  const patch = ["--no-optional-locks", "diff", "--binary"];
  const staged = await gitRaw([...patch, "--cached", "--", "texture.bin"], f.worktree);
  const unstaged = await gitRaw([...patch, "--", "texture.bin"], f.worktree);
  await f.edit("1.0.1");

  const client = await mcp(f.data);
  let result: Awaited<ReturnType<typeof captainCommit>>;
  try {
    const response = await client.callTool({ name: "captain_commit", arguments: checkpoint });
    assert.equal(response.isError, undefined, JSON.stringify(response.content));
    result = response.structuredContent as typeof result;
  } finally {
    await client.close();
  }
  const head = await git(["rev-parse", "HEAD"], f.worktree);
  assert.notEqual(head, f.baseHead);
  assert.equal(result.phase, "implement");
  assert.equal(result.preparedCommit, undefined);
  assert.equal(result.commitOperation, undefined);
  assert.equal(result.evidence.find(item => item.kind === "phase_commit")?.clean, false);
  assert.equal(await git(["rev-parse", "HEAD:texture.bin"], f.worktree),
    await git(["rev-parse", f.baseHead + ":texture.bin"], f.worktree));
  assert.equal(await gitRaw([...patch, "--cached", "--", "texture.bin"], f.worktree), staged);
  assert.equal(await gitRaw([...patch, "--", "texture.bin"], f.worktree), unstaged);
  assert.deepEqual(await readFile(unrelated), Buffer.from([255, 0, 11]));
  assert.equal(await git(["status", "--porcelain"], f.worktree), "MM texture.bin\n?? unrelated.bin");
  assert.equal((await captainCommit(f.store, checkpoint)).revision, result.revision);
  await assert.rejects(() => f.store.prove(checkpoint.intent_id), /prove phase/);
});

test("a signed intermediate commit interrupted at the ref move settles when selected changes remain committed", async t => {
  const f = await fixture(t), checkpoint = f.request("1.0.1", false);
  await f.edit("1.0.1");
  await writeFile(path.join(f.worktree, "texture.bin"), Buffer.from([4, 8, 16]));
  await writeFile(path.join(f.worktree, "unrelated.bin"), Buffer.from([255, 0, 11]));
  await assert.rejects(() => captainCommit(f.store, checkpoint, interruptAfterRef(async () => {
    throw new Error("fixture crash after intermediate ref move");
  })), /fixture crash after intermediate ref move/);
  const head = await git(["rev-parse", "HEAD"], f.worktree);
  assert.notEqual(head, f.baseHead);
  const selected = path.join(f.worktree, "product.txt");
  await writeFile(selected, "later selected change\n");
  await assert.rejects(() => captainCommit(f.store, checkpoint), /selected index or worktree paths diverged/);
  assert.equal((await f.store.status(checkpoint.intent_id)).preparedCommit?.candidate, head);
  assert.equal(await readFile(selected, "utf8"), "later selected change\n");
  await git(["update-index", "--assume-unchanged", "product.txt"], f.worktree);
  await assert.rejects(() => captainCommit(f.store, checkpoint), /hidden or unresolved selected index entries/);
  await git(["update-index", "--no-assume-unchanged", "product.txt"], f.worktree);
  await writeFile(selected, "product phase 1.0.1\n");
  // Refresh the fixture-owned index after rewriting the restored file so
  // the snapshot measures recovery, including raw index bytes.
  await git(["status", "--porcelain"], f.worktree);
  const before = await snapshot(f.worktree);
  const result = await captainCommit(new LifecycleStore(f.data, runner, sourceState), checkpoint);
  assert.equal(result.phase, "implement");
  assert.equal(result.preparedCommit, undefined);
  assert.equal(result.evidence.find(item => item.kind === "phase_commit")?.clean, false);
  assert.deepEqual(await snapshot(f.worktree), before);
});

test("a signed intermediate preparation can resume before the ref move with unrelated staged work", async t => {
  const f = await fixture(t), checkpoint = f.request("1.0.1", false);
  await f.edit("1.0.1");
  await writeFile(path.join(f.worktree, "texture.bin"), Buffer.from([12, 1, 4]));
  await git(["add", "texture.bin"], f.worktree);
  const crashed = new LifecycleStore(f.data, runner, sourceState, {
    afterRunRevision: async run => {
      if (run.evidence.at(-1)?.kind === "commit_prepared") throw new Error("fixture stopped before ref move");
    },
  });
  await assert.rejects(() => captainCommit(crashed, checkpoint), /stopped before ref move/);
  const prepared = (await f.store.status(checkpoint.intent_id)).preparedCommit;
  assert.ok(prepared);
  assert.equal(await git(["rev-parse", "HEAD"], f.worktree), f.baseHead);

  const result = await captainCommit(new LifecycleStore(f.data, runner, sourceState), checkpoint);
  assert.equal(result.committedState?.head, prepared.candidate);
  assert.equal(result.phase, "implement");
  assert.equal(result.preparedCommit, undefined);
  assert.equal(await git(["status", "--porcelain"], f.worktree), "M  texture.bin");
});
