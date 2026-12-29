import assert from "node:assert/strict";
import test from "node:test";
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, readFile, readdir, rm, unlink, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import * as lifecycle from "../src/lifecycle.js";
import type { GateRunner, LifecycleHooks, SourceState, StateProbe } from "../src/lifecycle.js";
import { ensureAuthorizedLease, readAuthorized, readAuthorizedLease, releaseAuthorizedLease, writeAuthorized } from "../src/authority.js";
import { captainIssueIntent } from "../src/server.js";
import { git } from "../src/workspace.js";

const temp = () => mkdtemp(path.join(tmpdir(), "captain-codex-"));
const { checkpointStatus, LifecycleStore } = lifecycle;
const runner = (codes: Record<string, number>): GateRunner => async (command) => ({ exitCode: codes[command] ?? 0, stdout: command, stderr: "" });
const policy = { profile: "feature" as const, visualRequired: false, commands: { build: "build", ticket: "ticket", "feature-smoke": "smoke", "affected-regression": "affected", "super-smoke": "super", visual: "visual" }, artifactPaths: { build: "build.zip", smoke: "smoke.json", visual: "proof.png" }, redGate: { expectedExitCodes: [1], outputPattern: "ticket" } };
const binding = (root: string, worktree: string, branch = `captain/${path.basename(worktree)}`) => ({ branch, commonGitDir: path.join(root, ".git"), gitDir: path.join(root, ".git", "worktrees", path.basename(worktree)) });
const boundState = (root: string, worktree: string, head: string, tree: string, status = "", branch = `captain/${path.basename(worktree)}`) => ({ head, tree, status, branch, branchHead: head, commonGitDir: path.join(root, ".git"), topLevel: worktree, gitDir: path.join(root, ".git", "worktrees", path.basename(worktree)) });
const probe: StateProbe = async (cwd) => { const root = path.resolve(cwd, "..", "..", ".."); return boundState(root, cwd, "a".repeat(40), "c".repeat(40)); };

async function checkpointFixture(t: import("node:test").TestContext, hooks?: LifecycleHooks) {
  const container = await temp(), root = path.join(container, "repo"), data = path.join(container, "authority");
  t.after(async () => {
    assert.equal(path.dirname(container), path.resolve(tmpdir()));
    assert.ok(path.basename(container).startsWith("captain-codex-"));
    await rm(container, { recursive: true });
  });
  const worktree = path.join(root, ".captain-sdlc", "worktrees", "checkpoint");
  await mkdir(worktree, { recursive: true });
  const id = "checkpoint";
  const source: SourceState = boundState(root, worktree, "a".repeat(40), "c".repeat(40));
  const commands: string[] = [];
  let exitCode = 1, onRun: (() => void | Promise<void>) | undefined;
  const store = new LifecycleStore(data, async command => {
    commands.push(command);
    await onRun?.();
    return { exitCode, stdout: command, stderr: "" };
  }, async () => ({ ...source }), hooks);
  await store.markIntent({ intentId: id, sessionId: "checkpoint-first", turnId: "start", projectRoot: root, prompt: "implement checkpoint" });
  const started = await store.begin({ intentId: id, objective: "retained checkpoint", projectRoot: root, worktreePath: worktree,
    baseHead: source.head, ...binding(root, worktree), policy });
  await store.recordRed(id);
  async function commit(final = false) {
    Object.assign(source, { head: "b".repeat(40), branchHead: "b".repeat(40), tree: "d".repeat(40) });
    return store.recordCommit(id, { head: source.head, tree: source.tree, commitCount: 1, clean: true,
      subject: "fix(checkpoint): keep the verified scope (v1.0.1)", versionChanged: true, changelogChanged: true,
      preparedMergesValid: true, phaseCommitsValid: true }, final);
  }
  return { id, root, data, worktree, source, store, started, commands, commit,
    gate(code: number, sideEffect?: () => void | Promise<void>) { exitCode = code; onRun = sideEffect; } };
}

test("runtime compatibility authenticates retained work and refuses unsupported revisions without writing", async t => {
  const f = await checkpointFixture(t);
  const snapshot = async () => Promise.all(["run-revisions", "lease-revisions"].map(async bucket => {
    const names = (await readdir(path.join(f.data, bucket))).sort();
    return Promise.all(names.map(name => readFile(path.join(f.data, bucket, name), "utf8")));
  }));
  const before = await snapshot();
  const otherRuntime = new LifecycleStore(f.data, async () => { throw new Error("Unexpected gate execution"); });
  const retained = await otherRuntime.readRuntimeCompatibleRun(f.id);
  assert.equal(retained.runId, f.started.runId);
  assert.equal(retained.schemaVersion, 1);
  assert.deepEqual(retained.policy, f.started.policy);
  assert.ok(retained.sessionLeaseId);
  assert.deepEqual(await snapshot(), before);

  const previousRevisionSha256 = createHash("sha256").update(JSON.stringify(retained)).digest("hex");
  const changed = { ...retained, revision: retained.revision + 1, schemaVersion: 3, previousRevisionSha256 };
  const key = f.id + "-" + changed.revision;
  await writeAuthorized(f.data, "run-revisions", key, changed);
  await writeAuthorized(f.data, "run-watermarks", key, {
    intentId: f.id, runId: retained.runId, revision: changed.revision, previousRevisionSha256,
    runSha256: createHash("sha256").update(JSON.stringify(changed)).digest("hex")
  });
  const unsupported = await snapshot();
  await assert.rejects(otherRuntime.readRuntimeCompatibleRun(f.id), /schema transition is invalid/);
  assert.deepEqual(await snapshot(), unsupported);
});

test("signed phase checkpoint stores exact focused verification and reuses a passing receipt", async t => {
  const f = await checkpointFixture(t);
  await assert.rejects(f.store.verifyCheckpoint(f.id, f.source.head, "ticket"), /signed.*checkpoint/i);
  f.source.manifest = "c".repeat(64);
  await f.commit();
  const unverified = checkpointStatus(await f.store.status(f.id), f.source);
  assert.deepEqual([unverified.kind, unverified.verification, unverified.full_proof], ["phase", "unverified", false]);
  f.gate(0);
  const passed = await f.store.verifyCheckpoint(f.id, f.source.head, "ticket");
  assert.equal(passed.phase, "implement");
  const checkpoint = checkpointStatus(passed, f.source);
  assert.deepEqual([checkpoint.head, checkpoint.tree, checkpoint.verification, checkpoint.full_proof],
    [f.source.head, f.source.tree, "passed", false]);
  const { inputArtifacts, producerGeneration, ...receipt } = checkpoint.verification_receipt!;
  assert.deepEqual(inputArtifacts, { build: null });
  assert.match(producerGeneration!, /^[a-f0-9]{64}$/);
  assert.deepEqual(receipt, { kind: "checkpoint_verification", checkpointKind: "phase", head: f.source.head,
    tree: f.source.tree, scope: "ticket", commandSha256: createHash("sha256").update("ticket").digest("hex"), sourceManifest: "c".repeat(64), exitCode: 0 });
  assert.equal((await f.store.verifyCheckpoint(f.id, f.source.head, "ticket")).revision, passed.revision);
  f.source.manifest = "e".repeat(64);
  await assert.rejects(f.store.verifyCheckpoint(f.id, f.source.head, "ticket"), /clean signed source and input manifest/i);
  assert.deepEqual(f.commands, ["ticket", "ticket"]);
});

test("failed final proof reuses exact signed retry without a replacement commit", async t => {
  const f = await checkpointFixture(t);
  f.source.manifest = "c".repeat(64);
  f.source.productManifest = "e".repeat(64);
  await f.commit(true);
  await writeFile(path.join(f.worktree, "build.zip"), "same build");
  await writeFile(path.join(f.worktree, "smoke.json"), "same smoke");
  f.gate(0, () => {
    if (f.commands.at(-1) === "ticket") f.gate(1);
  });
  await assert.rejects(f.store.prove(f.id), /ticket proof failed/);
  const failed = await f.store.status(f.id);
  assert.deepEqual([failed.phase, failed.status], ["implement", "red"]);
  f.gate(0);
  await f.store.verifyCheckpoint(f.id, f.source.head, "ticket");
  const accepted = await f.store.verifyCheckpoint(f.id, f.source.head, "affected-regression");
  const before = f.commands.length;
  const recovered = await f.store.prove(f.id);
  assert.deepEqual([recovered.phase, recovered.status], ["complete", "green"]);
  assert.equal(recovered.committedState?.head, accepted.committedState?.head);
  assert.equal(recovered.committedState?.tree, accepted.committedState?.tree);
  assert.deepEqual(recovered.evidence.slice(0, accepted.evidence.length), accepted.evidence);
  assert.deepEqual(f.commands.slice(before), ["smoke"]);
  assert.equal((await f.store.prove(f.id)).revision, recovered.revision);
  assert.deepEqual(f.commands.slice(before), ["smoke"]);
});

