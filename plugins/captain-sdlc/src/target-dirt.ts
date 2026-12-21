import { createHash } from "node:crypto";
import { lstat, open } from "node:fs/promises";
import path from "node:path";
import { bookkeepingCaptured, bookkeepingPathAllowed, bookkeepingTextAllowed } from "./bookkeeping.js";
import type { ExpectedFinalizationSnapshot } from "./bookkeeping-finalization.js";
import { assertWorktreeBinding, bookkeepingBlobAllowed, gitRaw, loadCommittedBookkeepingPolicy, readOnlyWorktreeStatus, withReadOnlyGit } from "./workspace.js";

type Binding = Awaited<ReturnType<typeof assertWorktreeBinding>>;
type Change = {
  path: string;
  index_status: string;
  worktree_status: string;
  staged: boolean;
  unstaged: boolean;
  untracked: boolean;
};
type PolicyState = "not_applicable" | "opted_in" | "not_opted_in" | "unavailable";
type Eligibility = "eligible" | "outside_rules" | "unsafe_content_or_mode" | "policy_unavailable";
type Entry = { mode: string; oid: string };
type WorkingFile = { state: "regular" | "absent" | "unsupported" | "unreadable"; working_sha256: string | null; text?: string };
type NotebookSnapshot = { headEntry: Entry | null; indexEntries: (Entry & { stage: string })[]; working: WorkingFile };
type NoteObservation = { key: string; noteId: string; transport?: string; time?: string };
type NotebookDisposition = {
  state: "operator_decision_required" | "blocked";
  tool: "captain_finalize_bookkeeping" | null;
  worktree: string;
  branch: string;
  expected_files: ExpectedFinalizationSnapshot["files"];
  expected_snapshot: ExpectedFinalizationSnapshot;
  requirements: string[];
  effect: string;
};

const notebook = ".captain-sdlc/notebook/";
const maxNotebookBytes = 1024 * 1024;
const operationMarkers = ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "REBASE_HEAD", "BISECT_START", "BISECT_LOG", "rebase-merge", "rebase-apply", "sequencer", "index.lock"];
const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

function changes(raw: string): Change[] {
  return raw.split("\0").filter(Boolean).map(row => {
    const [index_status, worktree_status] = row;
    const untracked = index_status === "?" && worktree_status === "?";
    return {
      path: row.slice(3), index_status, worktree_status, untracked,
      staged: !untracked && index_status !== " ", unstaged: !untracked && worktree_status !== " ",
    };
  }).sort((left, right) => left.path.localeCompare(right.path));
}

async function gitOperations(gitDir: string) {
  const indicators = await Promise.all(operationMarkers.map(async marker => {
    try {
      await lstat(path.join(gitDir, marker));
      return { marker, state: "present" } as const;
    } catch (error) {
      return { marker, state: (error as NodeJS.ErrnoException).code === "ENOENT" ? "absent" : "inaccessible" } as const;
    }
  }));
  return {
    git_operations: indicators.filter(item => item.state === "present").map(item => item.marker),
    git_operation_coverage: indicators.some(item => item.state === "inaccessible") ? "inaccessible" : "observed",
  } as const;
}

/** Git status, bound notebook evidence, and a single scoped action for the destination. */
export function inspectTargetDirt(binding: Binding) {
  return withReadOnlyGit(() => inspectBoundDirt(binding));
}

