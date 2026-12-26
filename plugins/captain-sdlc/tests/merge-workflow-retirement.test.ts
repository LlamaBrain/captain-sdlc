import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { stoppedOwnerPid } from "./fixtures/stopped-owner.js";
import { createHash } from "node:crypto";
import { access, mkdir, readFile, realpath, rm, unlink, writeFile } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import path from "node:path";
import { acquireAuthorizedLease, putAuthorizedOnceExact } from "../src/authority.js";
import { LifecycleStore } from "../src/lifecycle.js";
import { ensureWorktree, repositoryIdentity, loadPolicy } from "../src/workspace.js";
import { MergeWorkflowStore } from "../src/merge-workflow.js";
import { captainBegin, captainIssueIntent } from "../src/server.js";
import { cleanupRegisteredWorktrees } from "../src/worktree-cleanup.js";
import { readWorktreeRegistration, storageRegistrationId } from "../src/worktree-storage.js";
import { git, ok, fixture, commit } from "./fixtures/merge-workflow.js";

test("required reference archive failure preserves the source and resumes the verified merge", async t => {
  const fixtureTemp = await realpath(tmpdir());
  const f = await fixture("low", true, undefined, false, { files: ["Temp/reference.json"], required: true }, fixtureTemp);
  const originalRoot = process.env.CAPTAIN_REFERENCE_ARCHIVE_ROOT;
  t.after(async () => {
    if (originalRoot === undefined) delete process.env.CAPTAIN_REFERENCE_ARCHIVE_ROOT;
    else process.env.CAPTAIN_REFERENCE_ARCHIVE_ROOT = originalRoot;
    assert.equal(path.dirname(f.container), fixtureTemp);
    assert.ok(path.basename(f.container).startsWith("captain-merge-"));
    await rm(f.container, { recursive: true });
  });
  delete process.env.CAPTAIN_REFERENCE_ARCHIVE_ROOT;
  await commit(f.source, "task.txt", "retirement proof\n");
  await mkdir(path.join(f.source, "Temp"));
  await writeFile(path.join(f.source, "Temp/reference.json"), '{"verified":true}\n');
  let gates = 0;
  const store = new MergeWorkflowStore(f.data, async () => { gates++; return ok; });
  const ready = await store.prep(f.args);
  const args = { session_id: f.args.session_id, merge_id: ready.merge_id };
  const blocked = await store.back(args);
  assert.equal(blocked.state, "merged");
  assert.equal(blocked.retirement?.state, "blocked");
  assert.match(blocked.retirement?.reason ?? "", /no configured archive root/);
  await access(f.source);

  const archiveRoot = path.join(f.container, "reference archive");
  await mkdir(archiveRoot);
  process.env.CAPTAIN_REFERENCE_ARCHIVE_ROOT = archiveRoot;
  const restarted = new MergeWorkflowStore(f.data, async () => { gates++; return ok; });
  await restarted.resumeRepositoryRetirements(ready.source_binding.commonGitDir, f.target);
  const result = await restarted.status(args);
  assert.equal(result.retirement?.state, "complete", result.retirement?.reason);
  await assert.rejects(access(f.source), { code: "ENOENT" });
  const resultArchive = result.reference_archive?.result;
  assert.ok(resultArchive);
  const bytes = await readFile(resultArchive.manifestPath);
  assert.equal(createHash("sha256").update(bytes).digest("hex"), resultArchive.manifestSha256);
  assert.equal(gates, 1);
});

