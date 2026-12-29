import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { LifecycleStore, type SourceState, type Run } from "../src/lifecycle.js";
import { ensureAuthorizedLease, readAuthorized, readAuthorizedLease, releaseAuthorizedLease, writeAuthorized } from "../src/authority.js";

async function fixture(ticket = "ticket") {
  const focused = ticket !== "ticket";
  const scratch = focused ? path.resolve("Temp/automation-scratch") : tmpdir();
  if (focused) await mkdir(scratch, {recursive:true});
  const root = await mkdtemp(path.join(scratch, "captain-proof-repair-"));
  const data = await mkdtemp(path.join(tmpdir(), "captain-proof-repair-authority-"));
  const worktree = path.join(root, ".captain-sdlc", "worktrees", "repair");
  await mkdir(worktree, { recursive: true });
  const policy = { profile: "feature" as const, visualRequired: false, commands: { ticket, build: "build", "feature-smoke": "smoke", "affected-regression": "affected" }, artifactPaths: { build: "build.zip", smoke: "smoke.json" }, redGate: { expectedExitCodes: [1], outputPattern: focused ? "fail [1-9][0-9]*" : "ticket" } };
  const binding = { branch: "captain/repair", commonGitDir: path.join(root, ".git"), gitDir: path.join(root, ".git", "worktrees", "repair") };
  const state: SourceState = { ...binding, head: "a".repeat(40), branchHead: "a".repeat(40), tree: "c".repeat(40), status: "", manifest: "manifest-before", topLevel: worktree };
  const commands: string[] = [];
  let red = true, sequence = 0, commitCount = 0;
  const controls: { onProbe?: () => Promise<void>; onCommand?: (command: string) => Promise<void>; failBuild?: boolean } = {};
  const store = new LifecycleStore(data, async command => {
    commands.push(command);
    await controls.onCommand?.(command);
    if (command === ticket && red) { red = false; return { exitCode: 1, stdout: "ticket fails", stderr: "" }; }
    if (command === "build" && controls.failBuild) return { exitCode: 1, stdout: "build fails", stderr: "" };
    if (command === "build") await writeFile(path.join(worktree, "build.zip"), `build-${++sequence}`);
    if (command === "smoke") await writeFile(path.join(worktree, "smoke.json"), `smoke-${++sequence}`);
    return { exitCode: 0, stdout: command, stderr: "" };
  }, async () => { await controls.onProbe?.(); return { ...state }; });
  await store.markIntent({ intentId: "repair", sessionId: "owner", turnId: "turn-1", projectRoot: root, prompt: "repair proof source" });
  await store.begin({ intentId: "repair", objective: "repair proof source", projectRoot: root, worktreePath: worktree, baseHead: state.head, ...binding, policy });
  if (focused) {
    const tests = path.join(worktree, "plugins/captain-sdlc/tests");
    await mkdir(tests, {recursive:true});
    await writeFile(path.join(tests, "repair.test.ts"), [
      'import test from "node:test";',
      'import assert from "node:assert/strict";',
      'import {ready} from "./ready.ts";',
      'test("repair", () => assert.equal(ready, true));',
    ].join("\n"));
    await writeFile(path.join(tests, "ready.ts"), "export const ready = false;");
    await store.recordRed("repair", ticket, "node:repair.test.ts:repair");
    await writeFile(path.join(tests, "ready.ts"), "export const ready = true;");
    assert.equal((await store.runCheck("repair", "ticket")).evidence.at(-1)?.exitCode, 0);
    red = false;
  } else {
    await store.recordRed("repair", ticket);
  }
  async function commit(head: string) {
    const previousPhaseHead = state.head;
    state.head = state.branchHead = head;
    return store.recordCommit("repair", { head, tree: state.tree, commitCount: ++commitCount, previousPhaseHead, previousPhaseRetained: true, clean: true, subject: "fix(captain): repair proof (v1.2.1)", versionChanged: true, changelogChanged: true, preparedMergesValid: true, phaseCommitsValid: true });
  }
  const committed = await commit("b".repeat(40));
  commands.length = 0;
  return { root, data, worktree, policy, state, commands, controls, store, committed, commit };
}

