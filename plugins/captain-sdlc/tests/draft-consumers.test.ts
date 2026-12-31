import { strict as assert } from "node:assert";
import test from "node:test";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { git, commitAtomic } from "../src/workspace.js";
import { createGitHubHostTransport } from "../src/github-host-transport.js";

test("draft test sources end with one line break for Merge Prep", async () => {
  const directory = new URL(".", import.meta.url);
  const files = (await readdir(directory)).filter(name => name.startsWith("draft-") && name.endsWith(".test.ts"));
  assert.ok(files.includes("draft-child.test.ts"));
  for (const file of files) {
    const source = await readFile(new URL(file, directory), "utf8");
    assert.ok(/\S\r?\n$/.test(source), file + " must end with one line break and no trailing whitespace");
  }
});

const repository = { id: 19, fullName: "Fixture/game" };
const input = { repository, sourceRef: "refs/heads/task", targetRef: "refs/heads/dev", sourceHead: "a".repeat(40),
  targetHead: "b".repeat(40), expectedRemoteHead: null, effect: "push" as const };

test("draft workflow reader binds authenticated GET to the selected GitHub origin", async () => {
  const calls: string[][] = [];
  const host = createGitHubHostTransport(async args => {
    calls.push(args);
    return { stdout: 'HTTP/2.0 200 OK\r\ncontent-type: application/json\r\n\r\n{"id":19}', exitCode: 0 };
  });
  assert.equal(typeof host.draftReader, "function");
  const read = host.draftReader(repository);
  assert.deepEqual(JSON.parse(await read(["api","repos/Fixture/game/actions/runs?per_page=100"])), { id: 19 });
  for (const cmd of [["api","repos/Other/name"], ["api","repos/Fixture/game/../Other"],
      ["api","repos/Fixture/game/pulls","--method","POST"], ["api","repos/Fixture/game/%2E%2E/secrets"]]) {
    await assert.rejects(() => read(cmd));
  }
  assert.equal(calls.length, 1);
  assert.equal(calls[0][calls[0].indexOf("--method") + 1], "GET");
});

test("the governed candidate includes suppression before recording with original trailers", async t => {
  const root = await mkdtemp(path.join(tmpdir(), "captain-candidate-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await git(["init","-b","task"],root);
  await git(["config","user.name","Fixture"],root);
  await git(["config","user.email","fixture@example.invalid"],root);
  await writeFile(path.join(root,"VERSION"),"1.0.0\n");
  await writeFile(path.join(root,"CHANGELOG.md"),"# Changelog\n");
  await git(["add","."],root);
  await git(["commit","-m","chore: baseline"],root);
  const policy = { mode:"branch_driven", conventional:true, require_version_suffix:false, require_task_trailer:true,
    version_file:"VERSION", version_surfaces:[{ path:"VERSION", pattern:"^(?<version>[0-9]+\\.[0-9]+\\.[0-9]+)$" }],
    changelog_files:["CHANGELOG.md"] } as const;
  await writeFile(path.join(root, "product"), "change\n");
  let candidate = "";
  await commitAtomic(root, ["product"], "feat(game): change", "Implements", "TEST", policy, [], undefined, undefined,
    undefined, undefined, async prepared => { candidate = await git(["show","-s","--format=%B",prepared.candidate],root); },
    undefined, undefined, undefined, undefined, true, "codex-fixture", false, async () => "suppress");
  assert.equal(candidate, "feat(game): change\n\n[skip ci]\n\nImplements: TEST\nCaptain-Run: codex-fixture");
  assert.equal(await git(["show","-s","--format=%B","HEAD"],root), candidate);
});

test("captured outgoing tree and base require a marker only for suppressible events", async t => {
  const { planDraftCommit } = await import("../src/draft-actions.js");
  assert.equal(typeof planDraftCommit, "function");
  const yaml = "on: [pull_request]\n";
  const root = await mkdtemp(path.join(tmpdir(),"captain-workflow-"));
  t.after(() => rm(root,{recursive:true,force:true}));
  await git(["init","-b","task"],root);
  await mkdir(path.join(root,".github/workflows"),{recursive:true});
  const workflow = path.join(root,".github/workflows/check.yml");
  const write = async (text: string) => {
    await writeFile(workflow,text);
    await git(["add","."],root);
    return git(["write-tree"],root);
  };
  const tree = await write(yaml);
  const base = await write("on: [workflow_dispatch]\n");
  const { gitRaw } = await import("../src/workspace.js");
  const deps = { git: (args:string[]) => gitRaw(args,root), gh: async (args:string[]) =>
    JSON.stringify(args[1].endsWith("/dev") ? {name:"dev",commit:{sha:base}} :
      { id:19, full_name:repository.fullName, default_branch:"dev" }) };
  const task = { ...input, sourceHead: tree, targetHead: base };
  assert.equal(await planDraftCommit(task,deps), "suppress");
  assert.equal(await planDraftCommit({ ...task, sourceHead:base },deps), "no-match");
  const forbidden = await write("on: [pull_request_target]\n");
  await assert.rejects(() => planDraftCommit({ ...task, sourceHead:forbidden },deps), /Unsuppressible/);
});

test("ready transport rechecks head, base and live authority before one exact conversion", async () => {
  let granted=false, draft=true, head=input.sourceHead, autoMerge:unknown=null;
  const mutations:string[]=[];
  const host=createGitHubHostTransport(async(args,body)=>{
    const json=(value:unknown)=>({stdout:"HTTP/2.0 200 OK\r\ncontent-type: application/json\r\n\r\n"+JSON.stringify(value),exitCode:0});
    if(args.includes("POST")){
      assert.equal(args[args.indexOf("--method")+1],"POST");
      const mutation=JSON.parse(body!);
      assert.equal(mutation.variables.id,"PR_abc");
      const action=draft?"markPullRequestReadyForReview":"convertPullRequestToDraft";
      assert.ok(mutation.query.includes(action));
      draft=!draft;
      mutations.push(action);
      return json({data:{[action]:{pullRequest:{id:"PR_abc",isDraft:draft}}}});
    }
    return json({number:42,node_id:"PR_abc",state:"open",auto_merge:autoMerge,draft,merge_commit_sha:"c".repeat(40),
      head:{repo:{id:19},ref:"task",sha:head},base:{repo:{id:19},ref:"dev",sha:input.targetHead}});
  });
  assert.equal(typeof host.changeDraft,"function");
  const change=(target:"ready"|"restore")=>host.changeDraft({...input,pullNumber:42,mergeHead:"c".repeat(40)},target,async()=>granted);
  await assert.rejects(()=>change("ready"));
  granted=true;
  autoMerge={enabled_by:"other"};
  await assert.rejects(()=>change("ready"));
  autoMerge=null;
  head="e".repeat(40);
  await assert.rejects(()=>change("ready"));
  assert.deepEqual(mutations,[]);
  head=input.sourceHead;
  await change("ready");
  await assert.rejects(()=>change("ready"));
  await change("restore");
  assert.deepEqual(mutations,["markPullRequestReadyForReview","convertPullRequestToDraft"]);
});
