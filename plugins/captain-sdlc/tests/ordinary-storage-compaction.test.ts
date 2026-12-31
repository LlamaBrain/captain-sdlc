import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { access, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { captureOrdinaryActivity, withOrdinaryStorageMutation } from "../src/storage-activity.js";
import { runStorageCommand } from "../src/storage-cli.js";
import { WorktreeCompaction } from "../src/worktree-compaction.js";
import { readWorktreeRegistration } from "../src/worktree-storage.js";

const exec = promisify(execFile);
const git = async (cwd: string, ...args: string[]) => (await exec("git", ["--no-optional-locks", ...args],
  { cwd, windowsHide: true })).stdout.trim();
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const output = "artifacts/active";
const manifest = `${output}/manifest.json`;
const policyPath = ".captain-sdlc/ordinary-storage.json";
const cloneDirectory = `${output}/00112233445566778899aabbccddeeff`;
const command = "node producer.mjs";
const policy = { schema_version: 1, outputRoot: output, command, manifest, budgetBytes: 64, protectedPaths: [`${output}/fixture.txt`] };

async function fixture(t: TestContext, clone = false) {
  const scratch = await realpath(tmpdir());
  const root = await mkdtemp(path.join(scratch, "ordinary-compact-"));
  t.after(async () => {
    assert.equal(path.dirname(root), scratch);
    assert.match(path.basename(root), /^ordinary-compact-[A-Za-z0-9]{6}$/);
    await rm(root, { recursive: true });
  });
  const project = path.join(root, "p");
  await mkdir(path.join(project, ".captain-sdlc"), { recursive: true });
  await git(project, "init", "-b", "main");
  await git(project, "config", "user.name", "Captain Test");
  await git(project, "config", "user.email", "captain@example.invalid");
  await git(project, "config", "core.autocrlf", "false");
  await writeFile(path.join(project, ".gitignore"), ".captain-sdlc/storage-authority/\n.captain-sdlc/worktrees/\nartifacts/\n");
  await writeFile(path.join(project, policyPath), JSON.stringify(policy));
  await writeFile(path.join(project, "authored.txt"), "baseline");
  await writeFile(path.join(project, "producer.mjs"), `
    import { execFileSync } from "node:child_process";
    import { existsSync, mkdirSync, writeFileSync } from "node:fs";
    const root = "${output}";
    mkdirSync(root, {recursive:true});
    const old = root + "/first.bin";
    const file = existsSync(old) ? root+"/second.bin" : old;
    writeFileSync(file, "owned".repeat(100));
    const clones = [];
    if (${clone} && !existsSync("${cloneDirectory}")) {
      execFileSync("git", ["clone","--no-local",".","${cloneDirectory}"], { windowsHide:true });
      const head = execFileSync("git", ["-C","${cloneDirectory}","rev-parse","HEAD"], { encoding:"utf8",windowsHide:true }).trim();
      clones.push({path:"${cloneDirectory}",head});
    }
    writeFileSync("${manifest}", JSON.stringify({schema_version:1,files:[file,root+"/fixture.txt"],clones}));
  `);
  await git(project, "add", "--all");
  await git(project, "commit", "-m", "baseline");
  const created = await runStorageCommand(["create", "--project", project, "--task", "prior"]);
  const worktree = String(created.worktree_path), authority = String(created.storage_authority);
  const commonGitDir = await git(project, "rev-parse", "--path-format=absolute", "--git-common-dir");
  const registration = await readWorktreeRegistration(authority, commonGitDir, worktree);
  assert.ok(registration);
  await runStorageCommand(["prepare-output", "--worktree", worktree]);
  return { project, worktree, authority, commonGitDir, registration };
}

test("ordinary producer checkpoints compact only superseded generated files and retain exact dirty state through pause and resume",
  { timeout: 120_000 }, async t => {
    const { worktree } = await fixture(t);
    const fixturePath = path.join(worktree, output, "fixture.txt");
    await writeFile(fixturePath, "required pre-existing fixture");
    await writeFile(path.join(worktree, "authored.txt"), "staged");
    await git(worktree, "add", "authored.txt");
    await writeFile(path.join(worktree, "authored.txt"), "unstaged");
    await writeFile(path.join(worktree, "authored-untracked.txt"), "original");
    await writeFile(path.join(worktree, policyPath), JSON.stringify({ ...policy, command: "node missing.mjs", budgetBytes: 0 }));
    const index = await git(worktree, "rev-parse", "--path-format=absolute", "--git-path", "index");
    const indexBytes = await readFile(index);
    const before = await git(worktree, "status", "--porcelain=v2", "-z");
    await runStorageCommand(["checkpoint", "--worktree", worktree, "--produce"]);
    await access(path.join(worktree, output, "first.bin"));
    const result = await runStorageCommand(["checkpoint", "--worktree", worktree, "--produce"]);
    const storage = result.retained_storage as { recoveredBytes: number; retainedBytes: number; reclaimableBytes: number; budgetBytes: number };
    assert.equal(storage.recoveredBytes, 500);
    assert.ok(storage.retainedBytes >= 500);
    assert.equal(storage.reclaimableBytes, 0);
    assert.equal(storage.budgetBytes, 64);
    await assert.rejects(access(path.join(worktree, output, "first.bin")), { code: "ENOENT" });
    const paused = await runStorageCommand(["pause", "--worktree", worktree]);
    assert.equal(paused.activity, "paused");
    const resumed = await runStorageCommand(["resume", "--worktree", worktree]);
    assert.equal(resumed.worktree_path, worktree);
    assert.deepEqual(await readFile(index), indexBytes);
    assert.equal(await git(worktree, "status", "--porcelain=v2", "-z"), before);
    assert.equal(await readFile(path.join(worktree, "authored-untracked.txt"), "utf8"), "original");
    assert.equal(await readFile(fixturePath, "utf8"), "required pre-existing fixture");
    assert.equal(await readFile(path.join(worktree, output, "second.bin"), "utf8"), "owned".repeat(100));
  });

test("ordinary startup recovers interrupted owned compaction before allocating an unrelated task", { timeout: 120_000 }, async t => {
  const { project, worktree, authority, commonGitDir, registration } = await fixture(t);
  const binding = { registration, ownerId: registration.intent_id, policy: {
    commands: { build: command }, outputRetention: { schema_version: 1 as const, roots: { build: [output] } },
  } };
  const compact = new WorktreeCompaction(authority, { afterQuarantine: async () => { throw new Error("interrupted"); } });
  for (let revision = 1; revision <= 2; revision++) {
    const relative = `${output}/generation-${revision}.bin`;
    await writeFile(path.join(worktree, relative), "abc");
    await compact.recordGeneratedOutput(binding, { generationId: `fixture-${revision}`, revision, scope: "build",
      producerSha256: digest(command), files: [{ path: relative, bytes: 3, sha256: digest("abc") }] }, async () => {});
  }
  await runStorageCommand(["pause", "--worktree", worktree]);
  await assert.rejects(compact.compact(binding, { budgetBytes: 0 }, async () => {}), /interrupted/);
  assert.equal((await compact.pendingOperations(commonGitDir)).length, 1);
  await withOrdinaryStorageMutation(authority, registration, "compaction", async assertLease => {
    const busy = await runStorageCommand(["create", "--project", project, "--task", "unrelated-during-mutation"]);
    assert.equal(typeof busy.worktree_path, "string");
    assert.match(JSON.stringify(busy.compaction_recovery), /owner is active/);
    assert.equal((await compact.pendingOperations(commonGitDir)).length, 1);
    await assertLease();
  });
  const result = await runStorageCommand(["create", "--project", project, "--task", "unrelated"]);
  assert.match(JSON.stringify(result.compaction_recovery), /"recoveredBytes":3/);
  assert.deepEqual(await compact.pendingOperations(commonGitDir), []);
  await access(worktree);
  await access(path.join(worktree, output, "generation-2.bin"));
  const idle = await runStorageCommand(["create", "--project", project, "--task", "idle"]);
  assert.equal(idle.compaction_recovery, undefined);
});

test("ordinary producer clones receive exact retained inventory while unknown clones remain unmeasured",
  { timeout: 120_000 }, async t => {
    const { worktree } = await fixture(t, true);
    const unknown = path.join(worktree, output, "unknown-repo");
    await mkdir(unknown);
    await git(unknown, "init", "-b", "main");
    await writeFile(path.join(worktree, output, "fixture.txt"), "required");
    await runStorageCommand(["checkpoint", "--worktree", worktree, "--produce"]);
    const result = await runStorageCommand(["checkpoint", "--worktree", worktree, "--produce"]);
    const report = result.retained_storage as { items: Array<{ path: string; disposition: string; bytes: number; reason: string }> };
    const enrolled = report.items.find(file => file.path === cloneDirectory);
    assert.equal(enrolled?.disposition, "retained", JSON.stringify(result));
    assert.ok(enrolled.bytes > 0);
    assert.match(enrolled.reason, /reverse Git dependencies/i);
    const unregistered = report.items.find(file => file.path === `${output}/unknown-repo`);
    assert.equal(unregistered?.disposition, "retained");
    assert.equal(unregistered.bytes, 0);
    assert.match(unregistered.reason, /unmeasured nested repository/i);
    await access(path.join(worktree, cloneDirectory, ".git"));
    await access(path.join(unknown, ".git"));
  });

test("ordinary preparation and cleanup cannot pass a live same-task storage mutation fence", { timeout: 120_000 }, async t => {
  const { project, worktree, authority, registration } = await fixture(t);
  const existing = path.join(worktree, output, "authored.log");
  await writeFile(existing, "authored data");
  const reservation = await captureOrdinaryActivity(authority, registration);
  assert.ok(reservation);
  await withOrdinaryStorageMutation(authority, registration, "producer", async assertLease => {
    await assert.rejects(runStorageCommand(["prepare-output", "--worktree", worktree]), /storage mutation or producer/);
    await assert.rejects(runStorageCommand(["cleanup", "--source", worktree, "--target", project]), /storage mutation or producer/);
    assert.deepEqual(await captureOrdinaryActivity(authority, registration), reservation);
    await assertLease();
  });
  await runStorageCommand(["prepare-output", "--worktree", worktree]);
  assert.equal(await readFile(existing, "utf8"), "authored data");
});

test("ordinary terminal compaction preserves approved evidence and keeps the dirty signed checkout",
  { timeout: 120_000 }, async t => {
    const { project, worktree, authority, registration } = await fixture(t);
    const engine = new WorktreeCompaction(authority);
    const binding = { registration, ownerId: registration.intent_id, policy: {
      commands: { build: command }, outputRetention: { schema_version: 1 as const, roots: { build: [output] } },
    } };
    const stale = `${output}/old.bin`, latest = `${output}/latest.bin`, evidence = `${output}/term-proof.json`;
    const bytes = "artifact".repeat(16);
    for (const [revision, paths] of [[1, [stale, evidence]], [2, [latest]]] as const) {
      for (const relative of paths) await writeFile(path.join(worktree, relative), bytes);
      await engine.recordGeneratedOutput(binding, { scope: "build", generationId: `terminal-${revision}`, revision,
        producerSha256: digest(command), files: paths.map(relative => ({ path: relative, bytes: bytes.length, sha256: digest(bytes) })),
      }, async () => {});
    }
    await writeFile(path.join(worktree, "authored.txt"), "retain exact dirty bytes");
    const before = await git(worktree, "status", "--porcelain=v2", "-z");
    const result = await runStorageCommand(["cleanup", "--source", worktree, "--target", project, "--evidence", evidence]);
    assert.ok((result.retained_worktrees as unknown[]).length);
    assert.match(JSON.stringify(result.retained_storage), /"recoveredBytes":128/);
    assert.equal(await readFile(path.join(worktree, evidence), "utf8"), bytes);
    await assert.rejects(access(path.join(worktree, stale)), { code: "ENOENT" });
    assert.equal(await git(worktree, "status", "--porcelain=v2", "-z"), before);
    assert.equal(await readFile(path.join(worktree, "authored.txt"), "utf8"), "retain exact dirty bytes");
  });

// Windows can reuse the compactor PID for Git while the recovery command runs.
// Hold the real process object until the PID-based ownership check has finished.
async function withCompactorIdentity(pid: number, recover: () => Promise<void>) {
  if (process.platform !== "win32") return recover();
  const command = `$ErrorActionPreference='Stop'; $p=Get-Process -Id ${pid}
    try { $null=$p.Handle; [Console]::WriteLine('H'); $null=[Console]::ReadLine() }
    finally { $p.Dispose() }`;
  const keeper = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", command],
    { windowsHide: true, timeout: 60_000 });
  let error = "";
  keeper.stderr.on("data", bytes => { error = (error + bytes.toString()).slice(-4000); });
  const closed = once(keeper, "close");
  const timer = new AbortController();
  const failures: unknown[] = [];
  try {
    const [ready] = await Promise.race([once(keeper.stdout, "data"), closed,
      delay(15_000, [], { signal: timer.signal, ref: false })]);
    assert.equal(String(ready).trim(), "H", error || "compactor identity holder did not start");
    await recover();
    assert.equal(keeper.exitCode, null, "compactor identity holder ended during recovery");
  } catch (cause) {
    failures.push(cause);
  } finally {
    timer.abort();
    keeper.stdin.end();
    const [code, signal] = await closed;
    if (code !== 0) failures.push(new Error(`compactor identity holder exited with ${signal ?? code}: ${error}`));
  }
  if (failures.length > 1) throw new AggregateError(failures, "Recovery and compactor identity holder both failed");
  if (failures.length) throw failures[0];
}

