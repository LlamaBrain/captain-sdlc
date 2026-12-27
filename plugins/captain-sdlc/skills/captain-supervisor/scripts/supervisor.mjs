import { createHash, randomUUID } from "node:crypto";
import { readdir } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { readAuthorizedReadOnly as read, putAuthorizedOnceExact as put } from "../../../dist/authority.js";
import { LifecycleStore, isPendingPlanReview } from "../../../dist/lifecycle.js";
import { executionHead } from "../../../dist/run-validation.js";

export const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
export const canonical = value => process.platform === "win32" ? path.resolve(value).toLowerCase() : path.resolve(value);
const valid = value => typeof value === "string" && /^[a-z0-9_-]{1,256}$/i.test(value);
const byIntent = (a,b) => a.intentId.localeCompare(b.intentId);
const rootFor = (scope, run) => scope.repositories.find(root =>
  path.isAbsolute(run.commonGitDir ?? "") && canonical(path.join(root, ".git")) === canonical(run.commonGitDir));
const decisions = {
  active: "Continue with the existing owner. Do not assign another worker.",
  paused: "Review the signed handoff before requesting a resume.",
  completed: "No assignment. Check integration separately.",
  interrupted: "Request operator review of the stopped owner and exact lease before recovery.",
  waiting: "Resolve the blocker or obtain the pending human decision.",
  unknown: "Refresh Captain status and lease diagnostics before coordinating.",
};
function stateOf(run, diagnostic) {
  if (run.unverified) return "unknown";
  if (run.status === "paused") return "paused";
  if (run.status === "green" && run.phase === "complete") return isPendingPlanReview(run) ? "waiting" : "completed";
  if (!["red","running"].includes(run.status) || !["tdd_red","implement","prove","hitl"].includes(run.phase)) return "unknown";
  const sel = diagnostic?.selectors;
  if (diagnostic?.owner?.state === "stopped" && diagnostic.canRecover && diagnostic.runId === run.runId &&
      diagnostic.sessionId === run.sessionId && sel?.intentId === run.intentId && sel.sessionId === run.sessionId &&
      sel.expectedRunRevision === run.revision && Number.isSafeInteger(sel.expectedSessionLeaseRevision) &&
      sel.expectedSessionLeaseRevision >= 0 && /^[a-f0-9]{64}$/i.test(sel.resourceGeneration)) return "interrupted";
  if (run.phase === "hitl") return "waiting";
  if (diagnostic && diagnostic.owner?.state !== "live") return "unknown";
  return "active";
}