async function prepareFailedFinalProofFixture(t: import("node:test").TestContext, hooks?: LifecycleHooks) {
  const f = await checkpointFixture(t, hooks);
  f.source.manifest = "c".repeat(64);
  f.source.productManifest = "e".repeat(64);
  await f.commit(true);
  await writeFile(path.join(f.worktree, "build.zip"), "original build");
  await writeFile(path.join(f.worktree, "smoke.json"), "original smoke");
  f.gate(0, () => {
    if (f.commands.at(-1) === "ticket") f.gate(1);
  });
  await assert.rejects(f.store.prove(f.id), /ticket proof failed/);
  const failed = await f.store.status(f.id);
  assert.deepEqual([failed.phase, failed.status], ["implement", "red"]);
  return f;
}

for (const changed of ["dirty", "head", "tree", "manifest"] as const) {
  test(`final proof recovery refuses ${changed} source before executing outstanding gates`, async t => {
    const f = await prepareFailedFinalProofFixture(t);
    f.gate(0);
    const verified = await f.store.verifyCheckpoint(f.id, f.source.head, "ticket");
    const before = f.commands.length;
    const changedSource: Record<typeof changed, Partial<SourceState>> = {
      dirty: { status: " M authored.txt" },
      head: { head: "f".repeat(40), branchHead: "f".repeat(40) },
      tree: { tree: "f".repeat(40) },
      manifest: { manifest: "f".repeat(64) },
    };
    Object.assign(f.source, changedSource[changed]);

    await assert.rejects(f.store.prove(f.id), /source|worktree|tree|head|manifest/i);

    const blocked = await f.store.status(f.id);
    assert.deepEqual(f.commands.slice(before), []);
    assert.deepEqual([blocked.phase, blocked.status], ["implement", "red"]);
    assert.deepEqual(blocked.committedState, verified.committedState);
    assert.deepEqual(blocked.evidence.slice(0, verified.evidence.length), verified.evidence);
    assert.equal(blocked.evidence.some(item => item.kind === "proof_passed"), false);
  });
}

test("recovery leaves the checkpoint red when a required scope still fails", async t => {
  const f = await prepareFailedFinalProofFixture(t);
  const firstFailure = await f.store.status(f.id);
  const before = f.commands.length;
  f.gate(1);

  await assert.rejects(f.store.prove(f.id), /ticket proof failed/);

  const secondFailure = await f.store.status(f.id);
  assert.deepEqual(f.commands.slice(before), ["ticket"]);
  assert.deepEqual([secondFailure.phase, secondFailure.status], ["implement", "red"]);
  assert.deepEqual(secondFailure.committedState, firstFailure.committedState);
  assert.deepEqual(secondFailure.evidence.slice(0, firstFailure.evidence.length), firstFailure.evidence);
  assert.equal(secondFailure.evidence.some(item => item.kind === "proof_passed"), false);

  f.gate(0);
  await f.store.verifyCheckpoint(f.id, f.source.head, "ticket");
  const retryBefore = f.commands.length;
  const recovered = await f.store.prove(f.id);
  assert.deepEqual(f.commands.slice(retryBefore), ["smoke", "affected"]);
  assert.deepEqual([recovered.phase, recovered.status], ["complete", "green"]);
  assert.deepEqual(recovered.committedState, firstFailure.committedState);
});

test("exact signed checkpoint survives pause and resume for proof recovery", async t => {
  const f = await prepareFailedFinalProofFixture(t);
  f.gate(0);
  const ticket = await f.store.verifyCheckpoint(f.id, f.source.head, "ticket");
  const before = f.commands.length;
  await f.store.pause(f.id, {
    summary: "Pause after verifying the signed ticket retry",
    nextSteps: ["Run the outstanding proof scopes from the retained checkpoint"],
  });
  await assert.rejects(f.store.prove(f.id), /pause|resume|ownership|active/i);
  assert.deepEqual(f.commands.slice(before), []);
  await f.store.markIntent({ intentId: "checkpoint-proof-resume", sessionId: "checkpoint-second",
    turnId: "resume", projectRoot: f.root, prompt: "resume the same task", resumeOf: f.id });
  const resumed = await f.store.resume("checkpoint-proof-resume");
  assert.equal(resumed.runId, ticket.runId);
  assert.equal(resumed.worktreePath, ticket.worktreePath);
  assert.deepEqual(resumed.committedState, ticket.committedState);

  const recovered = await f.store.prove(f.id);
  assert.deepEqual([recovered.phase, recovered.status], ["complete", "green"]);
  assert.deepEqual(recovered.committedState, ticket.committedState);
  assert.deepEqual(recovered.evidence.slice(0, ticket.evidence.length), ticket.evidence);
  assert.deepEqual(f.commands.slice(before), ["smoke", "affected"]);
});

test("proof recovery reruns a producer when its saved artifact bytes differ", async t => {
  const f = await prepareFailedFinalProofFixture(t);
  f.gate(0);
  const verified = await f.store.verifyCheckpoint(f.id, f.source.head, "ticket");
  await f.store.verifyCheckpoint(f.id, f.source.head, "feature-smoke");
  await writeFile(path.join(f.worktree, "build.zip"), "different build");
  const before = f.commands.length;

  const recovered = await f.store.prove(f.id);

  assert.deepEqual(f.commands.slice(before), ["build", "ticket", "smoke", "affected"]);
  assert.deepEqual([recovered.phase, recovered.status], ["complete", "green"]);
  assert.equal(recovered.committedState?.head, verified.committedState?.head);
  assert.deepEqual(recovered.evidence.slice(0, verified.evidence.length), verified.evidence);
});

test("recovery treats a smoke checkpoint as satisfied only with its bound artifact", async t => {
  const f = await prepareFailedFinalProofFixture(t);
  f.gate(0);
  await f.store.verifyCheckpoint(f.id, f.source.head, "ticket");
  await unlink(path.join(f.worktree, "smoke.json"));
  await f.store.verifyCheckpoint(f.id, f.source.head, "feature-smoke");
  const before = f.commands.length;
  await assert.rejects(f.store.prove(f.id), /smoke\.json|ENOENT/);
  assert.deepEqual(f.commands.slice(before), ["smoke"]);
  await writeFile(path.join(f.worktree, "smoke.json"), "new smoke");
  const smoke = await f.store.verifyCheckpoint(f.id, f.source.head, "feature-smoke");
  assert.equal(smoke.checkpoint?.verification_receipt?.artifact?.producedBy, "feature-smoke");
  const retry = f.commands.length;
  const result = await f.store.prove(f.id);
  assert.equal(result.status, "green");
  assert.deepEqual(f.commands.slice(retry), ["affected"]);
});

test("recovery resumes after a gate receipt was committed before the request was interrupted", async t => {
  let interrupt = false;
  const f = await prepareFailedFinalProofFixture(t, {
    afterRunRevision: async run => {
      if (interrupt && run.evidence.at(-1)?.scope === "feature-smoke") {
        interrupt = false;
        throw new Error("interrupted after signed smoke result");
      }
    },
  });
  f.gate(0);
  await f.store.verifyCheckpoint(f.id, f.source.head, "ticket");
  const before = f.commands.length;
  interrupt = true;
  await assert.rejects(f.store.prove(f.id), /interrupted after signed smoke result/);
  assert.deepEqual(f.commands.slice(before), ["smoke"]);
  const afterInterrupt = await f.store.status(f.id);
  assert.equal(afterInterrupt.phase, "prove");
  assert.equal(afterInterrupt.evidence.at(-1)?.scope, "feature-smoke");
  const completed = await f.store.prove(f.id);
  assert.equal(completed.status, "green");
  assert.deepEqual(f.commands.slice(before), ["smoke", "affected"]);
  assert.deepEqual(completed.evidence.slice(0, afterInterrupt.evidence.length), afterInterrupt.evidence);
});

test("concurrent recovery cannot execute the same outstanding gate", async t => {
  const f = await prepareFailedFinalProofFixture(t);
  f.gate(0);
  await f.store.verifyCheckpoint(f.id, f.source.head, "ticket");
  let started!: () => void, release!: () => void;
  const entered = new Promise<void>(resolve => { started = resolve; });
  const finish = new Promise<void>(resolve => { release = resolve; });
  f.gate(0, async () => {
    if (f.commands.at(-1) === "smoke") {
      started();
      await finish;
    }
  });
  const before = f.commands.length;
  const first = f.store.prove(f.id);
  await entered;
  try {
    await assert.rejects(f.store.prove(f.id), /leased|owner|concurrent/i);
    assert.deepEqual(f.commands.slice(before), ["smoke"]);
  } finally {
    release();
  }
  assert.equal((await first).status, "green");
  assert.deepEqual(f.commands.slice(before), ["smoke", "affected"]);
});

