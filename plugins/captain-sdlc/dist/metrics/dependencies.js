import { observationKey } from "./contract.js";
export function validParents(timed, lookup, diagnostic) {
    const parents = new Map();
    for (const node of timed) {
        if (!node.span.parentId || node.span.timingRole === "envelope")
            continue;
        const parent = lookup.get(observationKey(node.span, node.span.parentId));
        if (!parent || parent === node) {
            diagnostic("missing-or-invalid-parent", node.span.evidence.id);
            continue;
        }
        if (parent.span.timingRole === "envelope" || parent.span.flowId !== node.span.flowId)
            continue;
        if (node.interval && parent.interval) {
            if (node.interval[0] < parent.interval[0] || node.interval[1] > parent.interval[1]) {
                diagnostic("child-outside-parent", node.span.evidence.id);
                continue;
            }
        }
        else if (node.span.activity !== parent.span.activity || node.elapsed === undefined || parent.elapsed === undefined) {
            continue;
        }
        else if (node.elapsed > parent.elapsed) {
            diagnostic("child-exceeds-parent", node.span.evidence.id);
            continue;
        }
        parents.set(node.key, parent.key);
    }
    const visited = new Set();
    for (const key of parents.keys()) {
        const chain = new Set();
        let current = key;
        while (current && !visited.has(current) && !chain.has(current)) {
            chain.add(current);
            current = parents.get(current);
        }
        if (current && chain.has(current)) {
            diagnostic("cyclic-parents", lookup.get(current)?.span.evidence.id);
            while (parents.has(current)) {
                const next = parents.get(current);
                parents.delete(current);
                current = next;
            }
        }
        for (const entry of chain)
            visited.add(entry);
    }
    return parents;
}
export function dependencyTime(timed, lookup, diagnostic) {
    const edges = new Map();
    const indegree = new Map(timed.map(value => [value.key, 0]));
    for (const node of timed) {
        const keys = new Set([
            ...((node.span.dependsOn ?? []).map(id => observationKey(node.span, id))),
            ...((node.span.dependencyRefs ?? []).map(ref => observationKey(node.span, ref.id, ref.producer))),
        ]);
        for (const key of keys) {
            const dependency = lookup.get(key);
            if (!dependency?.interval || !node.interval || dependency === node || dependency.interval[1] > node.interval[0]
                || dependency.span.confidence === "estimated" || node.span.confidence === "estimated") {
                diagnostic("unverified-dependency", node.span.evidence.id);
                continue;
            }
            const next = edges.get(dependency.key) ?? [];
            next.push(node.key);
            edges.set(dependency.key, next);
            indegree.set(node.key, indegree.get(node.key) + 1);
        }
    }
    const queue = timed.filter(node => indegree.get(node.key) === 0);
    const longest = new Map();
    let observed = null;
    for (let index = 0; index < queue.length; index++) {
        const node = queue[index];
        const blocked = node.span.activity === "waiting" && node.span.outcome === "blocked" ? node.elapsed ?? 0 : 0;
        const chain = (longest.get(node.key) ?? 0) + blocked;
        for (const next of edges.get(node.key) ?? []) {
            observed = Math.max(observed ?? 0, chain);
            longest.set(next, Math.max(longest.get(next) ?? 0, chain));
            const pending = indegree.get(next) - 1;
            indegree.set(next, pending);
            if (!pending)
                queue.push(lookup.get(next));
        }
    }
    if (queue.length !== timed.length)
        diagnostic("cyclic-dependencies");
    // A global critical path needs complete causal evidence through completion.
    return { blockedCriticalPathMs: null, observedBlockedDependencyChainMs: observed };
}
