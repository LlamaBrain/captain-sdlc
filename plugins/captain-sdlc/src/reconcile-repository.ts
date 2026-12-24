import { setTimeout as delay } from "node:timers/promises";
import { incompleteRepositoryContinuity, observeRepositoryContinuity } from "./continuity-summary.js";
import { observeHostedContinuity } from "./hosted-continuity.js";
import { auditRepository } from "./repository-audit.js";
import { inventoryRecoveryRoots } from "./recovery-inventory.js";

type AuditArgs = Parameters<typeof auditRepository>[1];

export async function reconcileRepository(dataRoot: string, args: AuditArgs, access: { operator: boolean; hosted?: boolean; recoveryRoots?: string[] }) {
  if (!access.operator) return auditRepository(dataRoot, args, { operator: false });
  const host = observeHostedContinuity(args.checkout, access.hosted === true);
  const [hostedSnapshot, reconciliation] = await Promise.all([
    host,
    observeRepositoryContinuity(dataRoot, args.checkout, host).catch(incompleteRepositoryContinuity),
  ]);
  const audit = await auditRepository(dataRoot, args, { operator: true, hostedSnapshot });
  const inventory = access.recoveryRoots?.length ? await inventoryRecoveryRoots(access.recoveryRoots, audit.repository.common_git_dir) : undefined;
  return { ...audit, reconciliation, ...(inventory ? { recovery_inventory: inventory } : {}) };
}

export async function observeStartupContinuity(dataRoot: string, checkout: string) {
  const timeout = new AbortController();
  const host = observeHostedContinuity(checkout, process.env.CAPTAIN_RECONCILIATION_HOSTED === "1")
    .catch(() => ({ state: "unavailable" as const }));
  const boundedHost = Promise.race([host, delay(1_500, { state: "unavailable" as const }, { signal: timeout.signal, ref: false })]);
  try {
    const [local, observed] = await Promise.all([
      observeRepositoryContinuity(dataRoot, checkout, boundedHost).catch(incompleteRepositoryContinuity),
      boundedHost,
    ]);
    return { ...local, hosted: { state: observed.state, ...("observed_at" in observed ? { observed_at: observed.observed_at } : {}),
      ...("pull_requests" in observed && observed.pull_requests ? { observed_pull_requests: observed.pull_requests.length } : {}) } };
  } finally {
    timeout.abort();
  }
}
