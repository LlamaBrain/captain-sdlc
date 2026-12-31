import { createHash } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { parseDocument } from "yaml";
import type { HostedRepository } from "./hosted-squash.js";

export type DraftWriteInput = {
  repository: HostedRepository; sourceRef: string; targetRef: string;
  sourceHead: string; targetHead: string; expectedRemoteHead: string | null;
  effect: "push" | "create" | "edit" | "comment"; pullNumber?: number;
};
export type DraftReadDeps = {
  git(args: string[]): Promise<string>;
  gh(args: string[]): Promise<string>;
  sleep?(ms: number): Promise<void>;
};
export type DraftBaseline = {
  binding: string; since: string; runs: number[]; attempts?: Record<string,number>; existingPull?: number; tree: string; workflows: string[]; marked: boolean;
};
export type DraftReadback = {
  sourceHead: string; targetHead: string; tree: string; draft: boolean | null;
  pullNumber?: number; url?: string; runIds: number[]; verified: boolean;
};
function check(value: unknown, message = "Incomplete GitHub draft visibility"): asserts value {
  if (!value) throw Error(message);
}
const oid = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{40}$/.test(value);
const id = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) > 0;
const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const binding = (input: DraftWriteInput) => createHash("sha256").update(JSON.stringify([
  input.repository.id, input.repository.fullName, input.sourceRef, input.targetRef, input.sourceHead,
  input.targetHead, input.expectedRemoteHead, input.effect, input.pullNumber ?? null
])).digest("hex");
function branch(ref: string) {
  check(/^refs\/heads\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*$/.test(ref) &&
    !ref.includes("..") && !ref.includes("/.") && !ref.endsWith(".lock"), "Invalid draft branch");
  return ref.slice(11);
}
function reader(input: DraftWriteInput, deps: DraftReadDeps) {
  const { repository, sourceHead, targetHead, expectedRemoteHead, sourceRef, targetRef, effect } = input;
  check(id(repository.id) && /^[\w.-]+\/[\w.-]+$/.test(repository.fullName) &&
    repository.fullName.split("/").every(s => !/^\.+$/.test(s)) && oid(sourceHead) && oid(targetHead) &&
    (expectedRemoteHead === null || oid(expectedRemoteHead)) && branch(sourceRef) !== branch(targetRef) &&
    ["push", "create", "edit", "comment"].includes(effect), "Invalid draft pin");
  return async (path: string) => JSON.parse(await deps.gh(["api", "repos/" + repository.fullName + path]));
}

// Unknown patterns are potential matches. Never conclude that a path filter, if condition,
// job exclusion or missing job is evidence that a workflow will not start.
function strings(value: unknown): string[] {
  const list = typeof value === "string" ? [value] : value;
  check(Array.isArray(list) && list.length > 0 && list.every(s => typeof s === "string" && s.length));
  return list;
}
export function draftEvents(text: string) {
  const doc = parseDocument(text, { version: "1.2", uniqueKeys: true });
  check(!doc.errors.length && !doc.warnings.length, "Unknown workflow YAML");
  const data = doc.toJS({ maxAliasCount: 0, mapAsMap: false });
  check(object(data) && Object.hasOwn(data, "on") && !Object.hasOwn(data, "<<"), "Unknown workflow triggers");
  const on = data.on;
  const events: Record<string, unknown> = object(on) ? on : Object.fromEntries(strings(on).map(name => [name, null]));
  check(Object.keys(events).length && !Object.hasOwn(events, "<<"));
  return Object.entries(events).map(([event, config]) => {
    check(/^[a-z][a-z_]*$/.test(event) && (config === null || object(config)));
    const filters = config ?? {};
    check(!Object.hasOwn(filters, "<<"));
    return { event, filters };
  });
}

