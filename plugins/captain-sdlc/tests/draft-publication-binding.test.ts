import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import * as draftBinding from "../src/draft-publication-binding.js";
import type { DraftPublicationComment, DraftPublicationPull } from "../src/draft-publication.js";
import { effectiveGateDisclosure, LifecycleStore, type Run } from "../src/lifecycle.js";
import { sourceState } from "../src/workspace.js";
import * as adapter from "../src/server.js";

const repository = { fullName: "Fixture/captain", id: 719 };
const targetRef = "refs/heads/dev";
const publicText = { title: "Resume verified development work", scope: "Keep one draft for this work.",
  acceptance: ["Resume the exact verified checkout."], nextAction: "Review the qualified source." };

async function bindingFixture(t: TestContext, registered = false) {
  assert.equal(typeof draftBinding.createDraftPublicationBindings, "function", "Expected injectable draft transport");
  const tmp = await realpath(os.tmpdir());
  const root = await mkdtemp(path.join(tmp, "cap-draft-binding-"));
  t.after(async () => {
    assert.equal(path.dirname(root), tmp);
    await rm(root, { recursive: true, force: true });
  });
  const project = path.join(root, "repo");
  const authority = path.join(root, "authority");
  await mkdir(path.join(project, ".captain-sdlc"), { recursive: true });
  const git = (...args: string[]) => execFileSync("git", args, { cwd: project, windowsHide: true, encoding: "utf8" }).trim();
  git("init", "--initial-branch=dev", "--template=");
  git("config", "core.autocrlf", "false");
  git("config", "user.name", "Fixture operator");
  git("config", "user.email", "fixture@example.test");
  git("remote", "add", "origin", `https://github.com/${repository.fullName}.git`);
  await writeFile(path.join(project, ".captain-sdlc", "publication-policy.json"), JSON.stringify({
    schema_version: 1, mode: "solo", repository, target_ref: targetRef,
  }));
  const product = path.join(project, "tracked.txt");
  await writeFile(product, "Initial code\n");
  git("add", ".captain-sdlc/publication-policy.json", "tracked.txt");
  git("commit", "-m", "Initial synthetic source");
  const base = git("rev-parse", "HEAD");
  git("switch", "-c", "captain/task");
  const qualified = "Substantive new work\n";
  await writeFile(product, qualified);
  git("add", "tracked.txt");
  git("commit", "-m", "Commit substantive code");
  const head = git("rev-parse", "HEAD"), tree = git("rev-parse", "HEAD^{tree}");
  const common = path.resolve(project, ".git");
  const command = "node --check focused-checkpoint.mjs";
  const run = { intentId: "intent-0c53ed14-eaa0-4f41-8af0-a6f6b38db550", sessionId: "session-one",
    projectRoot: project, worktreePath: project, gitDir: common, commonGitDir: common, baseHead: base,
    branch: "captain/task", committedState: { head, tree, status: "" }, phase: "implement", status: "running",
    evidence: [{ kind: "phase_commit", head, tree }], policy: { commands: { "feature-smoke": command } } } as Run;
  if (registered) {
    git("switch", "dev");
    run.worktreePath = path.join(project, ".captain-sdlc", "worktrees", "review");
    git("worktree", "add", run.worktreePath, run.branch);
    run.gitDir = git("-C", run.worktreePath, "rev-parse", "--absolute-git-dir");
  }
  let approvedDigest: string | undefined;
  const store = {
    async draftPublicationRun(intent: string, session: string) {
      assert.equal(intent, run.intentId);
      assert.equal(session, run.sessionId);
      return run;
    },
    async userAuthorizations() {
      return { receipts: [{ source: "UserPromptSubmit", draftPublicationDigest: approvedDigest,
        decision: "approve", id: "fixture-signed-selection" }] };
    },
  } as unknown as LifecycleStore;
  const writes: string[] = [];
  const refs = new Map([[targetRef, base]]);
  const polls = { hideCreatedDraft: false, loseCreate: false };
  const pulls: DraftPublicationPull[] = [];
  const comments: DraftPublicationComment[] = [];
  const binding = draftBinding.createDraftPublicationBindings({
    host: {
      async readRef(_repository, ref) { return refs.get(ref) ?? null; },
      async listPulls() { return { complete: true, pulls: polls.hideCreatedDraft ? [] : pulls.map(pull =>
        ({ ...pull, sourceHead: refs.get(pull.sourceRef) ?? pull.sourceHead })) }; },
      async createDraft(input) {
        writes.push("create");
        const pull: DraftPublicationPull = { ...input, sourceRepository: repository, number: 42, state: "open", draft: true };
        pulls.push(pull);
        if (polls.loseCreate) { polls.hideCreatedDraft = true; throw new Error("Synthetic lost create response"); }
        return pull;
      },
      async listComments() { return { complete: true, comments }; },
      async appendComment(input) {
        writes.push("comment");
        const comment = { id: 71, correlation: input.correlation, body: input.body };
        comments.push(comment);
        return comment;
      },
    },
    async publishRef(_run, _url, ref, source, expected) {
      writes.push("push");
      assert.equal(refs.get(ref) ?? null, expected);
      refs.set(ref, source);
    },
  });
  const selection = { intentId: run.intentId, sessionId: run.sessionId, repository, targetRef,
    sourceHead: head, targetHead: base, expectedRemoteHead: null, publicText };
  approvedDigest = (await draftBinding.previewDraftPublication(store, selection)).approval_digest;
  const verifiedCheckpoint = { kind: "checkpoint_verification", checkpointKind: "phase", head, tree, scope: "feature-smoke",
    commandSha256: createHash("sha256").update(command).digest("hex"), exitCode: 0 };
  async function commitAnotherCheckpoint() {
    await writeFile(product, "Next substantive change\n");
    git("add", "tracked.txt");
    git("commit", "-m", "Commit the next local change");
    const head = git("rev-parse", "HEAD"), tree = git("rev-parse", "HEAD^{tree}");
    run.committedState = { head, tree, status: "" };
    run.evidence.push({ kind: "phase_commit", head, tree });
    return { ...verifiedCheckpoint, head, tree };
  }
  return { binding, authority, selection, store, run, verifiedCheckpoint, product, qualified, polls, writes, comments, pulls, commitAnotherCheckpoint };
}