test("a new clean candidate needs fresh proof after the prior ticket was verified", async t => {
  const f = await prepareFailedFinalProofFixture(t);
  f.gate(0);
  const verified = await f.store.verifyCheckpoint(f.id, f.source.head, "ticket");
  const previousPhaseHead = f.source.head;
  Object.assign(f.source, { head: "d".repeat(40), branchHead: "d".repeat(40), tree: "f".repeat(40), manifest: "f".repeat(64) });
  await f.store.recordCommit(f.id, {
    head: f.source.head, tree: f.source.tree, commitCount: 2, clean: true,
    previousPhaseHead, previousPhaseRetained: true,
    subject: "fix(checkpoint): repair the changed source (v1.0.2)", versionChanged: true,
    changelogChanged: true, preparedMergesValid: true, phaseCommitsValid: true,
  });
  const before = f.commands.length;
  const result = await f.store.prove(f.id);
  assert.equal(result.status, "green");
  assert.deepEqual(f.commands.slice(before), ["build", "ticket", "smoke", "affected"]);
  assert.equal(result.committedState?.head, f.source.head);
  assert.deepEqual(result.evidence.slice(0, verified.evidence.length), verified.evidence);
});

for (const stopped of ["after receipt", "before receipt", "after failed receipt", "after checkpoint receipt"] as const) {
  test("proof handles an owner process stopped " + stopped, async t => {
    const f = await prepareFailedFinalProofFixture(t);
    f.gate(0);
    await f.store.verifyCheckpoint(f.id, f.source.head, "ticket");
    const child = [
      "const [moduleUrl, data, sourceJson, stop] = process.argv.slice(1);",
      "const { LifecycleStore } = await import(moduleUrl);",
      "const source = JSON.parse(sourceJson);",
      "const store = new LifecycleStore(data, async command => {",
      "  if (command !== 'smoke') throw new Error('Unexpected action before interruption: ' + command);",
      "  if (stop === 'before receipt') process.exit(76);",
      "  return { exitCode: stop === 'after failed receipt' ? 1 : 0, stdout: command, stderr: '' };",
      "}, async () => source, {",
      "  afterRunRevision: async run => {",
      "    if (run.evidence.at(-1)?.scope === 'feature-smoke') process.exit(75);",
      "  },",
      "});",
      "if (stop === 'after checkpoint receipt') await store.verifyCheckpoint('checkpoint', source.head, 'feature-smoke');",
      "else await store.prove('checkpoint');",
    ].join("\n");
    const moduleUrl = new URL("../src/lifecycle.ts", import.meta.url).href;
    const exitCode = await new Promise<number | string | null>((resolve, reject) => {
      execFile(process.execPath, ["--import", "tsx", "--input-type=module", "-e", child,
        moduleUrl, f.data, JSON.stringify(f.source), stopped], { windowsHide: true }, (error, _stdout, stderr) => {
        if (stderr) reject(new Error(stderr));
        else resolve(error?.code ?? 0);
      });
    });
    assert.equal(exitCode, stopped === "before receipt" ? 76 : 75);
    const interrupted = await f.store.status(f.id);
    const before = f.commands.length;
    if (stopped === "before receipt") {
      await assert.rejects(f.store.prove(f.id), /leased|producer/i);
      assert.deepEqual(f.commands.slice(before), []);
      assert.equal((await f.store.status(f.id)).revision, interrupted.revision);
    } else {
      assert.equal(interrupted.evidence.at(-1)?.scope, "feature-smoke");
      const result = await f.store.prove(f.id);
      assert.equal(result.status, "green");
      assert.deepEqual(f.commands.slice(before), stopped === "after failed receipt" ? ["smoke", "affected"] : ["affected"]);
    }
  });
}

test("checkpoint verification refuses dirty or superseded source and preserves it across signed pause and resume", async t => {
  const f = await checkpointFixture(t);
  await f.commit();
  await assert.rejects(f.store.verifyCheckpoint(f.id, "e".repeat(40), "ticket"), /checkpoint.*head|revision/i);
  const authored = path.join(f.worktree, "authored.txt");
  await writeFile(authored, "Local work after the checkpoint\n");
  f.source.status = " M authored.txt";
  await assert.rejects(f.store.verifyCheckpoint(f.id, f.source.head, "ticket"), /clean.*checkpoint|checkpoint.*clean/i);
  assert.deepEqual(f.commands, ["ticket"]);
  const exactSource = { ...f.source };
  const paused = await f.store.pause(f.id, { summary: "Retain local edits", nextSteps: ["Finish the narrow follow-up"] });
  assert.equal(paused.checkpoint?.worktree, "dirty");
  assert.match(paused.checkpoint!.next_action, /preserve/i);
  assert.deepEqual(paused.worktreeState, exactSource);
  const signedStatus = await f.store.status(f.id);
  assert.equal(Object.hasOwn(signedStatus, "checkpoint"), false);
  assert.equal((await f.store.checkpointProjection(signedStatus)).worktree, "dirty");
  await assert.rejects(f.store.verifyCheckpoint(f.id, f.source.head, "ticket"), /resume|ownership/i);
  await f.store.markIntent({ intentId: "checkpoint-resume", sessionId: "checkpoint-second", turnId: "resume", projectRoot: f.root,
    prompt: "resume the same task", resumeOf: f.id });
  const resumed = await f.store.resume("checkpoint-resume");
  assert.equal(resumed.runId, f.started.runId);
  assert.equal(resumed.worktreePath, f.worktree);
  assert.equal(resumed.checkpoint?.worktree, "dirty");
  assert.deepEqual((await f.store.resume("checkpoint-resume")).checkpoint, resumed.checkpoint);
  assert.deepEqual(f.source, exactSource);
  assert.equal(await readFile(authored, "utf8"), "Local work after the checkpoint\n");
  f.source.status = "";
  f.gate(0, () => { f.source.status = "?? unexpected.txt"; });
  await assert.rejects(f.store.verifyCheckpoint(f.id, f.source.head, "ticket"), /clean.*checkpoint|checkpoint.*clean/i);
  assert.equal((await f.store.status(f.id)).evidence.some(item => item.kind === "checkpoint_verification"), false);
});

test("final checkpoint verification may fail and retry without satisfying the full proof gate", async t => {
  const f = await checkpointFixture(t);
  await f.commit(true);
  await assert.rejects(f.store.verifyCheckpoint(f.id, f.source.head, "build"), /trusted.*focused|trusted.*checkpoint/i);
  const failed = await f.store.verifyCheckpoint(f.id, f.source.head, "ticket");
  assert.equal(checkpointStatus(failed).verification, "failed");
  assert.equal(failed.phase, "prove");
  f.gate(0);
  const checked = await f.store.verifyCheckpoint(f.id, f.source.head, "ticket");
  assert.equal(checkpointStatus(checked).kind, "final_candidate");
  assert.equal(checkpointStatus(checked).verification, "passed");
  assert.equal(checkpointStatus(checked).full_proof, false);
  assert.doesNotMatch(JSON.stringify(checked.evidence), /proof_passed/);
  await writeFile(path.join(f.worktree, "build.zip"), "synthetic build");
  await writeFile(path.join(f.worktree, "smoke.json"), "synthetic smoke");
  const completed = await f.store.prove(f.id);
  assert.equal(completed.status, "green");
  assert.equal(checkpointStatus(completed).full_proof, true);
  assert.deepEqual(f.commands.slice(-4), ["build", "ticket", "smoke", "affected"]);
});