for (const scenario of ["landed", "not landed", "dirty source", "concurrent", "legacy", "after removal"] as const) {
test(`unrelated Begin checks retirement after Merge Back was interrupted: ${scenario}`, async t => {
  const f = await fixture("low", true);
  t.after(async () => {
    assert.equal(path.dirname(f.container), path.resolve(tmpdir()));
    assert.ok(path.basename(f.container).startsWith("captain-merge-"));
    await rm(f.container, { recursive: true });
  });
  const gates: string[] = [];
  const merges = new MergeWorkflowStore(f.data, async command => {
    gates.push(command);
    return ok;
  });
  await commit(f.source, "task.txt", "task\n");
  const ready = await merges.prep(f.args);
  const file = path.join(f.data, "merge-revisions", `${ready.merge_id}-${ready.revision}.json`);
  const { payload: previous } = JSON.parse(await readFile(file, "utf8"));
  const integrating = {
    ...previous,
    revision: previous.revision + 1,
    previous_sha256: createHash("sha256").update(JSON.stringify(previous)).digest("hex"),
    state: "integrating",
    retirement_authorization: scenario === "legacy" ? undefined : {
      schema_version: 1,
      kind: "merge-back",
      approved_revision: ready.revision,
      source_head: ready.ready_inputs!.source.head,
      target_head: ready.target_binding.head
    }
  };
  await putAuthorizedOnceExact(f.data, "merge-revisions", `${ready.merge_id}-${integrating.revision}`, integrating);
  if (scenario !== "not landed") await git(f.target, "merge", "--ff-only", ready.ready_inputs!.source.head);
  if (scenario === "dirty source") await writeFile(path.join(f.source, "authored.txt"), "keep this work\n");
  const sourceHead = ready.ready_inputs!.source.head;
  if (scenario === "after removal") {
    const hash = (value: string) => createHash("sha256").update(value).digest("hex");
    const merged = { ...integrating, state: "merged", integrated_head: sourceHead,
      revision: integrating.revision + 1, previous_sha256: hash(JSON.stringify(integrating)) };
    await putAuthorizedOnceExact(f.data, "merge-revisions", `${ready.merge_id}-${merged.revision}`, merged);
    const binding = ready.source_binding;
    const registration = (await readWorktreeRegistration(f.data, binding.commonGitDir, f.source))!;
    const cleanup = await cleanupRegisteredWorktrees(f.data, f.target, [{ registration, head: sourceHead }]);
    assert.deepEqual(cleanup.removed_worktrees, [f.source]);
    const cleanupId = hash(`${storageRegistrationId(binding.commonGitDir, f.source)}\0${sourceHead}`);
    await unlink(path.join(f.data, "worktree-cleanup-completions", `${cleanupId}.json`));
    const stopped = { ownerPid: await stoppedOwnerPid(t), ownerHost: hostname() };
    await acquireAuthorizedLease(f.data, hash(`merge-operation\0${ready.merge_id}`), {
      ...stopped, intentId: ready.merge_id, leaseToken: "stopped-merge", sessionId: f.args.session_id, operation: "integration"
    });
    await acquireAuthorizedLease(f.data, hash(`${path.resolve(binding.commonGitDir)}\0refs/heads/${binding.branch}`.toLowerCase()), {
      ...stopped, intentId: cleanupId, leaseToken: "stopped-cleanup", operation: "worktree-cleanup"
    });
    await commit(f.target, "following.txt", "unrelated destination advance\n");
  }
  const targetAfterFixture = await git(f.target, "rev-parse", "HEAD");
  const startUnrelated = async (session_id: string) => {
    const lifecycle = new LifecycleStore(f.data, async () => ok);
    const intent = await captainIssueIntent(lifecycle, {
      session_id,
      turn_id: "unrelated-start",
      project_root: f.target,
      prompt: "Implement an unrelated task"
    });
    const unrelated = await captainBegin(lifecycle, {
      intent_id: intent.intent_id,
      objective: "Implement an unrelated task",
      project_root: f.target
    }, {
      repositoryIdentity,
      loadPolicy,
      storageDataRoot: f.data,
      ensureWorktree,
      afterStage: async stage => {
        if (scenario === "landed" && stage === "lease-acquired") {
          await assert.rejects(access(f.source), { code: "ENOENT" });
        }
      },
    });
    assert.equal(unrelated.status, "running");
  };
  await Promise.all(scenario === "concurrent"
    ? [startUnrelated("different-session"), startUnrelated("third-session")]
    : [startUnrelated("different-session")]);
  const receipt = await merges.status({ merge_id: ready.merge_id, session_id: f.args.session_id });
  assert.deepEqual(gates, ["trusted build"]);
  assert.equal(await git(f.target, "rev-parse", "HEAD"), targetAfterFixture);
  if (scenario === "not landed" || scenario === "legacy") {
    assert.equal(receipt.state, "integrating");
    await access(f.source);
  } else {
    assert.equal(receipt.state, "merged");
    assert.equal(receipt.receipt_valid, true);
    if (scenario === "dirty source") {
      assert.equal(receipt.retirement?.state, "blocked");
      assert.equal(await readFile(path.join(f.source, "authored.txt"), "utf8"), "keep this work\n");
    } else {
      assert.deepEqual(receipt.cleanup?.removed_worktrees, [f.source]);
      assert.equal(receipt.retirement?.state, "complete");
      assert.deepEqual(await merges.resumeRepositoryRetirements(ready.target_binding.commonGitDir), []);
    }
  }
});
}