export function possibleDraftEvent(event: string, filters: Record<string, unknown>, ref: string, action?: string) {
  if (action && filters.types !== undefined && !strings(filters.types).includes(action)) return false;
  if (action === "edited" && filters.types === undefined) return false;
  if (event === "push" && (filters.tags || filters["tags-ignore"]) &&
      !filters.branches && !filters["branches-ignore"]) return false;
  if (filters.branches !== undefined) {
    const names = strings(filters.branches);
    if (names.every(n => /^[\w./-]+$/.test(n)) && !names.includes(ref)) return false;
  }
  if (filters["branches-ignore"] !== undefined && strings(filters["branches-ignore"]).includes(ref)) return false;
  return true;
}

export async function draftDefinitions(deps: DraftReadDeps, heads: Set<string>) {
  const found = new Map<string, { path: string; blob: string; text: string }>();
  for (const head of heads) {
    check(oid(head));
    const files = await deps.git(["ls-tree", "--full-tree", "-r", "-z", head, "--", ".github/workflows"]);
    for (const row of files.split("\0").filter(Boolean)) {
      const match = /^100644 blob ([a-f0-9]{40})\t(\.github\/workflows\/[^\0\r\n]+)$/.exec(row);
      check(match, "Unsupported workflow entry");
      const [, blob, path] = match;
      if (!/\.ya?ml$/i.test(path) || path.slice(18).includes("/")) continue;
      const key = path + "@" + blob;
      if (!found.has(key)) {
        const text = await deps.git(["cat-file", "blob", blob]);
        check(text && text.length <= 1_000_000, "Unreadable workflow " + path);
        found.set(key, { path, blob, text });
      }
    }
  }
  return [...found.values()];
}

function matchingEvents(input: DraftWriteInput, definitions: Awaited<ReturnType<typeof draftDefinitions>>, existing: boolean) {
  const { effect, expectedRemoteHead } = input;
  const applicable = new Map<string, string>();
  if (effect === "push") {
    applicable.set("push", "");
    if (!expectedRemoteHead) applicable.set("create", "");
  }
  if (effect === "comment") applicable.set("issue_comment", "created");
  else if (effect !== "push" || existing) {
    const action = effect === "edit" ? "edited" : effect === "push" && existing ? "synchronize" : "opened";
    applicable.set("pull_request", action);
    applicable.set("pull_request_target", action);
  }
  const matches: string[] = [];
  for (const { path, text } of definitions) {
    for (const { event, filters } of draftEvents(text)) {
      if (!applicable.has(event)) continue;
      const ref = branch(event === "push" ? input.sourceRef : input.targetRef);
      if (event !== "create" && !possibleDraftEvent(event, filters, ref, applicable.get(event))) continue;
      const reason = path + " on " + event + " for " + input.sourceRef + " to " + input.targetRef;
      check(event === "push" || event === "pull_request", "Unsuppressible " + reason);
      matches.push(reason);
    }
  }
  return matches;
}

// Assess the staged tree before creating a commit. Publication independently repeats the live checks.
export async function planDraftCommit(input: DraftWriteInput, deps: DraftReadDeps): Promise<"suppress" | "no-match"> {
  const get = reader(input, deps);
  const repo = await get("");
  check(repo?.id === input.repository.id && repo.full_name === input.repository.fullName &&
    typeof repo.default_branch === "string" && branch(input.sourceRef) !== repo.default_branch, "Repository changed");
  const main = await get("/branches/" + encodeURIComponent(repo.default_branch));
  check(main?.name === repo.default_branch && oid(main.commit?.sha));
  const heads = new Set<string>([main.commit.sha, input.targetHead, input.sourceHead]);
  if (input.expectedRemoteHead) heads.add(input.expectedRemoteHead);
  const definitions = await draftDefinitions(deps, heads);
  const existing = !!input.pullNumber;
  const matches = matchingEvents({ ...input, effect: "push" }, definitions, existing);
  if (!existing) matches.push(...matchingEvents({ ...input, effect: "create" }, definitions, false));
  return matches.length ? "suppress" : "no-match";
}

