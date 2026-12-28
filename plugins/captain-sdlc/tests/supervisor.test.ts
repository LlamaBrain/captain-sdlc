import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { putAuthorizedOnceExact } from "../src/authority.js";
import { LifecycleStore } from "../src/lifecycle.js";
import { createHash } from "node:crypto";

const modulePath = "../skills/captain-supervisor/scripts/supervisor.mjs";
const api = async () => {
  assert.ok(await readFile(new URL(modulePath, import.meta.url), "utf8").catch(() => ""),
    "The installed Captain skill must include the supervisor implementation");
  return import(modulePath);
};
const project = path.resolve("project"), other = path.resolve("other");
const scope = { id:"demo", supervisor:"captain", repositories:[project,other], recipients:["worker-a"] };
function run(id:string, extra = {}) {
  return { schemaVersion:1, evidence:[], policy:{}, intentId:id, runId:"run-"+id, taskId:"task-"+id, sessionId:"worker-"+id,
    projectRoot: project, commonGitDir:path.join(project,".git"), worktreePath:path.join(project,id),
    branch:"topic/"+id, revision:3, phase:"implement", status:"running", ...extra };
}
const a = run("a"), b = run("b"), c = run("c", {projectRoot:other,commonGitDir:path.join(other,".git"),worktreePath:path.join(other,"c")});
const done = { ...b, status:"green", phase:"complete", revision:4 };
const link = { schemaVersion:1, projectRoot:project, blockedIntentId:"a", blockedRunId:a.runId, blockerIntentId:"b", blockerRunId:b.runId };
const snapshot = async (runs:any[], extra={}) => (await api()).inventory(scope,{ runs, ...extra });
const byId = (report:any,id:string) => report.workers.find((r:any)=>r.intentId===id);

test("discovery projects authorized records and never guesses interruption from age", async () => {
  const report = await snapshot([{...a,startedAt:"1990-01-01",sessionLeaseToken:"SECRET"},done,c,
    run("foreign",{projectRoot:project+"-lookalike",commonGitDir:project+"-lookalike/.git"})]);
  assert.equal(report.workers.length,3);
  assert.equal(byId(report,"a").state,"active");
  assert.equal(byId(report,"b").state,"completed");
  assert.equal(byId(report,"c").sessionId,"worker-c");
  assert.ok(!JSON.stringify(report).includes("SECRET"));
  assert.equal(byId(await snapshot([{...a,status:"unexpected"}]),"a").state,"unknown");
  assert.equal(byId(await snapshot([{...a,phase:"hitl"}]),"a").state,"waiting");
  assert.equal(byId(await snapshot([{...a,status:"paused"}]),"a").state,"paused");
});

test("only exact signed interruption selectors justify operator recovery assessment",async()=>{
  const diagnostics = [{intentId:"a",runId:a.runId,sessionId:a.sessionId,canRecover:true,
    owner:{state:"stopped"}, selectors:{intentId:"a",sessionId:a.sessionId,expectedRunRevision:3,expectedSessionLeaseRevision:2,resourceGeneration:"f".repeat(64)}}];
  const report = await snapshot([a],{diagnostics});
  assert.equal(byId(report,"a").state,"interrupted");
  assert.match(byId(report,"a").decision,/operator/i);
  assert.notEqual(byId(await snapshot([{...a,revision:4}],{diagnostics}),"a").state,"interrupted");
  assert.ok(!JSON.stringify(report).includes("leaseToken"));
});

test("refresh notices changed dependencies at unchanged parent revision, rejects stale or mismatched evidence",async()=>{
  const previous=await snapshot([a,b,c],{links:[link]});
  assert.equal(byId(previous,"a").state,"waiting");
  const updated=await snapshot([a,done,c],{links:[link],previous});
  assert.equal(byId(updated,"a").state,"active");
  assert.deepEqual(updated.changed.sort(),["a","b"]);
  assert.equal(byId(await snapshot([a,b,c],{previous:updated}),"b").state,"unknown");
  const missing=await snapshot([a],{links:[link]});
  assert.equal(byId(missing,"a").state,"waiting");
  const wrong=await snapshot([a,done],{links:[{...link,blockerRunId:"other"}]});
  assert.equal(byId(wrong,"a").state,"waiting");
});

test("only the current pause handoff applies, with no cross-project task collision",async()=>{
  const paused={...a,status:"paused"};
  const handoff={...paused,summary:"retain",nextSteps:["verify"],blockers:["needs review"]};
  assert.deepEqual(byId(await snapshot([paused],{handoffs:[handoff]}),"a").blockers,["needs review"]);
  assert.deepEqual(byId(await snapshot([{...a,revision:4}],{handoffs:[handoff]}),"a").blockers,[]);
  const r=await snapshot([a,{...b,taskId:a.taskId},{...c,taskId:a.taskId}]);
  assert.equal(r.conflicts.length,1);
  assert.deepEqual(r.parallel,["c"]);
  assert.equal((await snapshot([a,{...b,branch:a.branch}])).conflicts.length,1);
  assert.equal((await snapshot([a,{...b,worktreePath:a.worktreePath}])).conflicts.length,1);
});

