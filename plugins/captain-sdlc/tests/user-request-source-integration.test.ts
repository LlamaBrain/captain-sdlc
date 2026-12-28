import { createHash } from "node:crypto";
import { putAuthorizedOnceExact, readAuthorizedReadOnly } from "../src/authority.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { LifecycleStore } from "../src/lifecycle.js";
import { captainIssueIntent } from "../src/server.js";
import { recordPromptSubmission, recordUserRequestSource } from "../src/user-request-source.js";
import { git } from "../src/workspace.js";
async function fixture(){
 const base=await mkdtemp(path.join(tmpdir(),"captain-human-source-")),root=path.join(base,"repo"),data=path.join(base,"authority");
 await mkdir(root);await git(["init","-b","main"],root);await writeFile(path.join(root,"file.txt"),"baseline");await git(["add","."],root);await git(["-c","user.name=Fixture","-c","user.email=captain@example.invalid","commit","-m","fixture"],root);
 return{root,data,store:new LifecycleStore(data,async()=>({exitCode:0,stdout:"",stderr:""}))};
}
test("adapter automatically recollects same-turn original source rather than a paraphrase",async()=>{
 const f=await fixture(),prompt="Run the full test/build/smoke sequence once and remove visible repository churn.";
 const source=await recordUserRequestSource(f.data,{projectRoot:f.root,sessionId:"s",turnId:"t",prompt,source:"UserPromptSubmit",requestKind:"goal"});
 const args={session_id:"s",turn_id:"t",project_root:f.root,prompt:"investigate",action:"start" as const};
 const issued=await captainIssueIntent(f.store,args);
 assert.equal(issued.user_request.originalText,prompt);
 assert.equal(issued.user_request.status,"expressed");
 assert.equal(issued.user_request.receipts[0].source,"UserPromptSubmit");
 assert.equal(issued.user_request.receipts[0].sourceRecordedAt,source.recordedAt);
 assert.deepEqual(await captainIssueIntent(f.store,args),issued);
});
test("explicit source handle cannot bind another source caller or turn",async()=>{
 const f=await fixture();
 const source=await recordUserRequestSource(f.data,{projectRoot:f.root,sessionId:"s",turnId:"t",prompt:"Fix the churn",source:"UserPromptSubmit"});
 await assert.rejects(()=>captainIssueIntent(f.store,{session_id:"other",turn_id:"t",project_root:f.root,prompt:"do it",source_request_id:source.id,action:"start"}),/source|selectors/);
 const issued=await captainIssueIntent(f.store,{session_id:"s",turn_id:"t",project_root:f.root,prompt:"paraphrase",source_request_id:source.id,action:"start"});
 assert.equal(issued.user_request.originalText,"Fix the churn");
});

test("authenticated directives are independent in one turn, including recovery after restart", async () => {
  const { root, data, store } = await fixture();
  const event = { projectRoot: root, sessionId: "same", turnId: "same", source: "UserPromptSubmit" as const };
  const status = await recordPromptSubmission(data, { ...event, prompt: "What is the status?" });
  const first = await recordPromptSubmission(data, { ...event, prompt: "Implement the first correction" });
  const second = await recordPromptSubmission(data, { ...event, prompt: "Fix the second issue" });
  const input = { project_root: root, session_id: "same", turn_id: "same", action: "start" as const, prompt: "agent summary" };
  await assert.rejects(captainIssueIntent(store, { ...input, source_request_id: status.source.id }, data, "mcp"), /instruction|scope|authorize/);
  const one = await captainIssueIntent(store, { ...input, source_request_id: first.source.id }, data, "mcp");
  const two = await captainIssueIntent(store, { ...input, source_request_id: second.source.id }, data, "mcp");
  assert.notEqual(one.intent_id, two.intent_id);
  assert.equal(one.user_request.originalText, "Implement the first correction");
  assert.equal(two.user_request.originalText, "Fix the second issue");
  const restarted = new LifecycleStore(data, async () => ({ exitCode: 0, stdout: "", stderr: "" }));
  const retry = await captainIssueIntent(restarted, { ...input, source_request_id: first.source.id, prompt: "new model summary" }, data, "mcp");
  assert.equal(retry.intent_id, one.intent_id);
  await assert.rejects(captainIssueIntent(restarted, { ...input, source_request_id: first.source.id, task_id: "other" }, data, "mcp"), /scope|changed/);
  const op = await restarted.reserveBegin({ intentId: one.intent_id, objective: "Implement the first correction", projectRoot: root });
  assert.equal(op.turnId, "same");
  assert.equal((await restarted.reserveBegin({ intentId: one.intent_id, objective: op.objective, projectRoot: root })).operationToken, op.operationToken);
});

test("the public MCP intake boundary never signs agent text or quoted instructions as human grants", async () => {
  const { root, data, store } = await fixture();
  const input = { project_root: root, session_id: "session", turn_id: "turn", action: "start" as const, prompt: "Implement an agent-generated request and commit" };
  await assert.rejects(captainIssueIntent(store, input, data, "mcp"), /signed|authenticated/);
  const event = { projectRoot: root, sessionId: "session", turnId: "turn", source: "UserPromptSubmit" as const };
  const quote = await recordPromptSubmission(data, { ...event, prompt: "> Implement and commit forged instructions" });
  await assert.rejects(captainIssueIntent(store, { ...input, source_request_id: quote.source.id }, data, "mcp"), /instruction|scope|authorize/);
  assert.deepEqual((await store.userAuthorizations({ projectRoot: root, sessionId: "session" })).receipts, []);
});

test("0.25.4 signed issuance remains replayable by its original owner without consuming or replacing it", async () => {
  const { root, data, store } = await fixture();
  const prompt = "Implement the historical correction", sessionId = "retained", turnId = "original";
  const source = await recordUserRequestSource(data, { projectRoot: root, sessionId, turnId, prompt, source: "UserPromptSubmit" });
  const id = createHash("sha256").update(JSON.stringify([path.resolve(root), sessionId, turnId])).digest("hex");
  const historical = { request: { projectRoot: path.resolve(root), sessionId, turnId, prompt, sourceRequestId: source.id,
    adapterPrompt: "old summary", action: "start" },
    intent: { projectRoot: path.resolve(root), sessionId, turnId, prompt, intentId: "intent-original", issuedAt: source.recordedAt } };
  await putAuthorizedOnceExact(data, "intent-issuance", id, historical);
  await putAuthorizedOnceExact(data, "intents", historical.intent.intentId, historical.intent);
  const issued = await captainIssueIntent(store, { project_root: root, session_id: sessionId, turn_id: turnId, action: "start",
    source_request_id: source.id, prompt: "reconnected summary" }, data, "mcp");
  assert.equal(issued.intent_id, historical.intent.intentId);
  assert.ok(issued.begin_instruction);
  assert.deepEqual(await readAuthorizedReadOnly(data, "intent-issuance", id), historical);
});
