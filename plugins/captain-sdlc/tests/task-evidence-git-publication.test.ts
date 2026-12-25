import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { promisify } from "node:util";
import { readAuthorizedReadOnly } from "../src/authority.js";
import { TaskEvidenceCustodyService } from "../src/task-evidence-custody.js";
import { buildTaskEvidenceManifest } from "../src/task-evidence.js";
import type { TaskEvidenceGitApproval, TaskEvidenceGitTransport } from "../src/task-evidence-git-publication.js";

const adapter = await import("../src/task-evidence-git-publication.js").catch(error => {
  if (error.code !== "ERR_MODULE_NOT_FOUND" || !String(error.message).includes("task-evidence-git-publication")) throw error;
  return undefined;
});

const repo = { id: 352, fullName: "fixture/evidence" };
const ref = "refs/heads/captain/evidence/qualification-1";
const head = "1".repeat(40);
const correlation = "2".repeat(64);
const artifactPath = "proof/build.log";
const bytes = Buffer.from("qualified result\n");
const sha256 = (payload: Uint8Array) => createHash("sha256").update(payload).digest("hex");
const manifest = { schemaVersion: 1 as const, artifacts: [{ path: artifactPath, sha256: sha256(bytes), bytes: bytes.byteLength }] };
const request = {
  destination: { repository: repo, visibility: "private" as const, commit: head },
  correlation,
  manifest,
  artifacts: [{ path: artifactPath, bytes }],
};

const exec = promisify(execFile);

