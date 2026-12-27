import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import { LifecycleStore } from "../src/lifecycle.js";
import { git, gateRunner } from "../src/workspace.js";
import { captainBegin, captainIssueIntent, captainPrepareDependencies } from "../src/server.js";
import { recordUserRequestSource } from "../src/user-request-source.js";

for (const cached of [true, false]) test("pre-Red preparation preserves occupied dev and origin/dev, cached=" + cached, async t => {
  const root = await mkdtemp(path.join(tmpdir(), "captain-policy-pin-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const data = path.join(root, "authority"), primary = path.join(root, "primary"), upstream = path.join(root, "origin");
  const commit = async (message: string) => {
    await git(["add","--","."], upstream);
    await git(["-c","user.name=Test","-c","user.email=test@example.invalid","commit","-m",message], upstream);
    return git(["rev-parse","HEAD"], upstream);
  };
  await git(["init", "-b", "dev", upstream], root);
  await writeFile(path.join(upstream, ".gitignore"), "node_modules/\n.captain-sdlc/worktrees/\n");
  const old = await commit("initial");
  await git(["clone", upstream, primary], root);
  await mkdir(path.join(upstream, ".captain-sdlc"));
  await writeFile(path.join(upstream, ".captain-sdlc", "codex-policy.json"), JSON.stringify({
    profile:"feature", visualRequired:false, commands:{ ticket:"npm test", build:"npm test",
      "feature-smoke":"npm test", "affected-regression":"npm test" }, dependencyPreparation:{ npmPackageRoots:["."] },
    redGate:{ expectedExitCodes:[1], outputPattern:"fail [1-9][0-9]*" },
  }));
  const pkg = { name:"trivial-fixture", version:"1.0.0" };
  await writeFile(path.join(upstream, "package.json"), JSON.stringify(pkg));
  await writeFile(path.join(upstream, "package-lock.json"), JSON.stringify({ ...pkg, lockfileVersion:3, packages:{ "":pkg } }));
  const head = await commit("enable governed dependencies");
  if (cached) await git(["fetch","origin","dev"],primary);
  const file = path.join(primary, ".gitignore");
  await writeFile(file,"# operator editing\n");
  const session_id = "test", turn_id = "test-start", prompt = "Initialize the task against current origin/dev";
  const store = new LifecycleStore(data, gateRunner);
  const source = await recordUserRequestSource(data, { sessionId:session_id, turnId:turn_id, projectRoot:primary, prompt, source:"UserPromptSubmit" });
  const request = { session_id, turn_id, prompt, source_request_id:source.id, project_root:primary, action:"start" as const,
    hosted_base:{ref:"refs/heads/dev", expected_oid:head} };
  await assert.rejects(captainIssueIntent(store, { ...request, hosted_base:{ ...request.hosted_base, expected_oid:old } }), /hosted.*changed|mismatch/i);
  const { intent_id } = await captainIssueIntent(store, request);
  assert.equal((await captainIssueIntent(store, request)).intent_id, intent_id);
  const run = await captainBegin(store, { intent_id, project_root:primary, objective:"Exercise pre-Red bootstrap" });
  assert.equal(run.baseHead,head);
  assert.equal((await captainPrepareDependencies(store, { intent_id, session_id, package_root:"." })).head,head);
  assert.equal(await git(["rev-parse","dev"],primary),old);
  assert.equal(await git(["rev-parse","origin/dev"],primary),cached ? head : old);
  assert.equal(await readFile(file,"utf8"),"# operator editing\n");
});
