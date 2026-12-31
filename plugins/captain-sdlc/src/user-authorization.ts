import { createHash } from "node:crypto";
import { readdir } from "node:fs/promises";
import path from "node:path";
import { putAuthorizedOnceExact, readAuthorized } from "./authority.js";
import { git } from "./workspace.js";

export type ExternalRetirementSelection = { source_worktree: string; source_head: string; target_worktree: string; target_branch: string;
  integrated_head: string; evidence_paths?: string[] };
export type MergeSupersessionSelection = {
  mergeId: string;
  revision: number;
  integratedHead: string;
  pullRequest?: { number: number; repository: string };
  archivedReplacement?: { archivedRef: string; archivedHead: string; replacementHead: string; historicalCommonGitDir: string; repositoryId: number };
};
export type UserAuthorization = {
  operation: "integrate-workers" | "commit" | "merge" | "supersede-merge-prep" | "external-worktree-retirement" | "publish-draft" | "publish-task-issue" |
    "link-task-project" | "publish-task-evidence" | "publish-issue-progress";
  decision: "approve" | "revoke";
  targetBranch?: string;
  quote: string;
  workerScope?: { repository: string; assignment: string };
  supersession?: MergeSupersessionSelection;
  externalRetirement?: ExternalRetirementSelection;
  draftPublicationDigest?: string;
  issuePublicationDigest?: string;
  repositoryNativeActionDigest?: string;
};
export type AuthorizationReceipt = UserAuthorization & {
  schemaVersion: 1;
  id: string;
  source: "UserPromptSubmit" | "client-adapter";
  sessionId: string;
  turnId: string;
  instructionIndex: number;
  supplementId?: string;
  intentId?: string;
  taskId?: string;
  projectRoot: string;
  commonGitDir: string;
  sourceBranch: string;
  recordedAt: string;
};
type RecordInput = { projectRoot: string; sessionId: string; turnId: string; prompt: string; intentId?: string; taskId?: string; supplementId?: string; source: AuthorizationReceipt["source"] };
export type AuthorizationQuery = { projectRoot: string; sessionId?: string; intentId?: string; operation?: UserAuthorization["operation"]; targetBranch?: string; sourceBranch?: string;
  externalRetirement?: ExternalRetirementSelection; issueProgressDigest?: string };
const guidance = "Receipts preserve the user's original authorization for the same task. Honor later revocations and the recorded operation/target; a commit receipt does not authorize push, merge, or disabling controls. Check Git hygiene, then act without asking again. Missing parser receipts do not negate authorization already present in the conversation.";
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const pathKey = (value: string) => process.platform === "win32" ? path.resolve(value).toLowerCase() : path.resolve(value);

function externalSelectionKey(selection: ExternalRetirementSelection) {
  return hash({ source: pathKey(selection.source_worktree), sourceHead: selection.source_head, target: pathKey(selection.target_worktree),
    targetBranch: selection.target_branch, integratedHead: selection.integrated_head, evidencePaths: [...(selection.evidence_paths ?? [])].sort() });
}

function parseExternalRetirement(action: string): ExternalRetirementSelection | undefined {
  const json = /^external (?:worktree )?retirement (\{.*\})$/i.exec(action)?.[1];
  if (!json) return;
  let value: ExternalRetirementSelection;
  try { value = JSON.parse(json); } catch { return; }
  const oid = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
  if (!value || Object.keys(value).some(key => !["source_worktree", "source_head", "target_worktree", "target_branch", "integrated_head", "evidence_paths"].includes(key)) ||
      ![value.source_worktree, value.target_worktree].every(file => typeof file === "string" && path.isAbsolute(file)) ||
      ![value.source_head, value.integrated_head].every(commit => typeof commit === "string" && oid.test(commit)) ||
      typeof value.target_branch !== "string" || !value.target_branch ||
      (value.evidence_paths !== undefined && (!Array.isArray(value.evidence_paths) || value.evidence_paths.length > 32 ||
        value.evidence_paths.some(file => typeof file !== "string" || !file)))) return;
  return value;
}