test("unrelated create recovers a stopped ordinary compactor while preserving its active task reservation",
  { timeout: 120_000 }, async t => {
    const { project, worktree, authority, commonGitDir, registration } = await fixture(t);
    const previous = await captureOrdinaryActivity(authority, registration);
    assert.ok(previous);
    const marker = path.join(path.dirname(project), "worker-moved");
    const cwd = fileURLToPath(new URL("../", import.meta.url));
    const program = `
      import { writeFile } from "node:fs/promises";
      import { resolve } from "node:path";
      import { pathToFileURL } from "node:url";
      import { createHash } from "node:crypto";
      const { withOrdinaryStorageMutation } = await import(pathToFileURL(resolve("src/storage-activity.ts")));
      const { WorktreeCompaction } = await import(pathToFileURL(resolve("src/worktree-compaction.ts")));
      const [authority, registration, marker, output, command] = JSON.parse(process.argv[1]);
      const sha = createHash("sha256").update("owned").digest("hex");
      const producerSha256 = createHash("sha256").update(command).digest("hex");
      const binding = { registration, ownerId: registration.intent_id,
        policy: { commands: {build: command}, outputRetention: {schema_version: 1, roots: {build: [output]}}} };
      await withOrdinaryStorageMutation(authority, registration, "compaction", async assertOwner => {
        const engine = new WorktreeCompaction(authority, {
          afterQuarantine: async () => {
            await writeFile(marker, "moved", {flag:"wx"});
            await new Promise(resolve => setTimeout(resolve, 60_000));
          },
        });
        for (const revision of [1,2]) {
          const relative = output + "/test-" + revision + ".bin";
          await writeFile(resolve(registration.worktree_path, relative),"owned");
          await engine.recordGeneratedOutput(binding, { generationId: "test-"+revision, revision, scope: "build", producerSha256,
            files: [{path: relative, bytes: 5, sha256: sha}] }, assertOwner);
        }
        await engine.compact(binding,{budgetBytes:0},assertOwner);
      });
    `;
    const worker = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", program,
      JSON.stringify([authority, registration, marker, output, command])], { cwd, windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "", stopped = false;
    worker.stderr.on("data", bytes => { stderr = (stderr + bytes.toString()).slice(-4000); });
    const exited = new Promise<void>((resolve, reject) => {
      worker.once("error", reject);
      worker.once("close", () => { stopped = true; resolve(); });
    });
    try {
      for (let attempt = 0; attempt < 240 && !stopped; attempt++) {
        if (await access(marker).then(() => true, () => false)) break;
        await delay(100);
      }
      assert.equal(await readFile(marker, "utf8").catch(() => ""), "moved", stderr);
      assert.equal(stopped, false, stderr);
      assert.ok(worker.pid);
      const pid = worker.pid;
      await withCompactorIdentity(pid, async () => {
        await assert.rejects(withOrdinaryStorageMutation(authority, registration, "compaction",
          async () => assert.fail("live compactor lost ownership")), /owner is active or cannot be verified stopped/);
        assert.equal(worker.kill("SIGKILL"), true);
        await exited;
        assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
        const result = await runStorageCommand(["create", "--project", project, "--task", "unrelated"]);
        assert.match(JSON.stringify(result.compaction_recovery), /"recoveredBytes":5/);
        assert.deepEqual(await captureOrdinaryActivity(authority, registration), previous);
        assert.deepEqual(await new WorktreeCompaction(authority).pendingOperations(commonGitDir), []);
        await assert.rejects(access(path.join(worktree, output, "test-1.bin")), { code: "ENOENT" });
        assert.equal(await readFile(path.join(worktree, output, "test-2.bin"), "utf8"), "owned");
      });
    } finally {
      if (!stopped) worker.kill("SIGKILL");
      await exited;
    }
  });
