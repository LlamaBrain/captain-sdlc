#!/usr/bin/env node
// Operator repair only. Never run a proof command or infer a passing result here.
import { resolve } from "node:path";
import { authorityRoot } from "./release-activation.mjs";
import { reconcileProofWorktree } from "../dist/proof-producer-recovery.js";

const [worktree, ...rest] = process.argv.slice(2);
if (!worktree || rest.length) throw new Error("Usage: node scripts/recover-proof-producer.mjs <owned worktree>");
try {
  const result = await reconcileProofWorktree(authorityRoot(), resolve(worktree));
  console.log(JSON.stringify({ outcome: result.outcome, intent_id: result.intentId,
    generation: result.generation, revision: result.revision, head:result.head,
    next_action: result.outcome === "restart_required" ? result.instruction :
      "Resume the existing task and call captain_prove. The interrupted command received no proof credit." }));
  if (result.outcome === "restart_required") process.exitCode = 2;
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
