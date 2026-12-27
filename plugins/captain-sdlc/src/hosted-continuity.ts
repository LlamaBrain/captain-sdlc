import { createGitHubHostTransport, type GitHubRepositoryObservation } from "./github-host-transport.js";
import type { RepositoryHostedSnapshot } from "./repository-audit.js";
import { git, withReadOnlyGit } from "./workspace.js";

const recognizedRemote = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100})$/i;
const maximumCachedRepositories = 64;
const freshnessMs = 30_000;
type Cached = { requested: number; successful?: RepositoryHostedSnapshot; pending?: Promise<RepositoryHostedSnapshot>; result?: RepositoryHostedSnapshot };

export function makeHostedContinuityObserver(read: (fullName: string) => Promise<GitHubRepositoryObservation>, now = Date.now) {
  const cache = new Map<string, Cached>();
  return async (fullName: string): Promise<RepositoryHostedSnapshot> => {
    const key = fullName.toLowerCase();
    const current = cache.get(key);
    if (current?.pending) return current.pending;
    const requested = now();
    if (current?.result && requested - current.requested < freshnessMs) return current.result;
    const entry: Cached = { requested, successful: current?.successful };
    if (cache.size >= maximumCachedRepositories && !current) {
      const oldest = cache.keys().next().value;
      if (oldest) cache.delete(oldest);
    }
    entry.pending = (async (): Promise<RepositoryHostedSnapshot> => {
      try {
        const result = await Promise.resolve().then(() => read(fullName));
        if (!result.complete && entry.successful) {
          entry.result = { ...entry.successful, state: "stale" };
          return entry.result;
        }
        const snapshot: RepositoryHostedSnapshot = { state: result.complete ? "verified" : "partial",
          repository: result.repository, observed_at: new Date(now()).toISOString(), branches: result.branches,
          pull_requests: result.pulls.map(pull => ({ number: pull.number, state: pull.state, draft: pull.draft,
            source_repository_id: pull.source.repository?.id ?? null, source_ref: pull.source.ref,
            source_head: pull.source.head, target_ref: pull.target.ref, target_head: pull.target.head,
            ...(pull.landed ? { integrated_head: pull.landed } : {}) })) };
        if (result.complete) entry.successful = snapshot;
        entry.result = snapshot;
        return snapshot;
      } catch {
        entry.result = entry.successful ? { ...entry.successful, state: "stale" } : { state: "unavailable" };
        return entry.result;
      } finally {
        entry.pending = undefined;
      }
    })();
    cache.set(key, entry);
    return entry.pending;
  };
}

const host = createGitHubHostTransport();
const observe = makeHostedContinuityObserver(name => host.observeRepository(name));

export async function observeHostedContinuity(checkout: string, enabled: boolean): Promise<RepositoryHostedSnapshot> {
  if (!enabled) return { state: "offline" };
  const remote = await withReadOnlyGit(() => git(["--no-optional-locks", "config", "--local", "--get-all", "remote.origin.url"], checkout))
    .catch(() => "");
  const match = recognizedRemote.exec(remote.replace(/\.git$/i, ""));
  return match ? observe(match[1]) : { state: "unavailable" };
}
