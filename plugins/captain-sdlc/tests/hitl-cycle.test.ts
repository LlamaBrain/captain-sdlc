import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { LifecycleStore, approvedPlanDigest, checkpointStatus, effectiveGateDisclosure, type SourceState } from "../src/lifecycle.js";

async function fixture(twoChecks = false) {
  let caption = "Caption";
  const build = twoChecks ? "caption.txt" : "build.zip";
  const root = await mkdtemp(path.join(tmpdir(), "captain-hitl-cycle-"));
  const worktree = path.join(root, ".captain-sdlc", "worktrees", "owned");
  await mkdir(worktree, { recursive: true });
  const plan = "# Bounded plan\n\nAC1: the approved view is readable.\n";
  await writeFile(path.join(worktree, "Plan.md"), plan);
  let red = true, commandCount = 0;
  let source: SourceState = { head: "a".repeat(40), tree: "1".repeat(40), status: "", manifest: "base", branch: "captain/owned", branchHead: "a".repeat(40), commonGitDir: path.join(root, ".git"), topLevel: worktree, gitDir: path.join(root, ".git", "worktrees", "owned") };
  const store = new LifecycleStore(path.join(root, "state"), async command => {
    commandCount++;
    if (red && command === "ticket") return { exitCode: 1, stdout: "expected missing behavior", stderr: "" };
    if (command === "build") await writeFile(path.join(worktree, build), twoChecks ? caption : source.head);
    if (command === "smoke") await writeFile(path.join(worktree, "smoke.json"), JSON.stringify({ pass: true, head: source.head }));
    return { exitCode: 0, stdout: command, stderr: "" };
  }, async () => ({ ...source }));
  await store.markIntent({ intentId: "owned", sessionId: "agent-a", turnId: "start", projectRoot: root, prompt: "Start this plan" });
  await store.begin({ intentId: "owned", taskId: "BOUNDED", objective: "AC1", projectRoot: root, worktreePath: worktree, baseHead: source.head,
    branch: source.branch!, commonGitDir: source.commonGitDir!, gitDir: source.gitDir!, policy: {
      profile: "feature", visualRequired: false, commands: { build: "build", ticket: "ticket", "feature-smoke": "smoke", "affected-regression": "regression" },
      artifactPaths: { build, smoke: "smoke.json" }, redGate: { expectedExitCodes: [1], outputPattern: "expected missing behavior" },
      approvedPlans: [{ path: "Plan.md", sha256: approvedPlanDigest(plan) }],
      hitlChecks: [{ id: "review-ac1", criterionId: "AC1", setup: "Automated layout checks pass; stage the view", action: "Read the displayed labels", expected: "All AC1 labels are readable without overlap", evidence: "Screenshot plus Michael's decision" },
        ...(twoChecks ? [{ id: "caption", criterionId: "AC2", setup: "Open caption.txt", action: "Read its exact text", expected: "Caption", evidence: "Exact standalone caption.txt contents", standaloneTextPath: "caption.txt" }] : [])]
    } });
  await store.recordRed("owned"); red = false;
  let commitCount = 0;
  async function commit() {
    const previous = commitCount ? source.head : undefined;
    commitCount++;
    source = { ...source, head: String.fromCharCode(97 + commitCount).repeat(40), branchHead: String.fromCharCode(97 + commitCount).repeat(40), tree: String(commitCount + 1).repeat(40), manifest: `source-${commitCount}`, status: "" };
    return store.recordCommit("owned", { head: source.head, tree: source.tree, commitCount, clean: true, subject: `fix: AC1 (v1.0.${commitCount})`, versionChanged: true, changelogChanged: true, preparedMergesValid: true, phaseCommitsValid: true, previousPhaseHead: previous, previousPhaseRetained: true });
  }
  await commit();
  return { root, worktree, store, plan, commit, changeCaption: () => { caption = "Changed"; }, calls: () => commandCount, dirty: () => { source.status = " M view.ts"; } };
}

