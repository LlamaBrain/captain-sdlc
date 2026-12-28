import { randomUUID } from "node:crypto";
import { realpath } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { putAuthorizedOnceExact as put, readAuthorizedReadOnly as read } from "../../../dist/authority.js";
import { git, withReadOnlyGit } from "../../../dist/workspace.js";
import { authorityRoot } from "../../../scripts/release-activation.mjs";
import { canonical, coordinate, hash, receipts, refresh } from "./supervisor.mjs";

const messages = {
  progress:"Please report the current signed phase and any operator decision needed for your existing task.",
  blocker:"Please confirm whether the existing blocker still applies and identify the next safe step.",
  proof:"Please report the latest local proof result and its exact revision for your existing task.",
};
const safe = s=>typeof s==="string" && /^[a-zA-Z0-9_-]{1,256}$/.test(s);
const digest = s=>typeof s==="string" && /^[0-9a-f]{64}$/.test(s);
const pathToCLI=fileURLToPath(new URL("./supervisor.mjs",import.meta.url)).replaceAll("\\","/");
const allow={allow:true};
const denied=reason=>({allow:false,reason:"Captain SDLC: "+reason});
const requestText=m=>"[Captain "+m.id+"] "+m.instruction+" Coordination only. No new work or ownership is authorized.";

async function checkRoot(root) {
  if (!path.isAbsolute(root)) throw Error("Use an absolute repository root");
  const actual=await realpath(root);
  const common=await withReadOnlyGit(()=>git(["--no-optional-locks","rev-parse","--path-format=absolute","--git-common-dir"],actual));
  if (canonical(common)!==canonical(path.join(actual,".git"))) throw Error("Select the registered primary checkout");
  return actual;
}

async function loadGrant(data,key,session) {
  if (!digest(key)) throw Error("Invalid scope");
  const scope=await read(data,"supervisor-grants",key);
  if (hash(scope)!==key || (session!==undefined && session!==scope.supervisor)) throw Error("Supervisor scope mismatch");
  const retired=await read(data,"supervisor-revocations",key).catch(e=>{if(e.code!=="ENOENT") throw e;});
  if (retired) throw Error("Supervisor scope revoked");
  return scope;
}

async function operator(data,args) {
  if (process.env.CAPTAIN_DIAGNOSTIC_SCOPE!=="operator") throw Error("Use the trusted operator transport");
  if (args[0]==="revoke" && args.length===2) {
    await loadGrant(data,args[1]);
    return put(data,"supervisor-revocations",args[1],{key:args[1]});
  }
  if (args.length!==1 || args[0]!=="grant") throw Error("Expected grant or revoke");
  let raw="";
  for await (const part of process.stdin) {
    raw+=part;
    if(raw.length>32000) throw Error("Oversized scope");
  }
  const {id,supervisor,repositories,targets=[],dependencies=[]}=JSON.parse(raw);
  if (!safe(id) || !safe(supervisor) || !Array.isArray(repositories) || !repositories.length ||
      !Array.isArray(targets) || !Array.isArray(dependencies)) throw Error("Incomplete operator scope");
  const roots=await Promise.all(repositories.map(checkRoot));
  if (new Set(roots.map(canonical)).size!==roots.length) throw Error("Duplicate repository");
  const recipients=targets.map(t=>{
    if (![t.intentId,t.runId,t.sessionId].every(safe) || t.sessionId===supervisor ||
        !Array.isArray(t.templates) || !t.templates.every(k=>Object.hasOwn(messages,k)))
      throw Error("Specify an exact recipient and allowed message templates");
    return t.sessionId;
  });
  if (new Set(recipients).size!==recipients.length || new Set(targets.map(t=>t.intentId)).size!==targets.length)
    throw Error("Ambiguous recipients");
  const scope={schemaVersion:1,id,supervisor,repositories:roots,targets,recipients,dependencies,nonce:randomUUID()};
  if (targets.length || dependencies.length) {
    const {workers}=await refresh(data,scope,{persist:false});
    const matches=(intent,run)=>workers.find(w=>w.intentId===intent && w.runId===run);
    for(const t of targets) if(matches(t.intentId,t.runId)?.sessionId!==t.sessionId) throw Error("Unknown target");
    for(const e of dependencies) if(!matches(e.blockedIntentId,e.blockedRunId)||!matches(e.blockerIntentId,e.blockerRunId))
      throw Error("Dependencies must bind authorized runs");
  }
  const key=hash(scope);
  await put(data,"supervisor-grants",key,scope);
  return {key};
}