async function fixture(t: TestContext) {
  assert.ok(adapter?.TaskEvidenceGitPublication, "CAP-003 must expose the Git evidence publication adapter");
  const root = await mkdtemp(path.join(os.tmpdir(), "captain-git-evidence-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const manifestBytes = adapter.gitEvidenceManifestBytes(manifest);
  const approval: TaskEvidenceGitApproval = {
    authorizationId: "approved-private-evidence", repository: repo, ref, commit: head,
    manifestSha256: sha256(manifestBytes), maxBytes: 16_384,
  };
  type Commit = Awaited<ReturnType<TaskEvidenceGitTransport["inspectCandidate"]>>;
  const candidate: Commit = {
    commit: head, parents: [], entries: [
      { path: adapter.gitEvidenceManifestPath, mode: "100644", bytes: manifestBytes },
      { path: artifactPath, mode: "100644", bytes },
    ],
  };
  const state = {
    authorized: true,
    repository: repo,
    visibility: "private" as "private" | "public",
    tip: null as string | null,
    loseResponse: false,
    leaveMissing: false,
    local: candidate,
    remote: candidate,
  };
  const calls: string[] = [];
  const writes: Parameters<TaskEvidenceGitTransport["createRef"]>[0][] = [];
  const transport: TaskEvidenceGitTransport = {
    async getRepository(repository) {
      calls.push("repository");
      assert.deepEqual(repository, repo);
      return { repository: state.repository, visibility: state.visibility };
    },
    async readRef(repository, requestedRef) {
      calls.push("ref");
      assert.deepEqual([repository, requestedRef], [repo, ref]);
      return { repository: state.repository, ref, head: state.tip };
    },
    async inspectCandidate(commit, maxBytes) {
      calls.push("candidate");
      assert.deepEqual([commit, maxBytes], [head, approval.maxBytes]);
      return state.local;
    },
    async createRef(write) {
      const claims = (await readdir(path.join(root, "task-evidence-git-attempts"))).filter(name => name.endsWith(".json"));
      assert.equal(claims.length, 1);
      assert.equal((await readAuthorizedReadOnly<{ correlation: string }>(root, "task-evidence-git-attempts", claims[0].slice(0, -5))).correlation, correlation);
      calls.push("create");
      assert.equal(state.tip, null);
      writes.push(write);
      if (!state.leaveMissing) state.tip = write.commit;
      if (state.loseResponse) throw new Error("response lost after exact conditional create");
    },
    async readCommit(repository, commit, maxBytes) {
      calls.push("remote-commit");
      assert.deepEqual([repository, commit, maxBytes], [repo, head, approval.maxBytes]);
      return { repository: state.repository, ...state.remote };
    },
  };
  const service = (override: Partial<TaskEvidenceGitApproval> = {}) => new adapter.TaskEvidenceGitPublication(root,
    { ...approval, ...override }, {
      transport,
      async verifyAuthorization(exact) {
        calls.push("authorize");
        assert.equal(exact.authorizationId, approval.authorizationId);
        return state.authorized;
      },
    });
  const locator = { repository: repo, commit: head, correlation };
  return { approval, candidate, state, writes, calls, service, locator };
}

test("private Git custody sends one exact create-only request and reads an immutable selected manifest across sessions", async t => {
  const f = await fixture(t);
  f.state.loseResponse = true;
  await f.service().publish(request);
  assert.deepEqual(f.writes, [{ repository: repo, visibility: "private", ref, commit: head }]);
  const fresh = f.service();
  assert.deepEqual(await fresh.reader.readPublication(f.locator), { ...f.locator, manifest });
  const artifact = await fresh.reader.readArtifact({ repository: repo, commit: head, path: artifactPath });
  assert.deepEqual(Buffer.from(artifact.bytes), bytes);
  const calls = f.calls.filter(call => call === "authorize" || call === "create");
  await fresh.publish(request);
  assert.deepEqual(f.calls.filter(call => call === "authorize" || call === "create"), calls);
  assert.equal(f.writes.length, 1);
});

test("exact authority, private visibility, canonical repository, and dedicated ref gate any write", async t => {
  const f = await fixture(t);
  await assert.rejects(f.service({ ref: "refs/heads/main" }).publish(request), { code: "invalid-scope" });
  await assert.rejects(f.service().publish({ ...request, destination: { ...request.destination, visibility: "public" } }), { code: "scope-mismatch" });
  f.state.authorized = false;
  await assert.rejects(f.service().publish(request), { code: "authority-denied" });
  f.state.authorized = true;
  f.state.visibility = "public";
  await assert.rejects(f.service().publish(request), { code: "visibility-changed" });
  f.state.visibility = "private";
  f.state.repository = { id: 353, fullName: repo.fullName };
  await assert.rejects(f.service().publish(request), { code: "repository-changed" });
  assert.deepEqual(f.writes, []);
});

test("candidate and hosted tree must contain exactly the selected regular bytes and canonical manifest", async t => {
  const f = await fixture(t);
  const [index, artifact] = f.candidate.entries;
  await assert.rejects(f.service().publish({ ...request, artifacts: [{ path: artifactPath, bytes: Buffer.alloc(bytes.length) }] }), { code: "artifact-mismatch" });
  for (const incorrect of [
    { ...f.candidate, parents: ["3".repeat(40)] },
    { ...f.candidate, entries: [index, artifact, { ...artifact, path: "proof/private-original.log" }] },
    { ...f.candidate, entries: [index, { ...artifact, mode: "120000" }] },
    { ...f.candidate, entries: [index, { ...artifact, bytes: Buffer.alloc(bytes.length) }] },
    { ...f.candidate, entries: [{ ...index, bytes: Buffer.from("{}\n") }, artifact] },
  ]) {
    f.state.local = incorrect;
    await assert.rejects(f.service().publish(request), { code: "candidate-mismatch" });
  }
  assert.deepEqual(f.writes, []);
  f.state.local = f.candidate;
  await f.service().publish(request);
  await assert.rejects(f.service().reader.readPublication({ ...f.locator, correlation: "e".repeat(64) }), { code: "scope-mismatch" });
  await assert.rejects(f.service().reader.readArtifact({ repository: repo, commit: head, path: "proof/unselected.log" }), { code: "artifact-mismatch" });
  f.state.remote = { ...f.candidate, entries: [index, { ...artifact, bytes: Buffer.alloc(bytes.length) }] };
  await assert.rejects(f.service().reader.readPublication(f.locator), { code: "remote-commit-mismatch" });
  assert.equal(f.writes.length, 1);
});

test("a divergent or deleted destination ref is visible and an ambiguous attempt is never redispatched", async t => {
  const f = await fixture(t);
  f.state.tip = "3".repeat(40);
  await assert.rejects(f.service().publish(request), { code: "ref-diverged" });
  assert.equal(f.writes.length, 0);
  f.state.tip = null;
  f.state.leaveMissing = true;
  f.state.loseResponse = true;
  await assert.rejects(f.service().publish(request), { code: "ref-missing" });
  await assert.rejects(f.service().publish(request), { code: "ref-missing" });
  assert.equal(f.writes.length, 1);
  f.state.tip = head;
  assert.deepEqual((await f.service().reader.readPublication(f.locator)).manifest, manifest);
  f.state.tip = "4".repeat(40);
  await assert.rejects(f.service().reader.readPublication(f.locator), { code: "ref-diverged" });
  f.state.tip = null;
  await assert.rejects(f.service().reader.readPublication(f.locator), { code: "ref-missing" });
  assert.equal(f.writes.length, 1);
});

test("a local bare Git fixture accepts the exact synthetic commit on a separate ref and preserves its original branch", async t => {
  assert.ok(adapter?.TaskEvidenceGitPublication, "CAP-003 must expose the Git evidence publication adapter");
  const root = await mkdtemp(path.join(os.tmpdir(), "captain-evidence-bare-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const local = path.join(root, "candidate");
  const remote = path.join(root, "bare.git");
  const git = (directory: string, ...args: string[]) => exec("git", ["-C", directory, ...args], { windowsHide: true, encoding: "buffer" });
  const gitText = async (directory: string, ...args: string[]) => (await git(directory, ...args)).stdout.toString("utf8").trim();
  const manifestBytes = adapter.gitEvidenceManifestBytes(manifest);
  await mkdir(local);
  await git(local, "init", "-q", "--object-format=sha1", "--initial-branch=main");
  for (const [relative, content] of [[artifactPath, bytes], [adapter.gitEvidenceManifestPath, manifestBytes]] as const) {
    await mkdir(path.join(local, path.dirname(relative)), { recursive: true });
    await writeFile(path.join(local, relative), content);
  }
  await git(local, "-c", "core.autocrlf=false", "add", "--", artifactPath, adapter.gitEvidenceManifestPath);
  await git(local, "-c", "user.name=Evidence Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgSign=false", "-c", "core.hooksPath=.git/no-hooks", "commit", "-qm", "Synthetic selected evidence");
  const commit = await gitText(local, "rev-parse", "HEAD");
  await git(root, "clone", "--quiet", "--bare", "--no-local", local, remote);
  async function inspect(directory: string, commit: string) {
    const [observed, ...parents] = (await gitText(directory, "rev-list", "--no-walk", "--parents", commit)).split(" ");
    const tree = (await git(directory, "ls-tree", "-rz", commit)).stdout.toString("utf8").split("\0").filter(Boolean);
    const entries = await Promise.all(tree.map(async entry => {
      const [metadata, relative] = entry.split("\t");
      const [mode] = metadata.split(" ");
      return { path: relative, mode, bytes: (await git(directory, "cat-file", "blob", `${observed}:${relative}`)).stdout };
    }));
    return { commit: observed, parents, entries };
  }
  const approval: TaskEvidenceGitApproval = {
    authorizationId: "synthetic-bare-approval", repository: repo, ref, commit, manifestSha256: sha256(manifestBytes), maxBytes: 16_384,
  };
  const transport: TaskEvidenceGitTransport = {
    async getRepository() { return { repository: repo, visibility: "private" }; },
    async readRef(_repository, ref) {
      try { return { repository: repo, ref, head: await gitText(remote, "rev-parse", "--verify", "--quiet", ref) }; }
      catch (error) {
        if ((error as { code?: number }).code === 1) return { repository: repo, ref, head: null };
        throw error;
      }
    },
    async inspectCandidate(head) { return inspect(local, head); },
    async createRef({ ref, commit }) {
      await git(remote, "update-ref", ref, commit, "0".repeat(40));
    },
    async readCommit(_repository, head) { return { repository: repo, ...await inspect(remote, head) }; },
  };
  const evidence = buildTaskEvidenceManifest({
    binding: { repository: { id: 353, fullName: "fixture/source" }, taskId: "task-1", intentId: "intent-1", runId: "run-1", attemptId: "attempt-1" },
    revisions: { tested: "3".repeat(40), testedTree: "4".repeat(40), base: "5".repeat(40), target: "6".repeat(40) },
    verification: { producer: "captain", version: "0.19.2", scenario: "bare Git custody", phase: "qualification",
      check: "selected build proof", outcome: "passed", recordedAt: "2026-12-24T18:00:00.000Z" },
    artifacts: [{ path: artifactPath, bytes, mediaType: "text/plain", encoding: "utf8", visibility: "private", required: true }],
  });
  const service = () => {
    const gitAdapter = new adapter.TaskEvidenceGitPublication(path.join(root, "authority"), approval,
      { transport, async verifyAuthorization() { return true; } });
    return new TaskEvidenceCustodyService(path.join(root, "authority"), {
      reader: gitAdapter.reader,
      publish: gitAdapter.publish,
      maxPublishBytes: approval.maxBytes,
      async authorize(scope) { return { id: approval.authorizationId, scopeSha256: scope.scopeSha256 }; },
      async readOriginal(requestedPath) { assert.equal(requestedPath, artifactPath); return bytes; },
    });
  };
  const selection = { repository: repo, commit, visibility: "private" as const, selectedPaths: [artifactPath] };
  assert.equal((await transport.readRef(repo, ref)).head, null);
  const verified = await service().run({ manifest: evidence, mode: "online", selection });
  assert.equal(verified.state, "verified");
  assert.deepEqual(verified.reference?.artifacts, manifest.artifacts);
  assert.equal((await transport.readRef(repo, ref)).head, commit);
  assert.equal(await gitText(remote, "rev-parse", "refs/heads/main"), commit);
  assert.deepEqual(await service().run({ manifest: evidence, mode: "reconcile" }), verified);
});