test("repository-scoped intent discovery isolates foreign history and rejects local invalid history", async t => {
  const container = await temp(), foreign = path.join(container, "foreign"), data = path.join(container, "authority");
  const unrelated = path.join(container, "unrelated");
  t.after(async () => {
    assert.equal(path.dirname(container), path.resolve(tmpdir()));
    assert.ok(path.basename(container).startsWith("captain-codex-"));
    await rm(container, { recursive: true });
  });
  await mkdir(foreign);
  await mkdir(unrelated);
  await git(["init", "-b", "main"], foreign);
  await git(["init", "-b", "main"], unrelated);
  const worktree = path.join(foreign, ".captain-sdlc", "worktrees", "legacy");
  const store = new LifecycleStore(data, runner({}), probe);
  await store.markIntent({ intentId: "foreign-legacy", sessionId: "legacy", turnId: "start", projectRoot: foreign, prompt: "legacy task" });
  const run = await store.begin({ intentId: "foreign-legacy", objective: "legacy task", projectRoot: foreign,
    worktreePath: worktree, baseHead: "a".repeat(40), ...binding(foreign, worktree), policy });
  const stored = await readAuthorized<Record<string, unknown>>(data, "run-revisions", `foreign-legacy-${run.revision}`);
  const previousRevisionSha256 = createHash("sha256").update(JSON.stringify(stored)).digest("hex");
  await writeAuthorized(data, "run-revisions", `foreign-legacy-${run.revision + 1}`, {
    ...stored, revision: run.revision + 1, previousRevisionSha256, schemaVersion: 2, phase: "implement",
    documentationScope: { schemaVersion: 2 }
  });
  await assert.rejects(store.doctor(), /signed run documentation schema transition/);
  assert.deepEqual(await store.doctor(path.join(unrelated, ".git")), { activeRuns: [], pausedHandoffs: [] });
  await assert.rejects(store.doctor(run.commonGitDir), /signed run documentation schema transition/);
  const authorityState = async () => Promise.all(["run-revisions", "lease-revisions"].map(async bucket => {
    const names = (await readdir(path.join(data, bucket))).sort();
    return Promise.all(names.map(name => readFile(path.join(data, bucket, name), "utf8")));
  }));
  const before = await authorityState();
  const request = { session_id: "new-session", turn_id: "new-task", prompt: "Implement an independent task", task_id: "NEW" };
  const issued = await captainIssueIntent(store, { ...request, project_root: unrelated });
  assert.match(issued.begin_instruction!, /captain_begin_implementation/);
  await assert.rejects(captainIssueIntent(store, { ...request, project_root: foreign, turn_id: "inspect-foreign" }),
    /signed run documentation schema transition/);
  assert.deepEqual(await authorityState(), before);
});

test("one-time intent starts one idempotent owned run and rejects changed replay arguments", async () => {
  const root = await temp(); const data = await temp();
  const worktree = path.join(root, ".captain-sdlc", "worktrees", "x");
  const store = new LifecycleStore(data, runner({}), probe);
  await store.markIntent({ intentId: "intent-1", sessionId: "s", turnId: "t", projectRoot: root, prompt: "implement x" });
  const run = await store.begin({ intentId: "intent-1", objective: "implement x", projectRoot: root, worktreePath: worktree, baseHead: "a".repeat(40), ...binding(root, worktree), policy });
  assert.equal(run.phase, "tdd_red");
  assert.deepEqual(await store.begin({ intentId: "intent-1", objective: "implement x", projectRoot: root, worktreePath: run.worktreePath, baseHead: run.baseHead, branch: run.branch, commonGitDir: run.commonGitDir, gitDir: run.gitDir, policy }), run);
  await assert.rejects(() => store.begin({ intentId: "intent-1", objective: "again", projectRoot: root, worktreePath: run.worktreePath, baseHead: run.baseHead, branch: run.branch, commonGitDir: run.commonGitDir, gitDir: run.gitDir, policy }), /signed begin reservation/);
});

test("later turns require a fresh one-time resume intent", async () => {
  const root = await temp(), data = await temp(), store = new LifecycleStore(data, runner({}), probe);
  const worktree = path.join(root, ".captain-sdlc", "worktrees", "x");
  await store.markIntent({ intentId: "start", sessionId: "s", turnId: "t1", projectRoot: root, prompt: "implement x" });
  await store.begin({ intentId: "start", objective: "x", projectRoot: root, worktreePath: worktree, baseHead: "a".repeat(40), ...binding(root, worktree), policy });
  await store.markIntent({ intentId: "resume", sessionId: "s", turnId: "t2", projectRoot: root, prompt: "approved", resumeOf: "start" });
  const resumed = await store.resume("resume"); assert.equal(resumed.turnId, "t2"); assert.ok(await store.permitFor("s", "t2"));
  assert.deepEqual(await store.resume("resume"), resumed);
});

test("resume retries exactly after the intent is consumed but before the resumed run revision", async () => {
  const root = await temp(), data = await temp(), worktree = path.join(root, ".captain-sdlc", "worktrees", "resume"), base = new LifecycleStore(data, runner({}), probe);
  await base.markIntent({ intentId: "resume-start", sessionId: "s", turnId: "t1", projectRoot: root, prompt: "start" }); await base.begin({ intentId: "resume-start", objective: "start", projectRoot: root, worktreePath: worktree, baseHead: "a".repeat(40), ...binding(root, worktree), policy }); await base.markIntent({ intentId: "resume-crash", sessionId: "s", turnId: "t2", projectRoot: root, prompt: "continue", resumeOf: "resume-start" });
  let crashed = false; const interrupted = new LifecycleStore(data, runner({}), probe, { afterResumeReserved: async () => { if (!crashed) { crashed = true; throw new Error("crash after resume reservation"); } } }); await assert.rejects(() => interrupted.resume("resume-crash"), /crash after resume reservation/);
  const recovered = await new LifecycleStore(data, runner({}), probe).resume("resume-crash"); assert.equal(recovered.turnId, "t2"); assert.ok(await base.permitFor("s", "t2")); assert.equal((await new LifecycleStore(data, runner({}), probe).resume("resume-crash")).revision, recovered.revision);
});

test("an explicit paused handoff transfers ownership to a new session", async () => {
  const root = await temp(), data = await temp(), worktree = path.join(root, ".captain-sdlc", "worktrees", "handoff"), store = new LifecycleStore(data, runner({ ticket: 1 }), probe);
  await store.markIntent({ intentId: "handoff", sessionId: "agent-a", turnId: "turn-a", projectRoot: root, prompt: "implement handoff" });
  await store.begin({ intentId: "handoff", objective: "implement handoff", projectRoot: root, worktreePath: worktree, baseHead: "a".repeat(40), ...binding(root, worktree), policy });
  await store.recordRed("handoff", "ticket");
  await store.markIntent({ intentId: "handoff-resume", sessionId: "agent-b", turnId: "turn-b", projectRoot: root, prompt: "continue", resumeOf: "handoff" });
  await assert.rejects(store.resume("handoff-resume"), /owner must pause/);
  await store.pause("handoff", { summary: "Owner releases the run", nextSteps: ["Continue the original task"] });
  const resumed = await store.resume("handoff-resume");
  assert.equal(resumed.sessionId, "agent-b");
  assert.equal(resumed.turnId, "turn-b");
  assert.ok(await store.permitFor("agent-b", "turn-b"));
  assert.equal(await store.permitFor("agent-a", "turn-a"), null);
});

test("pause records a compact evidence-rich handoff packet", async () => {
  const root = await temp(), data = await temp(), worktree = path.join(root, ".captain-sdlc", "worktrees", "pause"), store = new LifecycleStore(data, runner({ ticket: 1 }), probe);
  await mkdir(path.join(worktree, "Assets"), { recursive: true }); await writeFile(path.join(worktree, "Assets", "Plan.md"), "# Placement plan\n\nDetails.\n");
  await store.markIntent({ intentId: "pause", sessionId: "agent-a", turnId: "turn-a", projectRoot: root, prompt: "implement pause" });
  await store.begin({ intentId: "pause", objective: "implement pause", projectRoot: root, worktreePath: worktree, baseHead: "a".repeat(40), ...binding(root, worktree), policy });
  await store.recordRed("pause", "ticket");
  assert.deepEqual(await store.migratePlanState("pause", ["Assets/Plan.md"]), ["Assets/Plan.md"]);
  const handoff = await store.pause("pause", { summary: "Placement tests are red by design.", planPath: "Assets/Plan.md", phaseLabel: "Phase E", completedSteps: ["Mapped the placement seam"], nextSteps: ["Implement typed clearance"], blockers: ["Need a Unity editor session"], context: "Do not touch unrelated dirty files." });
  assert.equal(handoff.phaseLabel, "Phase E");
  assert.deepEqual(handoff.completedSteps, ["Mapped the placement seam"]);
  assert.equal(handoff.resumeDirective, "[Captain resume: pause]");
  assert.equal(handoff.worktreeState?.branch, "captain/pause");
  const pausedPlan = await readFile(path.join(worktree, "Assets", "Plan.md"), "utf8"); assert.match(pausedPlan, /status: blocked/); assert.match(pausedPlan, /phase: Phase E/); assert.match(pausedPlan, /Implement typed clearance/);
  await store.markIntent({ intentId: "pause-resume", sessionId: "agent-b", turnId: "turn-b", projectRoot: root, prompt: "continue", resumeOf: "pause" }); await store.resume("pause-resume");
  assert.match(await readFile(path.join(worktree, "Assets", "Plan.md"), "utf8"), /status: in-progress/);
});