test("provable segment enters discoverable HITL, pauses and resumes its same worktree", async () => {
  const f = await fixture();
  const proved = await f.store.prove("owned");
  assert.equal(proved.phase, "hitl");
  assert.equal(effectiveGateDisclosure(proved).planState, "hitl");
  assert.deepEqual(effectiveGateDisclosure(proved).proofStatus, { phase: "complete", status: "green" });
  assert.ok((await f.store.doctor()).activeRuns.some(run => run.intentId === "owned"));
  const calls = f.calls(); await f.store.prove("owned"); assert.equal(f.calls(), calls, "status retry must not rerun proof while waiting for human review");
  await f.store.pause("owned", { summary: "AC1 automatic proof passed; awaiting grouped human review", nextSteps: ["Michael reads the staged labels against AC1"] });
  await f.store.markIntent({ intentId: "resume", sessionId: "agent-b", turnId: "resume", projectRoot: f.root, prompt: "Continue the review", resumeOf: "owned" });
  const resumed = await f.store.resume("resume");
  assert.equal(resumed.phase, "hitl"); assert.equal(resumed.worktreePath, f.worktree);
  const done = await f.store.recordPlanReview("owned", { decision: "accept", humanFeedback: "I read AC1's labels; they are readable and I accept." });
  assert.equal(effectiveGateDisclosure(done).planState, "completed");
  assert.equal(done.status, "green");
  assert.equal((await f.store.doctor()).activeRuns.length, 0);
});

test("rejected original criterion returns the same task to repair then fresh grouped HITL", async () => {
  const f = await fixture(); const proof = await f.store.prove("owned");
  const repaired = await f.store.recordPlanReview("owned", { decision: "needs_changes", humanFeedback: "AC1 fails: the last label overlaps." });
  assert.equal(repaired.phase, "implement"); assert.equal(repaired.worktreePath, f.worktree);
  assert.equal(repaired.runId, proof.runId);
  await assert.rejects(f.store.recordPlanReview("owned", { decision: "accept", humanFeedback: "Accept" }), /proof|HITL/);
  await f.store.runCheck("owned", "ticket"); await f.commit();
  const reproved = await f.store.prove("owned"); assert.equal(reproved.phase, "hitl");
  assert.equal(reproved.runId, proof.runId); assert.equal(await readFile(path.join(f.worktree, "Plan.md"), "utf8"), f.plan);
  await assert.rejects(f.store.recordPlanReview("owned", { decision: "accept", reviewedHead: proof.committedState!.head,
    humanFeedback: "This referred to the old candidate." }), /reviewed head/);
  const done = await f.store.recordPlanReview("owned", { decision: "accept", reviewedHead: reproved.committedState!.head, humanFeedback: "AC1 passes after repair; I accept." });
  assert.equal(effectiveGateDisclosure(done).planState, "completed");
  assert.equal(done.evidence.filter(item => item.kind === "plan_review").length, 2);
});

test("human acceptance cannot validate source changed after automatic proof", async () => {
  const f = await fixture(); await f.store.prove("owned"); f.dirty();
  await assert.rejects(f.store.recordPlanReview("owned", { decision: "accept", humanFeedback: "Accept AC1" }), /source state|committed|proof/);
});

test("explicit resume recovers legacy completed-proof HITL without a replacement worktree", async () => {
  const f = await fixture(); const proof = await f.store.prove("owned");
  // Reproduce the old deployed representation and its released ownership.
  await (f.store as any).update({ ...proof, phase: "complete", status: "green" });
  await (f.store as any).finalizeCompletion("owned");
  assert.ok((await f.store.doctor()).activeRuns.some(run => run.intentId === "owned"));
  await f.store.markIntent({ intentId: "legacy-resume", sessionId: "new-agent", turnId: "continue", projectRoot: f.root, prompt: "Continue my review", resumeOf: "owned" });
  const resumed = await f.store.resume("legacy-resume");
  assert.equal(resumed.phase, "hitl"); assert.equal(resumed.runId, proof.runId); assert.equal(resumed.worktreePath, f.worktree);
  const repaired = await f.store.recordPlanReview("owned", { decision: "needs_changes", humanFeedback: "AC1's last label still overlaps" });
  assert.equal(repaired.phase, "implement");
  assert.ok(await f.store.permitFor("new-agent", "continue"));
});