test("Prep uses the destination retirement policy when the topic omits its settings", async t => {
  const repository = { id: 4431, fullName: "fixture/captain" };
  const reference = { files: ["Temp/reference.json"], required: true };
  const f = await fixture("low", true, repository, true, reference);
  t.after(async () => {
    assert.equal(path.dirname(f.container), path.resolve(tmpdir()));
    assert.ok(path.basename(f.container).startsWith("captain-merge-"));
    await rm(f.container, { recursive: true });
  });
  await commit(f.source, ".captain-sdlc/merge-policy.json", '{"schema_version":1,"strictness":"low"}\n');
  const ready = await new MergeWorkflowStore(f.data, async () => ok).prep(f.args);
  assert.equal(ready.state, "ready");
  assert.deepEqual(ready.reference_policy, reference);
  assert.deepEqual(ready.hosted_repository, repository);
  assert.deepEqual(ready.hosted_pruning, { local: true, remote: false });
});

function cleanFixture(t: TestContext, container: string, fixtureTemp: string) {
  t.after(async () => {
    assert.equal(path.dirname(container), fixtureTemp);
    assert.ok(path.basename(container).startsWith('captain-merge-'));
    await rm(container, { recursive: true });
  });
}

test('retirement recovers a stopped direct Back when the landed destination advanced', async t => {
  const fixtureTemp = await realpath(tmpdir());
  const f = await fixture('low', true, undefined, false, undefined, fixtureTemp);
  cleanFixture(t, f.container, fixtureTemp);
  const gates: string[] = [];
  const merges = new MergeWorkflowStore(f.data, async command => { gates.push(command); return ok; });
  const hash = (value: string) => createHash('sha256').update(value).digest('hex');
  await commit(f.source, 'task.txt', 'task\n');
  const ready = await merges.prep(f.args);
  const previous = JSON.parse(await readFile(path.join(f.data, 'merge-revisions', `${ready.merge_id}-${ready.revision}.json`), 'utf8')).payload;
  const sourceHead = ready.ready_inputs!.source.head;
  const integrating = {
    ...previous, state: 'integrating', revision: ready.revision + 1, previous_sha256: hash(JSON.stringify(previous)),
    retirement_authorization: { schema_version: 1, kind: 'merge-back', approved_revision: ready.revision,
      source_head: sourceHead, target_head: ready.target_binding.head },
  };
  await putAuthorizedOnceExact(f.data, 'merge-revisions', `${ready.merge_id}-${integrating.revision}`, integrating);
  const stopped = { ownerPid: await stoppedOwnerPid(t), ownerHost: hostname(), intentId: ready.merge_id, sessionId: f.args.session_id };
  const operationId = hash(`merge-operation\0${ready.merge_id}`);
  await acquireAuthorizedLease(f.data, operationId, { ...stopped, leaseToken: 'interrupted-back', operation: 'integration' });
  for (const binding of [ready.source_binding, ready.target_binding]) {
    const leaseId = hash(`${path.resolve(binding.commonGitDir)}\0refs/heads/${binding.branch}`.toLowerCase());
    await acquireAuthorizedLease(f.data, leaseId, { ...stopped, operation: 'integration-branch', leaseToken: `interrupted-${binding.branch}`,
      commonGitDir: binding.commonGitDir, targetBranch: binding.branch, targetOid: binding.head, mergeOperationToken: 'interrupted-back' });
  }
  await git(f.target, 'merge', '--ff-only', sourceHead);
  await commit(f.target, 'following.txt', 'later target work\n');
  const targetTip = await git(f.target, 'rev-parse', 'HEAD');
  const lifecycle = new LifecycleStore(f.data, async () => ok);
  const intent = await captainIssueIntent(lifecycle, {
    session_id: 'independent-session', turn_id: 'new-task', project_root: f.target, prompt: 'Implement an independent task',
  });
  const next = await captainBegin(lifecycle, {
    intent_id: intent.intent_id, objective: 'Implement an independent task', project_root: f.target,
  }, { repositoryIdentity, loadPolicy, ensureWorktree, storageDataRoot: f.data });
  assert.equal(next.status, 'running');
  const report = 'retirement_recovery' in next ? next.retirement_recovery : undefined;
  const recovery = report && 'operations' in report ? report.operations.find(item => item.merge_id === ready.merge_id) : undefined;
  assert.equal(recovery?.state, 'complete', JSON.stringify(recovery));
  assert.equal(await git(f.target, 'rev-parse', 'HEAD'), targetTip);
  assert.deepEqual(gates, ['trusted build']);
  await assert.rejects(access(f.source), { code: 'ENOENT' });
  assert.deepEqual(await merges.resumeRepositoryRetirements(ready.source_binding.commonGitDir, f.target), []);
});