function validArgs([key,action,...tail]) {
  if (!digest(key) || !tail.every(safe)) return false;
  if (["inventory","refresh"].includes(action)) return !tail.length;
  if (action==="draft") return tail.length===3 && /^\d+$/.test(tail[1]) && Object.hasOwn(messages,tail[2]);
  return ["denied","sent","acknowledged"].includes(action) && tail.length===2 && digest(tail[0]);
}

async function execute(data,args) {
  if (args[0]==="grant" || args[0]==="revoke") return operator(data,args);
  if (!validArgs(args)) throw Error("Use the installed supervisor skill's exact command grammar");
  const [key,action,selector,value,template]=args;
  const scope=await loadGrant(data,key);
  const log=await receipts(data,scope);
  if (action==="inventory" || action==="refresh") {
    const report=await refresh(data,scope);
    if (action==="refresh") report.workers=report.workers.filter(w=>report.changed.includes(w.intentId));
    return {...report,messages:log};
  }
  if (action==="draft") {
    const t=scope.targets.find(t=>t.intentId===selector && t.templates.includes(template));
    if (!t) throw Error("Ask the operator for this exact recipient and template");
    const report=await refresh(data,scope,{persist:false});
    const m=await coordinate(data,scope,report,{sender:scope.supervisor,recipient:t.sessionId,
      intentId:t.intentId,runId:t.runId,revision:Number(value),instruction:messages[template],action:"drafted"});
    if (m.action!=="drafted") return m;
    if (m.sender!==scope.supervisor || m.revision!==Number(value)) return {...m,relay:m.instruction};
    await put(data,"supervisor-routes",hash([m.sender,m.id]),{key,sender:m.sender,id:m.id});
    return {...m,prompt:requestText(m)};
  }
  const m=log.find(m=>m.id===selector);
  if (!m) throw Error("Unknown receipt");
  return coordinate(data,scope,{workers:[]},{...m,action,evidence:value});
}

export async function supervisorDecision(data,input) {
  const name=input.tool_name, args=input.tool_input??{};
  if (!data || !safe(input.session_id)) return denied("An authenticated supervisor session is required.");
  if (name!=="mcp__codex_tui__send_message_to_thread") {
    const command=args.cmd??args.command;
    const prefix='node "'+pathToCLI+'" ';
    if (!["exec_command","Bash","shell_command"].includes(name) || typeof command!=="string" ||
        !command.startsWith(prefix) || /[\r\n]/.test(command) || /[\x00-\x1f"$\x60%]/.test(pathToCLI) ||
        (args.cmd!==undefined && args.command!==undefined)) return denied("Use the exact installed supervisor command.");
    const parts=command.slice(prefix.length).split(" ");
    if (!validArgs(parts)) return denied("Scope grants and unsupported options require the operator.");
    await loadGrant(data,parts[0],input.session_id);
    return allow;
  }
  const match=typeof args.prompt==="string" && /^\[Captain ([a-f0-9]{64})\] /.exec(args.prompt);
  if (!match || Object.keys(args).sort().join(",")!=="prompt,threadId") return denied("Use a scoped draft or operator relay.");
  const [,id]=match;
  const route=await read(data,"supervisor-routes",hash([input.session_id,id]));
  if (route.id!==id || route.sender!==input.session_id) return denied("Unknown supervisor route.");
  const key=route.key;
  const scope=await loadGrant(data,key,input.session_id);
  const draft=(await receipts(data,scope)).find(m=>m.id===id);
  const target=scope.targets.find(t=>t.sessionId===args.threadId);
  if (!draft || draft.action!=="drafted" || draft.sender!==input.session_id || draft.recipient!==args.threadId ||
      !target || target.intentId!==draft.intentId || target.runId!==draft.runId ||
      !target.templates.some(k=>messages[k]===draft.instruction) || requestText(draft)!==args.prompt)
    return denied("Recipient, content or delivery state differs from the signed draft. Refresh first.");
  try {
    const report=await refresh(data,scope,{persist:false});
    const worker=report.workers.find(w=>w.intentId===draft.intentId);
    if (worker?.owner!=="live" || report.workers.filter(w=>w.sessionId===args.threadId &&
        !["completed","paused"].includes(w.state)).length!==1) throw Error("No unique live owner");
    await loadGrant(data,key,input.session_id);
    await coordinate(data,scope,report,{...draft,action:"dispatching"});
    return allow;
  } catch {
    const latest=(await receipts(data,scope)).find(m=>m.id===id);
    if (latest?.action==="drafted") await coordinate(data,scope,{workers:[]},{...draft,action:"denied",evidence:"refresh-required"});
    return denied("Cannot verify an exclusive live target. Preserve the draft for operator relay.");
  }
}

export async function main(args) {
  const data=process.env.PLUGIN_DATA||authorityRoot();
  const result=await execute(data,args);
  process.stdout.write(JSON.stringify(result)+"\n");
}
