#!/usr/bin/env node
import { createHash, randomUUID } from "node:crypto";
import { stat } from "node:fs/promises";
import path from "node:path";
import { classifyImplementationIntent, extractAuthorizedTargetBranch, extractCaptainPlanTask, extractCaptainResumeIntent, shortImplementationScope } from "../dist/intent.js";
import { formatIntentDisplay, newIntentDisplay, safeTaskTitle } from "../dist/intent-display.js";
import { putAuthorizedOnceExact, readAuthorized, writeAuthorized } from "../dist/authority.js";
import { directInstructionLines, recordUserAuthorizations, userAuthorizationStatus } from "../dist/user-authorization.js";
import { recordUserRequest, requestsTaskCancellation, requestsTaskRestart, requestsTaskContinuation, userRequestStatus } from "../dist/user-request.js";
import { previousInstruction, queueInstruction } from "../dist/instruction-queue.js";
import { hookIntentId, readUserRequestSource, recordPromptSubmission } from "../dist/user-request-source.js";
import { git } from "../dist/workspace.js";
import { sessionStartup, latestRun } from "./authoritative-state.mjs";
import { authorityRoot, hooksEnabled } from "./hook-control.mjs";
import { repositoryIsGoverned, repositoryUsesLowStrictness } from "./governed-repository.mjs";

