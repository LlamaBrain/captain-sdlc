import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { validateSignedGates, signedCommands } from "../scripts/signed-windows-proof.mjs";

test("Windows qualification takes actual gates only from one completed feature proof on the exact tree", () => {
  const expected = { intentId:"intent-test", head:"a".repeat(40), tree:"b".repeat(40), producerId:"p" };
  const evidence:any[] = Object.entries(signedCommands).map(([scope, command]) => ({
    scope, head: expected.head, tree:expected.tree, proofReceiptVersion:1, exitCode:0,
    commandSha256:createHash("sha256").update(String(command)).digest("hex"),
    timing:{durationMs:10, startedAt:"2026-01-01T12:00:00.000Z", endedAt:"2026-01-01T12:00:00.010Z", producerId:"p"}
  }));
  evidence.push({kind:"proof_passed", head:expected.head, tree:expected.tree});
  const run={intentId:expected.intentId, phase:"complete",status:"green",profile:"feature",
    policy:{profile:"feature", commands:signedCommands},committedState:expected,evidence};
  const released = [...evidence, {kind:"target_lease_released"}, {kind:"session_lease_released"}];
  const gates=validateSignedGates({...run, evidence:released},expected);
  assert.throws(()=>validateSignedGates({...run,evidence:[...released,{kind:"commit"}]},expected));
  assert.deepEqual(Object.keys(gates).sort(),["build","smoke","test:package","typecheck"]);
  for(const change of [{exitCode:1},{commandSha256:"other"},{timing:undefined},{timing:{...evidence[0].timing, producerId:"old"}},{head:"c".repeat(40)},{tree:"e".repeat(40)}]){
    const changed = [{...evidence[0],...change},...evidence.slice(1)];
    assert.throws(()=>validateSignedGates({...run,evidence:changed},expected));
  }
  for(const change of [{phase:"prove"},{status:"red"},{intentId:"other"},{profile:"pre-release"},
    {evidence:evidence.slice(0,-1)},{evidence:evidence.slice(1)}, {evidence:[evidence[0],...evidence]}])
    assert.throws(()=>validateSignedGates({...run,...change},expected));
});

test("the joined runner requests one signed proof and only the missing independent gates", async () => {
  const { qualifySigned } = await import("../scripts/windows-qualification-runner.mjs");
  const seen:string[]=[];
  const exec = async (name:string) => {seen.push(name);return 0;};
  assert.equal(await qualifySigned(exec,()=>true),0);
  assert.deepEqual(seen,["signed-proof","test:windows","smoke:merge"]);
  assert.equal(await qualifySigned(async (name:string)=>name==="signed-proof"?1:0,()=>false),1);
  assert.equal(await qualifySigned(async (name:string)=>name==="smoke:merge"?1:0,()=>true),1);
});
