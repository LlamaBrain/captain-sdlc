import type { DraftReadDeps } from "./draft-actions.js";
import type { ReadyObservation } from "./draft-readiness.js";
/** Additional remote fence for a trusted ReadyHost. No grant, policy or local proof
 * can be constructed by passing a PR number or user-supplied status to this reader. */
export declare function observeReadyGitHub(trusted: ReadyObservation, deps: DraftReadDeps): Promise<ReadyObservation>;