// Enumerate the complete repository time window. Do not filter by the source SHA or
// conclusion. PR merge commits, skipped runs and delayed deliveries count too.
async function runs(get: ReturnType<typeof reader>, since: string) {
  const value = await get("/actions/runs?per_page=100&created=" + encodeURIComponent(">=" + since));
  check(Array.isArray(value?.workflow_runs) && value.total_count === value.workflow_runs.length &&
    value.total_count < 100, "Incomplete Actions run history");
  return value.workflow_runs.map((r: unknown) => {
    check(object(r) && id(r.id) && typeof r.event === "string" && typeof r.status === "string" && oid(r.head_sha));
    return r;
  }) as Record<string, unknown>[];
}

async function references(input: DraftWriteInput, get: ReturnType<typeof reader>, after: boolean) {
  const { repository, sourceRef, targetRef, sourceHead, targetHead, expectedRemoteHead, effect, pullNumber } = input;
  const source = branch(sourceRef), target = branch(targetRef);
  const pinned = after || effect !== "push" ? sourceHead : expectedRemoteHead;
  const refs = await get("/git/matching-refs/heads/" + encodeURIComponent(source));
  check(Array.isArray(refs) && refs.length < 100 && refs.every(r => typeof r?.ref === "string"));
  const match = refs.filter(r => r.ref === sourceRef);
  check(pinned ? match.length === 1 && match[0].object?.sha === pinned : match.length === 0,
    "Draft source moved");
  const dest = await get("/branches/" + encodeURIComponent(target));
  check(dest?.name === target && dest.commit?.sha === targetHead, "Draft base moved");
  const pulls = await get("/pulls?state=open&per_page=100");
  check(Array.isArray(pulls) && pulls.length < 100, "Incomplete pull request inventory");
  const same = pulls.filter(p => {
    check(p?.state === "open" && id(p.number) && typeof p.head?.ref === "string" && typeof p.base?.ref === "string");
    check(p.base.ref !== source, "Draft branch is a base of another PR");
    return p.head.ref === source && p.head.repo?.id === repository.id;
  });
  check(same.length < 2, "Multiple PRs share the source branch");
  const pull = same[0];
  if (pull) {
    check(pull.base.repo?.id === repository.id && pull.base.ref === target && pull.base.sha === targetHead &&
      pull.head.sha === pinned && pull.draft === true &&
      pull.html_url === "https://github.com/" + repository.fullName + "/pull/" + pull.number &&
      (!pullNumber || pullNumber === pull.number) && (after || effect !== "create"),
      "Wrong, duplicate or non-draft PR");
  } else check(!pullNumber && (effect === "push" || (!after && effect === "create")), "Expected draft is missing");
  return pull as { number: number; html_url: string } | undefined;
}

