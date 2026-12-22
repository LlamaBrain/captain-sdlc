import type { ChildProcessByStdio } from "node:child_process";
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";

export interface ExactTopicRef {
  ref: string;
  expectedHead: string;
}

export type TopicRefLocation = "local" | "remote";

export interface TopicRefAuthority {
  integrationVerified: boolean;
  allowed: boolean;
  detail?: string;
}

/** Recheck signed integration, policy, leases and dependent refs at the given exact binding. */
export type AuthorizeTopicRefRetirement = (
  location: TopicRefLocation, selection: Readonly<ExactTopicRef>,
) => Promise<TopicRefAuthority>;

/** Both Git capabilities must be bound to the same retained checkout and safe configuration. */
export interface TopicRefGit {
  run(args: string[]): Promise<string>;
  start(args: string[]): ChildProcessByStdio<Writable, Readable, Readable | null>;
}

export interface ExactRemoteDeletion {
  lease: `--force-with-lease=${string}`;
  refspec: `:${string}`;
}

/** Binds both actions to the same authenticated, approved remote. */
export interface TopicRefRemote {
  readHead(ref: string): Promise<string | null>;
  /** Run git push with the explicit lease and deletion refspec, through the bound host. */
  deleteWithLease(command: ExactRemoteDeletion): Promise<void>;
}

export type TopicRefBlocker =
  | "protected-ref" | "integration-unverified" | "authority-blocked" | "authority-unavailable"
  | "checked-out" | "symbolic-ref" | "head-changed" | "ref-unverified"
  | "deletion-refused" | "deletion-unverified";

export type TopicRefRetirementResult = (
  { state: "retired" | "already-absent" } |
  { state: "blocked"; reason: TopicRefBlocker; observedHead?: string; detail?: string }
) & ExactTopicRef & { location: TopicRefLocation };

type Observation = { head: string | null; blocker?: "checked-out" | "symbolic-ref" };
type Preflight = () => Promise<TopicRefRetirementResult | undefined>;

const oidPattern = /^(?!0+$)(?:[a-f0-9]{40}|[a-f0-9]{64})$/;

