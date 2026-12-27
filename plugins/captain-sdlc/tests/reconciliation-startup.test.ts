import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { LifecycleStore } from "../src/lifecycle.js";
import { captainBegin, captainIssueIntent } from "../src/server.js";
import { ensureWorktree, git, repositoryIdentity } from "../src/workspace.js";

test("Begin reports an existing pre-worktree task and a checkout-free branch without claiming either", async t => {
  const folder = await realpath(await mkdtemp(path.join(tmpdir(), "captain-continuity-")));
  t.after(async () => {
    assert.equal(path.dirname(folder), await realpath(tmpdir()));
    assert.ok(path.basename(folder).startsWith("captain-continuity-"));
    await rm(folder, { recursive: true });
  });
  const data = path.join(folder, "authority");
  await git(["init", "-b", "dev"], folder);
  await writeFile(path.join(folder, "base.txt"), "Synthetic repository\n");
  await git(["add", "base.txt"], folder);
  await git(["-c", "user.name=Captain Test", "-c", "user.email=fixture@example.invalid", "commit", "-m", "seed"], folder);
  await git(["switch", "-c", "forgotten-legacy"], folder);
  await writeFile(path.join(folder, "legacy.txt"), "Unpublished legacy implementation\n");
  await git(["add", "legacy.txt"], folder);
  await git(["-c", "user.name=Captain Test", "-c", "user.email=fixture@example.invalid", "commit", "-m", "legacy work"], folder);
  const legacy = await git(["rev-parse", "HEAD"], folder);
  await git(["switch", "dev"], folder);
  const runner = async () => ({ exitCode: 0, stdout: "", stderr: "" });
  const firstSession = new LifecycleStore(data, runner);
  const earlier = await captainIssueIntent(firstSession, { project_root: folder, session_id: "first", turn_id: "precommit",
    prompt: "Improve water performance", task_id: "WATER", action: "start" });
  const before = await git(["worktree", "list", "--porcelain"], folder);
  const newSession = new LifecycleStore(data, runner);
  const unrelated = await captainIssueIntent(newSession, { project_root: folder, session_id: "second", turn_id: "unrelated",
    prompt: "Adjust the Settings layout", task_id: "SETTINGS", action: "start" });
  const task = await captainBegin(newSession, { project_root: folder, intent_id: unrelated.intent_id, objective: "Adjust the Settings layout", task_id: "SETTINGS" }, {
    repositoryIdentity, ensureWorktree, storageDataRoot: data,
    loadPolicy: async () => ({ profile: "low", visualRequired: false, commands: { build: "node fixture.js", ticket: "node fixture.js" } }),
  });
  const summary = Reflect.get(task, "reconciliation");
  assert.ok(summary, "A fresh Begin must report the bounded repository reconciliation");
  assert.ok(summary.tasks.some((item: { intent_id?: string; state: string }) => item.intent_id === earlier.intent_id && item.state === "awaiting_begin"));
  assert.ok(summary.legacy_branches.some((item: { ref: string; head: string }) => item.ref === "refs/heads/forgotten-legacy" && item.head === legacy));
  assert.equal(await git(["rev-parse", "refs/heads/forgotten-legacy"], folder), legacy);
  assert.equal((await newSession.intentRecord(earlier.intent_id))?.consumed, undefined);
  assert.ok((await readFile(path.join(folder, "base.txt"), "utf8")).includes("Synthetic"));
  const after = await git(["worktree", "list", "--porcelain"], folder);
  assert.equal(after.split("worktree ").length, before.split("worktree ").length + 1);
});

test("concurrent sessions selecting the same exact pre-Begin task converge on one recorded owner", async t => {
  const folder = await realpath(await mkdtemp(path.join(tmpdir(), "captain-continuity-")));
  t.after(async () => {
    assert.equal(path.dirname(folder), await realpath(tmpdir()));
    assert.ok(path.basename(folder).startsWith("captain-continuity-"));
    await rm(folder, { recursive: true });
  });
  await git(["init", "-b", "dev"], folder);
  await git(["-c", "user.name=Captain Test", "-c", "user.email=fixture@example.invalid", "commit", "--allow-empty", "-m", "seed"], folder);
  const data = path.join(folder, "authority"), runner = async () => ({ exitCode: 0, stdout: "", stderr: "" });
  const select = (session_id: string, prompt: string) => captainIssueIntent(new LifecycleStore(data, runner), {
    project_root: folder, session_id, turn_id: "start", task_id: "WATER", action: "start", prompt,
  });
  const [left, right] = await Promise.all([select("left", "Improve water performance"), select("right", "Refine water performance")]);
  assert.equal(left.intent_id, right.intent_id);
  assert.equal([left, right].filter(item => item.begin_instruction).length, 1, "Only the original scoped request can allocate");
  assert.equal([left, right].filter(item => Reflect.get(item, "existing_owner")).length, 1);
  assert.ok(!(await git(["worktree", "list", "--porcelain"], folder)).includes("/.captain-sdlc/worktrees/"));
});
