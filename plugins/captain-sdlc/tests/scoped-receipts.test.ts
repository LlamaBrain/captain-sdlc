import assert from "node:assert/strict";
import test from "node:test";
import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { Server } from "node:net";
import { promisify } from "node:util";
import { tmpdir } from "node:os";
import path from "node:path";
import { publishReceipts } from "../src/receipt-index.js";
import { writeAuthorized } from "../src/authority.js";
import { userRequestStatus, recordUserRequest } from "../src/user-request.js";
import { userAuthorizationStatus, recordUserAuthorizations } from "../src/user-authorization.js";

const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
async function setup(t: test.TestContext) {
  const base = await fs.mkdtemp(path.join(tmpdir(), "captain-scoped-receipts-"));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const projectRoot = path.join(base, "repo"), data = path.join(base, "authority");
  execFileSync("git", ["init", "-q", projectRoot], { windowsHide:true });
  const input = { projectRoot, source:"UserPromptSubmit" as const, sessionId:"session", turnId:"first", intentId:"task", sourceIntentId:"primary" };
  const request = await recordUserRequest(data, {...input, prompt:"Fix the parser"});
  const [grant] = await recordUserAuthorizations(data, {...input, prompt:"Merge into dev"});
  const query = {projectRoot, intentId:input.intentId, operation:"merge" as const, targetBranch:"dev"};
  return { data, input, grant, request, query };
}

test("DF-039 recording and lookup read scoped authoritative receipts across unrelated histories", async t => {
  const { data, input, grant, request, query } = await setup(t);
  const report: {n:number; operation:string; receipts:number; scans:number; elapsedMs:number}[] = [];
  const readFile = fs.readFile, readdir = fs.readdir;
  let receipts = 0, scans = 0;
  const bucket = (name:string) => ["user-requests","user-authorizations"].includes(name);
  t.mock.method(fs, "readFile", (...args: Parameters<typeof readFile>) => {
    if (bucket(path.basename(path.dirname(String(args[0]))))) receipts++;
    return readFile(...args);
  });
  t.mock.method(fs, "readdir", (...args: Parameters<typeof readdir>) => {
    if (bucket(path.basename(String(args[0])))) scans++;
    return readdir(...args);
  });
  syncBuiltinESMExports();
  t.after(()=>{ t.mock.restoreAll(); syncBuiltinESMExports(); });
  let size = 0;
  for (const n of [1,5,25,1000]) {
    // Simulate an older writer using its real signed on-disk shape. One recording
    // refreshes the projections before measuring the normal lookup path.
    while (size < n) {
      const chunk = Array.from({length: Math.min(n-size, 16)}, () => ++size);
      await Promise.all(chunk.map(async i => {
        const sessionId = "session-"+i, intentId = "task-"+i, sourceIntentId = "source-"+i;
        const id = hash({source:input.source,sourceIntentId,sessionId,turnId:input.turnId});
        await writeAuthorized(data, "user-requests", id, {...request,id,sessionId,intentId,sourceIntentId});
        const {schemaVersion, id:_id, recordedAt, ...binding} = {...grant,sessionId,intentId};
        const key = hash(binding);
        await writeAuthorized(data, "user-authorizations", key, {schemaVersion,id:key,...binding,recordedAt});
      }));
    }
    receipts = scans = 0;
    const begin = performance.now();
    assert.deepEqual((await userAuthorizationStatus(data,query)).receipts,[grant]);
    t.diagnostic("legacy " + JSON.stringify({n,receipts,scans,elapsedMs:Math.round(performance.now()-begin)}));
    const seed = {...input, sessionId:"seed"+n, intentId:"seed"+n, turnId:"seed"+n};
    await recordUserRequest(data, {...seed,prompt:"Fix the list"});
    await recordUserAuthorizations(data, {...seed,prompt:"Commit"});
    const measure = async (operation:string, run:()=>Promise<unknown>) => {
      receipts = scans = 0;
      const start = performance.now();
      await run();
      report.push({n,operation,receipts,scans,elapsedMs:Math.round(performance.now()-start)});
    };
    const next = {...input, turnId:"write"+n, sessionId:"write"+n,intentId:"write"+n};
    await measure("record",()=>recordUserRequest(data,{...next,prompt:"Fix the parser"}));
    await measure("record-operation",()=>recordUserAuthorizations(data,{...next,prompt:"Commit"}));
    await measure("task",async()=>assert.deepEqual((await userRequestStatus(data,query)).receipts,[request]));
    await measure("operation",async()=>assert.deepEqual((await userAuthorizationStatus(data,query)).receipts,[grant]));
  }
  t.diagnostic(JSON.stringify(report));
  for (const result of report) {
    assert.equal(result.scans,0,JSON.stringify(result));
    assert.ok(result.receipts<=2,JSON.stringify(result));
    if (!result.operation.startsWith("record")) assert.equal(result.receipts,1);
  }
});

