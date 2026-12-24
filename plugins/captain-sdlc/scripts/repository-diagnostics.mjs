import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { reconcileRepository } from "../dist/reconcile-repository.js";
import { diagnoseMergeTarget } from "../dist/target-diagnostics.js";
import { lookupRepositoryIntent } from "../dist/intent-lookup.js";

try {
  const [command, ...args] = process.argv.slice(2);
  const common = { checkout: { type: "string" } };
  const session = { "session-id": { type: "string" } };
  const target = { "target-ref": { type: "string" } };
  const reconcile = { ...common, ...target, ...session, hosted: { type: "boolean" }, "inventory-root": { type: "string", multiple: true } };
  const options = {
    audit: reconcile,
    reconcile,
    "diagnose-target": { ...common, ...target, ...session, "source-ref": { type: "string", multiple: true } },
    "lookup-intent": { ...common, query: { type: "string" } },
  };
  if (!Object.hasOwn(options, command)) throw new Error("expected reconcile, audit, diagnose-target, or lookup-intent");
  const { values } = parseArgs({ args, options: options[command] });
  if (!values.checkout) throw new Error("--checkout is required");
  const root = process.env.CAPTAIN_PLUGIN_DATA || process.env.CODEX_PLUGIN_DATA || process.env.PLUGIN_DATA ||
    path.join(process.env.CODEX_HOME || path.join(os.homedir(), ".codex"), "plugins", "data", "captain-sdlc-personal");
  let result;
  if (command === "audit" || command === "reconcile") {
    result = await reconcileRepository(root, { checkout: values.checkout, target_ref: values["target-ref"], session_id: values["session-id"] },
      { operator: true, hosted: values.hosted, recoveryRoots: values["inventory-root"] });
  } else if (command === "lookup-intent") {
    if (!values.query) throw new Error("--query is required");
    result = await lookupRepositoryIntent(root, { checkout: values.checkout, query: values.query }, true);
  } else {
    if (!values["target-ref"]) throw new Error("--target-ref is required");
    result = await diagnoseMergeTarget(root, { target_worktree: values.checkout, target_ref: values["target-ref"],
      session_id: values["session-id"], source_refs: values["source-ref"] }, { operator: true });
  }
  process.stdout.write(JSON.stringify(result, null, 2) + "\n");
} catch (error) {
  process.stderr.write((error instanceof Error ? error.message : String(error)) + "\n");
  process.exitCode = 1;
}
