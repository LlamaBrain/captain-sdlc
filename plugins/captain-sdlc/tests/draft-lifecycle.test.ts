import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { LifecycleStore } from "../src/lifecycle.js";
import { captainCommit } from "../src/server.js";
import * as binding from "../src/draft-publication-binding.js";
import { applyPreparedCommit, assertWorktreeBinding, commitAtomic, commitEvidence, git, gitRaw,
  reconcilePreparedCommit, sourceState } from "../src/workspace.js";
import type { DraftPublicationPull } from "../src/draft-publication.js";

async function fixture(t: import('node:test').TestContext) {
  const top = await mkdtemp(path.join(tmpdir(),"captain-watched-"));
  t.after(() => rm(top,{recursive:true,force:true}));
  const root = path.join(top,"repo"), data = path.join(top,"authority");
  const worktree = path.join(root,".captain-sdlc","worktrees","implementation");
  const intentId = "fixture-task", sessionId = "session-one", branch = "captain/implementation";
  const repository = { id: 19, fullName: "Fixture/game" }, targetRef = "refs/heads/dev";
  await git(["init","-b","dev",root],top);
  await git(["config","user.name","Captain Fixture"],root);
  await git(["config","user.email","fixture@example.invalid"],root);
  await git(["config","core.autocrlf","false"],root);
  await git(["remote","add","origin","https://github.com/Fixture/game.git"],root);
  await mkdir(path.join(root,".github/workflows"),{recursive:true});
  await writeFile(path.join(root,".github/workflows/check.yml"),"on: [pull_request]\n");
  await writeFile(path.join(root,".gitignore"),".captain-sdlc/worktrees/\n");
  await writeFile(path.join(root,"VERSION"),"1.0.0\n");
  await writeFile(path.join(root,"CHANGELOG.md"),"# Changelog\n");
  await writeFile(path.join(root,"product.txt"),"old\n");
  await git(["add","."],root);
  await git(["commit","-m","fixture baseline"],root);
  const baseHead = await git(["rev-parse","HEAD"],root);
  await git(["worktree","add","-b",branch,worktree],root);
  const { commonGitDir, gitDir } = await assertWorktreeBinding(worktree);
  const policy = { profile:"feature" as const, visualRequired:false, commands:{ticket:"ticket","feature-smoke":"smoke"},
    redGate:{expectedExitCodes:[1],outputPattern:"ticket"} };
  const restart = () => new LifecycleStore(data, async command =>
    ({exitCode:command === "ticket" ? 1 : 0,stdout:command,stderr:""}), sourceState);
  let store = restart();
  await store.markIntent({intentId,sessionId,turnId:"start",projectRoot:root,prompt:"Checkpoint this fixture"});
  await store.begin({intentId,objective:"Fixture checkpoint",projectRoot:root,worktreePath:worktree,
    baseHead,branch,commonGitDir,gitDir,policy});
  await store.recordRed(intentId,"ticket");
  return {root,data,worktree,baseHead,repository,targetRef,intentId,sessionId,restart,store};
}