async function inspectBoundDirt(binding: Binding) {
  const { topLevel, head, branch, commonGitDir, gitDir } = binding;
  await assertWorktreeBinding(topLevel, branch, commonGitDir, head, false, gitDir);
  const [initialStatus, initialOperations] = await Promise.all([readOnlyWorktreeStatus(topLevel), gitOperations(gitDir)]);
  const dirty = changes(initialStatus.status);
  const notebookChanges = dirty.filter(change => change.path.startsWith(notebook));
  let policyState: PolicyState = "not_applicable";
  let policyPath: string | null = null;
  let rulesSha256: string | null = null;
  let commitPolicyPath: string | null = null;
  let commit: Awaited<ReturnType<typeof loadCommittedBookkeepingPolicy>>["commit"];
  if (notebookChanges.length) {
    try {
      const policy = await loadCommittedBookkeepingPolicy(topLevel, head);
      commit = policy.commit;
      commitPolicyPath = policy.commitPolicyPath ?? ".captain-sdlc/codex-policy.json";
      policyState = commit && bookkeepingCaptured(commit) ? "opted_in" : "not_opted_in";
      policyPath = commit?.bookkeeping?.path_file ?? null;
      rulesSha256 = commit?.bookkeeping?.sha256 ?? null;
    } catch {
      policyState = "unavailable";
    }
  }

  const snapshots = await Promise.all(notebookChanges.map(change => snapshot(binding, change.path)));
  const notebook_changes = await Promise.all(notebookChanges.map(async (change, offset) => {
    const { headEntry, indexEntries, working } = snapshots[offset];
    const indexEntry = indexEntries.find(entry => entry.stage === "0");
    const [headText, indexText] = await Promise.all([blobText(topLevel, headEntry), blobText(topLevel, indexEntry)]);
    let bookkeeping_eligibility: Eligibility = "policy_unavailable";
    if (policyState === "not_opted_in") bookkeeping_eligibility = "outside_rules";
    if (policyState === "opted_in" && commit) {
      if (!await bookkeepingPathAllowed(change.path, commit)) bookkeeping_eligibility = "outside_rules";
      else {
        const safeIndex = !indexEntries.length || indexEntries.length === 1 && indexText !== undefined;
        const safeHead = !headEntry || headText !== undefined;
        const safeWorking = working.state === "absent" || working.text !== undefined;
        bookkeeping_eligibility = safeIndex && safeHead && safeWorking ? "eligible" : "unsafe_content_or_mode";
      }
    }
    const indexNotes = observations(change.path, indexText);
    const changedNotes = [
      ...changedObservations(observations(change.path, headText), indexNotes),
      ...changedObservations(indexNotes, observations(change.path, working.text)),
    ];
    return {
      ...change, bookkeeping_eligibility, head_oid: headEntry?.oid ?? null,
      index_oid: indexEntry?.oid ?? null, working_sha256: working.working_sha256, working_state: working.state,
      note_ids: [...new Set(changedNotes.map(note => note.noteId))].sort(),
      provenance: {
        checkout: topLevel, head, writer: "unverified" as const, write_checkout: "unverified" as const,
        recorded_transports: fields(changedNotes, "transport"), recorded_event_times: fields(changedNotes, "time"),
        evidence_gap: "The notebook records Git content and optional writer assertions. No authenticated Notes write receipt binds these changes to a task, writer, and destination checkout.",
      },
    };
  }));

  const [finalStatus, finalOperations] = await Promise.all([readOnlyWorktreeStatus(topLevel), gitOperations(gitDir)]);
  let changed_during_inspection = JSON.stringify(initialStatus) !== JSON.stringify(finalStatus) || JSON.stringify(initialOperations) !== JSON.stringify(finalOperations);
  if (!changed_during_inspection) {
    changed_during_inspection = !await assertWorktreeBinding(topLevel, branch, commonGitDir, head, false, gitDir).then(() => true, () => false);
  }
  if (!changed_during_inspection) {
    const current = await Promise.all(notebookChanges.map(change => snapshot(binding, change.path)));
    changed_during_inspection = JSON.stringify(snapshots) !== JSON.stringify(current);
  }

  const expected_files = notebook_changes.map(({ path, index_oid, working_sha256 }) => ({ path, index_oid, working_sha256 }));
  const requirements: string[] = [];
  if (dirty.length !== notebookChanges.length) requirements.push("Resolve the other changed paths separately and inspect again.");
  if (finalStatus.uninspected.length) requirements.push("Verify paths with Git index flags or submodule content before deciding.");
  if (finalOperations.git_operations.length || finalOperations.git_operation_coverage === "inaccessible") requirements.push("Establish that the destination has no unfinished Git operation or active index lock.");
  if (notebook_changes.some(entry => entry.bookkeeping_eligibility !== "eligible")) requirements.push("Verify committed bookkeeping policy and safe text/modes for every selected file.");
  if (changed_during_inspection) requirements.push("The destination changed during inspection. Inspect it again before deciding.");
  const blocked = requirements.length !== 0;
  requirements.push("Establish ownership of the exact write or get explicit operator authorization for this bookkeeping scope. Revalidate the destination lease, HEAD, index objects and content hashes before calling the tool.");
  if (commit?.mode === "branch_driven") requirements.push("Run the bookkeeping action under the destination's captured policy with its pinned release-intent checker available.");
  const notebook_disposition: NotebookDisposition | null = notebook_changes.length ? {
    state: blocked ? "blocked" : "operator_decision_required",
    tool: blocked ? null : "captain_finalize_bookkeeping", worktree: topLevel, branch,
    expected_files, expected_snapshot: { head, branch, common_git_dir: commonGitDir, git_dir: gitDir, files: expected_files }, requirements,
    effect: "If authorized, a scoped bookkeeping commit preserves the notebook and history and advances target HEAD. Inspect the new HEAD and cleanliness before Merge Prep.",
  } : null;
  return {
    clean: !changed_during_inspection && dirty.length === 0 && finalStatus.uninspected.length === 0,
    changed_during_inspection, changes: dirty, notebook_changes, uninspected_paths: finalStatus.uninspected, ...finalOperations,
    policy: { state: policyState, head, commit_policy_path: commitPolicyPath, path_file: policyPath, rules_sha256: rulesSha256 },
    notebook_disposition,
  };
}