async function interruptedProofFixture(ticket?: string) {
  const f = await fixture(ticket);
  if (ticket) {
    f.controls.onCommand = async command => { if (command === ticket) throw new Error("transport interrupted"); };
    await assert.rejects(f.store.prove("repair"), /transport interrupted/);
    f.controls.onCommand = undefined;
    f.commands.length = 0;
  }
  const { hostname } = await import("node:os");
  const { readAuthorizedLeaseSnapshotReadOnly } = await import("../src/authority.js");
  const { observeProofProducer, recoverProofProducer } = await import("../src/proof-producer-recovery.js");
  const id = createHash("sha256").update("worktree-mutation\0" + f.committed.runId).digest("hex");
  const owner = { operation: "output-producer", intentId: "repair", runId: f.committed.runId,
    ownerHost: hostname(), ownerPid: 12345, leaseToken: "fixture-producer" };
  await ensureAuthorizedLease(f.data, id, owner);
  const snapshot = () => readAuthorizedLeaseSnapshotReadOnly(f.data, id);
  const host = { machine: "fixture-machine", boot: "boot-one", producer: "stopped" as "stopped" | "live" | "unknown" };
  const environment = async () => ({ ...host });
  const observe = () => observeProofProducer(f.data, "repair", environment);
  const attempt = await observe();
  const recover = () => recoverProofProducer(f.data, "repair", attempt.generation, environment);
  return { ...f, id, owner, host, observe, attempt, recover, snapshot };
}

test("interrupted proof requires a child termination barrier and never grants a passing gate", async () => {
  const f = await interruptedProofFixture();
  const held = await f.snapshot();
  await assert.rejects(f.recover, /boot|child|termination/i);
  assert.deepEqual(await f.snapshot(), held);
  f.host.boot = "boot-two";
  const result = await f.recover();
  assert.equal(result.generation, f.attempt.generation);
  assert.equal(result.outcome, "interrupted");
  assert.deepEqual(await f.recover(), result);
  assert.equal((await f.snapshot())?.state, "released");
  assert.deepEqual(await readAuthorized(f.data, "proof-interruptions", result.generation), result);
  const beforeProof = await f.store.readRuntimeCompatibleRun("repair");
  assert.deepEqual(beforeProof.evidence, f.committed.evidence);
  assert.equal((await f.store.prove("repair")).status, "green");
  assert.deepEqual(f.commands, ["build", "ticket", "smoke", "affected"]);
});

test("interrupted proof replays a signed receipt left before exact generation release", async () => {
  const f = await interruptedProofFixture();
  f.host.boot = "boot-two";
  const receipt = { ...f.attempt, outcome: "interrupted", subsequentBoot: f.host.boot };
  await writeAuthorized(f.data, "proof-interruptions", f.attempt.generation, receipt);
  assert.equal((await f.snapshot())?.state, "held");
  assert.deepEqual(await f.recover(), receipt);
  assert.equal((await f.snapshot())?.state, "released");
  assert.deepEqual(await f.recover(), receipt);
});

for (const ticket of ["npm --prefix plugins/captain-sdlc test", "npm --prefix plugins/captain-sdlc run test:package"]) {
test("interrupted ticket retains partial TAP separately and reuses only the unchanged build for " + ticket, async () => {
  const f = await interruptedProofFixture(ticket);
  const scratch = path.join(f.worktree, "plugins/captain-sdlc/Temp/automation-scratch");
  await mkdir(scratch, { recursive: true });
  const bytes = Buffer.from("TAP version 13\nok 1 - partial\n");
  await writeFile(path.join(scratch, "package-test.tap"), bytes);
  f.host.boot = "boot-two";
  const receipt = await f.recover();
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  assert.equal(receipt.partialReport, sha256);
  assert.deepEqual(await readAuthorized(f.data, "proof-incomplete-output", receipt.generation), {
    schemaVersion: 1, generation: receipt.generation, sha256, content: bytes.toString("base64"), complete: false,
  });
  assert.equal((await f.store.prove("repair")).status, "green");
  assert.deepEqual(f.commands, [ticket, "smoke", "affected"]);
});
}

