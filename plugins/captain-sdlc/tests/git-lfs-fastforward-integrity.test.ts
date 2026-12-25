import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { MergeWorkflowStore } from "../src/merge-workflow.js";
import { git, oldAsset, newAsset, newFile, ok, fixture, interruptOnce } from "./fixtures/git-lfs-fastforward.js";

test("signed readiness becomes stale when a changed LFS object is missing or corrupt", async t => {
  const f = await fixture(t), ready = await f.store.prep(f.args);
  assert.equal(ready.receipt_valid, true);
  const oid = createHash("sha256").update(newAsset).digest("hex"), object = path.join(f.target, ".git", "lfs", "objects", oid.slice(0, 2), oid.slice(2, 4), oid);
  const bytes = await readFile(object);
  await unlink(object);
  assert.equal((await f.store.status({ merge_id: ready.merge_id, session_id: f.args.session_id })).receipt_valid, false);
  await writeFile(object, Buffer.alloc(bytes.length, 0x5a));
  assert.equal((await f.store.status({ merge_id: ready.merge_id, session_id: f.args.session_id })).receipt_valid, false);
  await writeFile(object, bytes);
  assert.equal((await f.store.status({ merge_id: ready.merge_id, session_id: f.args.session_id })).receipt_valid, true);
});

test("a record-only descendant cannot silently replace signed LFS object evidence", async t => {
  const f = await fixture(t), control = path.join(f.source, ".captain-sdlc"), policyPath = path.join(control, "codex-policy.json");
  const policy = JSON.parse(await readFile(policyPath, "utf8"));
  policy.commit.bookkeeping = { path_file: ".captain-sdlc/captain.ignore" };
  await writeFile(policyPath, JSON.stringify(policy));
  await writeFile(path.join(control, "captain.ignore"), "/.captain-sdlc/notebook/\n");
  await mkdir(path.join(control, "notebook"));
  const notes = path.join(control, "notebook", "notes.json");
  await writeFile(notes, '{"one":1}\n');
  const attrs = path.join(f.source, ".gitattributes");
  await writeFile(attrs, (await readFile(attrs, "utf8")) + "/.captain-sdlc/notebook/*.json filter=lfs diff=lfs merge=lfs -text\n");
  await git(f.source, "add", ".captain-sdlc/codex-policy.json", ".captain-sdlc/captain.ignore", ".captain-sdlc/notebook/notes.json", ".gitattributes");
  await git(f.source, "commit", "-m", "feat(test): configure bookkeeping and LFS");
  const ready = await f.store.prep(f.args);
  assert.ok(ready.ready_inputs!.lfs_objects?.some(item => item.oid === createHash("sha256").update('{"one":1}\n').digest("hex")));
  await writeFile(notes, '{"two":2}\n'); await git(f.source, "add", ".captain-sdlc/notebook/notes.json");
  await git(f.source, "commit", "-m", "docs(captain): retain notebook update");
  await assert.rejects(f.store.back({ merge_id: ready.merge_id, session_id: f.args.session_id }), /bookkeeping|stale|input/i);
  assert.equal(await git(f.target, "rev-parse", "HEAD"), f.oldHead);
});

test("signed transaction tampering is rejected before target mutation", async t => {
  const f = await fixture(t), ready = await f.store.prep(f.args);
  interruptOnce(f.store, "prepared");
  await assert.rejects(f.store.back({ merge_id: ready.merge_id, session_id: f.args.session_id }), /simulated interruption/);
  const state = await f.store.status({ merge_id: ready.merge_id, session_id: f.args.session_id });
  const planFile = path.join(f.data, "lfs-fastforward-plans", `${state.lfs_fast_forward!.id}.json`);
  const envelope = JSON.parse(await readFile(planFile, "utf8"));
  envelope.payload.changes[0].path = "other.txt";
  await writeFile(planFile, JSON.stringify(envelope));
  const resumed = new MergeWorkflowStore(f.data, async () => ok);
  await assert.rejects(resumed.back({ merge_id: ready.merge_id, session_id: f.args.session_id }), /tag|signature|invalid|authority/i);
  assert.equal(await git(f.target, "rev-parse", "HEAD"), f.oldHead);
  assert.deepEqual(await readFile(path.join(f.target, "assets", "changed.uasset")), oldAsset);
});

test("LFS fast-forward never invokes repository-defined filter commands", async t => {
  const f = await fixture(t), marker = path.join(f.container, "filter-executed"), program = path.join(f.container, "filter.cjs");
  await writeFile(program, `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'executed');process.exit(1);`);
  const command = `"${process.execPath.replaceAll("\\", "/")}" "${program.replaceAll("\\", "/")}"`;
  await git(f.target, "config", "filter.lfs.process", command);
  await git(f.target, "config", "filter.lfs.clean", command);
  await git(f.target, "config", "filter.lfs.smudge", command);
  const ready = await f.store.prep(f.args);
  const merged = await f.store.back({ merge_id: ready.merge_id, session_id: f.args.session_id });
  assert.equal(merged.state, "merged");
  await assert.rejects(readFile(marker), (error: any) => error.code === "ENOENT");
  assert.deepEqual(await readFile(path.join(f.target, "assets", "added.uasset")), newFile);
});