export function inventory(scope, {runs, handoffs=[], links=[], diagnostics=[], previous, gaps=0, unavailable}) {
  const prior = new Map((previous?.workers ?? []).map(x=>[x.intentId,x]));
  const workers = [], conflicts = [];
  for (const run of runs) {
    const repository = rootFor(scope,run);
    if (!repository) continue;
    const {intentId,runId,revision,sessionId,branch,worktreePath,taskId,phase} = run;
    const old = prior.get(intentId);
    const diagnostic = diagnostics.find(d=>d.intentId===intentId && d.runId===runId && d.sessionId===sessionId);
    const handoff = handoffs.find(h=>h.intentId===intentId && h.revision===revision && h.runId===runId &&
      h.sessionId===sessionId && run.status==="paused");
    const stale = old && (old.runId !== runId || old.revision > revision ||
      (old.revision === revision && old.sessionId !== sessionId));
    const state = stale ? "unknown" : stateOf(run,diagnostic);
    workers.push({repository,intentId,runId,revision,sessionId,taskId,worktreePath,branch,phase,
      head:executionHead(run),state,owner:diagnostic?.owner?.state,
      ...(state==="interrupted" ? {recovery:diagnostic.selectors} : {}),
      blockers:handoff?.blockers ?? [],nextSteps:handoff?.nextSteps ?? [],dependencies:[],conflicts:[]});
  }
  workers.sort(byIntent);
  const index = new Map(workers.map(w=>[w.intentId,w]));
  for (const edge of [...links,...(scope.dependencies ?? [])]) {
    const parent = index.get(edge.blockedIntentId), blocker = index.get(edge.blockerIntentId);
    if (!parent || parent.runId !== edge.blockedRunId || parent.state === "completed") continue;
    const matches = blocker && blocker.runId === edge.blockerRunId;
    const status = matches ? blocker.state : "unknown";
    parent.dependencies.push({intentId:matches ? blocker.intentId : null, status});
    if (status !== "completed" && parent.state === "active") parent.state = "waiting";
  }
  const unfinished = workers.filter(w=>w.state!=="completed");
  for (const [i,left] of unfinished.entries()) for (const right of unfinished.slice(i+1)) {
    const overlap = left.repository!==right.repository ? [] : ["taskId","branch","worktreePath"].filter(k=>left[k] && right[k] &&
      (k==="worktreePath" ? canonical(left[k])===canonical(right[k]) : left[k]===right[k]));
    if (left.sessionId && left.sessionId===right.sessionId && ![left,right].some(w=>w.state==="paused"))
      overlap.push("sessionId");
    if (!overlap.length) continue;
    left.conflicts.push(right.intentId);
    right.conflicts.push(left.intentId);
    conflicts.push({intents:[left.intentId,right.intentId],overlap});
  }
  const changed = [], parallel = [];
  const removed = [...prior.keys()].filter(id=>!index.has(id));
  for (const w of workers) {
    w.dependencies.sort((a,b)=>String(a.intentId).localeCompare(String(b.intentId)));
    w.decision = w.conflicts.length ? "Ask the operator to resolve overlapping ownership. Hold instructions." : decisions[w.state];
    w.dispatchBlocked=removed.length>0 || (unavailable ? unavailable.includes(w.repository) : Boolean(gaps));
    if (!w.dispatchBlocked && w.state==="active" && !w.conflicts.length && w.branch && w.worktreePath) parallel.push(w.intentId);
    const old = prior.get(w.intentId);
    if (!old || (old.fingerprint ?? hash(old)) !== hash(w)) changed.push(w.intentId);
  }
  return {workers,changed,removed,conflicts,parallel:removed.length?[]:parallel,gaps:gaps+removed.length,
    repositories:scope.repositories.map(repository=>({repository,
      coverage:workers.some(w=>w.repository===repository) ? "observed" : "unknown"}))};
}

async function names(data,bucket) {
  try { return (await readdir(path.join(data,bucket))).filter(n=>n.endsWith(".json")).map(n=>n.slice(0,-5)).sort(); }
  catch (error) { if (error.code==="ENOENT") return []; throw error; }
}
async function heads(data) {
  const result = new Map();
  for (const bucket of ["run-revisions","run-watermarks"]) for (const id of await names(data,bucket)) {
    const match = /^([a-z0-9_-]+)-(\d+)$/i.exec(id);
    if (match) result.set(match[1],Math.max(result.get(match[1]) ?? -1,Number(match[2])));
  }
  return result;
}

