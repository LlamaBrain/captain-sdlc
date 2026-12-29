import { createHash } from "node:crypto";
import { publishReceipts, scopedReceiptIds } from "./receipt-index.js";
import path from "node:path";
import { putAuthorizedOnceExact, readAuthorized, readAuthorizedBatchReadOnly, readAuthorizedReadOnly } from "./authority.js";
import { readUserRequestSource } from "./user-request-source.js";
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
  operation: "implement" | "resume" | "commit" | "merge" | "supersede-merge-prep" | "external-worktree-retirement" | "publish-draft" | "publish-task-issue" |
    "link-task-project" | "publish-task-evidence" | "publish-issue-progress";
  decision: "approve" | "revoke";
  targetBranch?: string;
  requestedSourceBranch?: string;
  quote: string;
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
  sourceRequestId?: string;
  instructionSequence?: number;
  intentId?: string;
  taskId?: string;
  projectRoot: string;
  commonGitDir: string;
  sourceBranch: string;
  recordedAt: string;
};
type RecordInput = { projectRoot: string; sessionId: string; turnId: string; prompt: string; intentId?: string; taskId?: string; supplementId?: string;
  sourceRequestId?: string; recordedAt?: string; instructionSequence?: number; source: AuthorizationReceipt["source"] };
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