test("signed receipts reconstruct messages and prevent repeated dispatch across restarts",async t=>{
  const {coordinate,receipts}=await api();
  const data=await mkdtemp(path.join(tmpdir(),"captain-supervisor-"));
  t.after(()=>rm(data,{recursive:true,force:true}));
  const report=await snapshot([a,b,c]);
  const request={sender:"captain",recipient:a.sessionId,intentId:"a",runId:a.runId,revision:3,
    instruction:"Confirm the existing blocker.",action:"drafted"};
  const apply=(update={},current=report)=>coordinate(data,scope,current,{...request,...update});
  await assert.rejects(apply({sender:"other"}));
  await assert.rejects(apply({recipient:b.sessionId}));
  await assert.rejects(apply({revision:2}));
  await assert.rejects(apply({intentId:"b",runId:b.runId,recipient:b.sessionId}));
  const draft=await apply();
  assert.equal((await apply()).id,draft.id);
  await assert.rejects(apply({action:"acknowledged",evidence:"reply"}));
  const claims=await Promise.allSettled([apply({action:"dispatching"}),apply({action:"dispatching"})]);
  assert.equal(claims.filter(x=>x.status==="fulfilled").length,1);
  await apply({action:"denied",evidence:"permit_missing"});
  await assert.rejects(apply({action:"sent",evidence:"incorrect"}));
  await assert.rejects(apply({action:"dispatching"}));
  const log=await receipts(data,scope);
  assert.equal(log.length,1);
  assert.equal(log[0].action,"denied");
  assert.deepEqual(await receipts(data,{...scope,recipients:[]}),[]);
  assert.match(log[0].relay,/Confirm the existing blocker/);
  const second={instruction:"Check the existing proof."};
  await apply(second);
  await apply({...second,action:"dispatching"});
  await assert.rejects(apply({...second,action:"sent"}));
  await apply({...second,action:"sent",evidence:"transport-2"});
  await apply({...second,action:"acknowledged",evidence:"reply-2"});
  assert.deepEqual((await receipts(data,scope)).map((m:any)=>m.action).sort(),["acknowledged","denied"]);
  await assert.rejects(apply({instruction:"reassign",action:"assigned"}));
  await assert.rejects(apply({instruction:"replacement"},await snapshot([a,{...b,branch:a.branch}])));
});

test("supervisor discovers the same legacy runs-only owner as Doctor without granting dispatch",async t=>{
  const data=await mkdtemp(path.join(tmpdir(),"captain-legacy-owner-"));
  t.after(()=>rm(data,{recursive:true,force:true}));
  const { refresh }=await api();
  const legacy={...a,revision:undefined};
  await putAuthorizedOnceExact(data,"runs","a",legacy);
  await putAuthorizedOnceExact(data,"runs","c",{...c,revision:0});
  const doctor=await new LifecycleStore(data,async()=>{throw Error("unexpected gate");}).doctor(a.commonGitDir);
  const local={...scope,repositories:[project]};
  const report=await refresh(data,local);
  assert.deepEqual(report.workers.map((w:any)=>w.intentId),doctor.activeRuns.map(w=>w.intentId));
  assert.equal(byId(report,"a").revision,0);
  assert.equal(byId(report,"a").sessionId,a.sessionId);
  assert.equal(byId(report,"a").state,"unknown");
  assert.deepEqual(report.parallel,[]);
  assert.deepEqual((await refresh(data,local)).changed,[]);
  await putAuthorizedOnceExact(data,"run-watermarks","a-1",{intentId:"a",revision:1});
  assert.ok((await refresh(data,local)).gaps>0,"orphaned watermark forbids legacy fallback");
});

test("proof requests deduplicate across restarts only for the same worker revision",async t=>{
  const data=await mkdtemp(path.join(tmpdir(),"captain-proof-request-"));
  t.after(()=>rm(data,{recursive:true,force:true}));
  const {coordinate,receipts}=await api();
  const request={sender:scope.supervisor,recipient:a.sessionId,intentId:a.intentId,runId:a.runId,
    revision:3,instruction:"Check the existing proof.",action:"drafted"};
  const old=await snapshot([a]);
  const first=await coordinate(data,scope,old,request);
  for (const action of ["dispatching","sent","acknowledged"])
    await coordinate(data,scope,old,{...request,action,evidence:"event-3"});
  const current=await snapshot([{...a,revision:4}]);
  const next={...request,revision:4};
  const second=await coordinate(data,scope,current,next);
  assert.equal(second.action,"drafted");
  assert.notEqual(second.id,first.id);
  assert.equal((await coordinate(data,{...scope},current,next)).id,second.id);
  assert.deepEqual((await receipts(data,scope)).map((m:any)=>m.revision).sort(),[3,4]);
});

