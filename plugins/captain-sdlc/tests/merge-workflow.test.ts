import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { MergeWorkflowStore } from "../src/merge-workflow.js";
import { git, ok, fixture, commit, mergeCommit } from "./fixtures/merge-workflow.js";

test("Prep stops ready; Back alone integrates without repeating gates", async () => {
  const f = await fixture(), gates: string[] = [], store = new MergeWorkflowStore(f.data, async command => { gates.push(command); return ok; }); await commit(f.source, "task.txt", "task\n"); const before = await git(f.target, "rev-parse", "HEAD");
  const prep = await store.prep(f.args); assert.equal(prep.state, "ready"); assert.deepEqual(gates, ["trusted build"]); assert.equal(await git(f.target, "rev-parse", "HEAD"), before);
  const back = await store.back({ merge_id: prep.merge_id, session_id: f.args.session_id }); assert.equal(back.state, "merged"); assert.equal(await git(f.target, "rev-parse", "HEAD"), await git(f.source, "rev-parse", "HEAD")); assert.equal(gates.length, 1); assert.equal((await store.back({ merge_id: prep.merge_id, session_id: f.args.session_id })).state, "merged"); assert.equal(gates.length, 1);
});

test("Prep parks untracked files in both worktrees and Back restores them to their original checkout", async () => {
  const f = await fixture();
  await commit(f.source, "task.txt", "task\n");
  const targetHead = await git(f.target, "rev-parse", "HEAD");
  const stray = " local draft [1].txt";
  const sourceDraft = Buffer.from("source draft\r\n");
  await writeFile(path.join(f.source, stray), sourceDraft);
  await writeFile(path.join(f.target, stray), "target draft\n");
  let gates = 0;
  const store = new MergeWorkflowStore(f.data, async () => {
    gates++;
    assert.equal(await git(f.source, "status", "--porcelain"), "");
    assert.equal(await git(f.target, "status", "--porcelain"), "");
    return ok;
  });

  const prep = await store.prep(f.args);
  assert.equal(prep.state, "ready");
  assert.equal(await git(f.target, "rev-parse", "HEAD"), targetHead);
  await writeFile(path.join(f.target, "other.txt"), "separate stash\n");
  await git(f.target, "stash", "push", "--include-untracked", "--message", "user stash");
  const unrelated = await git(f.target, "rev-parse", "refs/stash");

  const args = { merge_id: prep.merge_id, session_id: f.args.session_id };
  const back = await store.back(args);
  assert.equal(back.state, "merged");
  assert.equal(back.receipt_valid, true);
  assert.deepEqual(await readFile(path.join(f.source, stray)), sourceDraft);
  assert.equal(await readFile(path.join(f.target, stray), "utf8"), "target draft\n");
  assert.equal(await git(f.target, "rev-parse", "refs/stash"), unrelated);
  await assert.rejects(readFile(path.join(f.target, "other.txt")), { code: "ENOENT" });
  assert.equal((await store.back(args)).revision, back.revision);
  assert.equal(gates, 1);
});

test("Back integrates when a parked path becomes tracked and retains the original in its stash", async () => {
  const f = await fixture();
  const file = "incoming.txt";
  await writeFile(path.join(f.target, file), "local draft\n");
  await commit(f.source, file, "committed file\n");
  const store = new MergeWorkflowStore(f.data, async () => ok);
  const prep = await store.prep(f.args);
  assert.equal(prep.state, "ready");

  const args = { merge_id: prep.merge_id, session_id: f.args.session_id };
  const back = await store.back(args);
  assert.equal(back.state, "merged");
  assert.equal(back.receipt_valid, true);
  assert.equal(await readFile(path.join(f.target, file), "utf8"), "committed file\n");
  const retained = back.temporary_stashes?.find(stash => stash.side === "target");
  assert.equal(retained?.state, "restore_blocked");
  assert.match(retained?.failure ?? "", /incoming\.txt/);
  assert.equal(await git(f.target, "show", retained?.stash_oid + "^3:" + file), "local draft");
  assert.equal((await store.status(args)).receipt_valid, true);
});

