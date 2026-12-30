#!/usr/bin/env node
import { nextInstruction } from "../dist/instruction-queue.js";
import { readAuthorized } from "../dist/authority.js";
import { latestRun, validPermit, permitDiagnostic } from "./authoritative-state.mjs";
import { authorityRoot, hooksEnabled, recordCompletion } from "./hook-control.mjs";
import { repositoryUsesLowStrictness, verifyLowStrictCompletion } from "./governed-repository.mjs";
let raw = ""; for await (const chunk of process.stdin) raw += chunk;
const input = JSON.parse(raw || "{}");
let data;
try { data = authorityRoot(); }
catch (error) { blocked(error.message); process.exit(0); }
if (!await hooksEnabled(data, "Stop")) process.exit(0);
if (input.hook_event_name === "Stop" || input.hook_event_name === "SubagentStop") {
  // Re-deliveries must still recheck the parent gate against current state.
  // Child notifications carry the parent's selectors, not permission to
  // consume a queued parent instruction or decide the parent's next step.
  try { await recordCompletion(data, input); }
  catch { console.error("Captain completion observation unavailable. Reconcile from host events."); }
  if (input.hook_event_name === "SubagentStop") process.exit(0);
}
if (await repositoryUsesLowStrictness(input.cwd || process.cwd())) {
  let turn; try { turn = await readAuthorized(data, "turns", `${input.session_id}-${input.turn_id}`); } catch { process.exit(0); }
  if (!turn?.implementationRequired) process.exit(0);
  const result = await verifyLowStrictCompletion(input.cwd || process.cwd());
  if (!result.ok) process.stdout.write(JSON.stringify({ decision: "block", reason: `Captain SDLC low-strict completion check failed: ${result.reason}.` }));
  process.exit(0);
}
function blocked(reason) {
  const response = input.stop_hook_active === true
    ? { systemMessage: reason + " Work remains incomplete. Stop retrying and use captain_doctor to resolve the blocker." }
    : { decision: "block", reason };
  process.stdout.write(JSON.stringify(response));
}

async function offerNext(projectRoot) {
  if (!input.session_id || !input.turn_id || !projectRoot) return false;
  const next = await nextInstruction(data, { projectRoot, sessionId: input.session_id, turnId: input.turn_id });
  if (!next) return false;
  blocked("Continue the next authorized instruction with captain_begin_implementation for intent_id=" + next.intentId
    + " and project_root=" + next.projectRoot + ". Use the original objective and capture fresh proof.");
  return true;
}

const id = `${input.session_id}-${input.turn_id}`;
let permit;
try {
  permit = await readAuthorized(data, "permits", id);
} catch (error) {
  if (error.code !== "ENOENT") {
    blocked(permitDiagnostic(error));
    process.exit(0);
  }
  try {
    if (await offerNext(input.cwd)) process.exit(0);
    const turn = await readAuthorized(data, "turns", id);
    if (turn.implementationRequired) blocked("Captain SDLC implementation intent has no valid turn permit. Begin or resume the governed run before completion.");
  } catch (cause) {
    if (cause.code !== "ENOENT") blocked(permitDiagnostic(cause));
  }
  process.exit(0);
}
let run;
try {
  run = await latestRun(data, permit.intentId);
  if (run.status === "paused") {
    const handoff = await readAuthorized(data, "pause-handoffs", `${run.intentId}-${run.revision}`);
    if (handoff.runId === run.runId && handoff.sessionId === input.session_id && handoff.turnId === input.turn_id) {
      await offerNext(run.projectRoot);
      process.exit(0);
    }
  }
  if (run.status === "green" && await offerNext(run.projectRoot)) process.exit(0);
  if (run.status !== "green") await validPermit(data, input.session_id, input.turn_id, { permit, run });
} catch (error) {
  blocked(permitDiagnostic(error));
  process.exit(0);
}
if (run.phase === "hitl" && run.status === "running") {
  process.stdout.write(JSON.stringify({ systemMessage: `Captain SDLC run ${run.intentId} has completed automated proof and is pending human HITL review. Yield with the frozen review goals and evidence; plan acceptance is not complete. Retain this run and worktree for review or repair.` }));
  process.exit(0);
}
if (run.status !== "green" || run.phase !== "complete")
  blocked(`Captain SDLC run ${run.intentId} is ${run.phase}/${run.status}. Continue the governed pipeline; completion requires a green proof ledger.`);
