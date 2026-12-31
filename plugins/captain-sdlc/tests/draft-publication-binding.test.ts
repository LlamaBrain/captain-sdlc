import { existsSync } from "node:fs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import * as draftBinding from "../src/draft-publication-binding.js";
import type { DraftPublicationComment, DraftPublicationPull } from "../src/draft-publication.js";
import type { LifecycleStore, Run } from "../src/lifecycle.js";
import { sourceState } from "../src/workspace.js";

const repository = { fullName: "Fixture/captain", id: 719 };
const targetRef = "refs/heads/dev";
const publicText = { title: "Resume verified development work", scope: "Keep one draft for this work.",
  acceptance: ["Resume the exact verified checkout."], nextAction: "Review the qualified source." };

async function bindingFixture(t: TestContext, mode: "default" | "solo" | "manual" | "local-only" = "solo", withSigner=false) {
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
  if (mode !== "default") await writeFile(path.join(project, ".captain-sdlc", "publication-policy.json"), JSON.stringify({
    schema_version: 1, mode, repository, target_ref: targetRef,
  }));
  const product = path.join(project, "tracked.txt");
  await writeFile(product, "Initial code\n");
  git("add", ".");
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
  let granted=false;
  const signer = {
    async authorize(input: {owner:string;purpose:string}) {
      if (!granted || input.owner!==run.sessionId || input.purpose!=="suppress") return null;
      return "disposable-fixture-authorization";
    },
    async sign(input: {tree:string;parent:string}, message:string) {
      writes.push("fixture signer");
      return git("commit-tree",input.tree,"-p",input.parent,"-m",message);
    },
    // This fixture stands in for an external signature verifier. No real key is used.
    async verifySignature(){ return true; },
  };
  if (withSigner) refs.set("refs/heads/captain/task",head);
  const binding = draftBinding.createDraftPublicationBindings({
    signer: withSigner ? signer : undefined,
    actions: {
      async before() { return { binding: "1".repeat(64), since: new Date().toISOString(), runs: [], tree: run.committedState!.tree, workflows: [], marked: false }; },
      async after(input, baseline) { return { sourceHead: input.sourceHead, targetHead: input.targetHead,
        tree: baseline.tree, draft: pulls.length ? true : null, ...(pulls.length ? {pullNumber: 42} : {}), runIds: [], verified: true }; },
    },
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
  async function commitAnotherCheckpoint(value = "Next substantive change") {
    await writeFile(product, value + "\n");
    git("add", "tracked.txt");
    git("commit", "-m", "Commit the next local change");
    const head = git("rev-parse", "HEAD"), tree = git("rev-parse", "HEAD^{tree}");
    run.committedState = { head, tree, status: "" };
    run.evidence.push({ kind: "phase_commit", head, tree });
    return { ...verifiedCheckpoint, head, tree };
  }
  return { grant: () => { granted=true; }, binding, authority, selection, store, run, verifiedCheckpoint, product, qualified, polls, writes, commitAnotherCheckpoint, withdraw: () => { approvedDigest = undefined; } };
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

test("draft default publishes verified work on fresh and upgraded repositories without opt-in, respecting withdrawal", async t => {
  const f = await bindingFixture(t, "default");
  const { run, store, authority, binding, selection, writes, verifiedCheckpoint } = f;
  run.evidence.push(verifiedCheckpoint);
  assert.equal((await binding.publishTaskDraft(authority, store, selection)).state, "draft");
  const next = await f.commitAnotherCheckpoint();
  run.evidence.push(next);
  assert.equal((await binding.refreshTaskDraft(authority, store, run))?.state, "draft");
  assert.deepEqual(writes, ["push","create","push"]);
  const revision = await f.commitAnotherCheckpoint("After repair");
  run.evidence.push(revision);
  f.withdraw();
  assert.equal((await binding.refreshTaskDraft(authority, store, run))?.state, "denied");
  assert.deepEqual(writes, ["push","create","push"]);
});

test("draft default never overrides committed local-only or explicit manual policy", async t => {
  for (const mode of ["local-only","manual"] as const) {
    const f = await bindingFixture(t, mode);
    f.run.evidence.push(f.verifiedCheckpoint);
    const response = await f.binding.publishTaskDraft(f.authority, f.store, f.selection);
    assert.equal(response.state, mode === "manual" ? "unpushed" : "local-only");
    assert.deepEqual(f.writes, []);
  }
});

test("draft commit message places suppression on the actual candidate, keeping trailers and integration clean", async () => {
  assert.ok(existsSync(new URL("../src/draft-commit.ts", import.meta.url)), "Expected draft suppression in the candidate message before signing");
  const api = await import("../src/draft-commit.js");
  const subject = "fix(game): revise build (v2.1.4)";
  const marked = api.draftCommitMessage(subject, "suppress");
  assert.equal(marked, subject + "\n\n[skip ci]");
  assert.equal(api.draftCommitMessage(subject, "no-match"), subject);
  assert.equal(api.draftCommitMessage(subject, "local-only"), subject);
  assert.equal(api.draftCommitMessage("fix(game): revise [skip ci] (v2.1.4)", "suppress").match(/\[skip ci\]/gi)?.length, 1);
  assert.throws(() => api.draftCommitMessage("fix(game): revise [skip ci] (v2.1.4)", "integration"), /integration/i);
});

test("the saved selection must remain owned and a configured signer needs independent current scope", async t => {
  const f = await bindingFixture(t, "default");
  const { binding, authority, store, run, selection, verifiedCheckpoint, writes } = f;
  run.evidence.push(verifiedCheckpoint);
  await assert.rejects(() => binding.publishTaskDraft(authority,store,{...selection,sessionId:"stale"}));
  assert.equal(typeof binding.prepareTaskChild,"function");
  const missing=await binding.prepareTaskChild(authority,store,selection,"suppress");
  assert.equal(missing.state,"blocked");
  assert.match(missing.reason,/signer/);
  assert.deepEqual(writes,[]);
});

test("the configured fixture signer issues a local same-tree candidate only after independent grant", async t => {
  const f=await bindingFixture(t, "default", true);
  const {binding,authority,store,run,selection,verifiedCheckpoint,writes}=f;
  run.evidence.push(verifiedCheckpoint);
  assert.equal(typeof binding.prepareTaskChild,"function");
  const prepare=()=>binding.prepareTaskChild(authority,store,selection,"suppress");
  assert.equal((await prepare()).state,"blocked");
  assert.deepEqual(writes,[]);
  f.grant();
  const result=await prepare();
  assert.equal(result.state,"candidate");
  if (result.state!=="candidate") return;
  assert.equal(result.child.parent,selection.sourceHead);
  assert.equal(result.child.tree,run.committedState!.tree);
  assert.equal(result.child.requiresVerification,true);
  assert.deepEqual((await prepare()), result);
  assert.deepEqual(writes,["fixture signer"]);
  assert.equal(run.committedState!.head,selection.sourceHead);
  f.withdraw();
  assert.equal((await prepare()).state,"blocked");
});

test("proof completion fast-forwards the verified repair before refreshing its watched PR", async t => {
  const f = await bindingFixture(t, "default");
  const { binding, authority, store, run, selection, verifiedCheckpoint, writes } = f;
  run.evidence.push(verifiedCheckpoint);
  assert.equal((await binding.publishTaskDraft(authority, store, selection)).state, "draft");
  const next = await f.commitAnotherCheckpoint();
  run.status = "green";
  run.phase = "complete";
  run.evidence.push({kind:"commit",head:next.head,tree:next.tree},{kind:"proof_passed",head:next.head,tree:next.tree});
  const result = await binding.refreshTaskDraft(authority,store,run,{progress:"verified",verifiedHead:next.head});
  assert.equal(result?.publishedHead,next.head);
  assert.deepEqual(writes,["push","create","push","comment"]);
});

test("a prepared draft does not require hosted squash to check readiness", async t => {
  const {preparedDraftsForReadiness}=await import("../src/server.js");
  assert.equal(typeof preparedDraftsForReadiness,"function");
  const f=await bindingFixture(t,"default");
  const {binding,authority,store,run,selection,verifiedCheckpoint}=f;
  run.evidence.push(verifiedCheckpoint);
  assert.equal((await binding.publishTaskDraft(authority,store,selection)).state,"draft");
  const prep={state:"ready",session_id:run.sessionId,source_worktree:run.worktreePath,
    source_binding:{commonGitDir:run.commonGitDir,branch:run.branch,head:selection.sourceHead},
    target_branch:"dev",target_binding:{head:selection.targetHead,branch:"dev"},
    ready_inputs:{source:{head:selection.sourceHead}}} as any;
  const drafts=await preparedDraftsForReadiness(authority,prep);
  assert.equal(drafts.length,1);
  const result=await binding.advancePreparedDraft(authority,store,prep,drafts[0]);
  assert.equal(result.state,"blocked");
  assert.match(result.reason,/provider/);
  const other={...prep,hosted_repository:{...repository,id:42}};
  assert.equal((await preparedDraftsForReadiness(authority,other)).length,0);
  assert.match((await binding.advancePreparedDraft(authority,store,other,drafts[0])).reason,/Prep/);
});