test("pre-upgrade receipts retain their original key only at the recorded revision",async t=>{
  const data=await mkdtemp(path.join(tmpdir(),"captain-existing-receipts-"));
  t.after(()=>rm(data,{recursive:true,force:true}));
  const {coordinate,hash}=await api();
  const request={sender:scope.supervisor,recipient:a.sessionId,intentId:a.intentId,runId:a.runId,
    revision:3,instruction:"Check the existing proof.",action:"drafted"};
  const id=hash([scope.id,a.runId,a.sessionId,request.instruction]);
  await putAuthorizedOnceExact(data,"supervisor-messages",hash(scope.id)+"-"+id+"-0",
    {...request,id,scope:scope.id,repository:project,sequence:0});
  const report=await snapshot([a]);
  assert.equal((await coordinate(data,scope,report,request)).id,id);
  assert.equal((await coordinate(data,scope,report,{...request,action:"dispatching"})).id,id);
  const next=await snapshot([{...a,revision:4}]);
  assert.notEqual((await coordinate(data,scope,next,{...request,revision:4})).id,id);
});

test("installed reader authenticates scoped revisions, catches stale observations and reconstructs refresh",async t=>{
  const {refresh}=await api();
  const data=await mkdtemp(path.join(tmpdir(),"captain-inventory-"));
  t.after(()=>rm(data,{recursive:true,force:true}));
  const write=async (row:any)=>{
    const key=row.intentId+"-"+row.revision;
    await putAuthorizedOnceExact(data,"run-revisions",key,row);
    await putAuthorizedOnceExact(data,"run-watermarks",key,{schemaVersion:1,intentId:row.intentId,runId:row.runId,revision:row.revision,
      runSha256:createHash("sha256").update(JSON.stringify(row)).digest("hex"),previousRevisionSha256:row.previousRevisionSha256});
  };
  await write({...a,revision:0});
  await write({...b,revision:0});
  const first=await refresh(data,scope);
  assert.deepEqual(first.changed.sort(),["a","b"]);
  assert.equal(byId(first,"a").state,"unknown","missing session ownership cannot justify dispatch");
  const second=await refresh(data,scope);
  assert.deepEqual(second.changed,[]);
  await putAuthorizedOnceExact(data,"blocker-links","a-b",link);
  const next=await refresh(data,scope);
  assert.deepEqual(next.changed,["a"]);
  assert.equal(byId(next,"a").dependencies[0].status,"unknown");
  await putAuthorizedOnceExact(data,"run-watermarks","a-1",{intentId:"a",revision:1});
  const stale=await refresh(data,scope);
  assert.equal(byId(stale,"a").state,"unknown");
  assert.equal(stale.parallel.length,0);
  assert.deepEqual((await refresh(data,scope)).changed,[],"unchanged gaps should not repeat operator decisions");
  assert.equal((await readFile(path.join(data,"run-revisions","a-0.json"),"utf8")).includes("supervisor"),false);
});

test("cross-repository dependencies are advisory and same-session owners require a decision", async()=>{
  const { inventory }=await api();
  const dependencies=[{...link,blockerIntentId:"c",blockerRunId:c.runId}];
  const report=inventory({...scope,dependencies},{runs:[a,c]});
  assert.equal(byId(report,"a").state,"waiting");
  const changed=inventory({...scope,dependencies},{runs:[a,{...c,revision:4,status:"green",phase:"complete"}],previous:report});
  assert.deepEqual(changed.changed.sort(),["a","c"]);
  assert.equal((await snapshot([a,{...c,sessionId:a.sessionId}])).parallel.length,0);
  const scoped=await snapshot([a,c],{gaps:1,unavailable:[other]});
  assert.deepEqual(scoped.parallel,["a"]);
  assert.equal(byId(scoped,"c").dispatchBlocked,true);
});

test("a missing observation must retain its revision floor after restart",async t=>{
  const {refresh}=await api();
  const data=await mkdtemp(path.join(tmpdir(),"captain-rewind-"));
  t.after(()=>rm(data,{recursive:true,force:true}));
  const row={...a,revision:0};
  const sha=(v:unknown)=>createHash("sha256").update(JSON.stringify(v)).digest("hex");
  await putAuthorizedOnceExact(data,"run-revisions","a-0",row);
  await putAuthorizedOnceExact(data,"run-watermarks","a-0",{schemaVersion:1,intentId:"a",runId:a.runId,revision:0,runSha256:sha(row)});
  await refresh(data,scope);
  await putAuthorizedOnceExact(data,"run-watermarks","a-1",{intentId:"a",revision:1});
  await refresh(data,scope);
  assert.deepEqual((await refresh(data,scope)).changed,[]);
  await rm(path.join(data,"run-watermarks","a-1.json"));
  assert.equal((await refresh(data,scope)).gaps,1);
  await rm(path.join(data,"run-revisions","a-0.json"));
  await rm(path.join(data,"run-watermarks","a-0.json"));
  assert.deepEqual((await refresh(data,scope)).removed,["a"]);
  assert.deepEqual((await refresh(data,scope)).removed,["a"]);
});
