import { advanceReadiness } from "./draft-readiness.js";
import { loadHostedReadyObservation } from "./draft-ready-policy.js";
const held = (reason) => ({ state: "blocked", reason, merge: false });
class NotReady extends Error {
}
/** Connect the signed Prep to independent host grants, current observations and durable claims.
 * This interface is process-local. Nothing in the tool request can supply evidence or methods. */
export async function driveReadyDraft(data, selection, host) {
    const { run, key, mergeId, mergeRevision, sourceRef, targetRef, publishedHead, base, finalHead } = selection;
    const provider = host.provider;
    if (!provider)
        return held("Missing authenticated grant and independent review provider.");
    const scoped = {
        async grant(id) {
            const grant = await provider.grant(id);
            if (grant?.policy.mergeId === mergeId && grant.policy.mergeRevision === mergeRevision)
                return grant;
        },
        review: id => provider.review(id),
    };
    let last;
    async function observe() {
        const loaded = await loadHostedReadyObservation(data, run, key, scoped);
        if (loaded.status !== "ready")
            throw new NotReady(loaded.reason);
        const b = loaded.observation.binding;
        if (b.sourceRef !== sourceRef || b.targetRef !== targetRef || b.sourceHead !== publishedHead ||
            b.base !== base || b.finalHead !== finalHead || !await host.inspectLocal())
            throw new NotReady("Signed draft, owner or Prep inputs changed.");
        const live = await host.observeGitHub(loaded.observation);
        if (JSON.stringify(live.binding) !== JSON.stringify(b))
            throw new NotReady("Observed draft identity changed.");
        last = live;
        return live;
    }
    try {
        return await advanceReadiness(data, {
            observe,
            async apply(binding, effect) {
                const observed = last;
                if (!observed || JSON.stringify(binding) !== JSON.stringify(observed.binding))
                    throw new NotReady("Missing draft selection");
                const snapshot = JSON.stringify(observed);
                const authorize = async () => snapshot === JSON.stringify(await observe());
                if (!await authorize())
                    throw new NotReady("Authority changed before the hosted effect");
                await host.apply(binding, effect, observed, authorize);
            },
        }, key);
    }
    catch (error) {
        return held(error instanceof NotReady ? error.message :
            error instanceof Error && error.message.startsWith("Readiness unverified:") ? error.message :
                "Readiness evidence is unavailable. Reconcile the signed draft before continuing.");
    }
}