test("proof recovery finishes only its exact interrupted release watermark", async () => {
  const f = await interruptedProofFixture();
  f.host.boot = "boot-two";
  const receipt = await f.recover();
  // Recreate a process exit between publishing the final lease revision and its watermark.
  await unlink(path.join(f.data, "lease-watermarks", f.id + "-" + (receipt.revision + 1) + ".json"));
  await assert.rejects(f.snapshot);
  assert.deepEqual(await f.recover(), receipt);
  assert.equal((await f.snapshot())?.state, "released");
});

test("proof recovery refuses a damaged observation and preserves ownership", async () => {
  const f = await interruptedProofFixture();
  f.host.boot = "boot-two";
  const held = await f.snapshot();
  await writeFile(path.join(f.data, "proof-producer-observations", f.attempt.generation + ".json"), "{}");
  await assert.rejects(f.recover);
  assert.deepEqual(await f.snapshot(), held);
});

test("proof recovery refuses live, ambiguous, foreign and superseded ownership", async () => {
  const f = await interruptedProofFixture();
  const held = await f.snapshot();
  f.host.boot = "boot-two";
  for (const producer of ["live", "unknown"] as const) {
    f.host.producer = producer;
    await assert.rejects(f.recover, /owner|producer/i);
  }
  f.host.producer = "stopped";
  f.host.machine = "other-machine";
  await assert.rejects(f.recover, /machine|host/i);
  assert.deepEqual(await f.snapshot(), held);
  f.host.machine = "fixture-machine";
  await releaseAuthorizedLease(f.data, f.id, f.owner.intentId, f.owner.leaseToken);
  await ensureAuthorizedLease(f.data, f.id, f.owner);
  const replacement = await f.snapshot();
  await assert.rejects(f.recover, /generation|superseded/i);
  assert.deepEqual(await f.snapshot(), replacement);
});

for (const timing of ["before", "during"] as const) test(`red proof after a repair commit returns to implementation on ${timing} build source divergence`, async () => {
  const f = await fixture();
  f.controls.failBuild = true;
  await assert.rejects(() => f.store.prove("repair"), /build proof failed/);
  f.controls.failBuild = false;
  const recommitted = await f.commit("d".repeat(40));
  assert.equal(recommitted.phase, "prove"); assert.equal(recommitted.status, "red");
  f.commands.length = 0;
  if (timing === "before") f.state.manifest = "generated-version-divergence";
  else f.controls.onCommand = async command => { if (command === "build") f.state.manifest = "generated-version-divergence"; };
  await assert.rejects(() => f.store.prove("repair"), /source state diverged.*returned to implement/);
  const after = await f.store.status("repair");
  assert.equal(after.phase, "implement"); assert.equal(after.status, "red");
  retained(recommitted, after);
  assert.equal(after.evidence.at(-1)?.repairRequired, true);
  assert.deepEqual(f.commands, timing === "before" ? [] : ["build"]);
});

for (const interference of ["pause", "resume", "lease-aba"] as const) test(`red proof ${interference} cannot grant source repair`, async () => {
  const f = await fixture();
  f.controls.failBuild = true;
  await assert.rejects(() => f.store.prove("repair"), /build proof failed/);
  f.controls.failBuild = false;
  const recommitted = await f.commit("d".repeat(40));
  f.commands.length = 0;
  let protectedRun: Run | undefined;
  f.controls.onProbe = async () => {
    f.controls.onProbe = undefined;
    if (interference === "pause") {
      await f.store.pause("repair", { summary: "Pause during red proof", nextSteps: ["Continue retained run"] });
      protectedRun = await f.store.status("repair");
    } else if (interference === "resume") {
      await f.store.markIntent({ intentId: "resume", sessionId: "owner", turnId: "turn-2", projectRoot: f.root, prompt: "continue", resumeOf: "repair" });
      await f.store.resume("resume");
      protectedRun = await f.store.status("repair");
    } else {
      const payload = await readAuthorizedLease<any>(f.data, recommitted.sessionLeaseId!);
      await releaseAuthorizedLease(f.data, recommitted.sessionLeaseId!, "repair", recommitted.sessionLeaseToken!);
      await ensureAuthorizedLease(f.data, recommitted.sessionLeaseId!, payload);
      protectedRun = recommitted;
    }
    f.state.status = " M src/x.ts";
  };
  await assert.rejects(() => f.store.prove("repair"), /changed concurrently|lease generation|ownership/);
  const after = await f.store.status("repair");
  assert.equal(after.phase, "prove");
  assert.equal(after.status, interference === "pause" ? "paused" : "red");
  if (interference === "resume") assert.equal(after.turnId, "turn-2");
  assert.equal(after.revision, protectedRun!.revision);
  assert.deepEqual(after.evidence, protectedRun!.evidence);
  assert.deepEqual(f.commands, []);
});

