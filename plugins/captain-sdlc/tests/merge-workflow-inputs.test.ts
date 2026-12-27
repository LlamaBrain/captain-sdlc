import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { putAuthorizedOnceExact } from "../src/authority.js";
import { MergeWorkflowStore } from "../src/merge-workflow.js";
import { git, ok, fixture, commit, activeOwner } from "./fixtures/merge-workflow.js";

test("Back rejects target and source movement", async () => { for (const changed of ["target", "source"] as const) { const f = await fixture(), store = new MergeWorkflowStore(f.data, async () => ok); await commit(f.source, "task.txt", "task\n"); const ready = await store.prep(f.args); await commit(f[changed], "shared.txt", `${changed}\n`); await assert.rejects(() => store.back({ merge_id: ready.merge_id, session_id: f.args.session_id }), /stale|changed|diverged/); } });

test("Back pins ignored inputs and untracked root metadata", async () => { for (const filename of ["vendor/code.txt", "vendor.meta"]) { const f = await fixture(), store = new MergeWorkflowStore(f.data, async () => ok); await mkdir(path.join(f.source, "vendor")); await writeFile(path.join(f.source, filename), "before\n"); await commit(f.source, "task.txt", "task\n"); const ready = await store.prep(f.args); assert.equal(ready.state, "ready"); await writeFile(path.join(f.source, filename), "after\n"); await assert.rejects(() => store.back({ merge_id: ready.merge_id, session_id: f.args.session_id }), /input|stale|changed/); } });

test("local file packages pin actual content and revision", async () => {
  const f = await fixture(), dep = path.join(f.container, "dependency"); await mkdir(dep); await git(dep, "init", "-b", "main"); await git(dep, "config", "user.name", "Captain Test"); await git(dep, "config", "user.email", "captain@example.invalid"); await commit(dep, "code.ts", "before\n"); await mkdir(path.join(f.source, "Packages")); await writeFile(path.join(f.source, "Packages", "manifest.json"), JSON.stringify({ dependencies: { "com.example.dep": `file:${dep.replaceAll("\\", "/")}` } })); await git(f.source, "add", "Packages"); await git(f.source, "commit", "-m", "feat(test): package fixture"); const store = new MergeWorkflowStore(f.data, async () => ok), ready = await store.prep(f.args); assert.equal(ready.state, "ready"); await writeFile(path.join(dep, "code.ts"), "dirty after\n"); await assert.rejects(() => store.back({ merge_id: ready.merge_id, session_id: f.args.session_id }), /depend|input|stale/);
});

test("trusted gate source mutation produces failed prep", async () => { const f = await fixture(); await commit(f.source, "task.txt", "task\n"); const store = new MergeWorkflowStore(f.data, async () => { await writeFile(path.join(f.source, "task.txt"), "gate changed source\n"); return ok; }); const result = await store.prep(f.args); assert.equal(result.state, "failed"); await assert.rejects(() => store.back({ merge_id: result.merge_id, session_id: f.args.session_id }), /ready/); });

test("signed tampering and revision tail rollback cannot restore readiness", async () => {
  for (const mode of ["tamper", "rollback"]) { const f = await fixture(), store = new MergeWorkflowStore(f.data, async () => ok); await commit(f.source, "task.txt", "task\n"); const ready = await store.prep(f.args), files = (await readdir(path.join(f.data, "merge-revisions"))).filter(name => name.startsWith(ready.merge_id)).sort((a, b) => Number(a.match(/-(\d+)\.json$/)![1]) - Number(b.match(/-(\d+)\.json$/)![1])); assert.ok(files.length > 1); const latest = path.join(f.data, "merge-revisions", files.at(-1)!); if (mode === "tamper") { const content = JSON.parse(await readFile(latest, "utf8")); content.payload.state = "failed"; await writeFile(latest, JSON.stringify(content)); } else await unlink(latest); await assert.rejects(() => store.back({ merge_id: ready.merge_id, session_id: f.args.session_id }), /authority|tag|watermark|regressed/); }
});

test("completed signed implementation evidence stays byte for byte unchanged", async () => {
  const f = await fixture(), store = new MergeWorkflowStore(f.data, async () => ok); await commit(f.source, "task.txt", "task\n"); const { user_request: _context, ...owner } = await activeOwner(f, "past-session"), signed = { ...owner, revision: owner.revision + 1, previousRevisionSha256: createHash("sha256").update(JSON.stringify(owner)).digest("hex"), phase: "complete", status: "green", evidence: [{ kind: "proof_passed", head: await git(f.source, "rev-parse", "HEAD") }] };
  await putAuthorizedOnceExact(f.data, "run-revisions", `active-${signed.revision}`, signed);
  await putAuthorizedOnceExact(f.data, "run-watermarks", `active-${signed.revision}`, {
    schemaVersion: 1, intentId: signed.intentId, runId: signed.runId, revision: signed.revision,
    runSha256: createHash("sha256").update(JSON.stringify(signed)).digest("hex"),
    previousRevisionSha256: signed.previousRevisionSha256,
  });
  const files = await readdir(path.join(f.data, "run-revisions")), before = await Promise.all(files.map(file => readFile(path.join(f.data, "run-revisions", file), "utf8"))); const ready = await store.prep(f.args); await store.back({ merge_id: ready.merge_id, session_id: f.args.session_id }); assert.deepEqual(await readdir(path.join(f.data, "run-revisions")), files); assert.deepEqual(await Promise.all(files.map(file => readFile(path.join(f.data, "run-revisions", file), "utf8"))), before);
});

test("local archive bytes changing invalidate readiness", async () => {
  const f = await fixture(), archive = path.join(f.container, "package.tgz"); await writeFile(archive, "archive-before"); await mkdir(path.join(f.source, "Packages")); await writeFile(path.join(f.source, "Packages", "manifest.json"), JSON.stringify({ dependencies: { "com.example.archive": `file:${archive.replaceAll("\\", "/")}` } })); await git(f.source, "add", "Packages"); await git(f.source, "commit", "-m", "fixture"); const store = new MergeWorkflowStore(f.data, async () => ok), ready = await store.prep(f.args); await writeFile(archive, "archive-after"); await assert.rejects(() => store.back({ merge_id: ready.merge_id, session_id: f.args.session_id }), /input|stale/);
});

test("locked volatile metadata may change during a gate; other metadata stays pinned", async () => {
  const f = await fixture(); await mkdir(path.join(f.source, "vendor")); await writeFile(path.join(f.source, "vendor", "stable.txt"), "stable"); await writeFile(path.join(f.source, "vendor", "volatile.meta"), "before"); await commit(f.source, ".captain-sdlc/dependency-lock.json", JSON.stringify({ schema_version: 2, inputs: [{ path: "vendor", volatile_paths: ["volatile.meta"] }] })); const store = new MergeWorkflowStore(f.data, async () => { await writeFile(path.join(f.source, "vendor", "volatile.meta"), "after"); return ok; }); const ready = await store.prep(f.args); assert.equal(ready.state, "ready"); await writeFile(path.join(f.source, "vendor", "stable.meta"), "unexpected"); await assert.rejects(() => store.back({ merge_id: ready.merge_id, session_id: f.args.session_id }), /input|stale/);
});