test("human rejection leaves passing automation visible only for the reviewed checkpoint", async () => {
  const f = await fixture();
  const pending = await f.store.prove("owned");
  assert.equal(checkpointStatus(pending).full_proof, true);
  const calls = f.calls();
  const decision = { decision: "needs_changes" as const, humanFeedback: "AC1: the last label overlaps." };
  const rejected = await f.store.recordPlanReview("owned", decision);
  assert.equal(rejected.phase, "implement");
  assert.equal(checkpointStatus(rejected).full_proof, true);
  assert.deepEqual(effectiveGateDisclosure(rejected).proofStatus, { phase: "complete", status: "green" });
  assert.match(checkpointStatus(rejected).next_action, /repair/i);
  assert.equal((await f.store.recordPlanReview("owned", decision)).revision, rejected.revision);
  assert.equal(f.calls(), calls);
  await assert.rejects(f.store.prove("owned"), /proof|prove|commit|repair/i);
  assert.equal(f.calls(), calls, "replaying proof cannot reopen rejected work");
  await f.store.runCheck("owned", "ticket");
  const changed = await f.commit();
  assert.equal(checkpointStatus(changed).full_proof, false);
  assert.notEqual(effectiveGateDisclosure(changed).proofStatus.status, "green");
  assert.equal((await f.store.prove("owned")).phase, "hitl");
});

test("unable to test is durable, distinct from rejection, and leaves the same green proof pending", async () => {
  const f = await fixture();
  const pending = await f.store.prove("owned");
  const calls = f.calls();
  const decision = { decision: "unable_to_test" as const, humanFeedback: "The review device was unavailable." };
  const waiting = await f.store.recordPlanReview("owned", decision);
  assert.equal(waiting.phase, "hitl");
  assert.equal(waiting.status, "running");
  const status = effectiveGateDisclosure(await f.store.status("owned"));
  assert.equal(status.planReview?.decision, "unable_to_test");
  assert.equal(status.planReview?.proofHead, pending.committedState!.head);
  assert.deepEqual(status.humanReviewStatus.unableToTestCheckIds, ["review-ac1"]);
  assert.deepEqual(status.humanReviewStatus.acceptedCheckIds, []);
  assert.deepEqual(status.humanReviewStatus.needsChangesCheckIds, []);
  assert.deepEqual(status.proofStatus, { phase: "complete", status: "green" });
  assert.equal(checkpointStatus(waiting).full_proof, true);
  assert.equal((await f.store.recordPlanReview("owned", decision)).revision, waiting.revision);
  assert.equal((await f.store.prove("owned")).phase, "hitl");
  const accepted = { decision: "accept" as const, humanFeedback: "AC1 passed on the review device." };
  const done = await f.store.recordPlanReview("owned", accepted);
  assert.equal(done.status, "green");
  const replay = await f.store.recordPlanReview("owned", accepted);
  assert.equal(replay.evidence.filter(item => item.kind === "plan_review").length, 2);
  assert.equal(f.calls(), calls);
});

test("DF-065 untestable feedback is visible before proof and never waives it", async () => {
  const f = await fixture();
  const feedback = { decision: "unable_to_test" as const, humanFeedback: "No device", checkIds: ["review-ac1"], evidenceReferences: [] };
  const waiting = await f.store.recordHitlFeedback("owned", feedback);
  const status = effectiveGateDisclosure(waiting);
  assert.deepEqual(status.humanReviewStatus.unableToTestCheckIds, ["review-ac1"]);
  assert.deepEqual(status.humanReviewStatus.unreviewedCheckIds, []);
  assert.notEqual(status.proofStatus.status, "green");
  assert.equal((await f.store.recordHitlFeedback("owned", feedback)).revision, waiting.revision);
});