test("the owned draft waits for exact signed clean checkpoint verification", async t => {
  const fixture = await bindingFixture(t);
  const { binding, authority, store, run, selection, verifiedCheckpoint, writes } = fixture;
  assert.equal((await binding.publishTaskDraft(authority, store, selection)).state, "unpushed");
  run.evidence.push({ ...verifiedCheckpoint, kind: "iteration" });
  assert.equal((await binding.refreshTaskDraft(authority, store, run))?.state, "unpushed");
  run.evidence.push({ ...verifiedCheckpoint, tree: "b".repeat(40) });
  assert.equal((await binding.refreshTaskDraft(authority, store, run))?.state, "unpushed");
  run.evidence.push({ ...verifiedCheckpoint, commandSha256: "e".repeat(64) });
  assert.equal((await binding.refreshTaskDraft(authority, store, run))?.state, "unpushed");
  run.evidence.push(verifiedCheckpoint, { ...verifiedCheckpoint, exitCode: 1 });
  assert.equal((await binding.refreshTaskDraft(authority, store, run))?.state, "unpushed");
  run.evidence.push(verifiedCheckpoint);
  await writeFile(fixture.product, "Uncommitted authored edit\n");
  assert.equal((await binding.refreshTaskDraft(authority, store, run))?.state, "unpushed");
  assert.deepEqual(writes, []);
  await writeFile(fixture.product, fixture.qualified);
  assert.equal((await binding.refreshTaskDraft(authority, store, run))?.state, "draft");
  assert.deepEqual(writes, ["push", "create"]);
  const next = await fixture.commitAnotherCheckpoint();
  const blocked = await binding.refreshTaskDraft(authority, store, run);
  assert.equal(blocked?.state, "unpushed");
  assert.equal(blocked && "publishedHead" in blocked ? blocked.publishedHead : undefined, verifiedCheckpoint.head);
  assert.deepEqual(writes, ["push", "create"]);
  run.evidence.push(next);
  const published = await binding.refreshTaskDraft(authority, store, run);
  assert.equal(published?.state, "draft");
  assert.equal(published && "publishedHead" in published ? published.publishedHead : undefined, next.head);
  assert.deepEqual(writes, ["push", "create", "push"]);
});

