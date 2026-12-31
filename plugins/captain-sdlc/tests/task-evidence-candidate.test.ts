import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import fsPromises, { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { promisify } from "node:util";
import { putAuthorizedOnceExact } from "../src/authority.js";
import { gitEvidenceManifestBytes, gitEvidenceManifestPath } from "../src/task-evidence-git-publication.js";
import type { TaskEvidenceCandidateInput } from "../src/task-evidence-candidate.js";

const implementation = await import("../src/task-evidence-candidate.js").catch(error => {
  if (error.code !== "ERR_MODULE_NOT_FOUND" || !String(error.message).includes("task-evidence-candidate")) throw error;
  return undefined;
});
const exec = promisify(execFile);
const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const artifact = (path: string, bytes = Buffer.from([0x00, 0xff, 0x80, 0x01])) => ({ path, bytes });

function manifestFor(artifacts: TaskEvidenceCandidateInput["artifacts"]) {
  return { schemaVersion: 1 as const, artifacts: artifacts.map(item => ({
    path: item.path, bytes: item.bytes.byteLength, sha256: digest(item.bytes),
  })) };
}

async function fixture(t: TestContext) {
  assert.ok(implementation?.prepareTaskEvidenceCandidate, "CAP-003 must expose a local Git evidence candidate builder");
  const prepare = implementation.prepareTaskEvidenceCandidate;
  const workspace = await realpath(await mkdtemp(path.join(os.tmpdir(), "captain-evidence-candidate-test-")));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  await mkdir(path.join(workspace, "staged"));
  await mkdir(path.join(workspace, "authority"));
  const root = await realpath(path.join(workspace, "staged"));
  const authorityRoot = await realpath(path.join(workspace, "authority"));
  const sourceControl = path.join(root, "untouched-original.bin");
  await writeFile(sourceControl, "retained original");
  const artifacts = [artifact("proof/nested/résultat.bin"), artifact(".captain/readback.txt", Buffer.alloc(0))];
  const input: TaskEvidenceCandidateInput = { stagingDirectory: root, authorityRoot, artifacts, manifest: manifestFor(artifacts), limits: {
    maxFiles: 8, maxBlobBytes: 4096, maxBytes: 8192,
  } };
  return { root, sourceControl, input, prepare };
}

async function git(directory: string, ...args: string[]): Promise<Buffer> {
  return (await exec("git", ["-C", directory, ...args], { windowsHide: true, encoding: "buffer" })).stdout;
}

test("prepares the exact parentless selected tree, preserves binary bytes, and keeps a durable bare candidate", async t => {
  const { root, sourceControl, input, prepare } = await fixture(t);
  const candidate = await prepare(input);
  const index = gitEvidenceManifestBytes(input.manifest);
  assert.equal(candidate.commit, "d1e0fd9cecaa87e385521c24f76dc5d445dcbd57");
  assert.deepEqual(candidate.manifest, { path: gitEvidenceManifestPath, byteLength: index.byteLength, sha256: digest(index) });
  assert.equal(path.dirname(candidate.candidateDirectory), root);
  assert.equal((await git(candidate.candidateDirectory, "rev-parse", "--is-bare-repository")).toString().trim(), "true");
  assert.equal((await git(candidate.candidateDirectory, "rev-list", "--parents", "-n", "1", candidate.commit)).toString().trim(), candidate.commit);
  assert.equal((await git(candidate.candidateDirectory, "rev-parse", "--verify", "refs/captain/evidence/candidate")).toString().trim(), candidate.commit);

  const files = (await git(candidate.candidateDirectory, "ls-tree", "-rz", "--name-only", candidate.commit))
    .toString("utf8").split("\0").filter(Boolean);
  assert.deepEqual(files, [gitEvidenceManifestPath, ...input.artifacts.map(item => item.path)].sort());
  assert.deepEqual(await git(candidate.candidateDirectory, "cat-file", "blob", `${candidate.commit}:${gitEvidenceManifestPath}`), Buffer.from(index));
  for (const item of input.artifacts) {
    assert.deepEqual(await git(candidate.candidateDirectory, "cat-file", "blob", `${candidate.commit}:${item.path}`), Buffer.from(item.bytes));
  }
  const reopened = path.join(root, "reopened.git");
  await mkdir(reopened);
  await git(reopened, "init", "--quiet", "--bare", "--template=", "--object-format=sha1");
  await git(reopened, "-c", "protocol.file.allow=always", "fetch", "--no-tags", "--no-write-fetch-head", "--no-recurse-submodules",
    candidate.candidateDirectory, candidate.commit);
  assert.equal((await git(reopened, "rev-parse", "--verify", `${candidate.commit}^{commit}`)).toString().trim(), candidate.commit);
  assert.equal(await readFile(sourceControl, "utf8"), "retained original");
});

test("concurrent and repeated reordered selections reuse one immutable candidate without writing its pin again", async t => {
  const { root, input, prepare } = await fixture(t);
  const [first, concurrent] = await Promise.all([prepare(input), prepare(input)]);
  assert.deepEqual(first, concurrent);
  const refPath = path.join(first.candidateDirectory, "refs", "captain", "evidence", "candidate");
  const firstPin = await lstat(refPath, { bigint: true });
  const artifacts = [...input.artifacts].reverse();
  const next = await prepare({ ...input, artifacts, manifest: manifestFor(artifacts) });
  assert.deepEqual(next, first);
  const nextPin = await lstat(refPath, { bigint: true });
  assert.equal(nextPin.mtimeNs, firstPin.mtimeNs);
  assert.equal(nextPin.ino, firstPin.ino);
  assert.deepEqual((await readdir(root)).sort(), [path.basename(first.candidateDirectory), "untouched-original.bin"].sort());
  assert.equal((await git(next.candidateDirectory, "rev-parse", "--verify", `${first.commit}^{commit}`)).toString().trim(), first.commit);
});

async function partialFixture(input: TaskEvidenceCandidateInput, ownership: "exact" | "absent" | "changed") {
  const manifestSha256 = digest(gitEvidenceManifestBytes(input.manifest));
  const id = digest(Buffer.from(JSON.stringify([1, input.stagingDirectory, manifestSha256])));
  const directory = path.join(input.stagingDirectory, `captain-evidence-candidate-${id.slice(0, 32)}`);
  await mkdir(directory, { mode: 0o700 });
  if (ownership !== "absent") {
    const stat = await lstat(directory, { bigint: true });
    await putAuthorizedOnceExact(input.authorityRoot, "task-evidence-candidate-owners", id, {
      schemaVersion: 1, stagingDirectory: input.stagingDirectory, candidateDirectory: directory, manifestSha256,
      identity: { device: String(stat.dev), inode: String(ownership === "changed" ? stat.ino + 1n : stat.ino), birthtimeNs: String(stat.birthtimeNs) },
    });
  }
  return directory;
}

test("a local writer keeps a reordered peer off its temporary object without blocking other candidates", { timeout: 30_000 }, async t => {
  const { input, prepare } = await fixture(t);
  const directory = await partialFixture(input, "exact");
  const objects = path.join(directory, "objects", "info");
  await mkdir(objects, { recursive: true });
  const temporary = path.join(objects, "tmp_obj_fixture");
  const other = await fixture(t);
  const foreign = path.join(await partialFixture(other.input, "exact"), "config.lock");
  await writeFile(foreign, "external writer");
  let signal!: () => void, release!: () => void;
  const entered = new Promise<void>(resolve => { signal = resolve; });
  const released = new Promise<void>(resolve => { release = resolve; });
  const original = fsPromises.readdir;
  let held = false, inspections = 0, overlaps = 0;
  const inspect = (async (...args: Parameters<typeof original>) => {
    const entries = await original(...args);
    if (args[0] === objects) {
      if (held) overlaps++;
      if (++inspections === 1) {
        held = true;
        await writeFile(temporary, "local writer", { flag: "wx" });
        signal();
        await released;
        await rm(temporary);
        held = false;
      }
    }
    return entries;
  }) as typeof original;
  try {
    fsPromises.readdir = inspect;
    syncBuiltinESMExports();
    const first = prepare(input);
    await Promise.race([entered, first]);
    const artifacts = [...input.artifacts].reverse();
    const results = Promise.allSettled([
      first, prepare({ ...input, artifacts, manifest: manifestFor(artifacts) }),
      prepare({ ...input, authorityRoot: other.input.authorityRoot }),
    ]);
    try {
      await assert.rejects(prepare(other.input), { code: "candidate-busy" });
      assert.equal(await readFile(foreign, "utf8"), "external writer");
      await rm(foreign);
      await prepare(other.input);
    } finally { release(); await results; }
    const [leader, peer, unrelated] = await results;
    if (leader.status === "rejected") throw leader.reason;
    if (peer.status === "rejected") throw peer.reason;
    assert.deepEqual(peer, leader);
    assert.equal(unrelated.status, "rejected");
    assert.equal(unrelated.reason.code, "candidate-unattested");
    assert.equal(inspections, 2);
    assert.equal(overlaps, 0);
  } finally {
    release();
    fsPromises.readdir = original;
    syncBuiltinESMExports();
  }
});

test("a rejected caller cannot borrow another authority or poison the next candidate inspection", async t => {
  const { input, prepare } = await fixture(t);
  const directory = await partialFixture(input, "exact");
  const other = await fixture(t);
  const foreign = { ...input, authorityRoot: other.input.authorityRoot };
  await assert.rejects(prepare(foreign), { code: "candidate-unattested" });
  assert.deepEqual(await readdir(directory), []);
  const recovered = await prepare(input);
  assert.equal(recovered.candidateDirectory, directory);
  const ref = path.join(directory, "refs", "captain", "evidence", "candidate");
  const before = await lstat(ref, { bigint: true });
  await assert.rejects(prepare(foreign), { code: "candidate-unattested" });
  assert.deepEqual(await prepare(input), recovered);
  const after = await lstat(ref, { bigint: true });
  assert.equal(after.ino, before.ino);
  assert.equal(after.mtimeNs, before.mtimeNs);
});

test("an exact signed partially initialized candidate resumes on its original physical directory", async t => {
  const { root, input, prepare } = await fixture(t);
  const directory = await partialFixture(input, "exact");
  await git(directory, "init", "--quiet", "--bare", "--template=", "--object-format=sha1", "--initial-branch=candidate");
  const original = await lstat(directory, { bigint: true });
  const result = await prepare(input);
  assert.equal(result.candidateDirectory, directory);
  assert.equal((await lstat(directory, { bigint: true })).ino, original.ino);
  assert.equal((await git(directory, "rev-parse", "--verify", "refs/captain/evidence/candidate")).toString().trim(), result.commit);
  assert.deepEqual((await readdir(root)).sort(), [path.basename(directory), "untouched-original.bin"].sort());
});

test("an unsigned or replaced directory blocks recovery without adopting or allocating another candidate", async t => {
  for (const ownership of ["absent", "changed"] as const) {
    const { root, input, prepare } = await fixture(t);
    const directory = await partialFixture(input, ownership);
    await writeFile(path.join(directory, "preserve.txt"), "existing directory bytes");
    await assert.rejects(prepare(input), { code: ownership === "absent" ? "candidate-unattested" : "candidate-identity-changed" });
    assert.deepEqual(await readdir(directory), ["preserve.txt"]);
    assert.deepEqual((await readdir(root)).sort(), [path.basename(directory), "untouched-original.bin"].sort());
  }
});

test("refuses unsafe, aliased, reversed-kind, or reserved Windows paths before allocating output", async t => {
  const { root, input, prepare } = await fixture(t);
  const paths = [
    ["../outside.bin"], ["C:/outside.bin"], ["proof/CON.txt"], ["proof/LPT².log"], ["proof/git~1/config"],
    ["proof/file.txt:stream"], ["proof/trailing."], ["proof/.git/config"], ["proof\\outside.bin"],
    ["proof/re\u0301sultat.bin"], ["proof/\ud800.bin"], ["Proof/a.txt", "proof/b.txt"], ["proof/item", "proof/ITEM"],
    ["proof/a", "proof/a/b"], [gitEvidenceManifestPath], [".Captain/other.bin"],
  ];
  for (const selection of paths) {
    const artifacts = selection.map(value => artifact(value));
    await assert.rejects(prepare({ ...input, artifacts, manifest: manifestFor(artifacts) }), { code: "unsafe-path" }, selection.join(", "));
  }
  assert.deepEqual(await readdir(root), ["untouched-original.bin"]);
});

test("selection, per-blob, total, and file count checks run before any locally retained candidate appears", async t => {
  const { root, input, prepare } = await fixture(t);
  const [first] = input.artifacts;
  await assert.rejects(prepare({ ...input, artifacts: [{ ...first, bytes: Buffer.alloc(first.bytes.byteLength) }, input.artifacts[1]] }), {
    code: "selection-mismatch",
  });
  await assert.rejects(prepare({ ...input, artifacts: [...input.artifacts, artifact("proof/unselected.bin")] }), { code: "selection-mismatch" });
  await assert.rejects(prepare({ ...input, artifacts: [input.artifacts[1]] }), { code: "selection-mismatch" });
  for (const change of [{ maxFiles: 1 }, { maxBlobBytes: first.bytes.byteLength - 1 },
    { maxBytes: gitEvidenceManifestBytes(input.manifest).byteLength }]) {
    await assert.rejects(prepare({ ...input, limits: { ...input.limits, ...change } }), { code: "budget-exceeded" });
  }
  assert.deepEqual(await readdir(root), ["untouched-original.bin"]);
});

test("refuses staging aliases without writing through them", async t => {
  const { root, sourceControl, input, prepare } = await fixture(t);
  await assert.rejects(prepare({ ...input, stagingDirectory: "." }), { code: "unsafe-staging" });
  await assert.rejects(prepare({ ...input, stagingDirectory: sourceControl }), { code: "unsafe-staging" });
  const alias = path.join(root, "alias");
  await symlink(root, alias, process.platform === "win32" ? "junction" : "dir");
  await assert.rejects(prepare({ ...input, stagingDirectory: alias }), { code: "unsafe-staging" });
  assert.deepEqual((await readdir(root)).sort(), ["alias", "untouched-original.bin"]);
});