test("DF-039 missing, stale and interrupted indexes cannot conceal signed revocations", async t => {
  const { data, input, query } = await setup(t);
  const index = path.join(data,"receipt-index-v1");
  const head = path.join(index,"user-authorizations.json");
  const old = await fs.readFile(head);
  const [veto] = await recordUserAuthorizations(data,{...input, turnId:"withdraw", prompt:"Do not merge"});
  const check = async () => assert.equal((await userAuthorizationStatus(data,query)).receipts.at(-1)?.id,veto.id);
  await check();
  const fresh = await fs.readFile(head);
  await fs.writeFile(head,old);
  await check();
  await fs.writeFile(head,"{");
  await check();
  await fs.unlink(head);
  await check();
  await assert.rejects(fs.stat(head), {code:"ENOENT"});
  await fs.writeFile(head,fresh);
  const file = path.join(data,"user-authorizations",veto.id+".json");
  await fs.writeFile(file,"{}");
  await assert.rejects(userAuthorizationStatus(data,query),/authority tag/);
});

test("DF-039 a legacy writer publishing during recording cannot hide a withdrawal",async t=>{
  const { data, input, query, grant } = await setup(t);
  const {schemaVersion,id:_id,recordedAt:_ts,...binding} = {...grant,decision:"revoke",quote:"Do not merge",turnId:"old-writer"};
  const id = hash(binding), veto = {schemaVersion,id,...binding,recordedAt:new Date().toISOString()};
  const read = fs.readFile;
  let injected = false;
  t.mock.method(fs, "readFile", async (...args: Parameters<typeof read>) => {
    if (!injected && path.basename(path.dirname(String(args[0])))==="user-authorizations") {
      injected = true;
      await writeAuthorized(data,"user-authorizations",id,veto);
    }
    return read(...args);
  });
  syncBuiltinESMExports();
  t.after(()=>{ t.mock.restoreAll(); syncBuiltinESMExports(); });
  await recordUserAuthorizations(data,{...input,turnId:"other",prompt:"Commit"});
  assert.equal(injected,true);
  assert.deepEqual((await userAuthorizationStatus(data,query)).receipts,[grant,veto]);
});

test("DF-039 competing process appenders and reconnect preserve all signed receipts",async t=>{
  const {data,input,query}=await setup(t);
  const append = (turnId:string) => promisify(execFile)(process.execPath,[
    "--import","tsx","--input-type=module","-e",
    "import {recordUserAuthorizations} from './src/user-authorization.ts';" +
    "await recordUserAuthorizations("+JSON.stringify(data)+","+JSON.stringify({...input,turnId,prompt:"Do not merge"})+");"
  ],{cwd:path.resolve(import.meta.dirname,".."),windowsHide:true});
  await Promise.all([append("a"),append("b")]);
  await append("c");
  const actual = (await userAuthorizationStatus(data,query)).receipts;
  assert.deepEqual(actual.map(r=>r.turnId).sort(),["a","b","c","first"]);
  assert.equal(actual.at(-1)?.decision,"revoke");
});

test("receipt writers queue by pipe before listening and hand off after a failed publication", async t => {
  const data = await fs.mkdtemp(path.join(tmpdir(), "captain-receipt-queue-"));
  t.after(() => fs.rm(data, { recursive: true, force: true }));
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const listen = t.mock.method(Server.prototype, "listen");
  const order: string[] = [];
  const first = publishReceipts(data, "user-authorizations", () => [], async () => {
    entered.resolve();
    await release.promise;
    throw new Error("interrupted publication");
  });
  await entered.promise;
  const second = publishReceipts(data + path.sep + ".", "user-authorizations", () => [], async () => {
    order.push("second");
    return [];
  });
  const third = publishReceipts(data, "user-authorizations", () => [], async () => {
    order.push("third");
    return [];
  });
  const independent = publishReceipts(data, "user-requests", () => [], async () => []);
  // Let immediate acquisitions reach the real OS pipe while the first writer holds it.
  await new Promise<void>(resolve => setImmediate(resolve));
  const addresses = listen.mock.calls.map(call => String(call.arguments[0]))
    .filter(address => address.includes("captain-receipts-"));
  release.resolve();
  await Promise.all([assert.rejects(first, /interrupted publication/), second, third, independent]);
  assert.equal(new Set(addresses).size, 2, "the other bucket must listen independently");
  assert.equal(addresses.length, 2, "local waiters must not spend pipe retries");
  assert.deepEqual(order, ["second", "third"]);
});