test("plan migration is selected, bounded, idempotent, and rejects escape paths", async () => {
  const root = await temp(), data = await temp(), worktree = path.join(root, ".captain-sdlc", "worktrees", "plans"), store = new LifecycleStore(data, runner({ ticket: 1 }), probe);
  await mkdir(path.join(worktree, "Plan"), { recursive: true }); await writeFile(path.join(worktree, "Plan", "Selected.md"), "# Selected\r\n\r\nWork.\r\n");
  await store.markIntent({ intentId: "plans", sessionId: "s", turnId: "t", projectRoot: root, prompt: "migrate plans" }); await store.begin({ intentId: "plans", objective: "migrate plans", projectRoot: root, worktreePath: worktree, baseHead: "a".repeat(40), ...binding(root, worktree), policy }); await store.recordRed("plans", "ticket");
  assert.deepEqual(await store.migratePlanState("plans", ["Plan/Selected.md"]), ["Plan/Selected.md"]); assert.deepEqual(await store.migratePlanState("plans", ["Plan/Selected.md"]), []);
  assert.match(await readFile(path.join(worktree, "Plan", "Selected.md"), "utf8"), /<!-- captain:work-state\r\nstatus: in-progress/);
  await assert.rejects(() => store.migratePlanState("plans", ["../outside.md"]), /unsafe plan path/);
});

test("requires a failing ticket test before implementation", async () => {
  const root = await temp(); const data = await temp(); const store = new LifecycleStore(data, runner({ ticket: 0 }), probe);
  const worktree = path.join(root, ".captain-sdlc", "worktrees", "x");
  await store.markIntent({ intentId: "i", sessionId: "s", turnId: "t", projectRoot: root, prompt: "fix x" });
  await store.begin({ intentId: "i", objective: "fix x", projectRoot: root, worktreePath: worktree, baseHead: "a".repeat(40), ...binding(root, worktree), policy });
  await assert.rejects(() => store.recordRed("i", "ticket"), /expected failing test result/);
});

test("targeted runs reject a detached or switched branch before the red gate", async () => {
  const root = await temp(), data = await temp(), worktree = path.join(root, ".captain-sdlc", "worktrees", "x"), common = path.join(root, ".git");
  const wrongBranchProbe: StateProbe = async () => ({ ...boundState(root, worktree, "a".repeat(40), "c".repeat(40), "", "other/branch") });
  const store = new LifecycleStore(data, runner({ ticket: 1 }), wrongBranchProbe);
  await store.markIntent({ intentId: "targeted", sessionId: "s", turnId: "t", projectRoot: root, prompt: "integrate", targetBranch: "colony/spike", targetOid: "a".repeat(40) });
  const lease = await store.acquireTargetLease("targeted", common, "colony/spike", "a".repeat(40));
  await store.begin({ intentId: "targeted", objective: "integrate", projectRoot: root, worktreePath: worktree, baseHead: "a".repeat(40), targetBranch: "colony/spike", ...binding(root, worktree, "colony/spike"), ...lease, policy });
  await assert.rejects(() => store.recordRed("targeted", "ticket"), /branch binding/);
});

test("ordinary Captain runs also reject a switched owned branch", async () => {
  const root = await temp(), data = await temp(), common = path.join(root, ".git"), wrongBranchProbe: StateProbe = async () => ({ head: "a".repeat(40), tree: "c".repeat(40), status: "", branch: "primary", branchHead: "a".repeat(40), commonGitDir: common, topLevel: path.join(root, ".captain-sdlc", "worktrees", "x"), gitDir: path.join(common, "worktrees", "x") });
  const store = new LifecycleStore(data, runner({ ticket: 1 }), wrongBranchProbe);
  await store.markIntent({ intentId: "ordinary", sessionId: "s", turnId: "t", projectRoot: root, prompt: "implement" });
  await store.begin({ intentId: "ordinary", objective: "implement", projectRoot: root, worktreePath: path.join(root, ".captain-sdlc", "worktrees", "x"), baseHead: "a".repeat(40), branch: "captain/ordinary", commonGitDir: common, gitDir: path.join(common, "worktrees", "x"), policy });
  await assert.rejects(() => store.recordRed("ordinary", "ticket"), /worktree branch binding/);
});

test("target branch lease admits one intent and rejects a concurrent owner", async () => {
  const data = await temp(), first = new LifecycleStore(data, runner({}), probe), second = new LifecycleStore(data, runner({}), probe), common = path.join(await temp(), ".git");
  const lease = await first.acquireTargetLease("first", common, "colony/spike", "a".repeat(40)); assert.match(lease.leaseId, /^[a-f0-9]{64}$/); assert.match(lease.leaseToken, /^[0-9a-f-]{36}$/);
  await assert.rejects(() => second.acquireTargetLease("first", common, "colony/spike", "a".repeat(40)), /leased/);
  await assert.rejects(() => second.acquireTargetLease("second", common, "colony/spike", "a".repeat(40)), /leased/);
  await assert.rejects(() => first.releaseTargetLease(lease.leaseId, "first", "wrong-token"), /generation/);
  await first.releaseTargetLease(lease.leaseId, "first", lease.leaseToken);
  const successor = await second.acquireTargetLease("second", common, "colony/spike", "a".repeat(40)); assert.equal(successor.leaseId, lease.leaseId);
  await assert.rejects(() => first.releaseTargetLease(lease.leaseId, "first", lease.leaseToken), /generation/); await assert.rejects(() => first.acquireTargetLease("third", common, "colony/spike", "a".repeat(40)), /leased/); await second.releaseTargetLease(successor.leaseId, "second", successor.leaseToken);
});

test("authority refuses a malformed signing key instead of silently replacing it", async () => { const data = await temp(); await writeFile(path.join(data, "authority.key"), "AA=="); await assert.rejects(() => ensureAuthorizedLease(data, "lease", { intentId: "i", leaseToken: "t" }), /exactly 32 bytes/); });

test("lease watermark rejects exact removal of the authenticated journal tail", async () => { const data = await temp(), leaseId = "watermarked"; await ensureAuthorizedLease(data, leaseId, { intentId: "first", leaseToken: "one" }); await releaseAuthorizedLease(data, leaseId, "first", "one"); await ensureAuthorizedLease(data, leaseId, { intentId: "second", leaseToken: "two" }); const names = (await readdir(path.join(data, "lease-revisions"))).filter(name => name.startsWith(`${leaseId}-`)).sort((left, right) => Number(left.slice(leaseId.length + 1, -5)) - Number(right.slice(leaseId.length + 1, -5))), tail = names.at(-1)!; await unlink(path.join(data, "lease-revisions", tail)); await assert.rejects(() => readAuthorizedLease(data, leaseId), /watermark/); });

test("intermediate phase history must extend the previously recorded phase head", async () => {
  let probedHead = "a".repeat(40), probedTree = "c".repeat(40);
  const root = await temp(), data = await temp(), worktree = path.join(root, ".captain-sdlc", "worktrees", "x");
  const phaseProbe: StateProbe = async () => boundState(root, worktree, probedHead, probedTree);
  const store = new LifecycleStore(data, runner({ ticket: 1 }), phaseProbe);
  await store.markIntent({ intentId: "history", sessionId: "s", turnId: "t", projectRoot: root, prompt: "integrate" });
  await store.begin({ intentId: "history", objective: "integrate", projectRoot: root, worktreePath: worktree, baseHead: "a".repeat(40), ...binding(root, worktree), policy }); await store.recordRed("history", "ticket");
  probedHead = "b".repeat(40);
  const first = { head: probedHead, tree: probedTree, commitCount: 1, clean: true, subject: "chore(x): first (v1.0.1)", versionChanged: true, changelogChanged: true, preparedMergesValid: true, phaseCommitsValid: true, previousPhaseRetained: true };
  await store.recordCommit("history", first, false); probedHead = "d".repeat(40); probedTree = "e".repeat(40);
  await assert.rejects(() => store.recordCommit("history", { ...first, head: probedHead, tree: probedTree, commitCount: 1, previousPhaseHead: first.head, previousPhaseRetained: false }, true), /extend the preceding phase/);
});