test("Prep remains ready when Unity regenerates ignored Addressables build outputs", async () => {
  const f = await fixture();
  const policyPath = path.join(f.source, ".captain-sdlc", "codex-policy.json");
  const policy = JSON.parse(await readFile(policyPath, "utf8"));
  policy.sourceManifestExcludes = [
    "Temp",
    "Assets/AddressableAssetsData/link.xml",
    "Assets/AddressableAssetsData/link.xml.meta",
    "Assets/AddressableAssetsData/Windows/addressables_content_state.bin",
    "Assets/AddressableAssetsData/Windows/addressables_content_state.bin.meta",
    "Assets/ThirdParty/GameAnalytics/Resources/GameAnalytics/Settings.asset",
    "Assets/TextMesh Pro/Resources/Fonts & Materials/LiberationSans SDF - Fallback.asset",
  ];
  await writeFile(policyPath, JSON.stringify(policy));
  await writeFile(path.join(f.source, ".gitignore"), "Temp/\nvendor/\nvendor.meta\n.captain-sdlc/worktrees/\nAssets/AddressableAssetsData/link.xml*\nAssets/AddressableAssetsData/*/*.bin*\nAssets/ThirdParty/\nAssets/TextMesh Pro/\n");
  await git(f.source, "add", ".captain-sdlc/codex-policy.json", ".gitignore");
  await git(f.source, "commit", "-m", "test generated Addressables policy");
  await commit(f.source, "task.txt", "task\n");
  const store = new MergeWorkflowStore(f.data, async () => {
    const generated = path.join(f.source, "Assets", "AddressableAssetsData");
    await mkdir(generated, { recursive: true });
    await writeFile(path.join(generated, "link.xml"), "<linker />\n");
    await writeFile(path.join(generated, "link.xml.meta"), "generated meta\n");
    const windows = path.join(generated, "Windows");
    await mkdir(windows, { recursive: true });
    await writeFile(path.join(windows, "addressables_content_state.bin"), "generated addressables state\n");
    await writeFile(path.join(windows, "addressables_content_state.bin.meta"), "generated state meta\n");
    const analytics = path.join(f.source, "Assets", "ThirdParty", "GameAnalytics", "Resources", "GameAnalytics");
    await mkdir(analytics, { recursive: true });
    await writeFile(path.join(analytics, "Settings.asset"), "version: 2.570.3\n");
    const fallback = path.join(f.source, "Assets", "TextMesh Pro", "Resources", "Fonts & Materials");
    await mkdir(fallback, { recursive: true });
    await writeFile(path.join(fallback, "LiberationSans SDF - Fallback.asset"), "generated fallback\n");
    return ok;
  });

  const prep = await store.prep(f.args);

  assert.equal(prep.state, "ready");
});

test("divergence prepares audited source merge and requires its explicit policy commit", async () => {
  const f = await fixture(), store = new MergeWorkflowStore(f.data, async () => ok); await commit(f.source, "task.txt", "task\n"); await commit(f.target, "target.txt", "target\n"); const targetHead = await git(f.target, "rev-parse", "HEAD");
  const pending = await store.prep(f.args); assert.equal(pending.state, "needs_commit"); assert.equal(await git(f.source, "rev-parse", "MERGE_HEAD"), targetHead); await assert.rejects(() => store.back({ merge_id: pending.merge_id, session_id: f.args.session_id }), /ready/);
  const ready = await store.prep({ ...f.args, merge_id: pending.merge_id, commit: await mergeCommit(f.source, ["target.txt"], "chore(merge): prepare target") }); assert.equal(ready.state, "ready"); assert.equal(await git(f.target, "rev-parse", "HEAD"), targetHead); assert.equal((await git(f.source, "rev-list", "--parents", "-n", "1", "HEAD")).split(" ").length, 3); assert.equal((await store.back({ merge_id: ready.merge_id, session_id: f.args.session_id })).state, "merged");
});