test("passive pause reconciles the exact draft response and leaves the original publication intact", async t => {
  const { binding, authority, store, run, selection, verifiedCheckpoint, writes, polls } = await bindingFixture(t);
  run.status = "green";
  run.phase = "complete";
  run.evidence.push({ kind: "commit", head: verifiedCheckpoint.head, tree: verifiedCheckpoint.tree },
    { kind: "proof_passed", head: verifiedCheckpoint.head, tree: verifiedCheckpoint.tree });
  polls.loseCreate = true;
  assert.equal((await binding.publishTaskDraft(authority, store, selection)).state, "uncertain");
  polls.hideCreatedDraft = false;
  run.status = "paused";
  const result = await binding.refreshTaskDraft(authority, store, run, { progress: "paused", verifiedHead: null });
  assert.equal(result?.state, "draft");
  assert.equal(result?.pullNumber, 42);
  assert.deepEqual(writes, ["push", "create", "comment"]);
  await binding.refreshTaskDraft(authority, store, run, { progress: "paused", verifiedHead: null });
  assert.deepEqual(writes, ["push", "create", "comment"]);
});

test("a scoped checkpoint whose original commit was dirty can publish after exact clean verification", async t => {
  const { binding, authority, store, run, selection, verifiedCheckpoint, writes } = await bindingFixture(t);
  run.committedState!.status = " M unrelated.txt";
  assert.equal((await binding.publishTaskDraft(authority, store, selection)).state, "unpushed");
  run.evidence.push(verifiedCheckpoint);
  assert.equal((await binding.refreshTaskDraft(authority, store, run))?.state, "unpushed");
  const clean = await sourceState(run.worktreePath, run.policy);
  assert.equal(clean.status, "");
  run.evidence.push({ ...verifiedCheckpoint, sourceManifest: clean.manifest });
  assert.equal((await binding.refreshTaskDraft(authority, store, run))?.state, "draft");
  assert.deepEqual(writes, ["push", "create"]);
});

test("DF-065 one watched draft retains the automated head across review, repair and replay", async t => {
  const f = await bindingFixture(t);
  const { binding, authority, store, run, selection, verifiedCheckpoint, writes, comments, pulls } = f;
  run.evidence.push(verifiedCheckpoint);
  assert.equal((await binding.publishTaskDraft(authority, store, selection)).state, "draft");
  run.policy.hitlChecks = [{ id: "view", criterionId: "AC1", setup: "Open view",
    action: "Read label", expected: "Readable label", evidence: "Review" },
    { id: "caption", criterionId: "AC2", setup: "Open caption.txt", action: "Read literal text", expected: "Caption",
      evidence: "Exact text", standaloneTextPath: "caption.txt" }];
  const text = { path: "caption.txt", sha256: createHash("sha256").update("Caption").digest("hex") };
  run.policy.artifactPaths = { build: text.path };
  function prove() {
    const { head, tree } = run.committedState!;
    run.phase = "hitl";
    run.status = "running";
    run.evidence.push({ kind: "commit", head, tree },
      { kind: "artifacts", artifacts: { build: { ...text, producedBy: "build" } } }, { kind: "proof_passed", head, tree });
  }
  async function report(progress: string) {
    const head = run.committedState!.head;
    const event = draftBinding.proofProgress(run);
    assert.deepEqual(event, { progress, verifiedHead: head });
    for (let retry = 0; retry < 2; retry++) {
      const result = await binding.refreshTaskDraft(authority, store, run, event);
      assert.equal(result?.state, "draft", JSON.stringify(result));
    }
    const latest = comments.at(-1)!.body;
    assert.ok(latest.includes(progress) && latest.includes(head));
    assert.doesNotMatch(latest, /Awaiting verification|verification-failed|Private note/);
  }
  prove();
  await report("pending-review");
  const proofHead = run.committedState!.head;
  const accepted = { kind: "plan_review", decision: "accept", proofHead, checkIds: ["caption"],
    standaloneText: { checkId: "caption", ...text }, humanFeedback: "Private note" };
  run.evidence.push(accepted);
  await report("pending-review");
  run.evidence.push({ kind: "plan_review", decision: "unable_to_test", proofHead, checkIds: ["view"], humanFeedback: "Private note" });
  await report("unable-to-test");
  run.phase = "implement";
  run.status = "red";
  run.evidence.push({ kind: "plan_review", decision: "needs_changes", proofHead, checkIds: ["view"], humanFeedback: "Private note" });
  await report("changes-requested");
  await assert.rejects(draftBinding.previewDraftPublication(store, { ...selection,
    checkpoint: { progress: "verified", verifiedHead: proofHead } }), /verified|proof/);
  await f.commitAnotherCheckpoint();
  prove();
  assert.deepEqual(effectiveGateDisclosure(run).remainingReviewCheckIds, ["view"]);
  assert.deepEqual(effectiveGateDisclosure(run).retainedReviewCheckIds, ["caption"]);
  assert.equal(run.evidence.find(item => item.kind === "plan_review"), accepted);
  await report("pending-review");
  run.phase = "complete";
  run.status = "green";
  run.evidence.push({ kind: "plan_review", decision: "accept", checkIds: ["view"], proofHead: run.committedState!.head });
  await report("verified");
  assert.equal(comments.length, 5);
  assert.equal(writes.filter(effect => effect === "push").length, 2);
  assert.equal(writes.filter(effect => effect === "create").length, 1);
  assert.equal(pulls.length, 1);
  assert.ok(pulls[0].draft);
});