test("a signed prepared commit can resume at its exact CAS candidate and finalize", async () => {
  let head = "a".repeat(40); const root = await temp(), data = await temp(), worktree = path.join(root, ".captain-sdlc", "worktrees", "x"), commitProbe: StateProbe = async () => boundState(root, worktree, head, "c".repeat(40));
  const store = new LifecycleStore(data, runner({ ticket: 1 }), commitProbe);
  await store.markIntent({ intentId: "recover", sessionId: "s", turnId: "t1", projectRoot: root, prompt: "integrate" });
  await store.begin({ intentId: "recover", objective: "integrate", projectRoot: root, worktreePath: worktree, baseHead: head, ...binding(root, worktree), policy }); await store.recordRed("recover", "ticket");
  const candidate = "b".repeat(40), request = { paths: ["VERSION"], subject: "fix(x): recover (v1.0.1)", final: false };
  const operation = await store.acquireCommitOperation("recover", request); await store.recordPreparedCommit("recover", { preCommitHead: head, candidate, tree: "c".repeat(40), ...request }, operation); head = candidate;
  await store.markIntent({ intentId: "recover-resume", sessionId: "s", turnId: "t2", projectRoot: root, prompt: "continue", resumeOf: "recover" }); assert.equal((await store.resume("recover-resume")).turnId, "t2");
  await store.recordCommit("recover", { head, tree: "c".repeat(40), commitCount: 1, clean: true, subject: "fix(x): recover (v1.0.1)", versionChanged: true, changelogChanged: true, preparedMergesValid: true, phaseCommitsValid: true, previousPhaseRetained: true }, false);
  assert.equal((await store.status("recover")).preparedCommit, undefined); assert.equal((await store.status("recover")).commitOperation, undefined);
});

test("advanced signed candidate recovers a paused run without replacing its worktree", async () => {
  let head = "a".repeat(40); const root = await temp(), data = await temp(), worktree = path.join(root, ".captain-sdlc", "worktrees", "x");
  const store = new LifecycleStore(data, runner({ ticket: 1 }), async () => boundState(root, worktree, head, "d".repeat(40)));
  await store.markIntent({ intentId: "advanced", sessionId: "s", turnId: "t1", projectRoot: root, prompt: "implement" });
  await store.begin({ intentId: "advanced", objective: "implement", projectRoot: root, worktreePath: worktree, baseHead: head, ...binding(root, worktree), policy });
  await store.recordRed("advanced", "ticket");
  const candidate = "b".repeat(40), descendant = "e".repeat(40), request = { paths: ["VERSION"], subject: "fix(x): prepared (v1.0.1)", final: false };
  const operation = await store.acquireCommitOperation("advanced", request);
  await store.recordPreparedCommit("advanced", { preCommitHead: head, candidate, tree: "c".repeat(40), ...request }, operation);
  head = descendant;
  await store.pause("advanced", { summary: "Interrupted after commit", nextSteps: ["Resume the same task"] });
  const evidence = { head, tree: "d".repeat(40), commitCount: 2, clean: false, subject: "fix(x): later (v1.0.2)", versionChanged: true, changelogChanged: true, phaseCommitsValid: true, preparedMergesValid: true, previousPhaseRetained: true };
  await assert.rejects(() => store.recoverAdvancedPreparedCommit("advanced", evidence, [descendant], { tree: "c".repeat(40), subject: request.subject }), /first-parent/);
  const recovered = await store.recoverAdvancedPreparedCommit("advanced", evidence, [candidate, descendant], { tree: "c".repeat(40), subject: request.subject });
  assert.equal(recovered.committedState?.head, descendant); assert.equal(recovered.preparedCommit, undefined); assert.equal(recovered.worktreePath, worktree);
  await store.markIntent({ intentId: "advanced-resume", sessionId: "s", turnId: "t2", projectRoot: root, prompt: "continue", resumeOf: "advanced" });
  assert.equal((await store.resume("advanced-resume")).status, "running");
});

test("commit operation restart reconciles reservation-before-lease and stale post-release lease", async () => {
  const root = await temp(), data = await temp(), worktree = path.join(root, ".captain-sdlc", "worktrees", "x"), store = new LifecycleStore(data, runner({ ticket: 1 }), probe), request = { paths: ["VERSION"], subject: "fix(x): reserve (v1.0.1)", final: false };
  await store.markIntent({ intentId: "operation-restart", sessionId: "s", turnId: "t", projectRoot: root, prompt: "commit" });
  await store.begin({ intentId: "operation-restart", objective: "commit", projectRoot: root, worktreePath: worktree, baseHead: "a".repeat(40), ...binding(root, worktree), policy }); await store.recordRed("operation-restart", "ticket");
  const reserved = await store.reserveCommitOperation("operation-restart", request); assert.equal(reserved.stage, "reserved");
  const restarted = new LifecycleStore(data, runner({}), probe), authorized = await restarted.acquireCommitOperation("operation-restart", request); assert.equal(authorized.stage, "authorized"); assert.equal(authorized.leaseToken, reserved.leaseToken);
  await assert.rejects(() => restarted.acquireCommitOperation("operation-restart", { ...request, subject: "fix(x): different (v1.0.2)" }), /already active/);
  await restarted.discardCommitOperation("operation-restart", authorized);
  await ensureAuthorizedLease(data, authorized.leaseId, { intentId: "operation-restart", leaseToken: authorized.leaseToken, runId: (await restarted.status("operation-restart")).runId, requestSha256: authorized.requestSha256, operation: "prepared-commit" });
  const replacement = await restarted.acquireCommitOperation("operation-restart", { ...request, subject: "fix(x): next (v1.0.2)" }); assert.equal(replacement.stage, "authorized"); assert.notEqual(replacement.leaseToken, authorized.leaseToken);
  await restarted.discardCommitOperation("operation-restart", replacement);
});

test("stale lifecycle updates cannot overwrite a reserved commit operation", async () => {
  let ticketCalls = 0, checkStarted!: () => void, releaseCheck!: () => void;
  const started = new Promise<void>(resolve => { checkStarted = resolve; }), release = new Promise<void>(resolve => { releaseCheck = resolve; });
  const root = await temp(), data = await temp(), worktree = path.join(root, ".captain-sdlc", "worktrees", "x"), store = new LifecycleStore(data, async command => { if (ticketCalls++ === 0) return { exitCode: 1, stdout: command, stderr: "" }; checkStarted(); await release; return { exitCode: 0, stdout: command, stderr: "" }; }, probe);
  await store.markIntent({ intentId: "stale-update", sessionId: "s", turnId: "t", projectRoot: root, prompt: "commit" });
  await store.begin({ intentId: "stale-update", objective: "commit", projectRoot: root, worktreePath: worktree, baseHead: "a".repeat(40), ...binding(root, worktree), policy }); await store.recordRed("stale-update", "ticket");
  const staleCheck = store.runCheck("stale-update", "ticket"); await started;
  const operation = await store.acquireCommitOperation("stale-update", { paths: ["VERSION"], subject: "fix(x): serialize (v1.0.1)", final: false }); releaseCheck();
  await assert.rejects(() => staleCheck, /changed concurrently/);
  assert.equal((await store.status("stale-update")).commitOperation?.leaseToken, operation.leaseToken);
  await store.discardCommitOperation("stale-update", operation);
});

test("authoritative run revisions heal crashed and out-of-order projections and watermark tail loss", async () => {
  const root = await temp(), data = await temp(), worktree = path.join(root, ".captain-sdlc", "worktrees", "projection"); let armed = false, crashed = false;
  const store = new LifecycleStore(data, runner({ ticket: 1 }), probe, { afterRunRevision: async () => { if (armed && !crashed) { crashed = true; throw new Error("crash after authoritative revision"); } } }); await store.markIntent({ intentId: "projection", sessionId: "s", turnId: "t", projectRoot: root, prompt: "project" }); await store.begin({ intentId: "projection", objective: "project", projectRoot: root, worktreePath: worktree, baseHead: "a".repeat(40), ...binding(root, worktree), policy });
  const stale = await readAuthorized<any>(data, "runs", "projection"); armed = true; await assert.rejects(() => store.recordRed("projection", "ticket"), /crash after authoritative revision/); const healed = await store.status("projection"); assert.equal(healed.phase, "implement"); assert.equal((await readAuthorized<any>(data, "runs", "projection")).revision, healed.revision);
  await writeAuthorized(data, "runs", "projection", stale); assert.equal((await store.status("projection")).revision, healed.revision); assert.equal((await readAuthorized<any>(data, "runs", "projection")).revision, healed.revision);
  const { default: fs } = await import("node:fs");
  const { syncBuiltinESMExports } = await import("node:module");
  const key = path.join(data, "authority.key"), read = fs.promises.readFile;
  let keys = 0;
  fs.promises.readFile = (async (file: string, encoding: "utf8") => {
    if (file === key) keys++;
    return read(file, encoding);
  }) as typeof read;
  syncBuiltinESMExports();
  try {
    assert.equal((await store["run"]("projection")).revision, healed.revision);
    assert.equal(keys, 2, "authenticate the complete run against one stable key");
  } finally {
    fs.promises.readFile = read;
    syncBuiltinESMExports();
  }
  const savedKey = await readFile(key);
  await unlink(key);
  await assert.rejects(store["run"]("projection"), /authority key disappeared/);
  await writeFile(key, savedKey);
  const mark = path.join(data, "run-watermarks", "projection-0.json");
  const bytes = await readFile(mark, "utf8");
  await unlink(mark);
  await store.status("projection");
  assert.equal(await readFile(mark, "utf8"), bytes);
  await writeFile(mark, JSON.stringify({ ...JSON.parse(bytes), tag: "0".repeat(64) }));
  await assert.rejects(store.status("projection"), /tag is invalid/);
  await writeFile(mark, bytes);
  await unlink(path.join(data, "run-revisions", `projection-${healed.revision}.json`)); await assert.rejects(() => store.status("projection"), /watermark/);
});