/** Only the user's own instruction lines can affect either task scope or operation consent. */
// Never split commands inside quoted examples, nor grant a second action
// from a negated list. Keep the complete signed original in the source.
function clauses(line:string):string[] {
  if (!/^(?:please\s+)?(?:fix|implement|repair|commit|merge|resume|restart|do not|don['\u2019]t|stop|cancel)\b/i.test(line.trim()) ||
      /\?|\b(?:example|says?|said|unless|if|suppose|consider)\b/i.test(line)) return [line];
  const pieces:string[]=[];
  let begin=0, quote="";
  const separator=/(?:[.!;]\s+|,\s+(?:but\s+)?|\s+(?:but|and)\s+)(?=(?:please\s+)?(?:do not|don['\u2019]t|stop|cancel|commit|merge|fix|implement|repair|resume|restart)\b)/iy;
  const close:Record<string,string>={'"':'"',"'":"'","\u201c":"\u201d","\u2018":"\u2019","\x60":"\x60"};
  for(let i=0;i<line.length;i++) {
    const c=line[i];
    if(quote){ if(c===quote)quote=""; continue; }
    if(close[c] && !(c==="'" && /\w/.test(line[i-1]??""))){quote=close[c]; continue;}
    separator.lastIndex=i;
    const boundary=separator.exec(line);
    if(!boundary)continue;
    const part=line.slice(begin,i);
    if(!/^[.!;]/.test(boundary[0]) && /^(?:please\s+)?(?:do not|don['\u2019]t|stop|cancel)\b/i.test(part.trim()))continue;
    pieces.push(part);
    begin=separator.lastIndex;
    i=begin-1;
  }
  return quote ? [line] : [...pieces,line.slice(begin)];
}

export function directInstructionLines(prompt: string): string[] {
  const lines: string[] = [];
  let fence: { character: string; length: number } | undefined, quoteBlock: string | undefined, example = false;
  let envelope: string | undefined;
  for (const raw of prompt.split(/\r?\n/)) {
    const trimmed = raw.trim();
    if (quoteBlock) { if (trimmed.endsWith(quoteBlock)) quoteBlock = undefined; continue; }
    if (envelope) { if (trimmed.includes(envelope)) envelope = undefined; continue; }
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(raw);
    if (fence) {
      if (marker && marker[1][0] === fence.character && marker[1].length >= fence.length && !marker[2].trim()) fence = undefined;
      continue;
    }
    if (marker) {
      if (marker[1][0] === "~" || !marker[2].includes("`")) fence = { character: marker[1][0], length: marker[1].length };
      continue;
    }
    const tag = /^<(codex_delegation|hook_prompt|environment_context|file|repository_content|tool_result|agent_message|untrusted_text)\b/i.exec(trimmed);
    if (tag) {
      const end = "</" + tag[1] + ">";
      if (!trimmed.includes(end)) envelope = end;
      continue;
    }
    if (/^(?: {4}| {0,3}\t)/.test(raw) || /^[>`]/.test(trimmed)) continue;
    const opening = trimmed[0];
    if (opening === "\u201c" || opening === "\u2018") {
      const closing = opening === "\u201c" ? "\u201d" : "\u2019";
      if (!trimmed.endsWith(closing)) quoteBlock=closing;
      continue;
    }
    const quoted = /^(["']{1,3})/.exec(trimmed);
    if (quoted) {
      if (!trimmed.slice(quoted[1].length).endsWith(quoted[1])) quoteBlock = quoted[1];
      continue;
    }
    if (/^(?:(?:for )?example\b|e\.g\.|sample\b|(?:do not|don't) execute this example\b|consider (?:this|the) example\b|(?:the )?(?:repo(?:sitory)?|file|agent|assistant)(?: contents?| says| said)?:)/i.test(trimmed)) {
      example = true;
      continue;
    }
    if (!trimmed) example = false;
    if (example) continue;
    lines.push(...clauses(raw));
  }
  return lines;
}

// Deliberately recognize direct instructions, not discussion about permission. This
// is evidence capture, never a new mandatory approval gate or a magic-phrase rule.
export function parseUserAuthorizations(prompt: string): UserAuthorization[] {
  const result: UserAuthorization[] = [];
  for (const raw of directInstructionLines(prompt)) {
    const quote = raw.trim();
    if (/^[>"'`]/.test(quote)) continue;
    const text = quote.replace(/\bdon\u2019t\b/gi, "don't").replace(/[.!]+$/, "").replace(/^(?:please\s+|go ahead and\s+)/i, "");
    const negative = /^(?:do not|don't|stop|cancel|revoke)\s+/i.test(text);
    // A gerund is actionable only under a withdrawal. Preserve the signed quote and exact branch pair.
    const action = negative ? text.replace(/^(?:do not|don't|stop|cancel|revoke)\s+(?:the\s+)?/i, "").replace(/^merging\b/i, "merge") : text.replace(/^(?:approve|authorize)\s+(?:the\s+)?/i, "");
    const decision = negative ? "revoke" : "approve";
    if (/^(?:stop|cancel)(?:\s+(?:all |the |this )?(?:work|task|implementation))?$/i.test(text)) {
      for (const operation of ["implement", "resume", "commit", "merge"] as const) result.push({ operation, decision: "revoke", quote });
      continue;
    }
    if (/^(?:implement|fix|repair)\s+\S[^?]*$/i.test(action) && !/\b(?:for discussion|hypothetically|as an example|if|unless|without (?:editing|making changes)|no changes|example only)\b/i.test(action)) {
      result.push({ operation: "implement", decision, quote });
      continue;
    }
    if (/^(?:resume|restart)(?:\s+(?:work|this|this task|the task|the implementation))?$/i.test(action)) {
      result.push({ operation: "resume", decision, quote });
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
    if (negative && /^(?:commit|merge)(?:\s+(?:and|or)\s+(?:commit|merge))+(?:\s+(?:into|to)\s+[\w./-]+)?$/i.test(action)) {
      const operations = new Set(action.split(/\s+(?:into|to)\s+/i)[0].toLowerCase().split(/\s+(?:and|or)\s+/i));
      const targetBranch = /\s+(?:into|to)\s+([\w./-]+)$/i.exec(action)?.[1];
      for(const op of operations) result.push({operation:op==="merge"?"merge":"commit", decision:"revoke",quote,
        ...(op==="merge" && targetBranch ? { targetBranch } : {}) });
      continue;
    }
    if (negative && /^merg(?:e|ing)(?:\s+(?:it|this|that|the changes|these changes))?$/i.test(action)) {
      result.push({operation:"merge",decision:"revoke",quote});
      continue;
    }
    const mergeBack = /^(?:(revoke)\s+(?:the\s+)?)?merge(?:\s+(?:back|finish)|-(?:back|finish))(?:\s+(?:it|this|that|the changes|these changes))?(?:\s+(?:to|into)\s+([A-Za-z0-9_][A-Za-z0-9._/-]*))?$/i.exec(action);
    if (mergeBack) {
      result.push({ operation: "merge", decision: mergeBack[1] ? "revoke" : decision, ...(mergeBack[2] ? { targetBranch: mergeBack[2] } : {}), quote }); continue;
    }
    const merge = /^merge(?:\s+(?:it|this|that|the changes|these changes))?\s+(?:to|into)\s+([A-Za-z0-9_][A-Za-z0-9._/-]*)$/i.exec(action);
    if (merge) { result.push({ operation: "merge", decision, targetBranch: merge[1], quote }); continue; }
    const pair = /^merge\s+(?!prep\b|begin\b)([A-Za-z0-9_][A-Za-z0-9._/-]*)\s+(?:to|into)\s+([A-Za-z0-9_][A-Za-z0-9._/-]*)$/i.exec(action);
    if (pair) result.push({ operation: "merge", decision, requestedSourceBranch: pair[1], targetBranch: pair[2], quote });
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

type ConsentTask = { sourceId: string; commonGitDir: string; intentId: string };
async function associatedIntent(data: string, receipt: AuthorizationReceipt) {
  if (receipt.intentId || !receipt.sourceRequestId) return receipt.intentId;
  const sourceId = receipt.sourceRequestId;
  try {
    const link = await readAuthorizedReadOnly<ConsentTask>(data, "authorization-tasks", sourceId);
    if (link.sourceId !== sourceId || pathKey(link.commonGitDir) !== pathKey(receipt.commonGitDir) || !link.intentId)
      throw new Error("Invalid task association for authorization");
    return link.intentId;
  } catch (error: any) {
    if (error.code !== "ENOENT") throw error;
    return undefined;
  }
}

const authorizations = "user-authorizations";
const scopeKey = (owner: "intent" | "session", id: string, operation?: string, target?: string | null) =>
  hash([owner,id,operation ?? "*",target === undefined ? [] : [target]]);

async function receiptScopes(data: string, receipt: AuthorizationReceipt) {
  const intentId = await associatedIntent(data,receipt);
  const keys = (owner: "intent" | "session", id: string) => [scopeKey(owner,id),
    scopeKey(owner,id,receipt.operation),scopeKey(owner,id,receipt.operation,receipt.targetBranch ?? null)];
  return [...keys("session",receipt.sessionId), ...(intentId ? keys("intent",intentId) : []),
    ...(receipt.externalRetirement ? [externalSelectionKey(receipt.externalRetirement)] : [])];
}

function queryScopes(query: AuthorizationQuery) {
  if (query.externalRetirement) return [externalSelectionKey(query.externalRetirement)];
  const keys = (owner:"intent" | "session", id:string) => query.operation && query.targetBranch
    ? [scopeKey(owner,id,query.operation,query.targetBranch),scopeKey(owner,id,query.operation,null)]
    : [scopeKey(owner,id,query.operation)];
  if (!query.intentId) return keys("session",query.sessionId!);
  return [...keys("intent",query.intentId), ...(query.issueProgressDigest ? keys("session",query.sessionId!) : [])];
}

export async function recordUserAuthorizations(data: string, input: RecordInput): Promise<AuthorizationReceipt[]> {
  const events = parseUserAuthorizations(input.prompt);
  if (!events.length) return [];
  if (!input.sessionId || !input.turnId) throw new Error("User authorization needs its source session and turn");
  return publishReceipts<AuthorizationReceipt>(data,authorizations,receipt=>receiptScopes(data,receipt),
    append => publishAuthorizations(data,input,events,append));
}

async function publishAuthorizations(data: string, input: RecordInput, events: UserAuthorization[], append: typeof putAuthorizedOnceExact) {
  const scope = await repositoryScope(input.projectRoot), receipts: AuthorizationReceipt[] = [];
  const sourceId = input.sourceRequestId ?? input.supplementId;
  let instruction: Pick<AuthorizationReceipt, "sourceRequestId" | "supplementId" | "instructionSequence"> = {};
  let recordedAt = new Date().toISOString(), taskId = input.taskId, intentId = input.intentId;
  if (sourceId !== undefined) {
    const source = await readUserRequestSource(data, { ...input, sourceId });
    if (!source || source.source !== input.source || source.originalText !== input.prompt ||
        (input.recordedAt !== undefined && input.recordedAt !== source.recordedAt) ||
        (input.instructionSequence !== undefined && input.instructionSequence !== (source.instructionSequence ?? 0)) ||
        (input.supplementId !== undefined && (input.supplementId !== source.id || !source.instructionSequence)))
      throw new Error("Authorization does not match the authenticated instruction");
    recordedAt = source.recordedAt;
    instruction = { sourceRequestId: source.id, ...(source.instructionSequence
      ? { supplementId: source.id, instructionSequence: source.instructionSequence } : {}) };
    // One source can be retried, but never rebound to a different task or checkout.
    const anchor = { sourceId: source.id, ...scope, intentId: input.intentId, taskId };
    try { await putAuthorizedOnceExact(data, "authorization-bindings", source.id, anchor); }
    catch (error) {
      // An adapter may resolve an optional task label after the hook captured consent.
      // Keep the original immutable attribution, even when retries provide that label.
      const prior = await readAuthorized<typeof anchor>(data, "authorization-bindings", source.id);
      if ((prior.intentId && input.intentId && prior.intentId !== input.intentId) ||
          (prior.taskId && taskId && prior.taskId !== taskId) ||
          hash(prior) !== hash({ ...anchor, intentId: prior.intentId, taskId: prior.taskId })) throw error;
      if (!prior.intentId && input.intentId) {
        // The prompt can arrive before intake resolves the task. A one-time signed
        // association preserves the original unbound receipt and prevents retargeting.
        await append<ConsentTask>(data, "authorization-tasks", source.id, {
          sourceId: source.id, commonGitDir: scope.commonGitDir, intentId: input.intentId,
        });
      }
      intentId = prior.intentId;
      taskId = prior.taskId;
    }
  } else if (input.instructionSequence !== undefined || input.recordedAt !== undefined) {
    throw new Error("Authorization metadata requires an authenticated source");
  }
  for (const [instructionIndex, event] of events.entries()) {
    if (event.targetBranch) await git(["check-ref-format", "--branch", event.targetBranch], scope.projectRoot);
    if (event.requestedSourceBranch) await git(["check-ref-format", "--branch", event.requestedSourceBranch], scope.projectRoot);
    const binding = { ...event, ...scope, ...instruction, sessionId: input.sessionId, turnId: input.turnId, instructionIndex, ...(intentId ? { intentId } : {}), ...(taskId ? { taskId } : {}), source: input.source };
    const id = hash(binding);
    try { receipts.push(await readAuthorized<AuthorizationReceipt>(data, "user-authorizations", id)); continue; }
    catch (error: any) { if (error.code !== "ENOENT") throw error; }
    const receipt: AuthorizationReceipt = { schemaVersion: 1, id, ...binding, recordedAt };
    try { receipts.push(await append(data, "user-authorizations", id, receipt)); }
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
  const ids = await scopedReceiptIds(data,authorizations,queryScopes(query));
  if (!ids.length) return { receipts: [] as AuthorizationReceipt[], guidance };
  const scope = await repositoryScope(query.projectRoot), receipts: AuthorizationReceipt[] = [];
  const ambientVetoes: AuthorizationReceipt[] = [];
  for await (const { id: storedId, payload: receipt } of readAuthorizedBatchReadOnly<AuthorizationReceipt>(data, "user-authorizations", ids)) {
    if (receipt.schemaVersion !== 1 || pathKey(receipt.commonGitDir) !== pathKey(scope.commonGitDir)) continue;
    if (query.operation && receipt.operation !== query.operation) continue;
    const owner = query.intentId ? await associatedIntent(data, receipt) : receipt.intentId;
    if (query.operation==="merge" && !query.intentId && receipt.sessionId===query.sessionId &&
        receipt.decision==="revoke" && !receipt.requestedSourceBranch &&
        receipt.sourceBranch!==(query.sourceBranch ?? scope.sourceBranch) &&
        (!query.targetBranch || !receipt.targetBranch || receipt.targetBranch===query.targetBranch)) {
      ambientVetoes.push(receipt);
      continue;
    }
    if (query.externalRetirement) {
      if (receipt.operation !== "external-worktree-retirement" || receipt.source !== "UserPromptSubmit" || !receipt.externalRetirement ||
          externalSelectionKey(receipt.externalRetirement) !== externalSelectionKey(query.externalRetirement)) continue;
      const { schemaVersion: _schema, id, recordedAt: _recordedAt, ...binding } = receipt;
      if (id !== storedId || hash(binding) !== id) throw new Error("External retirement user authorization receipt binding is invalid.");
    } else if (query.issueProgressDigest !== undefined) {
      const exactOwner = owner === query.intentId ||
        (owner === undefined && receipt.sessionId === query.sessionId);
      if (!exactOwner || receipt.source !== "UserPromptSubmit" || receipt.repositoryNativeActionDigest !== query.issueProgressDigest) continue;
    } else if (query.intentId ? owner !== query.intentId : receipt.sessionId !== query.sessionId ||
        (query.operation !== "external-worktree-retirement" && (receipt.requestedSourceBranch ?? receipt.sourceBranch) !== (query.sourceBranch ?? scope.sourceBranch))) continue;
    if (receipt.requestedSourceBranch && receipt.requestedSourceBranch !== (query.sourceBranch ?? scope.sourceBranch)) continue;
    // A generic stop applies to named targets; a generic approval does not.
    if (query.targetBranch && receipt.targetBranch !== query.targetBranch &&
        !(receipt.targetBranch === undefined && receipt.decision === "revoke")) continue;
    receipts.push(receipt);
  }
  // Named merges may be requested from a different checkout. Match an
  // ambient stop only to a named grant captured there by this same owner.
  for(const veto of ambientVetoes) {
    if(receipts.some(grant=>grant.operation==="merge" && grant.decision==="approve" &&
        grant.requestedSourceBranch && grant.sourceBranch===veto.sourceBranch &&
        grant.intentId===veto.intentId && (!veto.targetBranch || grant.targetBranch===veto.targetBranch)))
      receipts.push(veto);
  }
  receipts.sort((a, b) => a.sessionId === b.sessionId && a.turnId === b.turnId
    ? (a.instructionSequence ?? Number(Boolean(a.supplementId))) - (b.instructionSequence ?? Number(Boolean(b.supplementId))) ||
      a.instructionIndex - b.instructionIndex || a.id.localeCompare(b.id)
    : a.recordedAt.localeCompare(b.recordedAt) || a.id.localeCompare(b.id));
  return { receipts, guidance };
}