export async function refresh(data,scope,{persist=true}={}) {
  const store = new LifecycleStore(data,async()=>{throw Error("Observation cannot run gates");});
  const cursorKey = hash([scope.id,scope.repositories]);
  const cursors = (await names(data,"supervisor-cursors")).filter(n=>n.startsWith(cursorKey+"-")).sort();
  const last = cursors.at(-1);
  const previous = last ? await read(data,"supervisor-cursors",last) : undefined;
  if (previous && (previous.key!==cursorKey || last!==cursorKey+"-"+String(previous.sequence).padStart(12,"0")))
    throw Error("Invalid refresh cursor");
  const known = new Map((previous?.workers ?? []).map(w=>[w.intentId,w]));
  const start = await heads(data), runs=[], handoffs=[], links=[], diagnostics=[];
  let gaps=0;
  const issues=[], unavailable=new Set();
  for (const [id,n] of start) {
    let initial,stage="initial binding";
    try {
      initial = await read(data,"run-revisions",id+"-0");
      if (!rootFor(scope,initial)) continue;
      stage="revision chain";
      if (initial.intentId!==id) throw Error("Invalid run binding");
      const key = id+"-"+n, prior=known.get(id);
      let run;
      if (prior?.revision===n && prior.digest) {
        run = await read(data,"run-revisions",key);
        if (hash(run)!==prior.digest) throw Error("Changed signed revision");
      } else run = await store.readHistoricalRun(id);
      stage="watermark";
      const mark=await read(data,"run-watermarks",key);
      if (run.intentId!==id || run.runId!==initial.runId || run.revision!==n ||
          !rootFor(scope,run) || mark.runId!==run.runId || mark.intentId!==id ||
          mark.revision!==n || mark.runSha256!==hash(run) || (prior && n<prior.revision))
        throw Error("Stale run or watermark");
      if (run.status==="paused") {
        stage="pause handoff";
        const handoff=await read(data,"pause-handoffs",key).catch(e=>{
          if (e.code!=="ENOENT") throw e;
        });
        if (!handoff) {
          gaps++;
          issues.push({stage,intentId:id});
          runs.push({...run,unverified:true});
          continue;
        }
        if (handoff.runId!==run.runId || handoff.revision!==n || handoff.intentId!==id || handoff.sessionId!==run.sessionId)
          throw Error("Stale pause handoff");
        handoffs.push(handoff);
      } else if (run.status!=="green") {
        try {
          if (!run.sessionLeaseId) throw Error("Missing signed lease");
          const diagnostic = await store.sessionInterruptionStatus(id,run.sessionId);
          if (diagnostic.selectors?.expectedRunRevision!==n) throw Error("Session changed");
          diagnostics.push(diagnostic);
        } catch { diagnostics.push({intentId:id,runId:run.runId,sessionId:run.sessionId,owner:{state:"unknown"}}); }
      }
      runs.push(run);
    } catch {
      gaps++;
      const root=initial && rootFor(scope,initial);
      if (root) unavailable.add(root);
      else for (const repository of scope.repositories) unavailable.add(repository);
      issues.push({stage,...(initial && rootFor(scope,initial) ? {intentId:id} : {})});
      if (initial && rootFor(scope,initial) && initial.intentId===id)
        runs.push({...initial,unverified:true,revision:Math.max(n,known.get(id)?.revision??0)});
    }
  }
  const linkNames = await names(data,"blocker-links");
  for (const id of linkNames) {
    try {
      const edge = await read(data,"blocker-links",id);
      if (edge.schemaVersion!==1 || edge.blockedIntentId+"-"+edge.blockerIntentId!==id) throw Error("Invalid link");
      const parent = runs.find(r=>r.intentId===edge.blockedIntentId);
      if (!parent) continue;
      if (canonical(edge.projectRoot)!==canonical(parent.projectRoot)) throw Error("Invalid link repository");
      links.push(edge);
    } catch {
      gaps++;
      issues.push({stage:"blocker link"});
      for (const repository of scope.repositories) unavailable.add(repository);
    }
  }
  const end = await heads(data);
  const linksChanged=hash(linkNames)!==hash(await names(data,"blocker-links"));
  for (const [id,revision] of end) if (!start.has(id)) {
    const newRun=await read(data,"run-revisions",id+"-0").catch(()=>null);
    const root=newRun && rootFor(scope,newRun);
    if (root || !newRun) {
      gaps++;
      issues.push({stage:"new run during observation"});
      for (const repo of root?[root]:scope.repositories) unavailable.add(repo);
    }
  }
  if (linksChanged || runs.some(run=>end.get(run.intentId)!==start.get(run.intentId))) {
    gaps++;
    issues.push({stage:"evidence changed during observation"});
    for (const run of runs) if (linksChanged || end.get(run.intentId)!==start.get(run.intentId)) {
      run.unverified=true;
      unavailable.add(rootFor(scope,run));
    }
  }
  const report = inventory(scope,{runs,links,handoffs,previous,diagnostics,gaps,unavailable:[...unavailable]});
  report.issues=issues;
  if (persist && (!previous || report.changed.length)) {
    const sequence=(previous?.sequence??0)+1;
    const workers=report.workers.map(w=>{
      const run=runs.find(r=>r.intentId===w.intentId);
      if (run.unverified && known.has(w.intentId)) {
        const prior=known.get(w.intentId);
        // Retain the last trusted binding, but remember which gap was already reported.
        return {...prior,revision:Math.max(prior.revision,w.revision),fingerprint:hash(w),
          digest:prior.revision===w.revision ? prior.digest : undefined};
      }
      return {intentId:w.intentId,runId:w.runId,revision:w.revision,sessionId:w.sessionId,
        fingerprint:hash(w),...(!run.unverified ? {digest:hash(run)} : {})};
    });
    for (const missing of report.removed) workers.push(known.get(missing));
    await put(data,"supervisor-cursors",cursorKey+"-"+String(sequence).padStart(12,"0"),{key:cursorKey,sequence,workers});
  }
  return report;
}