test("commit gate enforces trusted task trailers and synchronized version surfaces", async () => {
  const root = await temp(), data = await temp(), worktree = path.join(root, ".captain-sdlc", "worktrees", "x");
  let probedHead = "a".repeat(40); const commitProbe: StateProbe = async () => boundState(root, worktree, probedHead, "c".repeat(40));
  const store = new LifecycleStore(data, runner({ ticket: 1 }), commitProbe);
  const governedPolicy = { ...policy, commit: { conventional: true, require_version_suffix: true, require_task_trailer: true, version_file: "VERSION", changelog_files: ["Changelog/SPIKE_COLONY_CHANGELOG.md"], version_surfaces: [{ path: "VERSION", pattern: "(?m)^(?<version>[0-9]+\\.[0-9]+\\.[0-9]+)$" }] } };
  await store.markIntent({ intentId: "governed", sessionId: "s", turnId: "t", projectRoot: root, prompt: "integrate x" });
  await store.begin({ intentId: "governed", taskId: "COLONY-SPIKE", objective: "integrate x", projectRoot: root, worktreePath: worktree, baseHead: "a".repeat(40), ...binding(root, worktree), policy: governedPolicy });
  await store.recordRed("governed", "ticket");
  const baseEvidence = { head: "b".repeat(40), tree: "c".repeat(40), commitCount: 1, clean: true, subject: "feat(x): ship x (v1.2.0)", versionChanged: true, changelogChanged: true, preparedMergesValid: true, phaseCommitsValid: true };
  await assert.rejects(() => store.recordCommit("governed", { ...baseEvidence, taskTrailerValid: false, versionSurfacesValid: true }), /task trailer/);
  await assert.rejects(() => store.recordCommit("governed", { ...baseEvidence, taskTrailerValid: true, versionSurfacesValid: false }), /version surfaces/);
  probedHead = baseEvidence.head;
  const accepted = await store.recordCommit("governed", { ...baseEvidence, taskTrailerValid: true, versionSurfacesValid: true });
  assert.equal(accepted.phase, "prove");
});

test("validated intermediate phase commits keep a multi-merge implementation open", async () => {
  let probedHead = "a".repeat(40), probedTree = "c".repeat(40);
  const root = await temp(), data = await temp(), worktree = path.join(root, ".captain-sdlc", "worktrees", "x");
  const phaseProbe: StateProbe = async () => boundState(root, worktree, probedHead, probedTree);
  const store = new LifecycleStore(data, runner({ ticket: 1 }), phaseProbe);
  await store.markIntent({ intentId: "multi", sessionId: "s", turnId: "t", projectRoot: root, prompt: "integrate branches" });
  await store.begin({ intentId: "multi", objective: "integrate branches", projectRoot: root, worktreePath: worktree, baseHead: "a".repeat(40), ...binding(root, worktree), policy });
  await store.recordRed("multi", "ticket");
  const first = { head: "b".repeat(40), tree: "c".repeat(40), commitCount: 1, clean: true, subject: "chore(integration): record first branch (v1.0.1)", versionChanged: true, changelogChanged: true, preparedMergesValid: true, phaseCommitsValid: true };
  probedHead = first.head;
  const continued = await store.recordCommit("multi", first, false); assert.equal(continued.phase, "implement"); assert.equal(continued.committedState?.head, first.head);
  const prepared = { preMergeHead: first.head, targetOid: "d".repeat(40), strategy: "ours" as const };
  assert.equal((await store.recordPreparedMerge("multi", prepared)).phase, "implement");
  const final = { ...first, head: "e".repeat(40), tree: "f".repeat(40), commitCount: 2, subject: "chore(integration): record second branch (v1.0.2)", previousPhaseHead: first.head, previousPhaseRetained: true };
  probedHead = final.head; probedTree = final.tree;
  assert.equal((await store.recordCommit("multi", final, true)).phase, "prove");
});

test("merge authorization is signed and the resulting second parent must match", async () => {
  const root = await temp(), data = await temp(), worktree = path.join(root, ".captain-sdlc", "worktrees", "x"), store = new LifecycleStore(data, runner({ ticket: 1 }), probe);
  await store.markIntent({ intentId: "merge", sessionId: "s", turnId: "t", projectRoot: root, prompt: "merge x" });
  await store.begin({ intentId: "merge", objective: "merge x", projectRoot: root, worktreePath: worktree, baseHead: "a".repeat(40), ...binding(root, worktree), policy });
  await store.recordRed("merge", "ticket");
  const prepared = { preMergeHead: "a".repeat(40), targetOid: "d".repeat(40), strategy: "ort" as const };
  const signed = await store.recordPreparedMerge("merge", prepared); assert.deepEqual(signed.preparedMerges, [prepared]);
  const evidence = { head: "b".repeat(40), tree: "c".repeat(40), commitCount: 1, clean: true, subject: "feat(x): ship x (v1.2.0)", versionChanged: true, changelogChanged: true, phaseCommitsValid: true, preparedMergesValid: false };
  await assert.rejects(() => store.recordCommit("merge", evidence), /prepared merge/);
});