test("conflicts remain in source until resumed exact commit resolves them", async () => {
  const f = await fixture(), gates: string[] = [], store = new MergeWorkflowStore(f.data, async command => { gates.push(command); return ok; }); await commit(f.source, "shared.txt", "task\n"); await commit(f.target, "shared.txt", "main\n"); const targetHead = await git(f.target, "rev-parse", "HEAD"); const pending = await store.prep(f.args);
  assert.equal(pending.state, "needs_resolution"); assert.deepEqual(pending.conflicts, ["shared.txt"]); assert.equal(gates.length, 0); await writeFile(path.join(f.source, "shared.txt"), "task and main\n"); const ready = await store.prep({ ...f.args, merge_id: pending.merge_id, commit: await mergeCommit(f.source, ["shared.txt"], "fix(merge): resolve target conflict") }); assert.equal(ready.state, "ready"); assert.equal(await git(f.target, "rev-parse", "HEAD"), targetHead);
});

test("target ahead still pulls into the same source worktree", async () => { const f = await fixture(), store = new MergeWorkflowStore(f.data, async () => ok); await commit(f.target, "target.txt", "ahead\n"); const pending = await store.prep(f.args); assert.equal(pending.state, "needs_commit"); assert.equal((await store.prep({ ...f.args, merge_id: pending.merge_id, commit: await mergeCommit(f.source, ["target.txt"], "chore(merge): incorporate target") })).state, "ready"); });

for (const [strictness, expected] of [["standard", ["trusted build", "trusted ticket", "trusted smoke", "trusted affected"]], ["strict", ["trusted build", "trusted ticket", "trusted smoke", "trusted affected", "trusted ritual"]]] as const) test(`${strictness} runs exactly captured existing scopes`, async () => { const f = await fixture(strictness), gates: string[] = [], store = new MergeWorkflowStore(f.data, async command => { gates.push(command); return ok; }); await commit(f.source, "task.txt", "task\n"); assert.equal((await store.prep(f.args)).state, "ready"); assert.deepEqual(gates, expected); });

test("gate failure prevents Back and unchanged retries", async () => {
  const f = await fixture(); let failed = true, count = 0; const store = new MergeWorkflowStore(f.data, async () => { count++; return failed ? { ...ok, exitCode: 1 } : ok; }); await commit(f.source, "task.txt", "task\n"); const first = await store.prep(f.args); assert.equal(first.state, "failed"); await assert.rejects(() => store.back({ merge_id: first.merge_id, session_id: f.args.session_id }), /ready/); failed = false; await assert.rejects(() => store.prep({ ...f.args, merge_id: first.merge_id }), /relevant.*input|unchanged/); assert.equal(count, 1); await commit(f.source, "task.txt", "repaired\n"); assert.equal((await store.prep({ ...f.args, merge_id: first.merge_id })).state, "ready"); assert.equal(count, 2);
});

test("dirty target is refused without discarding human work", async () => { const f = await fixture(), store = new MergeWorkflowStore(f.data, async () => ok); await writeFile(path.join(f.target, "shared.txt"), "human work\n"); await assert.rejects(() => store.prep(f.args), /clean|dirty/); assert.equal(await readFile(path.join(f.target, "shared.txt"), "utf8"), "human work\n"); });

test("a failed subsequent prep supersedes an earlier successful receipt", async () => {
  const f = await fixture(); let failed = false; const store = new MergeWorkflowStore(f.data, async () => failed ? { ...ok, exitCode: 1 } : ok); await commit(f.source, "task.txt", "task\n"); const ready = await store.prep(f.args); await commit(f.source, "task.txt", "later\n"); failed = true;
  assert.equal((await store.prep({ ...f.args, merge_id: ready.merge_id })).state, "failed"); await assert.rejects(() => store.back({ merge_id: ready.merge_id, session_id: f.args.session_id }), /ready/);
});
