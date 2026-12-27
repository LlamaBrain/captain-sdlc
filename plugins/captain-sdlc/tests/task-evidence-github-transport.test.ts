import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { promisify } from "node:util";
import type { GitHubInvocation } from "../src/github-host-transport.js";
import type { GitHubEvidencePublicationScope } from "../src/task-evidence-github-transport.js";

const implementation = await import("../src/task-evidence-github-transport.js").catch(error => {
  if (error.code !== "ERR_MODULE_NOT_FOUND" || !String(error.message).includes("task-evidence-github-transport")) throw error;
  return undefined;
});
const repository = { id: 324, fullName: "Fixture/evidence" };
const endpoint = `/repos/${repository.fullName}`;
const ref = "refs/heads/captain/evidence/qualification-1";
const refEndpoint = `${endpoint}/git/ref/heads/${encodeURIComponent(ref.slice("refs/heads/".length))}`;
const origin = `https://github.com/${repository.fullName}.git`;
const bytes = Buffer.from([0x00, 0xff, 0x0a, 0x80, 0x01]);
const relative = "proof/build.bin";
const blob = createHash("sha1").update(`blob ${bytes.byteLength}\0`).update(bytes).digest("hex");
const tree = "2".repeat(40);
const hostileHead = "3".repeat(40);
const exec = promisify(execFile);

function http(body: unknown, status = 200): Awaited<ReturnType<GitHubInvocation>> {
  return { stdout: `HTTP/2.0 ${status} OK\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(body)}`, exitCode: status < 400 ? 0 : 1 };
}

async function fixture(t: TestContext, parented = false) {
  assert.ok(implementation?.createGitHubEvidencePublicationTransport, "CAP-003 must expose the GitHub evidence transport");
  const scratch = await mkdtemp(path.join(os.tmpdir(), "captain-github-evidence-test-"));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const candidateDirectory = path.join(scratch, "candidate");
  await mkdir(path.join(candidateDirectory, "proof"), { recursive: true });
  const localGit = async (...args: string[]) => (await exec("git", ["-C", candidateDirectory, ...args], { windowsHide: true })).stdout.trim();
  await localGit("init", "-q", "--object-format=sha1", "--initial-branch=main");
  const commitArgs = ["-c", "user.name=Evidence fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgSign=false",
    "-c", "core.hooksPath=.git/no-hooks", "commit", "-qm"];
  if (parented) await localGit(...commitArgs, "Parent commit", "--allow-empty");
  await writeFile(path.join(candidateDirectory, relative), bytes);
  await localGit("-c", "core.autocrlf=false", "add", "--", relative);
  await localGit(...commitArgs, "Synthetic GitHub candidate");
  const commit = await localGit("rev-parse", "HEAD");
  const scope: GitHubEvidencePublicationScope = { repository, visibility: "private", ref, commit, origin, candidateDirectory, maxBytes: 4096 };
  const state = {
    tip: null as string | null,
    repositoryId: repository.id,
    visibility: "private" as "private" | "public",
    actorId: 442,
    transientReads: 0,
    refStatus: 404,
    actualCommit: commit,
    parents: [] as { sha: string }[],
    truncated: false,
    actualTree: tree,
    treeEntries: [
      { path: "proof", mode: "040000", type: "tree", sha: "4".repeat(40) },
      { path: relative, mode: "100644", type: "blob", sha: blob, size: bytes.byteLength },
    ],
    blobContent: `${bytes.toString("base64").slice(0, 4)}\n${bytes.toString("base64").slice(4)}\n`,
    blobSha: blob,
    losePush: false,
  };
  const calls: string[] = [];
  const pushes: Array<{ args: string[]; cwd: string }> = [];
  const invoke: GitHubInvocation = async (args, input) => {
    assert.equal(input, undefined);
    assert.equal(args[args.indexOf("--hostname") + 1], "github.com");
    assert.equal(args[args.indexOf("--method") + 1], "GET");
    const route = args.at(-1)!;
    calls.push(route);
    if (route === "/user") return http({ id: state.actorId });
    if (route === endpoint) return http({ id: state.repositoryId, full_name: repository.fullName, private: state.visibility === "private", visibility: state.visibility });
    if (route === refEndpoint) return state.tip === null ? http({}, state.refStatus) : http({ ref, object: { type: "commit", sha: state.tip } });
    if (route === `${endpoint}/git/commits/${commit}`) {
      if (state.transientReads-- > 0) return http({}, 503);
      return http({ sha: state.actualCommit, tree: { sha: tree }, parents: state.parents });
    }
    if (route === `${endpoint}/git/trees/${tree}?recursive=1`) {
      return http({ sha: state.actualTree, truncated: state.truncated, tree: state.treeEntries });
    }
    if (route === `${endpoint}/git/blobs/${blob}`) {
      return http({ sha: state.blobSha, size: bytes.byteLength, encoding: "base64", content: state.blobContent });
    }
    assert.fail(`unexpected route ${route}`);
  };
  const transport = (changes: Partial<GitHubEvidencePublicationScope> = {}) => implementation.createGitHubEvidencePublicationTransport(
    { ...scope, ...changes }, {
      invoke,
      async push(args, cwd) {
        calls.push("push");
        assert.notEqual(path.resolve(cwd), path.resolve(candidateDirectory));
        const git = async (...parameters: string[]) => (await exec("git", ["-C", cwd, ...parameters], { windowsHide: true })).stdout.trim();
        assert.equal(await git("rev-parse", "--is-bare-repository"), "true");
        assert.equal(await git("rev-parse", "--verify", `${commit}^{commit}`), commit);
        assert.equal(await git("config", "--local", "--get", "http.followRedirects"), "false");
        pushes.push({ args, cwd });
        if (state.losePush) throw new Error("unknown host outcome");
      },
    });
  return { scope, state, calls, pushes, transport };
}