test("paused proof cannot grant repair or run commands", async () => {
  const f = await fixture();
  await f.store.pause("repair", { summary: "Pause before proof", nextSteps: ["Resume proof"] });
  const paused = await f.store.status("repair"); f.state.status = " M src/x.ts";
  await assert.rejects(() => f.store.prove("repair"), /active running or red/);
  const after = await f.store.status("repair");
  assert.equal(after.phase, "prove"); assert.equal(after.status, "paused");
  assert.equal(after.revision, paused.revision); assert.deepEqual(after.evidence, paused.evidence);
  assert.deepEqual(f.commands, []);
});

test("red proof with foreign activation cannot grant repair", async () => {
  const f = await fixture(); f.controls.failBuild = true;
  await assert.rejects(() => f.store.prove("repair"), /build proof failed/);
  f.controls.failBuild = false;
  const recommitted = await f.commit("d".repeat(40)); f.commands.length = 0;
  await writeAuthorized(f.data, "active", "owner", { operationToken: "foreign" });
  f.state.status = " M src/x.ts";
  await assert.rejects(() => f.store.prove("repair"), /activation|ownership/);
  const after = await f.store.status("repair");
  assert.equal(after.phase, "prove"); assert.equal(after.status, "red");
  assert.equal(after.revision, recommitted.revision); assert.deepEqual(after.evidence, recommitted.evidence);
  assert.deepEqual(f.commands, []);
});

test("green proof phase cannot grant repair or run commands", async () => {
  const f = await fixture();
  const previous = await readAuthorized<Run>(f.data, "run-revisions", `repair-${f.committed.revision}`);
  const green = { ...previous, status: "green" as const, revision: previous.revision + 1, previousRevisionSha256: createHash("sha256").update(JSON.stringify(previous)).digest("hex") };
  await writeAuthorized(f.data, "run-revisions", `repair-${green.revision}`, green);
  f.state.status = " M src/x.ts";
  await assert.rejects(() => f.store.prove("repair"), /active running or red/);
  const after = await f.store.status("repair");
  assert.equal(after.phase, "prove"); assert.equal(after.status, "green");
  assert.equal(after.revision, green.revision); assert.deepEqual(after.evidence, green.evidence);
  assert.deepEqual(f.commands, []);
});

test("generic probe error preserves a concurrent pause", async () => {
  const f = await fixture(); let paused: Run | undefined;
  f.controls.onProbe = async () => {
    f.controls.onProbe = undefined;
    await f.store.pause("repair", { summary: "Pause before probe failure", nextSteps: ["Resume"] });
    paused = await f.store.status("repair"); throw new Error("probe inaccessible");
  };
  await assert.rejects(() => f.store.prove("repair"), /probe inaccessible/);
  const after = await f.store.status("repair");
  assert.equal(after.phase, "prove"); assert.equal(after.status, "paused");
  assert.equal(after.revision, paused!.revision); assert.deepEqual(after.evidence, paused!.evidence);
});

function retained(before: Run, after: Run) {
  for (const key of ["runId", "intentId", "worktreePath", "branch", "sessionId", "policy", "committedState"] as const)
    assert.deepEqual(after[key], before[key], key);
  assert.deepEqual(after.evidence.slice(0, before.evidence.length), before.evidence);
}

