import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { captainIssueIntent } from "../src/server.js";
import { git } from "../src/workspace.js";

test("task resume discovery inspects only signed candidates for the selected project and task", async () => {
  const projectRoot = await mkdtemp(path.join(tmpdir(), "captain-resume-discovery-"));
  await git(["init", "-b", "main"], projectRoot);
  const commonGitDir = path.resolve(await git(["rev-parse", "--path-format=absolute", "--git-common-dir"], projectRoot));
  const matching = { intentId: "retained-task", runId: "same-run", sessionId: "same-session", taskId: "selected-task", projectRoot, status: "paused", branch: "captain/retained-task" };
  const calls: string[] = [];
  const store = {
    issueIdempotentIntent: async (_: unknown, factory: () => unknown) => factory(),
    doctor: async (directory: string) => {
      assert.equal(directory, commonGitDir);
      return { activeRuns: [
        { ...matching, intentId: "unrelated-broken-owner", projectRoot: path.resolve("other-project"), taskId: "other-task" }, matching,
      ] };
    },
    status: async (id: string) => { calls.push(id); if (id !== matching.intentId) throw new Error("unrelated ownership defect"); return matching; },
    recordUserAuthorization: async () => undefined,
    recordUserRequest: async () => undefined,
    userRequestSource: async () => undefined,
    userRequests: async () => ({ status: "missing", receipts: [], objectiveLines: [], guidance: "" }),
  };
  const result = await captainIssueIntent(store as any, { session_id: "same-session", turn_id: "new-turn", project_root: projectRoot, prompt: "Resume this task", task_id: "selected-task", action: "resume" });
  assert.ok(result.resume_instruction);
  assert.ok(calls.every(id => id === matching.intentId));
});