export async function beforeDraftWrite(input: DraftWriteInput, deps: DraftReadDeps): Promise<DraftBaseline> {
  const get = reader(input, deps);
  const { repository, sourceRef, targetRef, sourceHead, targetHead, expectedRemoteHead, effect } = input;
  const repo = await get("");
  check(repo?.id === repository.id && repo.full_name === repository.fullName &&
    typeof repo.default_branch === "string" && branch(sourceRef) !== repo.default_branch, "Repository changed");
  const main = await get("/branches/" + encodeURIComponent(repo.default_branch));
  check(main?.name === repo.default_branch && oid(main.commit?.sha));
  const hashes = new Set<string>([main.commit.sha, targetHead, sourceHead]);
  if (expectedRemoteHead) hashes.add(expectedRemoteHead);
  const definitions = await draftDefinitions(deps, hashes);
  const inventory = await get("/actions/workflows?per_page=100");
  check(Array.isArray(inventory?.workflows) && inventory.total_count === inventory.workflows.length &&
    inventory.total_count < 100 && inventory.workflows.every((w: { state: string; path: string }) =>
      w.state === "active" ? definitions.some(def => def.path === w.path) : /^disabled_/.test(w.state)),
    "Unknown Actions workflow coverage");
  const tree = (await deps.git(["rev-parse", "--verify", sourceHead + "^{tree}"])).trim();
  check(oid(tree));
  const message = await deps.git(["show", "-s", "--format=%B", sourceHead]);
  check(message.trim(), "Missing outgoing commit message");
  const marked = message.includes("[skip ci]");
  if (effect === "push") {
    const parent = expectedRemoteHead ?? targetHead;
    if (expectedRemoteHead) check((await deps.git(["merge-base", parent, sourceHead])).trim() === parent, "Non-fast-forward push");
    const revisions = (await deps.git(["rev-list", "--max-count=101", sourceHead, "^" + parent])).trim().split(/\s+/);
    const createBase = expectedRemoteHead === null && targetHead === sourceHead;
    check(createBase ? revisions.length === 1 && !revisions[0] :
      revisions[0] === sourceHead && revisions.length <= 100 && revisions.every(oid), "Unknown outgoing range");
  }
  for (const ref of [sourceRef, targetRef]) {
    const rules = await get("/rules/branches/" + encodeURIComponent(branch(ref)));
    check(Array.isArray(rules) && rules.every(rule =>
      ["deletion", "non_fast_forward", "required_status_checks", "required_signatures", "pull_request"].includes(rule?.type)),
      "Unknown or restrictive publication rule on " + ref);
    if (ref === sourceRef && effect === "push") check(!rules.some(r => !["deletion", "non_fast_forward"].includes(r.type)),
      "Protected draft source");
  }
  if (effect === "push" && expectedRemoteHead) {
    const current = await get("/branches/" + encodeURIComponent(branch(sourceRef)));
    check(current?.protected === false && current.commit?.sha === expectedRemoteHead, "Protected or changed source");
  }
  const pull = await references(input, get, false);
  const needed = matchingEvents(input, definitions, Boolean(pull));
  check(!needed.length || marked, "Draft head needs [skip ci] for " + needed.join(", "));
  const since = new Date(Date.now() - 120_000).toISOString();
  const before = await runs(get, since);
  return { binding: binding(input), since, ...(pull ? { existingPull: pull.number } : {}), runs: before.map(r => Number(r.id)),
    attempts: Object.fromEntries(before.map(r => {
      check(id(r.run_attempt), "Unknown run attempt " + r.id);
      return [String(r.id), Number(r.run_attempt)];
    })), tree, marked, workflows: needed };
}

export async function afterDraftWrite(input: DraftWriteInput, deps: DraftReadDeps, baseline: DraftBaseline): Promise<DraftReadback> {
  check(baseline.binding === binding(input) && oid(baseline.tree) && baseline.runs.every(id) &&
    Number.isFinite(Date.parse(baseline.since)), "Draft operation binding changed");
  const get = reader(input, deps);
  const source = branch(input.sourceRef);
  const initial = await references(input, get, true);
  const number = initial?.number;
  if (input.effect !== "create") check(number === baseline.existingPull, "Draft changed after the write");
  const started = Date.now();
  for (const elapsed of [0, 5000, 20000, 60000]) {
    if (elapsed) await (deps.sleep ?? wait)(Math.max(0, started + elapsed - Date.now()));
    const found = await runs(get, baseline.since);
    for (const row of found) {
      if (baseline.runs.includes(Number(row.id)) && id(row.run_attempt) &&
          row.run_attempt === baseline.attempts?.[String(row.id)]) continue;
      // Exclude unrelated runs only with affirmative ref and PR evidence.
      const related = number && Array.isArray(row.pull_requests) && row.pull_requests.some(p => p?.number === number);
      if (related || row.head_sha === input.sourceHead || row.head_branch === source ||
          !row.head_branch || !Array.isArray(row.pull_requests) || row.event === "issue_comment" ||
          row.event === "pull_request_target") throw Error("Unexpected or unresolved Actions run " + row.id);
    }
  }
  const pull = await references(input, get, true);
  check(pull?.number === number, "Draft changed during observation");
  const commit = await get("/git/commits/" + input.sourceHead);
  check(commit?.sha === input.sourceHead && commit.tree?.sha === baseline.tree, "Remote source tree mismatch");
  return { sourceHead: input.sourceHead, targetHead: input.targetHead, tree: baseline.tree,
    draft: pull ? true : null, ...(pull ? { pullNumber: pull.number, url: pull.html_url } : {}), runIds: [], verified: true };
}