for (const change of ["dirty", "manifest"] as const) test(`D1 proof ${change} divergence returns same owned run to implementation before commands`, async () => {
  const f = await fixture();
  if (change === "dirty") f.state.status = " M Assets/Quality.asset";
  else f.state.manifest = "manifest-after";
  await assert.rejects(() => f.store.prove("repair"), /source state diverged/);
  const after = await f.store.status("repair");
  assert.equal(after.phase, "implement"); assert.equal(after.status, "red");
  assert.deepEqual(f.commands, []); retained(f.committed, after);
  assert.equal(after.evidence.at(-1)?.kind, "proof_error");
  assert.equal(after.evidence.at(-1)?.repairRequired, true);
});

test("D1 successful build that changes source returns to implementation and retains build output", async () => {
  const f = await fixture();
  f.controls.onCommand = async command => { if (command === "build") f.state.status = " M Assets/ExportedIds.asset"; };
  await assert.rejects(() => f.store.prove("repair"), /source state diverged/);
  const after = await f.store.status("repair");
  assert.equal(after.phase, "implement"); assert.equal(after.status, "red"); retained(f.committed, after);
  assert.deepEqual(f.commands, ["build"]); assert.equal(f.state.status, " M Assets/ExportedIds.asset");
});

test("D1 repaired source can use existing commit and fresh proof on the retained run", async () => {
  const f = await fixture(); f.state.status = " M Assets/Quality.asset";
  await assert.rejects(() => f.store.prove("repair"), /source state diverged/);
  f.state.status = "";
  const repaired = await f.commit("d".repeat(40));
  assert.equal(repaired.runId, f.committed.runId); assert.equal(repaired.phase, "prove");
  const proved = await f.store.prove("repair");
  assert.equal(proved.phase, "complete"); assert.equal(proved.status, "green");
  assert.equal(proved.runId, f.committed.runId); assert.equal(proved.worktreePath, f.worktree);
});

for (const identity of ["head", "branch", "checkout", "tree"] as const) test(`D2 ${identity} binding divergence never grants implementation`, async () => {
  const f = await fixture(); f.state.status = " M src/x.ts";
  if (identity === "head") f.state.head = f.state.branchHead = "e".repeat(40);
  if (identity === "branch") f.state.branch = "captain/foreign";
  if (identity === "checkout") f.state.topLevel = path.join(f.root, "foreign");
  if (identity === "tree") f.state.tree = "f".repeat(40);
  await assert.rejects(() => f.store.prove("repair"), /binding diverged|committed tree/);
  const after = await f.store.status("repair"); assert.equal(after.phase, "prove"); assert.equal(after.status, "running");
  assert.deepEqual(f.commands, []); assert.notEqual(after.evidence.at(-1)?.repairRequired, true);
});

for (const failure of ["transport", "probe"] as const) test(`D2 ${failure} failure retains prove for retry`, async () => {
  const f = await fixture();
  if (failure === "transport") f.controls.onCommand = async () => { throw new Error("transport timeout"); };
  else f.controls.onProbe = async () => { throw new Error("probe inaccessible"); };
  await assert.rejects(() => f.store.prove("repair"), /transport timeout|probe inaccessible/);
  const after = await f.store.status("repair"); assert.equal(after.phase, "prove"); assert.equal(after.status, "running");
  assert.notEqual(after.evidence.at(-1)?.repairRequired, true);
});

