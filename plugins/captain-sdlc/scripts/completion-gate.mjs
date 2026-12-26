#!/usr/bin/env node
import { readAuthorized } from "../dist/authority.js";
import { latestRun, validPermit, permitDiagnostic } from "./authoritative-state.mjs";
import { hooksEnabled } from "./hook-control.mjs";
import { repositoryUsesLowStrictness, verifyLowStrictCompletion } from "./governed-repository.mjs";
let raw = ""; for await (const chunk of process.stdin) raw += chunk;
const input = JSON.parse(raw || "{}"), data = process.env.PLUGIN_DATA || process.env.CAPTAIN_PLUGIN_DATA; if (!data) process.exit(0);
if (!await hooksEnabled(data)) process.exit(0);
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
    if (handoff.runId === run.runId && handoff.sessionId === input.session_id && handoff.turnId === input.turn_id)
      process.exit(0);
  }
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