async function snapshot(binding: Binding, relative: string): Promise<NotebookSnapshot> {
  const { topLevel, head } = binding;
  const [tree, index, working] = await Promise.all([
    gitRaw(["--literal-pathspecs", "ls-tree", "-z", head, "--", relative], topLevel),
    gitRaw(["--literal-pathspecs", "ls-files", "--stage", "-z", "--", relative], topLevel),
    workingFile(topLevel, relative),
  ]);
  const headMatch = /^(\d+) \S+ ([0-9a-f]{40,64})\t/.exec(tree);
  const headEntry = headMatch ? { mode: headMatch[1], oid: headMatch[2] } : null;
  const indexEntries = [...index.matchAll(/(?:^|\0)(\d+) ([0-9a-f]{40,64}) (\d)\t/g)]
    .map(([, mode, oid, stage]) => ({ mode, oid, stage }));
  return { headEntry, indexEntries, working };
}

async function workingFile(root: string, relative: string): Promise<WorkingFile> {
  const unsupported = { state: "unsupported", working_sha256: null } as const;
  const segments = relative.split("/");
  if (segments.some(segment => !segment || segment === "." || segment === ".." || /[\\:\ufffd]/.test(segment))) return unsupported;
  try {
    for (let offset = 1; offset < segments.length; offset++) {
      if (!(await lstat(path.join(root, ...segments.slice(0, offset)))).isDirectory()) return unsupported;
    }
    const target = path.join(root, ...segments), before = await lstat(target);
    if (!before.isFile() || before.size > maxNotebookBytes) return unsupported;
    const file = await open(target, "r");
    try {
      const opened = await file.stat();
      if (before.dev !== opened.dev || before.ino !== opened.ino || !opened.isFile() || opened.size > maxNotebookBytes) return unsupported;
      const buffer = Buffer.alloc(opened.size + 1);
      const { bytesRead } = await file.read({ buffer });
      const after = await file.stat();
      if (bytesRead !== opened.size || after.mtimeMs !== opened.mtimeMs || after.ctimeMs !== opened.ctimeMs) return unsupported;
      const bytes = buffer.subarray(0, bytesRead);
      const safe = (process.platform === "win32" || (opened.mode & 0o111) === 0) && bookkeepingTextAllowed(bytes);
      return { state: "regular", working_sha256: sha256(bytes), ...(safe ? { text: bytes.toString("utf8") } : {}) };
    } finally {
      await file.close();
    }
  } catch (error) {
    return { state: (error as NodeJS.ErrnoException).code === "ENOENT" ? "absent" : "unreadable", working_sha256: null };
  }
}

async function blobText(worktree: string, entry: Entry | null | undefined) {
  if (!entry || entry.mode !== "100644" || !await bookkeepingBlobAllowed(worktree, entry.oid)) return undefined;
  return gitRaw(["cat-file", "blob", entry.oid], worktree);
}

function observations(relative: string, text: string | undefined): NoteObservation[] {
  if (!text?.trim()) return [];
  try {
    if (relative === `${notebook}notes.json`) {
      const parsed = JSON.parse(text);
      if (!Array.isArray(parsed?.notes)) return [];
      return parsed.notes.flatMap((note: unknown) => observation(note));
    }
    if (relative === `${notebook}history.jsonl`) {
      return text.split(/\r?\n/).filter(line => line.trim()).flatMap(line => {
        const entry = JSON.parse(line);
        return observation(entry?.note, entry?.at);
      });
    }
  } catch {
    return [];
  }
  return [];
}

function observation(value: unknown, at?: unknown): NoteObservation[] {
  if (!value || typeof value !== "object") return [];
  const note = value as { id?: unknown; source?: { transport?: unknown } };
  const noteId = note.id;
  if (typeof noteId !== "string" || noteId.length > 96 || !/^[a-z0-9]{1,24}(?:[-_][a-z0-9]{1,24})*$/i.test(noteId) || /^(?:sk|ghp|github_pat|xox[baprs])[-_]/i.test(noteId)) return [];
  const transport = note.source?.transport;
  const time = typeof at === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(at) && Number.isFinite(Date.parse(at)) ? at : undefined;
  return [{ key: JSON.stringify([value, at]), noteId, transport: transport === "mcp" || transport === "cli" ? transport : undefined, time }];
}

function changedObservations(before: NoteObservation[], after: NoteObservation[]) {
  const oldKeys = new Set(before.map(value => value.key)), newKeys = new Set(after.map(value => value.key));
  return [...before.filter(value => !newKeys.has(value.key)), ...after.filter(value => !oldKeys.has(value.key))];
}

function fields(events: NoteObservation[], key: "transport" | "time") {
  return [...new Set(events.map(event => event[key]).filter((value): value is string => value !== undefined))].sort();
}