const transitions = {drafted:["dispatching","denied"],dispatching:["sent","denied"],sent:["acknowledged"]};
export async function receipts(data,scope) {
  const prefix=hash(scope.id)+"-", log=new Map();
  for (const key of await names(data,"supervisor-messages")) {
    if (!key.startsWith(prefix)) continue;
    const item = await read(data,"supervisor-messages",key);
    if (item.scope!==scope.id || key!==prefix+item.id+"-"+item.sequence) throw Error("Invalid receipt");
    const prior=log.get(item.id);
    if (!prior ? item.sequence!==0 || item.action!=="drafted" :
        item.sequence!==prior.sequence+1 || item.previous!==hash(prior) || !transitions[prior.action]?.includes(item.action))
      throw Error("Broken delivery trail");
    log.set(item.id,item);
  }
  return [...log.values()].filter(m=>scope.repositories.includes(m.repository) && scope.recipients.includes(m.recipient) &&
    (!scope.targets || scope.targets.some(t=>t.intentId===m.intentId && t.runId===m.runId && t.sessionId===m.recipient))).map(m=>
    m.action==="denied" ? {...m,relay:m.instruction} : m);
}

export async function coordinate(data,scope,report,request) {
  const {sender,recipient,intentId,runId,revision,action,evidence}=request;
  const instruction = request.instruction?.trim().replace(/\s+/g," ");
  if (!instruction || instruction.length>800 || sender!==scope.supervisor || !scope.recipients.includes(recipient))
    throw Error("Unapproved supervisor or recipient");
  const worker = report.workers.find(w=>w.intentId===intentId);
  const id=hash([scope.id,runId,recipient,instruction]);
  const prior=(await receipts(data,scope)).find(x=>x.id===id);
  if (action==="drafted" && prior) {
    if (prior.intentId!==intentId || prior.recipient!==recipient || prior.runId!==runId)
      throw Error("The recorded message belongs to a different task");
    return prior;
  }
  if (["drafted","dispatching"].includes(action)) {
    if (!worker || worker.sessionId!==recipient || worker.runId!==runId || worker.revision!==revision ||
        !scope.repositories.includes(worker.repository) || worker.conflicts.length || worker.dispatchBlocked ||
        !["active","waiting"].includes(worker.state)) throw Error("Stale or ambiguous worker. Refresh and relay through the operator.");
  }
  if (!prior ? action!=="drafted" : prior.intentId!==intentId || prior.revision!==revision ||
      prior.sender!==sender || !transitions[prior.action]?.includes(action)) throw Error("Duplicate or invalid delivery transition");
  if (["denied","sent","acknowledged"].includes(action) && !valid(evidence)) throw Error("Provide a redacted event reference");
  const sequence=(prior?.sequence??-1)+1;
  const record={scope:scope.id,id,sequence,sender,recipient,intentId,runId,revision,instruction,action,
    repository:prior?.repository??worker.repository,at:new Date().toISOString(),nonce:randomUUID(),
    ...(prior?{previous:hash(prior)}:{}),...(evidence?{evidence}:{})};
  return put(data,"supervisor-messages",hash(scope.id)+"-"+id+"-"+sequence,record);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  import("./transport.mjs").then(({main})=>main(process.argv.slice(2))).catch(error=>{
    console.error(error.message);
    process.exitCode=1;
  });
}