test('successor retirement preserves predecessor with pending required archive', async t => {
  const fixtureTemp = await realpath(tmpdir());
  const f = await fixture('low', true, undefined, false, undefined, fixtureTemp);
  cleanFixture(t, f.container, fixtureTemp);
  const originalRoot = process.env.CAPTAIN_REFERENCE_ARCHIVE_ROOT;
  t.after(() => {
    if (originalRoot === undefined) delete process.env.CAPTAIN_REFERENCE_ARCHIVE_ROOT;
    else process.env.CAPTAIN_REFERENCE_ARCHIVE_ROOT = originalRoot;
  });
  delete process.env.CAPTAIN_REFERENCE_ARCHIVE_ROOT;
  const base = await git(f.target, 'rev-parse', 'HEAD');
  await git(f.target, 'branch', 'bridge', base);
  const bridge = (await ensureWorktree(f.target, base, 'bridge', 'bridge', undefined, f.data)).worktreePath;
  await commit(bridge, '.captain-sdlc/merge-policy.json', JSON.stringify({ schema_version: 1, strictness: 'low',
    retirement_reference: { files: ['Temp/reference.json'], required: true } }));
  await git(f.source, 'merge', '--ff-only', 'bridge');
  await commit(f.source, 'task.txt', 'task\n');
  const evidence = path.join(f.source, 'Temp', 'reference.json');
  await mkdir(path.dirname(evidence));
  await writeFile(evidence, '{"required":true}\n');
  const store = new MergeWorkflowStore(f.data, async () => ok);
  const prior = await store.prep({ ...f.args, target_worktree: bridge, target_branch: 'bridge' });
  const priorArgs = { merge_id: prior.merge_id, session_id: f.args.session_id };
  const blocked = await store.back(priorArgs);
  assert.equal(blocked.state, 'merged');
  assert.equal(blocked.retirement?.state, 'blocked');
  assert.match(blocked.retirement?.reason ?? '', /no configured archive root/);
  await access(evidence);

  const successor = await store.prep({ ...f.args, source_worktree: bridge });
  const result = await store.back({ merge_id: successor.merge_id, session_id: f.args.session_id });
  assert.equal(result.state, 'merged');
  assert.ok(!result.cleanup?.removed_worktrees.includes(f.source), 'successor retirement removed the archive-blocked predecessor');
  assert.equal(await readFile(evidence, 'utf8'), '{"required":true}\n');
});
