import { createHash } from "node:crypto";
import { realpath } from "node:fs/promises";
import path from "node:path";
import { homedir } from "node:os";
import { pathToFileURL } from "node:url";
import { packageIdentity, samePath } from "./release-package.mjs";
import { authorityRoot } from "./hook-control.mjs";

const prefix = "npm --prefix plugins/captain-sdlc ";
export const signedCommands = Object.freeze({
  build: prefix + "run build", ticket: prefix + "run test:package",
  "feature-smoke": prefix + "run smoke", "affected-regression": prefix + "run typecheck",
});
const stages = {build:"build", ticket:"test:package", "feature-smoke":"smoke", "affected-regression":"typecheck"};

// Old feature tasks captured npm test. Verify against that exact command
// without rewriting the policy or exchanging receipts between the two forms.
function validateSelection(run, {head,tree,intentId}) {
  const commands = run.policy.commands.ticket === prefix + "test"
    ? { ...signedCommands, ticket: prefix + "test" } : signedCommands;
  if (!intentId || run.intentId !== intentId || run.profile !== "feature" || run.policy.profile !== "feature" ||
      run.committedState?.head !== head || run.committedState?.tree !== tree || run.visualRequired ||
      Object.entries(commands).some(([k,v])=>run.policy.commands[k]!==v))
    throw new Error("A signed Windows proof needs the exact Captain feature policy, intent and candidate");
  return commands;
}

export function validateSignedGates(run, expected) {
  const commands = validateSelection(run,expected);
  const {head,tree,producerId}=expected;
  const last=run.evidence.findLast(entry => !["target_lease_released","session_lease_released"].includes(entry.kind));
  if (run.phase !== "complete" || run.status !== "green" || last?.kind !== "proof_passed" ||
      last.head !== head || last.tree !== tree || !producerId)
    throw new Error("Signed feature proof has not completed on this tree");
  const result={};
  for (const [scope,command] of Object.entries(commands)) {
    const matches=run.evidence.filter(e=>e.scope===scope && e.timing?.producerId===producerId);
    const receipt=matches[0];
    if (matches.length!==1 || receipt.proofReceiptVersion!==1 || receipt.kind!==undefined ||
        receipt.head!==head || receipt.tree!==tree || receipt.exitCode!==0 ||
        receipt.commandSha256!==createHash("sha256").update(command).digest("hex") ||
        !Number.isSafeInteger(receipt.timing.durationMs) || receipt.timing.durationMs<0 ||
        !(Date.parse(receipt.timing.startedAt)<=Date.parse(receipt.timing.endedAt)))
      throw new Error("Missing exact signed execution for " + scope);
    result[stages[scope]]=receipt;
  }
  return result;
}

// Child of the budgeted runner. Never run a checkout server against a shared authority.
async function produce([intentId,head,tree]) {
  const env = {...process.env};
  const profile=env.CODEX_HOME;
  const producerId=env.CAPTAIN_QUALIFICATION_PRODUCER;
  if (!profile || !path.isAbsolute(profile) || !samePath(await realpath(profile),profile) ||
      samePath(profile,path.join(homedir(),".codex")) || !producerId || !env.CAPTAIN_SIGNED_WINDOWS_PROGRESS)
    throw new Error("Use the existing isolated qualification profile");
  const data=path.join(profile,"plugins/data/captain-sdlc-personal");
  if (!samePath(authorityRoot(env),data) || !samePath(await realpath(data),data))
    throw new Error("Qualification must stay in the isolated authority");
  const source=await packageIdentity(process.cwd(),true);
  const cache=path.join(profile,"plugins/cache/personal/captain-sdlc",source.version);
  const installed=await packageIdentity(cache);
  if (!samePath(installed.root,cache) || source.packageSha256!==installed.packageSha256)
    throw new Error("Stage and verify the identical installed package in isolation first");
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { StdioClientTransport } = await import("@modelcontextprotocol/sdk/client/stdio.js");
  const client=new Client({name:"captain-windows-proof",version:source.version});
  const call=async (name,args)=>{
    const response=await client.callTool({name:"captain_"+name,arguments:args},undefined,{timeout:1800000});
    if(response.isError) throw new Error(response.content[0].text.slice(-512));
    return response.structuredContent??JSON.parse(response.content[0].text);
  };
  await client.connect(new StdioClientTransport({command:process.execPath,cwd:cache,args:["dist/server.js"],env}));
  try {
    const runtime=await call("runtime_identity",{include_local_paths:true});
    if (!samePath(runtime.authorityRoot,data) || runtime.version!==source.version)
      throw new Error("Isolated server or authority mismatch");
    const target={intent_id:intentId}, expected={intentId,head,tree,producerId};
    const before=await call("status",target);
    validateSelection(before,expected);
    if(before.phase!=="prove" || before.status==="paused" ||
       !samePath(path.join(before.worktreePath,"plugins/captain-sdlc"),process.cwd()))
      throw new Error("Signed proof is unavailable for this checkout");
    await call("prove",target);
    const run=await call("status",target);
    const gates=validateSignedGates(run,expected);
    process.stdout.write(JSON.stringify({intentId,revision:run.revision,producerId,gates})+"\n");
  } finally { await client.close(); }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url)
  await produce(process.argv.slice(2));