test("authenticates the canonical repository and preserves raw hosted bytes through complete Git Data readback", async t => {
  const f = await fixture(t);
  const host = f.transport();
  assert.deepEqual(await host.getRepository(repository), { repository, visibility: "private" });
  assert.deepEqual(await host.readRef(repository, ref), { repository, ref, head: null });
  f.state.tip = f.scope.commit;
  assert.deepEqual(await host.readRef(repository, ref), { repository, ref, head: f.scope.commit });
  f.state.transientReads = 1;
  const remote = await host.readCommit(repository, f.scope.commit, f.scope.maxBytes);
  assert.equal(f.calls.filter(call => call.includes("/git/commits/")).length, 2);
  assert.deepEqual(remote, { repository, commit: f.scope.commit, parents: [], entries: [{ path: relative, mode: "100644", bytes }] });
  assert.deepEqual(await host.inspectCandidate(f.scope.commit, f.scope.maxBytes), {
    commit: f.scope.commit, parents: [], entries: [{ path: relative, mode: "100644", bytes }],
  });
  assert.deepEqual(f.pushes, []);
});

test("rejects incomplete, linked, oversized, or mismatched trees and blobs without accepting partial proof", async t => {
  const f = await fixture(t);
  const host = f.transport();
  const read = () => host.readCommit(repository, f.scope.commit, f.scope.maxBytes);
  f.state.parents = [{ sha: hostileHead }];
  await assert.rejects(read(), { code: "commit-mismatch" });
  f.state.parents = [];
  f.state.actualCommit = hostileHead;
  await assert.rejects(read(), { code: "commit-mismatch" });
  f.state.actualCommit = f.scope.commit;
  f.state.actualTree = hostileHead;
  await assert.rejects(read(), { code: "tree-mismatch" });
  f.state.actualTree = tree;
  f.state.truncated = true;
  await assert.rejects(read(), { code: "tree-mismatch" });
  f.state.truncated = false;
  const item = f.state.treeEntries[1];
  const readsBefore = f.calls.filter(call => call.includes("/git/blobs/")).length;
  f.state.treeEntries[1] = { ...item, mode: "120000" };
  await assert.rejects(read(), { code: "tree-mismatch" });
  f.state.treeEntries[1] = { ...item, size: f.scope.maxBytes + 1 };
  await assert.rejects(read(), { code: "budget-exceeded" });
  f.state.treeEntries[1] = { ...item, path: "proof/../outside.bin" };
  await assert.rejects(read(), { code: "tree-mismatch" });
  assert.equal(f.calls.filter(call => call.includes("/git/blobs/")).length, readsBefore);
  f.state.treeEntries[1] = item;
  f.state.blobSha = hostileHead;
  await assert.rejects(read(), { code: "blob-mismatch" });
  f.state.blobSha = blob;
  f.state.blobContent = Buffer.alloc(bytes.byteLength).toString("base64");
  await assert.rejects(read(), { code: "blob-mismatch" });
});

test("a create-only push uses the exact approved URL and empty lease and leaves response loss for readback", async t => {
  const f = await fixture(t);
  const host = f.transport();
  f.state.losePush = true;
  await assert.rejects(host.createRef({ repository, visibility: "private", ref, commit: f.scope.commit }), { code: "push-indeterminate" });
  assert.equal(f.pushes.length, 1);
  assert.deepEqual(f.pushes[0].args, ["push", "--atomic", "--porcelain", "--no-follow-tags", "--recurse-submodules=no",
    `--force-with-lease=${ref}:`, origin, `${f.scope.commit}:${ref}`]);
  assert.deepEqual(f.calls.slice(-3), ["/user", endpoint, "push"]);
});

test("a changed repository, visibility, existing destination, unreadable ref, or unapproved URL never reaches Git push", async t => {
  const f = await fixture(t);
  assert.throws(() => f.transport({ origin: `https://outside.invalid/${repository.fullName}.git` }), { code: "scope-mismatch" });
  assert.throws(() => f.transport({ origin: `https://github.com/${repository.fullName}.git?key=unsafe` }), { code: "scope-mismatch" });
  assert.throws(() => f.transport({ ref: "refs/heads/main" }), { code: "scope-mismatch" });
  const host = f.transport();
  const create = (overrides = {}) => host.createRef({ repository, visibility: "private", ref, commit: f.scope.commit, ...overrides });
  await assert.rejects(create({ commit: hostileHead }), { code: "scope-mismatch" });
  f.state.repositoryId = repository.id + 1;
  await assert.rejects(create());
  f.state.repositoryId = repository.id;
  f.state.visibility = "public";
  await assert.rejects(create(), { code: "visibility-changed" });
  f.state.visibility = "private";
  f.state.tip = hostileHead;
  await assert.rejects(create(), { code: "ref-exists" });
  f.state.tip = null;
  f.state.refStatus = 403;
  await assert.rejects(create());
  assert.equal(f.pushes.length, 0);
});

test("local inspection rejects a commit with a parent before any provider or Git push request", async t => {
  const f = await fixture(t, true);
  const host = f.transport();
  await assert.rejects(host.inspectCandidate(f.scope.commit, f.scope.maxBytes), { code: "commit-mismatch" });
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.pushes, []);
});