test("DF-065 a repaired view retains only an explicitly accepted identical standalone text build", async () => {
  const f = await fixture(true);
  const pending = await f.store.prove("owned");
  const reviewedHead = pending.committedState!.head;
  const text = { checkId: "caption", path: "caption.txt", sha256: createHash("sha256").update("Caption").digest("hex") };
  const review = { decision: "accept" as const, checkIds: ["caption"], reviewedHead,
    standaloneText: text, humanFeedback: "I accept the exact caption file contents only." };
  await assert.rejects(f.store.recordPlanReview("owned", { ...review, standaloneText: { ...text, path: "smoke.json" } }), /artifact/);
  const partial = await f.store.recordPlanReview("owned", review);
  assert.equal(partial.phase, "hitl");
  assert.deepEqual(effectiveGateDisclosure(partial).remainingReviewCheckIds, ["review-ac1"]);
  const original = partial.evidence.at(-1);
  const waiting = await f.store.recordPlanReview("owned", { decision: "unable_to_test", checkIds: ["review-ac1"], reviewedHead, humanFeedback: "No screen." });
  assert.equal((await f.store.recordPlanReview("owned", review)).revision, waiting.revision);
  await f.store.recordPlanReview("owned", { decision: "needs_changes", checkIds: ["review-ac1"], reviewedHead, humanFeedback: "Fix overlap." });
  await f.commit();
  const repaired = await f.store.prove("owned");
  assert.deepEqual(effectiveGateDisclosure(repaired).remainingReviewCheckIds, ["review-ac1"]);
  assert.deepEqual(effectiveGateDisclosure(repaired).retainedReviewCheckIds, ["caption"]);
  const newHead = repaired.committedState!.head;
  await f.store.recordPlanReview("owned", { decision: "unable_to_test", reviewedHead: newHead, humanFeedback: "Device unavailable" });
  await assert.rejects(f.store.recordPlanReview("owned", { decision: "accept", humanFeedback: "Late acceptance" }), /reviewed head/);
  await writeFile(path.join(f.worktree, "caption.txt"), "Changed after proof");
  await assert.rejects(f.store.recordPlanReview("owned", { decision: "accept", reviewedHead: newHead,
    checkIds: ["review-ac1"], humanFeedback: "Layout now passes." }), /artifact/);
  await writeFile(path.join(f.worktree, "caption.txt"), "Caption");
  const final = { decision: "accept" as const, reviewedHead: newHead, humanFeedback: "Layout now passes." };
  const done = await f.store.recordPlanReview("owned", final);
  assert.equal((await f.store.recordPlanReview("owned", final)).revision, done.revision);
  assert.equal(done.phase, "complete");
  assert.deepEqual(done.evidence.find(item => item.kind === "plan_review"), original);
  assert.deepEqual(done.evidence.filter(item => item.kind === "plan_review").at(-1)?.checkIds, ["review-ac1"]);
});

test("DF-065 changed text reopens its original check despite earlier acceptance", async () => {
  const f = await fixture(true);
  const pending = await f.store.prove("owned");
  const reviewedHead = pending.committedState!.head;
  await f.store.recordPlanReview("owned", { decision: "accept", checkIds: ["caption"], reviewedHead,
    standaloneText: { checkId: "caption", path: "caption.txt", sha256: createHash("sha256").update("Caption").digest("hex") },
    humanFeedback: "I accept the exact caption file contents only." });
  await f.store.recordPlanReview("owned", { decision: "needs_changes", checkIds: ["review-ac1"], reviewedHead, humanFeedback: "Fix overlap." });
  f.changeCaption();
  await f.commit();
  const repaired = await f.store.prove("owned");
  assert.deepEqual(effectiveGateDisclosure(repaired).remainingReviewCheckIds, ["review-ac1", "caption"]);
  const partial = await f.store.recordPlanReview("owned", { decision: "accept", reviewedHead: repaired.committedState!.head,
    checkIds: ["review-ac1"], humanFeedback: "Layout now passes." });
  assert.equal(partial.phase, "hitl");
});

test("DF-065 partial acceptance does not hide a different untestable check", async () => {
  const f = await fixture(true);
  await f.store.prove("owned");
  await f.store.recordPlanReview("owned", { decision: "unable_to_test", checkIds: ["review-ac1"], humanFeedback: "No device" });
  const accepted = await f.store.recordPlanReview("owned", { decision: "accept", checkIds: ["caption"], humanFeedback: "Caption passed" });
  assert.match(checkpointStatus(accepted).next_action, /restore/i);
  const { proofProgress } = await import("../src/draft-publication-binding.js");
  assert.equal(proofProgress(accepted)?.progress, "unable-to-test");
});