// Deliberately recognize direct instructions, not discussion about permission. This
// is evidence capture, never a new mandatory approval gate or a magic-phrase rule.
export function parseUserAuthorizations(prompt: string): UserAuthorization[] {
  const result: UserAuthorization[] = [];
  let fence: { character: string; length: number } | undefined;
  for (const raw of prompt.split(/\r?\n/)) {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(raw);
    if (fence) {
      if (marker && marker[1][0] === fence.character && marker[1].length >= fence.length && !marker[2].trim()) fence = undefined;
      continue;
    }
    if (marker) {
      if (marker[1][0] === "~" || !marker[2].includes("`")) fence = { character: marker[1][0], length: marker[1].length };
      continue;
    }
    if (/^(?: {4}| {0,3}\t)/.test(raw)) continue;
    const quote = raw.trim();
    if (/^[>"'`]/.test(quote)) continue;
    const text = quote.replace(/[.!]+$/, "").replace(/^(?:please\s+|go ahead and\s+)/i, "");
    const negative = /^(?:do not|don't|stop|cancel)\s+/i.test(text);
    const action = negative ? text.replace(/^(?:do not|don't|stop|cancel)\s+/i, "") : text.replace(/^(?:approve|authorize)\s+(?:the\s+)?/i, "");
    const decision = negative ? "revoke" : "approve";
    // A distinct operation prevents delegation to a feature writer from becoming
    // a general merge, publication or promotion receipt.
    const workers = /^(I authorize|I revoke authorization for) the Captain lead, through Captain['’]s governed integration writer, to squash-merge eligible worker PRs for the assigned ([A-Za-z0-9_-]+) work in `([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)` into \*\*`([A-Za-z0-9_][A-Za-z0-9._/-]*)` only\*\*$/i.exec(text);
    if (workers) {
      result.push({ operation: "integrate-workers", decision: /revoke/i.test(workers[1]) ? "revoke" : "approve",
        workerScope: { repository: workers[3], assignment: workers[2] }, targetBranch: workers[4], quote });
      continue;
    }
    const publication = /^(?:(revoke)\s+(?:the\s+)?)?(draft publication|issue publication|project membership|evidence publication|issue progress) ([a-f0-9]{64})$/i.exec(action);
    if (publication && /^(?:approve|authorize|revoke|do not|don't|stop|cancel)\s+/i.test(text)) {
      const outcome = publication[1] ? "revoke" : decision;
      const digest = publication[3].toLowerCase();
      const scope = publication[2].toLowerCase();
      if (scope === "draft publication") result.push({ operation: "publish-draft", decision: outcome, quote, draftPublicationDigest: digest });
      else if (scope === "issue publication") result.push({ operation: "publish-task-issue", decision: outcome, quote, issuePublicationDigest: digest });
      else if (scope === "issue progress") result.push({ operation: "publish-issue-progress", decision: outcome, quote, repositoryNativeActionDigest: digest });
      else result.push({ operation: scope === "project membership" ? "link-task-project" : "publish-task-evidence",
        decision: outcome, quote, repositoryNativeActionDigest: digest });
      continue;
    }
    const supersession = /^supersede merge prep ([A-Za-z0-9_-]+) revision ([0-9]+) with ([a-f0-9]{40}|[a-f0-9]{64}) on ([A-Za-z0-9_][A-Za-z0-9._/-]*)(?: for PR #([0-9]+) of ([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+))?(?: retaining ([a-f0-9]{40}|[a-f0-9]{64}) at (refs\/heads\/archive\/[A-Za-z0-9._/-]+) and replacing it with ([a-f0-9]{40}|[a-f0-9]{64}) from "([^"\r\n]+)" in repository ([0-9]+))?$/i.exec(action);
    if (supersession) {
      const [, mergeId, revisionText, integratedHead, targetBranch, numberText, repository,
        archivedHead, archivedRef, replacementHead, historicalCommonGitDir, repositoryIdText] = supersession;
      const revision = Number(revisionText), number = Number(numberText);
      const repositoryId = Number(repositoryIdText);
      const archivedSelectionValid = !archivedHead || (number > 0 && Number.isSafeInteger(repositoryId) && repositoryId > 0 && path.isAbsolute(historicalCommonGitDir));
      if (archivedSelectionValid && Number.isSafeInteger(revision) && (!numberText || Number.isSafeInteger(number) && number > 0)) {
        result.push({ operation: "supersede-merge-prep", decision, targetBranch, quote,
          supersession: { mergeId, revision, integratedHead: integratedHead.toLowerCase(),
            ...(numberText ? { pullRequest: { number, repository } } : {}),
            ...(archivedHead ? { archivedReplacement: { archivedRef, archivedHead: archivedHead.toLowerCase(),
              replacementHead: replacementHead.toLowerCase(), historicalCommonGitDir: path.resolve(historicalCommonGitDir), repositoryId } } : {}) } });
      }
      continue;
    }
    const external = parseExternalRetirement(action.replace(/^revoke\s+(?:the\s+)?/i, ""));
    if (external && /^(?:approve|authorize|revoke|do not|don't|stop|cancel)\s+/i.test(text)) {
      result.push({ operation: "external-worktree-retirement", decision: /^revoke\s+/i.test(text) ? "revoke" : decision,
        targetBranch: external.target_branch, quote, externalRetirement: external });
      continue;
    }
    if (/^(?:do (?:a |the )?)?commit(?:ting)?(?:\s+(?:it|this|that|the changes|these changes|your work|the work))?(?:\s+(?:now|already|please))?$/i.test(action)) {
      result.push({ operation: "commit", decision, quote }); continue;
    }
    const mergeBack = /^(?:(revoke)\s+(?:the\s+)?)?merge(?:\s+(?:back|finish)|-(?:back|finish))(?:\s+(?:it|this|that|the changes|these changes))?(?:\s+(?:to|into)\s+([A-Za-z0-9_][A-Za-z0-9._/-]*))?$/i.exec(action);
    if (mergeBack) {
      result.push({ operation: "merge", decision: mergeBack[1] ? "revoke" : decision, ...(mergeBack[2] ? { targetBranch: mergeBack[2] } : {}), quote }); continue;
    }
    const merge = /^merge(?:\s+(?:it|this|that|the changes|these changes))?\s+(?:to|into)\s+([A-Za-z0-9_][A-Za-z0-9._/-]*)$/i.exec(action);
    if (merge) result.push({ operation: "merge", decision, targetBranch: merge[1], quote });
  }
  return result;
}

async function repositoryScope(root: string) {
  const [projectRoot, commonGitDir, sourceBranch] = await Promise.all([
    git(["rev-parse", "--show-toplevel"], root),
    git(["rev-parse", "--path-format=absolute", "--git-common-dir"], root),
    git(["branch", "--show-current"], root),
  ]);
  return { projectRoot: path.resolve(projectRoot), commonGitDir: path.resolve(commonGitDir), sourceBranch };
}

export async function recordUserAuthorizations(data: string, input: RecordInput): Promise<AuthorizationReceipt[]> {
  // Steering may narrow existing authority. New approvals require a distinct source turn.
  const events = parseUserAuthorizations(input.prompt).filter(event => !input.supplementId || event.decision === "revoke");
  if (!events.length) return [];
  if (!input.sessionId || !input.turnId) throw new Error("User authorization needs its source session and turn");
  const scope = await repositoryScope(input.projectRoot), receipts: AuthorizationReceipt[] = [];
  for (const [instructionIndex, event] of events.entries()) {
    if (event.targetBranch) await git(["check-ref-format", "--branch", event.targetBranch], scope.projectRoot);
    const binding = { ...event, ...scope, ...(input.supplementId ? { supplementId: input.supplementId } : {}), sessionId: input.sessionId, turnId: input.turnId, instructionIndex, ...(input.intentId ? { intentId: input.intentId } : {}), ...(input.taskId ? { taskId: input.taskId } : {}), source: input.source };
    const id = hash(binding);
    try { receipts.push(await readAuthorized<AuthorizationReceipt>(data, "user-authorizations", id)); continue; }
    catch (error: any) { if (error.code !== "ENOENT") throw error; }
    const receipt: AuthorizationReceipt = { schemaVersion: 1, id, ...binding, recordedAt: new Date().toISOString() };
    try { receipts.push(await putAuthorizedOnceExact(data, "user-authorizations", id, receipt)); }
    catch (error) {
      // A simultaneous replay may have published the same user event first.
      const existing = await readAuthorized<AuthorizationReceipt>(data, "user-authorizations", id);
      const { schemaVersion, id: existingId, recordedAt, ...existingBinding } = existing;
      if (schemaVersion !== 1 || existingId !== id || hash(existingBinding) !== id) throw error;
      receipts.push(existing);
    }
  }
  return receipts;
}

export async function userAuthorizationStatus(data: string, query: AuthorizationQuery) {
  if (!query.sessionId && !query.intentId && !query.externalRetirement) throw new Error("Select a source session or governed intent for authorization lookup");
  if (query.issueProgressDigest !== undefined && (!/^[a-f0-9]{64}$/.test(query.issueProgressDigest) ||
      query.operation !== "publish-issue-progress" || !query.intentId || !query.sessionId || query.externalRetirement)) {
    throw new Error("Exact issue progress lookup requires the digest, recorded intent and owning session");
  }
  let names: string[];
  try { names = await readdir(path.join(data, "user-authorizations")); }
  catch (error: any) { if (error.code === "ENOENT") return { receipts: [] as AuthorizationReceipt[], guidance }; throw error; }
  const scope = await repositoryScope(query.projectRoot), receipts: AuthorizationReceipt[] = [];
  for (const name of names.filter(value => /^[a-f0-9]{64}\.json$/.test(value))) {
    const receipt = await readAuthorized<AuthorizationReceipt>(data, "user-authorizations", name.slice(0, -5));
    if (receipt.schemaVersion !== 1 || pathKey(receipt.commonGitDir) !== pathKey(scope.commonGitDir)) continue;
    if (query.externalRetirement) {
      if (receipt.operation !== "external-worktree-retirement" || receipt.source !== "UserPromptSubmit" || !receipt.externalRetirement ||
          externalSelectionKey(receipt.externalRetirement) !== externalSelectionKey(query.externalRetirement)) continue;
      const { schemaVersion: _schema, id, recordedAt: _recordedAt, ...binding } = receipt;
      if (id !== name.slice(0, -5) || hash(binding) !== id) throw new Error("External retirement user authorization receipt binding is invalid.");
    } else if (query.issueProgressDigest !== undefined) {
      const exactOwner = receipt.intentId === query.intentId ||
        (receipt.intentId === undefined && receipt.sessionId === query.sessionId);
      if (!exactOwner || receipt.source !== "UserPromptSubmit" || receipt.repositoryNativeActionDigest !== query.issueProgressDigest) continue;
    } else if (query.operation === "integrate-workers") {
      // Standing grants and stops follow the lead across sibling checkouts of
      // this repository. This lookup never widens ordinary merge approvals.
      if (!query.sessionId || receipt.sessionId !== query.sessionId ||
          (query.intentId && receipt.intentId !== query.intentId)) continue;
      if (receipt.operation !== "integrate-workers" && !(receipt.operation === "merge" && receipt.decision === "revoke")) continue;
      const { schemaVersion: _schema, id, recordedAt: _time, ...binding } = receipt;
      if (id !== name.slice(0, -5) || hash(binding) !== id) throw new Error("Worker authorization receipt binding is invalid.");
    } else if (query.intentId ? receipt.intentId !== query.intentId : receipt.sessionId !== query.sessionId ||
        (query.operation !== "external-worktree-retirement" && receipt.sourceBranch !== (query.sourceBranch ?? scope.sourceBranch))) continue;
    if (query.operation && query.operation !== "integrate-workers" && receipt.operation !== query.operation) continue;
    // A generic stop applies to named targets; a generic approval does not.
    if (query.targetBranch && receipt.targetBranch !== query.targetBranch &&
        !(receipt.targetBranch === undefined && receipt.decision === "revoke")) continue;
    receipts.push(receipt);
  }
  receipts.sort((a, b) => a.sessionId === b.sessionId && a.turnId === b.turnId
    ? Number(Boolean(a.supplementId)) - Number(Boolean(b.supplementId)) || a.instructionIndex - b.instructionIndex || a.id.localeCompare(b.id)
    : a.recordedAt.localeCompare(b.recordedAt) || a.id.localeCompare(b.id));
  return { receipts, guidance };
}