test("a single authorized selection follows signed commits, checkpoint verification, lost create, restart, repair and revocation", async t => {
  assert.equal(typeof binding.planTaskDraftCommit, "function");
  let {root,data,worktree,baseHead,repository,targetRef,intentId,sessionId,restart,store}=await fixture(t);
  const selection = {intentId,sessionId,repository,targetRef,targetHead:baseHead,sourceHead:baseHead,expectedRemoteHead:null,
    publicText:{title:"Game update",scope:"Game play",acceptance:["One repair"],nextAction:"Check this task"}};
  const preview = await binding.previewDraftPublication(store,selection);
  const authorize = (action:string) => store.recordUserAuthorization({projectRoot:root,sessionId,turnId:action,intentId,
    source:"UserPromptSubmit",prompt:action+" draft publication "+preview.approval_digest});
  const effects:string[] = [];
  let source:string|null = null, pull:DraftPublicationPull|undefined;
  const deps = {
    git: (args:string[]) => gitRaw(args,worktree),
    gh: async (args:string[]) => JSON.stringify(args[1].endsWith("/dev") ? {name:"dev",commit:{sha:baseHead}} :
      {id:19,full_name:repository.fullName,default_branch:"dev"}),
  };
  const service = () => binding.createDraftPublicationBindings({
    actions: {
      async before(input) {
        const marked = (await git(["show","-s","--format=%B",input.sourceHead],worktree)).includes("[skip ci]");
        assert.ok(marked);
        return { binding:"e".repeat(64),since:new Date().toISOString(),runs:[],marked,
          tree:await git(["rev-parse",input.sourceHead+"^{tree}"],worktree),workflows:["check.yml"] };
      },
      async after(input,baseline) {return {sourceHead:source!,targetHead:baseHead,tree:baseline.tree,
        draft:pull ? true : null,pullNumber:pull?.number,verified:true,runIds:[]};},
    },
    host:{
      async readRef(_repo,ref) {return ref===targetRef ? baseHead : source;},
      async listPulls() {return {complete:true,pulls:pull?[pull]:[]};},
      async createDraft(input) {
        effects.push("create");
        pull={...input,number:42,draft:true,sourceRepository:repository,state:"open"};
        throw Error("Fixture response lost");
      },
      async listComments(){return {complete:true,comments:[]};},
      async appendComment(){throw Error("No checkpoint comments required");},
    },
    async publishRef(_run,_url,_ref,head,expected) {
      assert.equal(expected,source);
      effects.push("push"); source=head;
      if (pull) pull.sourceHead=head;
    },
  });
  await authorize("Approve");
  assert.equal((await service().publishTaskDraft(data,store,selection)).state,"awaiting-first-commit");
  const phase = async (version:string) => {
    await writeFile(path.join(worktree,"product.txt"),version+"\n");
    await writeFile(path.join(worktree,"VERSION"),version+"\n");
    await writeFile(path.join(worktree,"CHANGELOG.md"),"# Changelog\n\n## "+version+"\n- Game update\n");
    await captainCommit(store,{intent_id:intentId,paths:["product.txt","VERSION","CHANGELOG.md"],
      subject:"fix(game): repair (v"+version+")",final:false},
      {applyPreparedCommit,assertWorktreeBinding,commitAtomic,commitEvidence,reconcilePreparedCommit,
        planDraft:(owner,run,tree)=>binding.planTaskDraftCommit(data,owner,run,tree,()=>deps)});
    const head=await git(["rev-parse","HEAD"],worktree);
    assert.match(await git(["show","-s","--format=%B",head],worktree),/\[skip ci\]/);
    const verified=await store.verifyCheckpoint(intentId,head,"feature-smoke");
    assert.equal((await service().refreshTaskDraft(data,store,verified))?.pullNumber,42);
    assert.equal(source,head);
  };
  await phase("1.0.1");
  store=restart();
  await phase("1.0.2");
  await authorize("Revoke");
  const run=await store.status(intentId);
  assert.equal(await binding.planTaskDraftCommit(data,store,run,baseHead,()=>deps),"local-only");
  assert.deepEqual(effects,["push","create","push"]);
});

test("packaged hook and SDK enforce the same current draft owner and repository on preview", async t => {
  const {root,data,worktree,baseHead,repository,targetRef,intentId,sessionId}=await fixture(t);
  const {spawnSync}=await import("node:child_process");
  const {Client}=await import("@modelcontextprotocol/sdk/client/index.js");
  const {StdioClientTransport}=await import("@modelcontextprotocol/sdk/client/stdio.js");
  const cwd=path.resolve(import.meta.dirname,"..");
  const env={...process.env,PLUGIN_DATA:data,CAPTAIN_PLUGIN_DATA:data,CODEX_PLUGIN_DATA:data};
  const payload={intent_id:intentId,session_id:sessionId,preview:true,repository:{id:repository.id,full_name:repository.fullName},
    source_head:baseHead,target_head:baseHead,target_ref:targetRef,expected_remote_head:null,
    public_text:{title:"Fixture change",scope:"Scope",acceptance:["Follows proof"],next_action:"Verify"}};
  const hook=(session:string,tool_input=payload,checkout=worktree)=>{
    const result=spawnSync(process.execPath,["scripts/mutation-gate.mjs"],{cwd,env,encoding:"utf8",windowsHide:true,
      input:JSON.stringify({session_id:session,turn_id:"start",hook_event_name:"PreToolUse",cwd:checkout,
        tool_name:"mcp__captain_sdlc__captain_publish_draft",tool_input})});
    assert.equal(result.status,0,result.stderr);
    return result.stdout.trim()?JSON.parse(result.stdout).hookSpecificOutput.permissionDecision:"allow";
  };
  assert.equal(hook(sessionId),"allow");
  assert.equal(hook(sessionId,payload,root),"allow");
  assert.equal(hook("foreign"),"deny");
  const client=new Client({name:"draft-preview-fixture",version:"1"});
  await client.connect(new StdioClientTransport({command:process.execPath,args:["dist/server.js"],cwd,env,stderr:"pipe"}));
  try{
    const tools=(await client.listTools()).tools.map(tool=>tool.name);
    for (const name of ["captain_publish_draft","captain_verify_checkpoint","captain_merge_prep"]) assert.ok(tools.includes(name));
    const call=(args:typeof payload)=>client.callTool({name:"captain_publish_draft",arguments:args});
    const preview=await call(payload);
    assert.notEqual(preview.isError,true,JSON.stringify(preview.content));
    const body=JSON.parse(preview.content[0].text);
    assert.equal(body.read_only,true);
    assert.equal(body.publication.mode,"solo");
    assert.equal((await call({...payload,session_id:"stale"})).isError,true);
  }finally{await client.close();}
  assert.equal(hook("foreign",{...payload,session_id:"foreign"}),"deny");
  assert.equal(hook(sessionId,{...payload,intent_id:"absent"}),"deny");
  assert.equal(hook(sessionId,payload,cwd),"deny");
});
