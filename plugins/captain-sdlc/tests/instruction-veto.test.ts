import test from "node:test";
import assert from "node:assert/strict";
import { parseUserAuthorizations } from "../src/user-authorization.js";
import { requestsTaskCancellation, recordUserRequest, userRequestStatus } from "../src/user-request.js";
import { mkdtemp } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { tmpdir } from "node:os";

test("a generic veto revokes a named merge but leaves implementation intact",()=>{
  assert(requestsTaskCancellation("Don\u2019t continue"));
  assert(requestsTaskCancellation("Please stop."));
  for (const sentence of ["Do not merge","Don't merge","Don\u2019t merge","Stop merging","Cancel the merge"]) {
    const grants=parseUserAuthorizations("Merge into dev\n"+sentence);
    assert.deepEqual(grants.map(g=>[g.operation,g.decision,g.targetBranch]),
      [["merge","approve","dev"],["merge","revoke",undefined]],sentence);
    assert.equal(grants.at(-1)?.quote,sentence);
  }
  for(const text of ["Fix the list parser. Do not merge.", "Fix the parser\nDo not merge", "Fix the parser, but don\u2019t merge."])
    assert.deepEqual(parseUserAuthorizations(text).map(g=>[g.operation,g.decision]),[["implement","approve"],["merge","revoke"]]);
  for (const text of ['\u201cMerge into dev\u201d', 'Example: Fix it. Commit.', 'If I said fix it. Commit.', 'Explain "Fix it. Commit."', "Fix the text 'x. Commit. y'"])
    assert.deepEqual(parseUserAuthorizations(text).filter(g=>g.operation!=="implement"),[]);
});

test("an operation restriction is separate from task consent and restart is explicit",async()=>{
  const projectRoot=await mkdtemp(path.join(tmpdir(),"restart-project-"));
  const data=await mkdtemp(path.join(tmpdir(),"restart-data-"));
  execFileSync("git",["init","-b","main","-q"],{cwd:projectRoot,windowsHide:true});
  const query={projectRoot,intentId:"intent-a"};
  const ask=async(prompt:string,id:string)=>{
    await recordUserRequest(data,{...query,sourceIntentId:id,sessionId:"s",turnId:"t",source:"UserPromptSubmit",prompt});
    return (await userRequestStatus(data,query)).status;
  };
  assert.equal(await ask("Fix the parser\nDo not merge","fix"),"expressed");
  assert.equal(await ask("Cancel this task","stop"),"revoked");
  assert.equal(await ask("Continue","continue"),"revoked");
  assert.equal(await ask("Restart this task","restart"),"expressed");
  assert.equal(await ask("Cancel this task","stop"),"expressed");
});

test("a negative chain never turns into a positive action",()=>{
  for(const text of ["Do not commit and merge into dev", "Don't merge into dev and commit", "Do not stop and restart this task"]) {
    assert.equal(parseUserAuthorizations(text).some(g=>g.decision==="approve"),false,text);
  }
  assert.deepEqual(parseUserAuthorizations("Do not commit and merge into dev").map(g=>g.operation),["commit","merge"]);
  assert.deepEqual(parseUserAuthorizations("Fix the label \u2018X. Commit. y\u2019").map(g=>g.operation),["implement"]);
});

test("a signed generic veto follows an explicit pair from the ambient branch", async()=>{
  const {recordUserAuthorizations,userAuthorizationStatus}=await import("../src/user-authorization.js");
  const {recordPromptSubmission}=await import("../src/user-request-source.js");
  const projectRoot=await mkdtemp(path.join(tmpdir(),"ambient-project-"));
  const data=await mkdtemp(path.join(tmpdir(),"ambient-data-"));
  const git=(...args:string[])=>execFileSync("git",args,{cwd:projectRoot,windowsHide:true});
  git("init","-b","dev","-q");git("-c","user.name=Fixture","-c","user.email=test@example.invalid","commit","--allow-empty","-qm","fixture");
  const common={projectRoot,sessionId:"s",turnId:"t",source:"UserPromptSubmit" as const};
  for(const prompt of ["Merge task into dev", "Do not merge"]) {
    const input={...common,prompt};
    const {source}=await recordPromptSubmission(data,input);
    await recordUserAuthorizations(data,{...input,sourceRequestId:source.id});
  }
  const select={projectRoot,sessionId:"s",sourceBranch:"task",targetBranch:"dev",operation:"merge" as const};
  assert.deepEqual((await userAuthorizationStatus(data,select)).receipts.map(x=>x.decision),["approve","revoke"]);
  assert.equal((await userAuthorizationStatus(data,{...select,sessionId:"other"})).receipts.length,0);
  assert.equal((await userAuthorizationStatus(data,{...select,sourceBranch:"different"})).receipts.length,0);
  for(const clause of ["Fix the user's parser. Do not merge.",'Fix the parser for "foo". Do not merge.'])
    assert.deepEqual(parseUserAuthorizations(clause).map(x=>x.decision),["approve","revoke"]);
  assert.deepEqual(parseUserAuthorizations("Do not commit or merge").map(x=>x.decision),["revoke","revoke"]);
});
