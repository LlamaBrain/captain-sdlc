import assert from "node:assert/strict";
import test from "node:test";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { tmpdir } from "node:os";
import { LifecycleStore } from "../src/lifecycle.js";
import { captainBegin, captainIssueIntent } from "../src/server.js";
import { gateRunner, git } from "../src/workspace.js";

test("installed supervisor binds caller, draft, live lease and exact recipient without a permit", async t => {
  const base = await mkdtemp(path.join(tmpdir(),"captain-supv-hook-"));
  t.after(()=>rm(base,{recursive:true,force:true}));
  const source=fileURLToPath(new URL("..",import.meta.url));
  const plugin=path.join(base,"installed"), project=path.join(base,"project"), data=path.join(base,"authority");
  const cli=path.join(plugin,"skills/captain-supervisor/scripts/supervisor.mjs");
  for(const name of ["dist","scripts","skills/captain-supervisor","package.json"])
    await cp(path.join(source,name),path.join(plugin,name),{recursive:true});
  await mkdir(path.join(project,".captain-sdlc"),{recursive:true});
  await writeFile(path.join(project,".gitignore"),".captain-sdlc/worktrees/\n");
  await writeFile(path.join(project,".captain-sdlc/codex-policy.json"),JSON.stringify({
    profile:"feature",visualRequired:false,commands:{build:"npm test",ticket:"npm test","feature-smoke":"npm test","affected-regression":"npm test"}
  }));
  await git(["init","-b","dev"],project);
  await git(["add","."],project);
  await git(["-c","user.name=Test","-c","user.email=t@example.invalid","commit","-m","fixture"],project);
  const store=new LifecycleStore(data,gateRunner);
  const workers=[];
  for (const session_id of ["worker-a","worker-b"]) {
    const {intent_id}=await captainIssueIntent(store,{session_id,turn_id:"one",project_root:project,prompt:"Own fixture",action:"start"});
    workers.push(await captainBegin(store,{intent_id,objective:"Own fixture",project_root:project,client_pid:process.ppid}));
  }
  const [a,b]=workers;
  const env={...process.env,PLUGIN_DATA:data,CAPTAIN_PLUGIN_DATA:data};
  const launch=(file:string,args:string[],input="",operator=false)=>{
    const result=spawnSync(process.execPath,[file,...args],{cwd:project,input,encoding:"utf8",windowsHide:true,
      env:{...env,CAPTAIN_DIAGNOSTIC_SCOPE:operator?"operator":"session"}});
    assert.equal(result.status,0,result.stderr);
    return result.stdout.trim()?JSON.parse(result.stdout):{};
  };
  const hook=(tool_name:string,tool_input:any,session_id="captain")=>
    launch(path.join(plugin,"scripts/mutation-gate.mjs"),[],JSON.stringify({tool_name,tool_input,
      session_id,turn_id:"unbound",cwd:project})).hookSpecificOutput?.permissionDecision??"allow";
  const grant={id:"team",supervisor:"captain",repositories:[project],targets:[{
    intentId:a.intentId,runId:a.runId,sessionId:a.sessionId,templates:["progress","blocker"]}]};
  const {key}=launch(cli,["grant"],JSON.stringify(grant),true);
  const command=(...args:string[])=>({cmd:['node "' + cli.replaceAll("\\","/") + '"',key,...args].join(" ")});
  assert.equal(hook("exec_command",command("inventory")),"allow");
  assert.equal(hook("exec_command",command("inventory"),"foreign"),"deny");
  assert.equal(hook("exec_command",command("inventory","; echo other")),"deny");
  assert.equal(hook("exec_command",command("grant")),"deny");
  const first=launch(cli,[key,"inventory"]);
  assert.equal(first.workers.length,2);
  assert.equal(first.parallel.length,2);
  assert.deepEqual(launch(cli,[key,"refresh"]).changed,[]);
  assert.equal(hook("exec_command",command("draft",a.intentId,String(a.revision),"progress")),"allow");
  const draft=launch(cli,[key,"draft",a.intentId,String(a.revision),"progress"]);
  assert.ok(!draft.prompt.includes(key),"a worker must never receive the supervisor scope key");
  const send="mcp__codex_tui__send_message_to_thread", request={threadId:a.sessionId,prompt:draft.prompt};
  assert.equal(hook("mcp__other__send_message_to_thread",request),"deny");
  assert.equal(hook(send,{...request,threadId:b.sessionId}),"deny");
  assert.equal(hook(send,request,"foreign"),"deny");
  assert.equal(hook(send,{...request,model:"override"}),"deny");
  assert.equal(hook(send,{...request,prompt:draft.prompt+"!"}),"deny");
  assert.equal(hook(send,request),"allow");
  assert.equal(hook(send,request),"deny");
  assert.equal(launch(cli,[key,"sent",draft.id,"transport-reference"]).action,"sent");
  assert.equal(launch(cli,[key,"acknowledged",draft.id,"worker-reply"]).action,"acknowledged");
  const next=launch(cli,[key,"draft",a.intentId,String(a.revision),"blocker"]);
  await store.pause(a.intentId,{summary:"Waiting",nextSteps:["Review"]});
  assert.equal(hook(send,{...request,prompt:next.prompt}),"deny");
  const latest=launch(cli,[key,"inventory"]);
  assert.equal(latest.messages.find((m:any)=>m.id===next.id).action,"denied");
  assert.equal(latest.workers.find((w:any)=>w.intentId===a.intentId).state,"paused");
  assert.equal((await store.status(b.intentId)).revision,b.revision);
  assert.equal((await store.status(a.intentId)).status,"paused");
  launch(cli,["revoke",key],"",true);
  assert.equal(hook("exec_command",command("inventory")),"deny");
  assert.match(await readFile(path.join(plugin,"skills/captain-supervisor/SKILL.md"),"utf8"),/operator/i);
});