function validatedSelection(selection: ExactTopicRef): Readonly<ExactTopicRef> {
  const { ref, expectedHead } = selection;
  if (typeof ref !== "string" || !ref.startsWith("refs/heads/") || ref.length > 1024 ||
      ref.includes("..") || ref.endsWith(".") || !ref.slice("refs/heads/".length).split("/").every(part =>
        /^[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(part) && !part.endsWith(".lock"))) {
    throw new Error("Topic retirement requires an exact valid branch ref");
  }
  if (typeof expectedHead !== "string" || !oidPattern.test(expectedHead)) {
    throw new Error("Topic retirement requires an exact nonzero expected OID");
  }
  return Object.freeze({ ref, expectedHead });
}

async function retireTopicRef(
  location: TopicRefLocation, supplied: ExactTopicRef, authorize: AuthorizeTopicRefRetirement,
  observe: (ref: string) => Promise<Observation>,
  remove: (selection: Readonly<ExactTopicRef>, recheck: Preflight) => Promise<void | TopicRefRetirementResult>,
): Promise<TopicRefRetirementResult> {
  const selection = validatedSelection(supplied);
  const { ref, expectedHead } = selection;
  const identity = { location, ...selection };
  const blocked = (reason: TopicRefBlocker, values?: { observedHead?: string; detail?: string }): TopicRefRetirementResult =>
    ({ ...identity, state: "blocked", reason, ...values });
  if (/^refs\/heads\/(?:main|dev)$/i.test(ref)) return blocked("protected-ref");

  const authorityBlock = async (): Promise<TopicRefRetirementResult | undefined> => {
    let authority: TopicRefAuthority;
    try {
      authority = await authorize(location, selection);
    } catch {
      return blocked("authority-unavailable");
    }
    if (authority?.integrationVerified !== true) return blocked("integration-unverified");
    if (authority?.allowed !== true) return blocked("authority-blocked", { detail: authority.detail });
  };

  const verifiedObservation = async (): Promise<Observation | undefined> => {
    try {
      const result = await observe(ref);
      if (result.head === null || oidPattern.test(result.head)) return result;
    } catch {
      return undefined;
    }
  };

  const preflight = async (): Promise<TopicRefRetirementResult | undefined> => {
    const denial = await authorityBlock();
    if (denial) return denial;
    const current = await verifiedObservation();
    if (!current) return blocked("ref-unverified");
    if (current.blocker) return blocked(current.blocker);
    if (current.head === null) return { ...identity, state: "already-absent" };
    if (current.head !== expectedHead) return blocked("head-changed", { observedHead: current.head });
  };

  const initial = await preflight();
  if (initial) return initial;
  // Fresh authority and independent ref observation immediately precede the CAS.
  const beforeWrite = await preflight();
  if (beforeWrite) return beforeWrite;
  let acknowledged = false;
  try {
    const blockedWhilePrepared = await remove(selection, preflight);
    if (blockedWhilePrepared) return blockedWhilePrepared;
    acknowledged = true;
  } catch {
    // A transport can lose an acknowledgement after Git has applied the update.
    // Keep the original obligation and verify once without repeating deletion.
  }
  const after = await verifiedObservation();
  if (!after) return blocked("deletion-unverified");
  if (after.blocker) return blocked(after.blocker);
  if (after.head === null) return { ...identity, state: acknowledged ? "retired" : "already-absent" };
  if (after.head !== expectedHead) return blocked("head-changed", { observedHead: after.head });
  return blocked(acknowledged ? "deletion-unverified" : "deletion-refused", { observedHead: after.head });
}

async function deleteLocalRef(
  git: TopicRefGit, { ref, expectedHead }: Readonly<ExactTopicRef>, recheck: Preflight,
): Promise<TopicRefRetirementResult | undefined> {
  const child = git.start(["update-ref", "--stdin"]);
  const completed = new Promise<number | null>(resolve => {
    child.once("close", resolve);
    child.once("error", () => resolve(null));
  });
  const replies = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const lines = replies[Symbol.asyncIterator]();
  child.stdin.on("error", () => {});
  child.stderr?.resume();
  const send = async (message: string, expectedReply: string) => {
    await new Promise<void>((resolve, reject) => {
      child.stdin.write(message + "\n", error => error ? reject(error) : resolve());
    });
    const reply = await lines.next();
    if (reply.done || reply.value !== expectedReply) throw new Error("Git reference transaction refused an exact update");
  };

  try {
    await send("start", "start: ok");
    await send(`option no-deref\ndelete ${ref} ${expectedHead}\nprepare`, "prepare: ok");
    // Git now holds the ref lock. Read its current topology and confirm
    // continuing authorization before committing the prepared deletion.
    const blockedWhilePrepared = await recheck();
    const action = blockedWhilePrepared ? "abort" : "commit";
    await send(action, action + ": ok");
    child.stdin.end();
    if (await completed !== 0) throw new Error("Git did not confirm the reference transaction");
    return blockedWhilePrepared;
  } finally {
    // EOF aborts any still-prepared transaction without direct lock-file edits.
    child.stdin.end();
    await completed;
    replies.close();
  }
}

export function retireLocalTopicRef(
  selection: ExactTopicRef, authorize: AuthorizeTopicRefRetirement, git: TopicRefGit,
): Promise<TopicRefRetirementResult> {
  return retireTopicRef("local", selection, authorize, async ref => {
    const paths = await git.run(["worktree", "list", "--porcelain", "-z"]);
    if (!paths.startsWith("worktree ") || !paths.endsWith("\0")) throw new Error("Invalid Git worktree inventory");
    if (paths.split("\0").some(field => field.toLowerCase() === "branch " + ref.toLowerCase())) {
      return { head: null, blocker: "checked-out" };
    }
    const raw = await git.run(["for-each-ref", "--format=%(refname)%00%(objectname)%00%(symref)", "--", ref]);
    for (const record of raw.split(/\r?\n/).filter(Boolean)) {
      const [name, head, symbolic, ...unexpected] = record.split("\0");
      if (name !== ref) continue;
      if (symbolic) return { head: null, blocker: "symbolic-ref" };
      if (unexpected.length || !head || symbolic === undefined) throw new Error("Invalid exact Git ref");
      return { head };
    }
    // A broken symbolic ref can be omitted from for-each-ref.
    try {
      if (await git.run(["symbolic-ref", "--quiet", "--no-recurse", ref])) return { head: null, blocker: "symbolic-ref" };
    } catch (error) {
      if (!error || typeof error !== "object") throw error;
      const status = "status" in error ? error.status : "code" in error ? error.code : undefined;
      if (status !== 1 && status !== 128) throw error;
    }
    return { head: null };
  }, (exact, recheck) => deleteLocalRef(git, exact, recheck));
}

export function retireRemoteTopicRef(
  selection: ExactTopicRef, authorize: AuthorizeTopicRefRetirement, remote: TopicRefRemote,
): Promise<TopicRefRetirementResult> {
  return retireTopicRef("remote", selection, authorize, async ref => ({ head: await remote.readHead(ref) }),
    ({ ref, expectedHead }) => remote.deleteWithLease({
      lease: `--force-with-lease=${ref}:${expectedHead}`, refspec: `:${ref}`,
    }));
}
