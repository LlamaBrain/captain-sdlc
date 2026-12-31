import { advanceReadiness, type ReadyBinding, type ReadyEffect, type ReadyKey, type ReadyObservation } from "./draft-readiness.js";
import { loadHostedReadyObservation, type ReadyEvidenceProvider, type ReadyRunSelector } from "./draft-ready-policy.js";

type Selection = {
  key: ReadyKey; run: ReadyRunSelector; mergeId: string; mergeRevision: number;
  sourceRef: string; targetRef: string; publishedHead: string; base: string; finalHead: string;
};
type Consumer = {
  provider?: ReadyEvidenceProvider;
  inspectLocal(): Promise<boolean>;
  observeGitHub(verified: ReadyObservation): Promise<ReadyObservation>;
  apply(binding: ReadyBinding, effect: ReadyEffect, observed: ReadyObservation, authorize: () => Promise<boolean>): Promise<void>;
};
const held = (reason: string) => ({ state: "blocked" as const, reason, merge: false as const });
class NotReady extends Error {}

/** Connect the signed Prep to independent host grants, current observations and durable claims.
 * This interface is process-local. Nothing in the tool request can supply evidence or methods. */
export async function driveReadyDraft(data: string, selection: Selection, host: Consumer) {
  const { run, key, mergeId, mergeRevision, sourceRef, targetRef, publishedHead, base, finalHead } = selection;
  const provider = host.provider;
  if (!provider) return held("Missing authenticated grant and independent review provider.");
  const scoped: ReadyEvidenceProvider = {
    async grant(id) {
      const grant = await provider.grant(id);
      if (grant?.policy.mergeId === mergeId && grant.policy.mergeRevision === mergeRevision) return grant;
    },
    review: id => provider.review(id),
  };
  let last: ReadyObservation | undefined;
  async function observe() {
    const loaded = await loadHostedReadyObservation(data, run, key, scoped);
    if (loaded.status !== "ready") throw new NotReady(loaded.reason);
    const b = loaded.observation.binding;
    if (b.sourceRef !== sourceRef || b.targetRef !== targetRef || b.sourceHead !== publishedHead ||
        b.base !== base || b.finalHead !== finalHead || !await host.inspectLocal())
      throw new NotReady("Signed draft, owner or Prep inputs changed.");
    const live = await host.observeGitHub(loaded.observation);
    if (JSON.stringify(live.binding) !== JSON.stringify(b)) throw new NotReady("Observed draft identity changed.");
    last = live;
    return live;
  }
  try {
    return await advanceReadiness(data, {
      observe,
      async apply(binding, effect) {
        const observed = last;
        if (!observed || JSON.stringify(binding) !== JSON.stringify(observed.binding)) throw new NotReady("Missing draft selection");
        const snapshot = JSON.stringify(observed);
        const authorize = async () => snapshot === JSON.stringify(await observe());
        if (!await authorize()) throw new NotReady("Authority changed before the hosted effect");
        await host.apply(binding, effect, observed, authorize);
      },
    }, key);
  } catch (error) {
    return held(error instanceof NotReady ? error.message :
      error instanceof Error && error.message.startsWith("Readiness unverified:") ? error.message :
      "Readiness evidence is unavailable. Reconcile the signed draft before continuing.");
  }
}