let raw = ""; for await (const chunk of process.stdin) raw += chunk;
const input = JSON.parse(raw || "{}"), prompt = input.prompt || input.user_prompt || "";
const correctiveGoal = /^(?:\/goal\s+)?(?:fix|repair)\s+(?:it|captain(?:'s)? hooks?)[.!]?$/i.test(prompt.trim());
const requestKind = input.request_kind ?? (correctiveGoal && /^\/goal\s/i.test(prompt.trim()) ? "goal" : undefined);
if ((input.role && input.role !== "user") || (input.hook_event_name && input.hook_event_name !== "UserPromptSubmit")) process.exit(0);
const promptRoot = path.resolve(input.cwd || process.cwd());
let data;
try { data = authorityRoot(); }
catch (error) { emitContext(error.message); process.exit(0); }
if (!data || !input.session_id || !input.turn_id) {
  emitContext("Captain could not bind this client turn. Check captain_runtime_identity and reconnect the client before implementation.");
  process.exit(0);
}
if (!await hooksEnabled(data, "UserPromptSubmit")) process.exit(0);
const checkpointCadence = " Make an authorized local checkpoint before prolonged verification, intentional pause, or handoff. Verify its exact revision with captain_verify_checkpoint and continue the authorized draft. On resume, reconcile the existing checkpoint and draft first.";

let requestSource;
async function captureSourceRecord(projectRoot) {
  const { source } = await recordPromptSubmission(data, { projectRoot, sessionId: input.session_id, turnId: input.turn_id,
    prompt, source: "UserPromptSubmit", eventId: input.message_id ?? input.event_id,
    ...(requestKind === "goal" || requestKind === "instruction" ? { requestKind } : {}) });
  requestSource = source;
  return requestSource;
}
const pathKey = value => process.platform === "win32" ? path.resolve(value).toLowerCase() : path.resolve(value);
const outsideGit = error => error?.code === 128 && /not a git repository/i.test(error.stderr || "");
const repositories = new Map();
function repositoryContext(root) {
  const key = pathKey(root);
  if (!repositories.has(key)) repositories.set(key, inspectRepository(root));
  return repositories.get(key);
}
async function inspectRepository(root) {
  // A hook can also run outside a checkout. Such a prompt has no repository-bound
  // task evidence; do not confuse an absent cwd with a missing Git executable.
  try { await stat(root); } catch (error) { if (error?.code === "ENOENT") return undefined; throw error; }
  try {
    const commonGitDir = path.resolve(await git(["rev-parse", "--path-format=absolute", "--git-common-dir"], root));
    const worktrees = (await git(["worktree", "list", "--porcelain", "-z"], root)).split("\0");
    const primary = worktrees.find(line => line.startsWith("worktree "));
    if (!primary) throw new Error("Captain repository has no registered primary worktree");
    return { commonGitDir, projectRoot: path.resolve(primary.slice("worktree ".length)) };
  } catch (error) { if (outsideGit(error)) return undefined; throw error; }
}
async function validateRepositoryBinding(binding) {
  const current = await repositoryContext(promptRoot), expected = await repositoryContext(binding.projectRoot);
  if (current && expected && pathKey(current.commonGitDir) === pathKey(expected.commonGitDir)) return;
  if (!current && !expected && [binding.projectRoot, binding.worktreePath].filter(Boolean).some(root => pathKey(root) === pathKey(promptRoot))) return;
  throw new Error("Captain task repository binding does not match the current prompt checkout");
}
async function historicalRequestBinding(binding) {
  if (!binding) return binding;
  const status = await userRequestStatus(data, { projectRoot: binding.projectRoot, intentId: binding.intentId });
  const prior = status.receipts.find(receipt => receipt.source === "UserPromptSubmit"
    && receipt.sourceIntentId === binding.sourceIntentId && receipt.sessionId === input.session_id && receipt.turnId === input.turn_id);
  if (prior) return { ...binding, taskId: prior.taskId, targetBranch: prior.targetBranch };
  let sourceIntent;
  try { sourceIntent = await readAuthorized(data, "intents", binding.sourceIntentId); }
  catch (error) { if (error?.code !== "ENOENT") throw error; return binding; }
  if (sourceIntent.sessionId !== input.session_id || sourceIntent.turnId !== input.turn_id) return binding;
  const historical = sourceIntent.requestBinding || sourceIntent;
  if (sourceIntent.requestBinding && historical.intentId !== binding.intentId)
    throw new Error("Captain source request binding does not match its original canonical task");
  return { ...binding, taskId: historical.taskId, targetBranch: historical.targetBranch };
}
// Context is a bounded index into signed history. Keep the canonical receipts
// unchanged for status lookups, reconnects and exact authorization checks.
const preview = (text, limit = 140) => text.length <= limit ? text : text.slice(0,limit-1) + "\u2026";
function requestSummary(request, intentId) {
  const lines = values => values.map(line => line.trim()).filter(Boolean);
  const objective = lines(request.objectiveLines)[0];
  const amendments = new Set(), restrictions = new Set();
  let omitted = Boolean(objective && objective.length > 240);
  for (const receipt of request.receipts) {
    if (!receipt.requestedLines) { omitted = true; continue; }
    for (const line of lines(receipt.requestedLines)) {
      if (line === objective) continue;
      const restriction = /^(?:[-*+]\s+|\d+[.)]\s+)?(?:please\s+)?(?:no\b|never\b|do not\b|don['\u2019]t\b|only\b|without\b|keep\b|preserve\b|avoid\b|hold\b|stop\b|cancel\b|revoke\b|must not\b)/i.test(line);
      if (restriction) restrictions.add(line);
      else if (receipt.basis === "direct_instruction" && receipt.originalText !== request.originalText ||
          /^(?:also|include|instead|expand|redirect|additionally)\b/i.test(line)) amendments.add(line);
      else if (receipt.basis === "direct_instruction") omitted = true;
    }
  }
  const summary = { intent_id:intentId, status:request.status };
  if (objective) summary.objective = preview(objective,240);
  if (request.reason) summary.reason = request.reason;
  for (const [field, entries] of [["restrictions",restrictions],["amendments",amendments]]) {
    if (!entries.size) continue;
    const recent = [...entries].slice(-4);
    if (recent.length < entries.size || recent.some(line=>line.length > 140)) omitted = true;
    summary[field] = recent.map(line=>preview(line));
  }
  if (omitted) summary.partial = true;
  return summary;
}

function authorizationSummary(receipts, taskBound) {
  // Keep decisions in signed order. Distinct targets and exact publications
  // must never collapse into a blanket grant inferred from an operation name.
  const recent = receipts.slice(-6);
  const decisions = recent.map(receipt => {
    const { operation, decision, targetBranch, requestedSourceBranch } = receipt;
    return { operation, decision,
      ...(requestedSourceBranch ? { from:preview(requestedSourceBranch,64) } : {}),
      ...(targetBranch ? { to:preview(targetBranch,64) } : {}),
      ...(!taskBound && ["commit","merge"].includes(operation) ? { statement:preview(receipt.quote,80) } : {}) };
  });
  return { decisions, ...(receipts.length > recent.length ? {partial:true} : {}) };
}

async function captureUserContext(binding, captureSource = true) {
  const projectRoot = binding?.projectRoot || promptRoot, contexts = [];
  const repository = await repositoryContext(projectRoot);
  if (!repository) return "";
  binding = await historicalRequestBinding(binding);
  if (captureSource) {
    const source = requestSource || await captureSourceRecord(projectRoot);
    contexts.push("CAPTAIN USER REQUEST SOURCE: " + JSON.stringify({
      source_request_id: source.id, session_id: source.sessionId, turn_id: source.turnId,
      ...(source.requestKind ? { request_kind: source.requestKind } : {}),
    }));
  }
  const intentId = binding?.intentId;
  await recordUserAuthorizations(data, { projectRoot, sessionId: input.session_id, turnId: input.turn_id,
    prompt, intentId, taskId: binding?.taskId || plannedTaskId, source: "UserPromptSubmit",
    ...(requestSource ? { sourceRequestId: requestSource.id, recordedAt: requestSource.recordedAt,
      instructionSequence: requestSource.instructionSequence, supplementId: requestSource.parentSourceId ? requestSource.id : undefined } : {}) });
  const approval = await userAuthorizationStatus(data, { projectRoot, sessionId: input.session_id, intentId });
  if (approval.receipts.length) contexts.push("CAPTAIN USER AUTHORIZATION: " + JSON.stringify(authorizationSummary(approval.receipts, Boolean(binding)))
    + "\nVerify exact scope with captain_user_authorization_status. Honor later restrictions and do not ask for the same approval again.");
  if (binding) {
    await recordUserRequest(data, { projectRoot, sessionId: input.session_id, turnId: input.turn_id, prompt,
      source: "UserPromptSubmit", sourceIntentId: binding.sourceIntentId, intentId,
      ...(requestSource ? { sourceRecordedAt: requestSource.recordedAt } : {}),
      ...(binding.taskId ? { taskId: binding.taskId } : {}),
      ...(binding.targetBranch ? { targetBranch: binding.targetBranch } : {}),
      ...(requestKind === "goal" || requestKind === "instruction" ? { requestKind } : {}) });
    const request = await userRequestStatus(data, { projectRoot, intentId, sessionId: input.session_id });
    contexts.push("CAPTAIN USER REQUEST: " + JSON.stringify(requestSummary(request,intentId))
      + "\nUse captain_user_request_status for exact wording and full history before acting on partial context. Preserve ownership and target limits.");
  }
  return contexts.join("\n");
}
function emitContext(context) {
  if (context) process.stdout.write(JSON.stringify({ hookSpecificOutput: {
    hookEventName: "UserPromptSubmit", additionalContext: context,
  } }));
}

// Preserve the authenticated event even when malformed selectors or another owner block dispatch.
const lowStrictness = await repositoryUsesLowStrictness(promptRoot);
const governedRoot = await repositoryIsGoverned(promptRoot);
if (lowStrictness || governedRoot) {
  const repository = await repositoryContext(promptRoot);
  if (repository) await captureSourceRecord(repository.projectRoot);
}
const plannedTaskId = extractCaptainPlanTask(prompt), explicitResumeOf = extractCaptainResumeIntent(prompt);
const continuation = requestsTaskContinuation(prompt) || /^retry begin[.!]*$/i.test(prompt.trim());
const implementationRequest = correctiveGoal || classifyImplementationIntent(prompt);
let activeRun, pending, pausedRun;
try {
  ({ activeRun, pending, pausedRun } = await sessionStartup(data, input.session_id, {
    inspectPending: implementationRequest || continuation,
    inspectReleased: !plannedTaskId && !explicitResumeOf && requestsTaskRestart(prompt),
    recoverLegacy: /^(?:please\s+)?(?:continue|resume|do it|keep going|retry begin)[.!]*$/i.test(prompt.trim()),
  }));
} catch {
  emitContext("Captain could not verify this session's ownership or pending Begin. Use captain_runtime_identity, captain_doctor and captain_begin_diagnose before retrying.");
  process.exit(0);
}
if (pending.length && explicitResumeOf) {
  emitContext("A pending Begin conflicts with the resume request. Check captain_begin_diagnose before choosing an owner.");
  process.exit(0);
}
if (activeRun && explicitResumeOf) throw new Error("Captain resume directive conflicts with the active run in this session");
if (plannedTaskId && explicitResumeOf) throw new Error("Captain plan and resume directives cannot be combined");
if (activeRun) await validateRepositoryBinding(activeRun);

let resumedRun;
if (pausedRun && pathKey(pausedRun.projectRoot) === pathKey((await repositoryContext(promptRoot))?.projectRoot ?? promptRoot)) {
  const request = await userRequestStatus(data, { projectRoot: pausedRun.projectRoot, sessionId: input.session_id, intentId: pausedRun.intentId });
  const retry = requestSource && request.receipts.some(item => item.sourceIntentId === hookIntentId(requestSource.id));
  if ((request.status === "revoked" || retry) && request.objectiveLines.length) resumedRun = pausedRun;
}
if (explicitResumeOf) {
  resumedRun = await latestRun(data, explicitResumeOf);
  if (resumedRun.status === "green") throw new Error("Captain resume directive names a completed run");
  await validateRepositoryBinding(resumedRun);

}

if (pending.length > 1) {
  emitContext("Multiple incomplete Begin operations exist for this session. Use captain_doctor and captain_begin_diagnose to identify their owners.");
  process.exit(0);
}
const pendingBegin = pending[0];
if (pendingBegin) await validateRepositoryBinding(pendingBegin);

const unvalidatedForeignResume = resumedRun && resumedRun.status !== "paused" && resumedRun.sessionId !== input.session_id;
const boundRun = activeRun || (unvalidatedForeignResume ? undefined : resumedRun) || pendingBegin;
const existingBinding = boundRun ? {
  projectRoot: boundRun.projectRoot, intentId: boundRun.intentId, sourceIntentId: boundRun.intentId,
  taskId: boundRun.taskId, targetBranch: boundRun.targetBranch,
} : undefined;
const governed = activeRun || resumedRun || pendingBegin ? true : governedRoot;
if (!requestSource && governed) {
  const sourceRoot = (activeRun || resumedRun || pendingBegin)?.projectRoot || (await repositoryContext(promptRoot))?.projectRoot;
  if (sourceRoot && await repositoryContext(sourceRoot)) await captureSourceRecord(sourceRoot);
}
// The session lease is the execution boundary. A turn can contain any number
// of authenticated messages, including a new objective before the first Begin.
const sourceIntentId = requestSource ? hookIntentId(requestSource.id) : undefined;
const prior = requestSource?.parentSourceId && await previousInstruction(data, requestSource, (await repositoryContext(promptRoot)).projectRoot);
const predecessor = activeRun || pendingBegin || prior;
const actionable = directInstructionLines(prompt).join("\n");
const hostedBranches = text => [...new Set(text.split(/[\s,;:()"']+/).map(word => word.replace(/[.!?]$/, ""))
  .filter(word => /^origin\/[a-z0-9][a-z0-9._/-]*$/i.test(word)))];
const hosted = hostedBranches(actionable);
const target = extractAuthorizedTargetBranch(prompt);
const independent = predecessor && implementationRequest && !explicitResumeOf && (
  (plannedTaskId && plannedTaskId !== predecessor.taskId) ||
  (target && target !== predecessor.targetBranch) ||
  /\b(?:independent|separate|new) (?:task|change|implementation|project)\b|^(?:after|when) (?:this|the current) (?:task|work)\b/im.test(actionable));
const queuedBehind = !lowStrictness && independent ? prior || predecessor : undefined;
const sameTurn = predecessor?.turnId === input.turn_id;
if (!predecessor && requestSource?.parentSourceId && !explicitResumeOf) {
  let waiting;
  try { waiting = await readAuthorized(data, "turns", input.session_id + "-" + input.turn_id); }
  catch (error) { if (error?.code !== "ENOENT") throw error; }
  if (waiting?.awaitingSource && waiting.awaitingSource !== requestSource.id) {
    const original = await readUserRequestSource(data, { projectRoot:promptRoot, sessionId:input.session_id,
      turnId:input.turn_id, sourceId:waiting.awaitingSource });
    if (!original) throw new Error("Missing pending hosted instruction");
    const originalHosted = hostedBranches(directInstructionLines(original.originalText).join("\n"));
    const competing = plannedTaskId || target || hosted.some(branch => !originalHosted.includes(branch)) ||
      /\b(?:independent|separate|new) (?:task|project|change)\b/i.test(actionable);
    const selectors = { source_request_id:requestSource.id, session_id:input.session_id, turn_id:input.turn_id };
    const context = "CAPTAIN USER REQUEST SOURCE: " + JSON.stringify(selectors);
    if (requestsTaskCancellation(prompt)) {
      await putAuthorizedOnceExact(data, "instruction-cancellations", original.id, { sourceId:original.id, cancellation:requestSource.id });
      await writeAuthorized(data, "turns", input.session_id + "-" + input.turn_id, { implementationRequired:false });
      emitContext("Hosted instruction cancelled before Begin. Preserve its signed evidence.\n" + context);
    } else if (competing) {
      emitContext("Keep this separate task or target distinct from the pending hosted request. Resolve its scope before dispatch.\n" + context);
    } else {
      // Bind to the exact signed parent before a named intent exists. Do not
      // create a session-wide grant while hosted-base verification is pending.
      await putAuthorizedOnceExact(data, "hosted-amendments", requestSource.id,
        { sourceId:requestSource.id, after:original.id });
      const root = (await repositoryContext(promptRoot)).projectRoot;
      const issued = await previousInstruction(data,requestSource,root);
      if (issued?.sourceRequestId === original.id) {
        emitContext(await captureUserContext({ ...issued, sourceIntentId }));
      } else {
        emitContext("Continue the pending hosted captain_issue_intent for source_request_id="
          + original.id + " with its verified base. Apply the linked instruction on issuance.\n" + context);
      }
    }
    process.exit(0);
  }
}
if (requestSource?.parentSourceId && predecessor && !queuedBehind && !explicitResumeOf &&
    (sameTurn || !implementationRequest && !continuation)) {
  const binding = { projectRoot: predecessor.projectRoot, intentId: predecessor.intentId, sourceIntentId,
    taskId: predecessor.taskId, targetBranch: predecessor.targetBranch };
  const context = await captureUserContext(binding);
  const status = await userRequestStatus(data, binding);
  if (status.status === "revoked" && !activeRun && !pendingBegin && prior) {
    await writeAuthorized(data, "turns", input.session_id + "-" + input.turn_id, { implementationRequired:false, cancelledIntentId:prior.intentId });
  }
  if (status.status === "expressed" && prior && !activeRun && !pendingBegin) {
    // Only a signed restart of this exact pending request can restore its Stop obligation.
    const turn = input.session_id + "-" + input.turn_id;
    const state = await readAuthorized(data, "turns", turn).catch(error => { if (error.code !== "ENOENT") throw error; });
    if (state?.cancelledIntentId === prior.intentId)
      await writeAuthorized(data, "turns", turn, { implementationRequired: true });
  }
  const instruction = status.status === "revoked"
    ? "The user cancelled this task. Stop mutations and retain the work and signed handoff."
    : prior && !activeRun && !pendingBegin
      ? "Continue the signed request with captain_begin_implementation for intent_id=" + prior.intentId + "."
      : "Apply compatible instructions immediately within the existing task " + predecessor.intentId + ". Preserve operation and ownership boundaries.";
  emitContext(instruction + "\n" + context);
  process.exit(0);
}
// Leave remote verification and pin selection to the supported hosted-base MCP transaction.

if (requestSource && hosted.length && implementationRequest && !predecessor && !explicitResumeOf) {
  const selectors = { source_request_id: requestSource.id, session_id: input.session_id, turn_id: input.turn_id,
    project_root: (await repositoryContext(promptRoot)).projectRoot, action: "start" };
  if (hosted.length !== 1 || target) {
    emitContext("Resolve the conflicting target selectors before implementation. Retain " + JSON.stringify(selectors));
  } else {
    await writeAuthorized(data, "turns", input.session_id + "-" + input.turn_id, { implementationRequired:true, awaitingSource:requestSource.id });
    emitContext("Verify the current hosted head of " + hosted[0] + " and call captain_issue_intent with " + JSON.stringify(selectors)
      + " and hosted_base containing ref=refs/heads/" + hosted[0].slice(7)
      + " and expected_oid set to that verified full commit ID. Begin the returned exact intent." + checkpointCadence);
  }
  process.exit(0);
}
const shortScope = !plannedTaskId && !explicitResumeOf && !activeRun && !pendingBegin ? shortImplementationScope(prompt) : undefined;
if (shortScope && requestSource && (governed || lowStrictness)) {
  const taskId = "scope-" + createHash("sha256").update(shortScope.toLowerCase()).digest("hex").slice(0, 20);
  const context = "Use the original instruction only for this scoped task.";
  const current = await repositoryContext(promptRoot);
  await writeAuthorized(data, "turns", input.session_id + "-" + input.turn_id, { implementationRequired: true,
    ...(lowStrictness ? { lowStrictness: true, projectRoot: promptRoot } : {}) });
  const proposed = { project_root: current.projectRoot, task_id: taskId, task_title: safeTaskTitle(shortScope),
    session_id: requestSource.sessionId, turn_id: requestSource.turnId, source_request_id: requestSource.id, prompt, action: "start" };
  emitContext("CAPTAIN SCOPED IMPLEMENTATION: Reconcile related repository work, then call captain_issue_intent with " +
    JSON.stringify(proposed) + ". Continue the returned exact task. Preserve a competing owner or unclear match." + checkpointCadence + "\n" + context);
  process.exit(0);
}
// Keep a later generic continuation as signed history, without manufacturing a
// resume ticket that the server must reject while the task is still cancelled.
if (existingBinding && !queuedBehind && continuation && !requestsTaskRestart(prompt)
    && (await userRequestStatus(data, existingBinding)).status === "revoked") {
  const context = await captureUserContext({ ...existingBinding, sourceIntentId });
  await writeAuthorized(data, "turns", input.session_id + "-" + input.turn_id, { implementationRequired:false });
  emitContext("The task remains stopped. Preserve its signed handoff and Git restrictions.\n" + context);
  process.exit(0);
}
if (lowStrictness) {
  const implementationRequired = Boolean(plannedTaskId || explicitResumeOf || shortImplementationScope(prompt));
  await writeAuthorized(data, "turns", input.session_id + "-" + input.turn_id, {
    implementationRequired, lowStrictness: true, projectRoot: promptRoot,
  });
  const context = await captureUserContext(existingBinding);
  emitContext(implementationRequired || existingBinding ? checkpointCadence.trimStart() + "\n" + context : context);
  process.exit(0);
}

const implementationRequired = governed && (implementationRequest || Boolean((activeRun || pendingBegin || resumedRun) && continuation));
await writeAuthorized(data, "turns", input.session_id + "-" + input.turn_id, { implementationRequired });
if (!implementationRequired) {
  emitContext(await captureUserContext(existingBinding && requestSource?.parentSourceId
    ? { ...existingBinding, sourceIntentId } : existingBinding, governed));
  process.exit(0);
}
if (pendingBegin && !queuedBehind) {
  await writeAuthorized(data, "begin-turn-resumes", pendingBegin.operationToken, {
    schemaVersion: 1, operationToken: pendingBegin.operationToken, intentId: pendingBegin.intentId,
    sessionId: input.session_id, turnId: input.turn_id,
  });
  const context = await captureUserContext(requestSource?.parentSourceId ? { ...existingBinding, sourceIntentId } : existingBinding);
  const task = pendingBegin.taskId ? " and task_id=" + pendingBegin.taskId : "";
  emitContext("CAPTAIN SDLC ENFORCEMENT: Retry the incomplete signed begin by calling captain_begin_implementation with intent_id="
    + pendingBegin.intentId + ", objective=" + JSON.stringify(pendingBegin.objective) + ", project_root="
    + pendingBegin.projectRoot + task + ". Do not mint or use a competing intent. Work only in the returned worktree. Follow red → implement → versioned atomic commit → scoped proof. Do not claim completion unless captain_status is green." + checkpointCadence + "\n" + context);
  process.exit(0);
}

const intentId = sourceIntentId || "intent-" + randomUUID();
async function replayIssuedIntent(record) {
  if (!requestSource || record.sourceRequestId !== requestSource.id || record.sessionId !== input.session_id ||
      record.turnId !== input.turn_id || record.prompt !== prompt || pathKey(record.projectRoot) !== pathKey(projectRoot))
    throw new Error("Captain hook source replay does not match its original signed intent");
  const canonical = record.resumeOf || record.intentId;
  if (activeRun && activeRun.intentId !== canonical)
    throw new Error("Captain source replay conflicts with another active task binding");
  const context = await captureUserContext(unvalidatedForeignResume ? undefined : {
    projectRoot: record.projectRoot, intentId: canonical, sourceIntentId: record.intentId,
    taskId: record.requestBinding?.taskId ?? record.taskId, targetBranch: record.requestBinding?.targetBranch ?? record.targetBranch,
  });
  const instruction = record.consumed
    ? "This source event already issued intent_id=" + record.intentId + ". Read captain_status for " + canonical
      + " and continue the existing owned task; do not mint or consume a competing intent."
    : record.resumeOf
      ? "Resume Captain run " + record.resumeOf + " by calling captain_resume_implementation with resume_intent_id=" + record.intentId + " before mutation."
      : "Before mutation, call captain_begin_implementation with intent_id=" + record.intentId + ", the original objective, project_root=" + record.projectRoot
        + (record.taskId ? ", and task_id=" + record.taskId : "") + ".";
  emitContext("CAPTAIN SDLC ENFORCEMENT: " + instruction + " Work only in the returned worktree." + checkpointCadence + "\n" + context);
}
const requestedProfile = /\b(pre[- ]?release|release candidate|ship (?:the )?release)\b/i.test(prompt) ? "pre-release" : "feature";
const requestedTargetBranch = !queuedBehind && (activeRun || explicitResumeOf) ? undefined : target;
const repository = await repositoryContext(promptRoot);
let projectRoot = activeRun || resumedRun || pendingBegin ? path.resolve((activeRun || resumedRun || pendingBegin).projectRoot) : repository?.projectRoot || promptRoot;
let targetBranch, targetOid;
let issued;
try { issued = await readAuthorized(data, "intents", intentId); }
catch (error) { if (error?.code !== "ENOENT") throw error; }
async function captureQueueEntry() {
  if (!queuedBehind || !requestSource) return;
  await queueInstruction(data, { intentId, sourceId: requestSource.id, sessionId: input.session_id, turnId: input.turn_id,
    projectRoot, after: queuedBehind.intentId, recordedAt: requestSource.recordedAt, instructionSequence: requestSource.instructionSequence ?? 0 });
}
if (issued && !queuedBehind) { await replayIssuedIntent(issued); process.exit(0); }
if (requestedTargetBranch) {
  await git(["check-ref-format", "--branch", requestedTargetBranch], projectRoot);
  const requestedRef = "refs/heads/" + requestedTargetBranch;
  const matches = (await git(["for-each-ref", "--format=%(refname)", "refs/heads"], projectRoot))
    .split(/\r?\n/).filter(ref => ref.toLowerCase() === requestedRef.toLowerCase());
  if (matches.length !== 1) throw new Error("Captain target branch did not resolve to exactly one canonical local ref");
  targetBranch = matches[0].slice("refs/heads/".length);
  targetOid = await git(["rev-parse", "--verify", matches[0] + "^{commit}"], projectRoot);
  if (!/^[0-9a-f]{40,64}$/i.test(targetOid)) throw new Error("Captain target branch did not resolve to a full commit oid");
}
const resumeOf = queuedBehind ? undefined : activeRun?.intentId || resumedRun?.intentId;
const owner = queuedBehind ? undefined : boundRun;
const requestBinding = {
  intentId: resumeOf || intentId,
  ...(owner?.taskId || plannedTaskId ? { taskId: owner?.taskId || plannedTaskId } : {}),
  ...(owner?.targetBranch || targetBranch ? { targetBranch: owner?.targetBranch || targetBranch } : {}),
};
const record = { intentId, sessionId: input.session_id, turnId: input.turn_id, projectRoot, prompt, requestedProfile,
  ...(requestSource ? { sourceRequestId: requestSource.id, issuedAt: requestSource.recordedAt, requestBinding } : {}),
  ...(plannedTaskId ? { taskId: plannedTaskId } : {}), ...(targetBranch ? { targetBranch, targetOid } : {}),
  ...(resumeOf ? { resumeOf } : newIntentDisplay(intentId, plannedTaskId)) };
await captureQueueEntry();
if (!issued) try { await putAuthorizedOnceExact(data, "intents", intentId, record); }
catch (error) {
  let prior;
  try { prior = await readAuthorized(data, "intents", intentId); } catch { throw error; }
  await replayIssuedIntent(prior); process.exit(0);
}
const context = await captureUserContext(unvalidatedForeignResume ? undefined : {
  projectRoot, intentId: resumeOf || intentId, sourceIntentId: intentId,
  taskId: owner?.taskId || plannedTaskId, targetBranch: owner?.targetBranch || targetBranch,
});
if (queuedBehind) {
  emitContext("Instruction queued behind " + queuedBehind.intentId + ". Continue automatically with intent_id=" + intentId
    + " after a signed pause or completion releases the session.\n" + context);
  process.exit(0);
}
const ownershipContext = unvalidatedForeignResume
  ? "\nThe prior run has another active session. This token does not adopt its owner or inherit canonical task consent; establish supported continuity through Captain before resuming." : "";
const instruction = resumeOf
  ? "Resume Captain run " + resumeOf + " by calling captain_resume_implementation with resume_intent_id=" + intentId
    + " before mutation." + (resumedRun ? " Its canonical worktree is " + resumedRun.worktreePath + "." : "")
  : "Before mutation, call captain_begin_implementation with intent_id=" + intentId
    + ", the user's objective, project_root=" + record.projectRoot
    + (plannedTaskId ? ", and task_id=" + plannedTaskId : "") + ". "
    + (targetBranch ? "The signed target is " + targetBranch + " at " + targetOid + ". " : "")
    + "The trusted repository policy owns feature/pre-release and visual requirements.";
emitContext("CAPTAIN SDLC ENFORCEMENT: " + instruction
  + (!resumeOf ? " Task " + formatIntentDisplay(record).label + "." : "")
  + " Work only in the returned worktree. Follow red → implement → versioned atomic commit → scoped proof. Do not claim completion unless captain_status is green." + checkpointCadence + "\n" + context + ownershipContext);