for (const concurrent of ["pause", "resume"] as const) test(`D2 concurrent ${concurrent} is preserved without stale repair transition`, async () => {
  const f = await fixture();
  let protectedRun: Run | undefined;
  f.controls.onProbe = async () => {
    f.controls.onProbe = undefined;
    if (concurrent === "pause") await f.store.pause("repair", { summary: "Pause during source probe", nextSteps: ["Continue retained run"] });
    else { await f.store.markIntent({ intentId: "resume", sessionId: "owner", turnId: "turn-2", projectRoot: f.root, prompt: "continue", resumeOf: "repair" }); await f.store.resume("resume"); }
    protectedRun = await f.store.status("repair");
    f.state.status = " M src/x.ts";
  };
  await assert.rejects(() => f.store.prove("repair"), /source state diverged|changed concurrently/);
  const after = await f.store.status("repair");
  assert.equal(after.phase, "prove"); assert.equal(after.status, concurrent === "pause" ? "paused" : "running");
  if (concurrent === "resume") assert.equal(after.turnId, "turn-2");
  assert.equal(after.revision, protectedRun!.revision); assert.deepEqual(after.evidence, protectedRun!.evidence);
  assert.notEqual(after.evidence.at(-1)?.repairRequired, true);
});

test("D2 released ownership cannot be used to grant source repair", async () => {
  const f = await fixture(); f.state.status = " M src/x.ts";
  await releaseAuthorizedLease(f.data, f.committed.sessionLeaseId!, "repair", f.committed.sessionLeaseToken!);
  await assert.rejects(() => f.store.prove("repair"), /not held|ownership/);
  const after = await f.store.status("repair"); assert.equal(after.phase, "prove");
  assert.equal(after.revision, f.committed.revision); assert.deepEqual(after.evidence, f.committed.evidence);
  assert.notEqual(after.evidence.at(-1)?.repairRequired, true);
});
test("D1 ignored manifest changed by successful build returns to implementation", async () => {
  const f = await fixture();
  f.controls.onCommand = async command => { if (command === "build") f.state.manifest = "manifest-after-build"; };
  await assert.rejects(() => f.store.prove("repair"), /source state diverged/);
  const after = await f.store.status("repair"); assert.equal(after.phase, "implement"); assert.equal(after.status, "red"); retained(f.committed, after);
  assert.deepEqual(f.commands, ["build"]);
});

for (const origin of ["probe", "runner"] as const) test(`D2 generic ${origin} error with divergence message cannot grant implementation`, async () => {
  const f = await fixture();
  const fail = async () => { throw new Error("proof source state diverged from the clean committed tree or ignored-input manifest"); };
  if (origin === "probe") f.controls.onProbe = fail; else f.controls.onCommand = fail;
  await assert.rejects(() => f.store.prove("repair"), /source state diverged/);
  const after = await f.store.status("repair"); assert.equal(after.phase, "prove"); assert.equal(after.status, "running");
  assert.notEqual(after.evidence.at(-1)?.repairRequired, true);
});

test("D2 same payload lease ABA during probe cannot grant implementation", async () => {
  const f = await fixture();
  f.controls.onProbe = async () => {
    f.controls.onProbe = undefined;
    const payload = await readAuthorizedLease<any>(f.data, f.committed.sessionLeaseId!);
    await releaseAuthorizedLease(f.data, f.committed.sessionLeaseId!, "repair", f.committed.sessionLeaseToken!);
    await ensureAuthorizedLease(f.data, f.committed.sessionLeaseId!, payload);
    f.state.status = " M src/x.ts";
  };
  await assert.rejects(() => f.store.prove("repair"), /source state diverged|lease generation|ownership/);
  const after = await f.store.status("repair"); assert.equal(after.phase, "prove"); assert.equal(after.status, "running");
  assert.equal(after.revision, f.committed.revision); assert.deepEqual(after.evidence, f.committed.evidence);
  assert.notEqual(after.evidence.at(-1)?.repairRequired, true);
});

for (const invalid of ["missing-checkpoint", "foreign-active"] as const) test(`D2 ${invalid} activation cannot grant source repair`, async () => {
  const f = await fixture(); f.state.status = " M src/x.ts";
  if (invalid === "missing-checkpoint") await unlink(path.join(f.data, "begin-activated", `${f.committed.operationToken}.json`));
  else await writeAuthorized(f.data, "active", "owner", { operationToken: "foreign" });
  await assert.rejects(() => f.store.prove("repair"), /activation|ownership/);
  const after = await f.store.status("repair"); assert.equal(after.phase, "prove");
  assert.equal(after.revision, f.committed.revision); assert.deepEqual(after.evidence, f.committed.evidence);
});