test("feature completion requires green ticket, new smoke, affected regression, build and visual when required", async () => {
  const root = await temp(); const data = await temp();
  const worktree = path.join(root, ".captain-sdlc", "worktrees", "x"); await mkdir(worktree, { recursive: true });
  let probedHead = "a".repeat(40); const completionProbe: StateProbe = async () => boundState(root, worktree, probedHead, "c".repeat(40));
  let ticketRuns = 0;
  const store = new LifecycleStore(data, async (command, cwd) => { if (command === "build") await writeFile(path.join(cwd, "build.zip"), `build-${Date.now()}`); if (command === "smoke") await writeFile(path.join(cwd, "smoke.json"), `{"at":${Date.now()}}`); if (command === "visual") await writeFile(path.join(cwd, "proof.png"), Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64")); return { exitCode: command === "ticket" && ticketRuns++ === 0 ? 1 : 0, stdout: command, stderr: "" }; }, completionProbe);
  await store.markIntent({ intentId: "i", sessionId: "s", turnId: "t", projectRoot: root, prompt: "implement x" });
  await store.begin({ intentId: "i", objective: "x", projectRoot: root, worktreePath: worktree, baseHead: "a".repeat(40), ...binding(root, worktree), policy: { ...policy, visualRequired: true } });
  await store.recordRed("i", "ticket");
  probedHead = "b".repeat(40);
  await store.recordCommit("i", { head: "b".repeat(40), tree: "c".repeat(40), commitCount: 1, clean: true, subject: "feat(x): ship x (v1.2.0)", versionChanged: true, changelogChanged: true, preparedMergesValid: true, phaseCommitsValid: true });
  const run = await store.prove("i");
  assert.equal(run.status, "green"); assert.equal(run.phase, "complete");
  const nextWorktree = path.join(root, ".captain-sdlc", "worktrees", "next"); await store.markIntent({ intentId: "next", sessionId: "s", turnId: "t2", projectRoot: root, prompt: "implement next" });
  const next = await store.begin({ intentId: "next", objective: "next", projectRoot: root, worktreePath: nextWorktree, baseHead: probedHead, ...binding(root, nextWorktree), policy }); assert.equal(next.phase, "tdd_red"); assert.equal(next.sessionId, "s");
});

test("transient proof runner errors preserve prove phase for retry", async () => {
  const root = await temp(), data = await temp(), worktree = path.join(root, ".captain-sdlc", "worktrees", "retry");
  await mkdir(worktree, { recursive: true });
  let probedHead = "a".repeat(40);
  let ticketRuns = 0;
  const retryProbe: StateProbe = async () => boundState(root, worktree, probedHead, "c".repeat(40));
  const store = new LifecycleStore(data, async command => {
    if (command === "ticket" && ticketRuns++ === 0) return { exitCode: 1, stdout: command, stderr: "" };
    if (command === "build") throw new Error("transport timeout");
    return { exitCode: 0, stdout: command, stderr: "" };
  }, retryProbe);
  await store.markIntent({ intentId: "proof-retry", sessionId: "s", turnId: "t", projectRoot: root, prompt: "retry proof" });
  await store.begin({ intentId: "proof-retry", objective: "retry proof", projectRoot: root, worktreePath: worktree, baseHead: "a".repeat(40), ...binding(root, worktree), policy });
  await store.recordRed("proof-retry", "ticket");
  probedHead = "b".repeat(40);
  await store.recordCommit("proof-retry", { head: probedHead, tree: "c".repeat(40), commitCount: 1, clean: true, subject: "feat(retry): preserve proof phase (v1.2.0)", versionChanged: true, changelogChanged: true, preparedMergesValid: true, phaseCommitsValid: true });
  await assert.rejects(() => store.prove("proof-retry"), /transport timeout/);
  const retryable = await store.status("proof-retry");
  assert.equal(retryable.phase, "prove");
  assert.equal(retryable.status, "running");
  assert.equal(retryable.evidence.at(-1)?.kind, "proof_error");
});

test("a new begin reconciles green completion that crashed before target and session lease release", async () => {
  const root = await temp(), data = await temp(), firstWorktree = path.join(root, ".captain-sdlc", "worktrees", "first"), secondWorktree = path.join(root, ".captain-sdlc", "worktrees", "second"), commonGitDir = path.join(root, ".git"), branch = "colony/spike"; await mkdir(firstWorktree, { recursive: true });
  let head = "a".repeat(40), ticketRuns = 0, crashed = false; const targetProbe: StateProbe = async cwd => boundState(root, cwd, head, "c".repeat(40), "", branch);
  const store = new LifecycleStore(data, async (command, cwd) => { if (command === "build") await writeFile(path.join(cwd, "build.zip"), `build-${Date.now()}`); if (command === "smoke") await writeFile(path.join(cwd, "smoke.json"), `{"at":${Date.now()}}`); return { exitCode: command === "ticket" && ticketRuns++ === 0 ? 1 : 0, stdout: command, stderr: "" }; }, targetProbe, { afterRunCompleted: async () => { if (!crashed) { crashed = true; throw new Error("crash before completed lease release"); } } });
  await store.markIntent({ intentId: "first", sessionId: "shared", turnId: "t1", projectRoot: root, prompt: "integrate", targetBranch: branch, targetOid: head }); const targetLease = await store.acquireTargetLease("first", commonGitDir, branch, head);
  await store.begin({ intentId: "first", objective: "integrate", projectRoot: root, worktreePath: firstWorktree, baseHead: head, targetBranch: branch, branch, commonGitDir, gitDir: path.join(commonGitDir, "worktrees", "first"), ...targetLease, policy }); await store.recordRed("first", "ticket");
  const request = { paths: ["VERSION"], subject: "fix(integration): complete target (v1.0.1)", final: true }, operation = await store.acquireCommitOperation("first", request), candidate = "b".repeat(40); await store.recordPreparedCommit("first", { preCommitHead: head, candidate, tree: "c".repeat(40), ...request }, operation); head = candidate;
  await store.recordCommit("first", { head, tree: "c".repeat(40), commitCount: 1, clean: true, subject: request.subject, versionChanged: true, changelogChanged: true, preparedMergesValid: true, phaseCommitsValid: true }, true); await writeFile(path.join(firstWorktree, "build.zip"), "old"); await writeFile(path.join(firstWorktree, "smoke.json"), "old");
  await assert.rejects(() => store.prove("first"), /crash before completed lease release/); const abandoned = await store.status("first"); assert.equal(abandoned.phase, "complete"); assert.ok(abandoned.leaseId); assert.ok(abandoned.sessionLeaseId);
  await store.markIntent({ intentId: "second", sessionId: "shared", turnId: "t2", projectRoot: root, prompt: "integrate again", targetBranch: branch, targetOid: head }); const begin = await store.reserveBegin({ intentId: "second", objective: "integrate again", projectRoot: root }), repository = await store.checkpointBeginRepository(begin, { projectRoot: root, baseHead: head, commonGitDir }, policy), replacement = (await store.ensureBeginTargetLease(begin, repository))!;
  const restarted = await store.begin({ intentId: "second", objective: "integrate again", projectRoot: root, worktreePath: secondWorktree, baseHead: head, targetBranch: branch, branch, commonGitDir, gitDir: path.join(commonGitDir, "worktrees", "second"), ...replacement, policy }); assert.equal(restarted.phase, "tdd_red"); assert.equal(restarted.sessionId, "shared"); assert.notEqual(restarted.leaseToken, abandoned.leaseToken);
});

test("pre-release refuses completion without super-smoke", async () => {
  const root = await temp(); const data = await temp(); const worktree = path.join(root, ".captain-sdlc", "worktrees", "release"); await mkdir(worktree, { recursive: true });
  let probedHead = "a".repeat(40); const releaseProbe: StateProbe = async () => boundState(root, worktree, probedHead, "c".repeat(40));
  const store = new LifecycleStore(data, runner({ ticket: 1 }), releaseProbe);
  await store.markIntent({ intentId: "i", sessionId: "s", turnId: "t", projectRoot: root, prompt: "build release" });
  await store.begin({ intentId: "i", objective: "release", projectRoot: root, worktreePath: worktree, baseHead: "a".repeat(40), ...binding(root, worktree), policy: { profile: "pre-release", visualRequired: false, commands: { build: "build", ticket: "ticket", "feature-smoke": "smoke", "affected-regression": "affected" }, artifactPaths: { build: "build.zip", smoke: "smoke.json" }, redGate: { expectedExitCodes: [1], outputPattern: "ticket" } } });
  await store.recordRed("i", "ticket");
  probedHead = "b".repeat(40);
  await store.recordCommit("i", { head: "b".repeat(40), tree: "c".repeat(40), commitCount: 1, clean: true, subject: "feat(release): release (v1.2.0)", versionChanged: true, changelogChanged: true, preparedMergesValid: true, phaseCommitsValid: true });
  await writeFile(path.join(worktree, "build.zip"), "build"); await writeFile(path.join(worktree, "smoke.json"), "{}");
  await assert.rejects(() => store.prove("i"), /super-smoke/);
});

test("proof fails when a proof command mutates the committed source state", async () => {
  const root = await temp(), data = await temp(), worktree = path.join(root, ".captain-sdlc", "worktrees", "x"); await mkdir(worktree, { recursive: true });
  let ticketRuns = 0, probes = 0, probedHead = "a".repeat(40);
  const changingProbe: StateProbe = async () => boundState(root, worktree, probedHead, "c".repeat(40), probes++ < 3 ? "" : " M src/x.ts");
  const store = new LifecycleStore(data, async command => ({ exitCode: command === "ticket" && ticketRuns++ === 0 ? 1 : 0, stdout: command, stderr: "" }), changingProbe);
  await store.markIntent({ intentId: "i", sessionId: "s", turnId: "t", projectRoot: root, prompt: "implement x" });
  await store.begin({ intentId: "i", objective: "x", projectRoot: root, worktreePath: worktree, baseHead: "a".repeat(40), ...binding(root, worktree), policy }); await store.recordRed("i", "ticket");
  probedHead = "b".repeat(40);
  await store.recordCommit("i", { head: "b".repeat(40), tree: "c".repeat(40), commitCount: 1, clean: true, subject: "feat(x): ship x (v1.2.0)", versionChanged: true, changelogChanged: true, preparedMergesValid: true, phaseCommitsValid: true });
  await writeFile(path.join(worktree, "build.zip"), "build"); await writeFile(path.join(worktree, "smoke.json"), "{}");
  await assert.rejects(() => store.prove("i"), /source state diverged/);
});


test("checkpoint metrics see the signed receipt and recorder failures preserve the verification result", async t => {
  const events: Array<Parameters<NonNullable<LifecycleHooks["metrics"]>["gate"]>[0]> = [];
  const f = await checkpointFixture(t, {
    metrics: {
      gate: async event => {
        events.push(event);
        throw new Error("Synthetic local metrics destination unavailable");
      },
    },
  });
  await f.commit();
  f.gate(0);
  const passed = await f.store.verifyCheckpoint(f.id, f.source.head, "ticket");
  assert.equal(checkpointStatus(passed).verification, "passed");
  const receipt = events[0]?.run.evidence.find(item => item.kind === "checkpoint_verification");
  assert.equal(events[0]?.stage, "checkpoint");
  assert.equal(events[0]?.scope, "ticket");
  assert.equal(receipt?.head, f.source.head);
  assert.equal(receipt?.exitCode, 0);
  assert.ok(events[0].elapsedMs >= 0);
  assert.equal(events.length, 1);
  await f.store.verifyCheckpoint(f.id, f.source.head, "ticket");
  assert.equal(events.length, 1);
});