test("DF-065 legacy settled proof without an ordinary checkpoint returns without draft effects", async () => {
  const run = { phase: "complete", status: "green", policy: {}, evidence: [] } as unknown as Run;
  assert.equal(draftBinding.proofProgress(run), undefined);
  assert.equal(await draftBinding.refreshProofDraft("unused", {} as LifecycleStore, run,
    async () => { throw new Error("unexpected publication"); }), undefined);
});

test("DF-065 failed proof reports once on the watched draft and preserves the original error", async t => {
  const f = await bindingFixture(t, true);
  const { run, authority, binding, selection, verifiedCheckpoint, writes, pulls, comments } = f;
  run.evidence.push(verifiedCheckpoint);
  assert.equal((await binding.publishTaskDraft(authority, f.store, selection)).state, "draft");
  const { intentId, sessionId, projectRoot, worktreePath, branch, commonGitDir, gitDir } = run;
  const baseHead = verifiedCheckpoint.head;
  const store = new LifecycleStore(authority, async command =>
    ({ exitCode: 1, stdout: command === "ticket" ? "missing feature" : "build failed", stderr: "" }), sourceState);
  store.userAuthorizations = f.store.userAuthorizations;
  await store.markIntent({ intentId, sessionId, turnId: "start", projectRoot, prompt: "Review fixture" });
  await store.begin({ intentId, objective: "review fixture", projectRoot, worktreePath, baseHead, branch, commonGitDir, gitDir,
    policy: { profile: "low", visualRequired: false, commands: { ticket: "ticket", build: "build" },
      redGate: { expectedExitCodes: [1], outputPattern: "missing feature" }, artifactPaths: { build: "build.txt" } } });
  await store.recordRed(intentId);
  await writeFile(path.join(worktreePath, "tracked.txt"), "candidate with failing proof\n");
  execFileSync("git", ["commit", "-am", "fix: update the candidate"], { cwd: worktreePath, windowsHide: true });
  const source = await sourceState(worktreePath);
  await store.recordCommit(intentId, { head: source.head, tree: source.tree, commitCount: 1, clean: true,
    subject: "fix: view (v1.0.1)", versionChanged: true, changelogChanged: true, preparedMergesValid: true, phaseCommitsValid: true });
  await assert.rejects(() => adapter.captainProve(authority, store, intentId, binding.refreshTaskDraft), /build proof failed/);
  const failed = await store.status(intentId);
  assert.equal(failed.status, "red");
  assert.equal(comments.length, 1, "the failing adapter itself must refresh the watched draft");
  await draftBinding.refreshProofDraft(authority, store, failed, binding.refreshTaskDraft);
  assert.equal(comments.length, 1);
  assert.match(comments[0].body, /verification-failed/);
  assert.ok(comments[0].body.includes(verifiedCheckpoint.head));
  assert.ok(comments[0].body.includes(source.head));
  assert.equal(pulls.length, 1);
  assert.deepEqual(writes, ["push", "create", "comment"]);
});
