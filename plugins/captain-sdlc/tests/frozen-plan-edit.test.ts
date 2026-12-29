import assert from "node:assert/strict";
import test from "node:test";
import path from "node:path";
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { link, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import { mutationDecision } from "../src/policy.js";
import { LifecycleStore } from "../src/lifecycle.js";

const cwd = path.resolve("test-owned-worktree"), permit = { sessionId: "s", worktreePath: cwd, phase: "implement", intentId: "owned", frozenPlanPaths: ["Docs/Plan.md"] };
function decide(command: string, toolName = "apply_patch", workingDirectory = cwd) {
  return mutationDecision({ toolName, cwd: workingDirectory, sessionId: "s", permit, command });
}
test("frozen plan rejects add, update, delete, and rename destination before mutation", () => {
  for (const operation of ["Add", "Update", "Delete"]) {
    const result = decide(`*** ${operation} File: Docs/Plan.md`);
    assert.equal(result.allow, false);
    assert.match(result.reason!, /frozen.*plan/i);
  }
  assert.match(decide("*** Update File: Docs/new.md\n*** Move to: Docs/Plan.md").reason!, /frozen.*plan/i);
  assert.match(decide("*** Update File: Docs/Plan.md\n*** Move to: Docs/archive.md").reason!, /frozen.*plan/i);
});
test("relative traversal and Windows case variants resolve to the frozen path", () => {
  assert.match(decide("*** Update File: ../Docs/Plan.md", "apply_patch", path.join(cwd, "src")).reason!, /frozen.*plan/i);
  if (process.platform === "win32") assert.match(decide("*** Update File: docs/PLAN.MD").reason!, /frozen.*plan/i);
});
test("unrelated task edits and unbound permits retain normal mutation policy", () => {
  assert.equal(decide(`*** Update File: ${path.join(cwd, "src/feature.ts")}`).allow, true);
  assert.equal(mutationDecision({ toolName: "apply_patch", cwd, sessionId: "s", permit: { ...permit, frozenPlanPaths: undefined }, command: `*** Update File: ${path.join(cwd, "Docs/Plan.md")}` }).allow, true);
});

test("actual LOW hook protects plans and authority while permitting authorized progress", async () => {
  const container = await mkdtemp(path.join(tmpdir(), "captain-frozen-edit-"));
  const data = path.join(container, "authority"), projectRoot = path.join(container, "project"), worktreePath = path.join(projectRoot, ".captain-sdlc/worktrees/task");
  await mkdir(path.join(projectRoot, ".captain-sdlc"), { recursive: true });
  const exec = promisify(execFile), git = (args: string[]) => exec("git", args, { cwd: projectRoot, windowsHide: true });
  await git(["init", "-b", "main"]); await git(["config", "user.name", "Captain Test"]); await git(["config", "user.email", "captain@example.invalid"]);
  await writeFile(path.join(projectRoot, ".captain-sdlc/merge-policy.json"), JSON.stringify({ schema_version: 1, strictness: "low" }));
  await writeFile(path.join(projectRoot, ".captain-sdlc/codex-policy.json"), JSON.stringify({approvedPlanPaths:["Docs/Plan.md"]}));
  await mkdir(path.join(projectRoot, "Docs")); await writeFile(path.join(projectRoot, "Docs/Plan.md"), "Frozen scope\n");
  await git(["add", "."]); await git(["commit", "-m", "fixture"]);
  await git(["worktree", "add", "-b", "captain/task", worktreePath]);
  const store = new LifecycleStore(data, async command => ({ exitCode: 1, stdout: command, stderr: "" }));
  await store.markIntent({ intentId: "frozen", sessionId: "s", turnId: "t", projectRoot, prompt: "start" });
  await store.begin({ intentId: "frozen", objective: "bounded", projectRoot, worktreePath, baseHead: (await git(["rev-parse", "HEAD"])).stdout.trim(), branch: "captain/task", commonGitDir: path.join(projectRoot, ".git"), gitDir: path.join(projectRoot, ".git/worktrees/task"), policy: { profile: "feature", visualRequired: false, commands: { ticket:"ticket" }, redGate:{ expectedExitCodes:[1], outputPattern:"ticket" }, approvedPlans: [{ path: "Docs/Plan.md", sha256: createHash("sha256").update("Frozen scope\n").digest("hex") }] } });
  async function hook(tool_name: string, tool_input: object, turn_id = "t", session_id = "s", cwd = worktreePath) {
    return new Promise<any>((resolve, reject) => {
      const child = spawn(process.execPath, [path.resolve(import.meta.dirname, "../scripts/mutation-gate.mjs")], { env: { ...process.env, PLUGIN_DATA: data }, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
      let output = "", errors = ""; child.stdout.on("data", chunk => output += chunk); child.stderr.on("data", chunk => errors += chunk);
      child.on("error", reject); child.on("close", code => code === 0 ? resolve(output ? JSON.parse(output) : {}) : reject(new Error(errors)));
      child.stdin.end(JSON.stringify({ cwd, session_id, turn_id, tool_name, tool_input }));
    });
  }
  assert.match((await hook("Write", {file_path:"Docs/progress.md"})).hookSpecificOutput?.permissionDecisionReason, /red gate/i);
  await store.recordRed("frozen","ticket");
  for (const tool of ["Edit", "Write"]) assert.equal((await hook(tool, { file_path: "Docs/Plan.md", content: "new scope" })).hookSpecificOutput?.permissionDecision, "deny");
  for (const patch of ["*** Update File: Docs/Plan.md", "*** Update File: Docs/new.md\n*** Move to: Docs/Plan.md"])
    assert.equal((await hook("apply_patch", { patch })).hookSpecificOutput?.permissionDecision, "deny");
  assert.deepEqual(await hook("Write", { file_path: "Docs/progress.md", content: "progress" }), {});
  for (const session of ["s", "foreign"]) {
    for (const file_path of ["Docs/Plan.md","Docs/progress.md"]) {
      const result = await hook("Write", { file_path }, "unbound", session);
      assert.equal(result.hookSpecificOutput?.permissionDecision, "deny", file_path);
    }
  }
  const evidence = await hook("Write", { file_path:path.join(data,"authority.key") });
  assert.match(evidence.hookSpecificOutput?.permissionDecisionReason, /signed evidence/);
  await link(path.join(projectRoot,"Docs/Plan.md"),path.join(projectRoot,"Docs/alias.md"));
  for (const file_path of ["Docs/Plan.md","Docs/alias.md",".captain-sdlc/codex-policy.json"])
    assert.equal((await hook("Write", { file_path }, "ordinary", "visitor", projectRoot)).hookSpecificOutput?.permissionDecision, "deny");
  assert.deepEqual(await hook("Write", { file_path:"Docs/progress.md" }, "ordinary", "visitor", projectRoot), {});
  assert.equal((await hook("Write", { file_path:path.join(worktreePath,"Docs/Plan.md") }, "ordinary", "visitor", projectRoot)).hookSpecificOutput?.permissionDecision,"deny");
});

test("a non-repository can run ordinary diagnostics while an unavailable Git probe stays protected", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "captain-empty-space-"));
  const { repositoryIsGoverned } = await import(new URL("../scripts/governed-repository.mjs",import.meta.url).href);
  assert.equal(await repositoryIsGoverned(root), false);
  assert.equal(await repositoryIsGoverned(path.join(root,"missing")), true);
});
