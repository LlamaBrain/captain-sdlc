import { setTimeout as delay } from "node:timers/promises";
import { incompleteRepositoryContinuity, observeRepositoryContinuity } from "./continuity-summary.js";
import { observeHostedContinuity } from "./hosted-continuity.js";
import { auditRepository } from "./repository-audit.js";
import { inventoryRecoveryRoots } from "./recovery-inventory.js";
export async function reconcileRepository(dataRoot, args, access) {
    let continuity;
    const audit = await auditRepository(dataRoot, args, { operator: access.operator, loadHosted: checkout => {
            const host = observeHostedContinuity(checkout, access.hosted === true);
            continuity = observeRepositoryContinuity(dataRoot, checkout, host).catch(incompleteRepositoryContinuity);
            return host;
        } });
    if (!audit.local_git || !audit.repository)
        return { ...audit, reconciliation: null };
    const [summary, recovery] = await Promise.all([
        continuity,
        access.recoveryRoots?.length ? inventoryRecoveryRoots(access.recoveryRoots, audit.repository.common_git_dir) : undefined,
    ]);
    const reconciliation = summary && { ...summary,
        ...(summary.coverage === "incomplete" || audit.inventory_coverage.pending_tasks !== "complete" ? { task_count: null } : {}),
        ...(audit.inventory_coverage.pending_tasks === "unavailable" ? { tasks: null } : {}),
        ...(summary.coverage === "incomplete" || audit.inventory_coverage.git !== "complete" ? { legacy_branch_count: null } : {}),
    };
    return { ...audit, reconciliation: reconciliation ?? null, ...(recovery ? { recovery_inventory: recovery } : {}) };
}
export async function observeStartupContinuity(dataRoot, checkout) {
    const timeout = new AbortController();
    const host = observeHostedContinuity(checkout, process.env.CAPTAIN_RECONCILIATION_HOSTED === "1")
        .catch(() => ({ state: "unavailable" }));
    const boundedHost = Promise.race([host, delay(1_500, { state: "unavailable" }, { signal: timeout.signal, ref: false })]);
    try {
        const [local, observed] = await Promise.all([
            observeRepositoryContinuity(dataRoot, checkout, boundedHost).catch(incompleteRepositoryContinuity),
            boundedHost,
        ]);
        return { ...local, hosted: { state: observed.state, ...("observed_at" in observed ? { observed_at: observed.observed_at } : {}),
                ...("pull_requests" in observed && observed.pull_requests ? { observed_pull_requests: observed.pull_requests.length } : {}) } };
    }
    finally {
        timeout.abort();
    }
}
