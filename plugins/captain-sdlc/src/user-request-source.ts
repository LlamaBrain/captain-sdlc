import { createHash } from "node:crypto";
import path from "node:path";
import { stat } from "node:fs/promises";
import { putAuthorizedOnceExact, readAuthorizedReadOnly } from "./authority.js";
import { git } from "./workspace.js";

export type UserRequestSourceInput = {
  projectRoot: string; sessionId: string; turnId: string; prompt: string; eventId?: string;
  requestKind?: "instruction" | "goal"; source: "UserPromptSubmit";
};
export type UserRequestSourceQuery = {
  projectRoot: string; sessionId: string; turnId: string; sourceId?: string;
};
export type UserRequestSourceReceipt = {
  schemaVersion: 1; id: string; eventId?: string; parentSourceId?: string; instructionSequence?: number; originalText: string; commonGitDir: string;
  source: "UserPromptSubmit"; sessionId: string; turnId: string;
  requestKind?: "instruction" | "goal"; recordedAt: string;
};
const bucket = "user-request-sources";
const pathKey = (value: string) => process.platform === "win32" ? path.resolve(value).toLowerCase() : path.resolve(value);
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

function assertSelectors(input: { projectRoot: string; sessionId: string; turnId: string }) {
  if (![input.projectRoot, input.sessionId, input.turnId].every(value => typeof value === "string" && value.trim()))
    throw new Error("User request source requires exact repository, session and turn selectors");
}
async function sourceBinding(input: { projectRoot: string; sessionId: string; turnId: string }) {
  assertSelectors(input);
  await git(["rev-parse", "--show-toplevel"], input.projectRoot);
  const commonGitDir = path.resolve(await git(["rev-parse", "--path-format=absolute", "--git-common-dir"], input.projectRoot));
  const id = hash({ commonGitDir: pathKey(commonGitDir), source: "UserPromptSubmit", sessionId: input.sessionId, turnId: input.turnId });
  return { id, commonGitDir, source: "UserPromptSubmit" as const, sessionId: input.sessionId, turnId: input.turnId };
}
function validateReceipt(receipt: UserRequestSourceReceipt, binding: Awaited<ReturnType<typeof sourceBinding>>) {
  if (receipt.schemaVersion !== 1 || receipt.id !== binding.id || receipt.source !== binding.source ||
      receipt.sessionId !== binding.sessionId || receipt.turnId !== binding.turnId ||
      pathKey(receipt.commonGitDir) !== pathKey(binding.commonGitDir) || typeof receipt.originalText !== "string" ||
      typeof receipt.recordedAt !== "string" || !Number.isFinite(Date.parse(receipt.recordedAt)) ||
      (receipt.requestKind !== undefined && receipt.requestKind !== "instruction" && receipt.requestKind !== "goal"))
    throw new Error("User request source receipt has an invalid repository or caller binding");
  return receipt;
}
const supplements = "user-request-supplements";
type Supplement = {
  schemaVersion: 1; sourceId: string; sourceSha256: string; source: "UserPromptSubmit";
  commonGitDir: string; sessionId: string; turnId: string; originalText: string;
  requestKind?: UserRequestSourceReceipt["requestKind"]; eventId?: string; id: string;
  instructionSequence: number; recordedAt: string;
};
function asSource(value: Supplement, parent: UserRequestSourceReceipt, id: string): UserRequestSourceReceipt {
  const { id: recordedId, recordedAt, instructionSequence, ...binding } = value;
  if (recordedId !== id || hash(binding) !== id || binding.sourceId !== parent.id ||
      binding.sourceSha256 !== hash(parent) || !Number.isSafeInteger(instructionSequence) || instructionSequence < 1)
    throw new Error("Invalid signed instruction source or original request binding");
  const { sourceId, sourceSha256, ...fields } = binding;
  return validateReceipt({ ...fields, id, parentSourceId: sourceId, recordedAt, instructionSequence }, { ...parent, id });
}
export async function readUserRequestSource(data: string, query: UserRequestSourceQuery): Promise<UserRequestSourceReceipt | undefined> {
  const binding = await sourceBinding(query);
  const child = query.sourceId !== undefined && query.sourceId !== binding.id;
  const mismatch = "User request source id does not match the exact repository, session and turn";
  try { await stat(path.join(data, bucket, binding.id + ".json")); }
  catch (error: any) {
    if (error.code !== "ENOENT") throw error;
    if (child) throw new Error(mismatch);
    return undefined;
  }
  const primary = validateReceipt(await readAuthorizedReadOnly<UserRequestSourceReceipt>(data, bucket, binding.id), binding);
  if (!child) return primary;
  if (!query.sourceId || !/^[a-f0-9]{64}$/.test(query.sourceId)) throw new Error(mismatch);
  const message = await readAuthorizedReadOnly<Supplement>(data, supplements, query.sourceId).catch(error => {
    if (error.code === "ENOENT") throw new Error(mismatch);
    throw error;
  });
  return asSource(message, primary, query.sourceId);
}
export async function recordUserRequestSource(data: string, input: UserRequestSourceInput): Promise<UserRequestSourceReceipt> {
  return publishSource(data, input, false);
}

/** Publish each instruction once. Clients without message ids deduplicate exact text within the turn. */
export async function recordPromptSubmission(data: string, input: UserRequestSourceInput) {
  if (input.eventId !== undefined && (typeof input.eventId !== "string" || !input.eventId.trim()))
    throw new Error("Invalid instruction event identity");
  const parent = await publishSource(data, input, true);
  if (parent.originalText === input.prompt && input.eventId === parent.eventId) return { source: parent };
  if (input.eventId && input.eventId === parent.eventId) throw new Error("Instruction source event is immutable");
  const binding = {
    schemaVersion: 1 as const, sourceId: parent.id, sourceSha256: hash(parent), source: parent.source,
    commonGitDir: parent.commonGitDir, sessionId: parent.sessionId, turnId: parent.turnId,
    originalText: input.prompt, ...(input.requestKind ? { requestKind: input.requestKind } : {}),
    ...(input.eventId ? { eventId: input.eventId } : {}),
  };
  const id = hash(binding);
  // Immutable ordinals resolve simultaneous delivery and recover interrupted publication.
  // Reserve the same slot on replay, including a crash between reservation and receipt.
  for (let instructionSequence = 1; ; instructionSequence++) {
    const slot = parent.id + "-" + instructionSequence;
    const entry = { id, parent: parent.id, instructionSequence, ...(input.eventId ? { eventId: input.eventId } : {}) };
    try { await putAuthorizedOnceExact(data, "instruction-order", slot, entry); }
    catch (error) {
      const prior = await readAuthorizedReadOnly<typeof entry>(data, "instruction-order", slot);
      if (prior.parent !== parent.id || prior.instructionSequence !== instructionSequence || prior.id === id) throw error;
      if (input.eventId && input.eventId === prior.eventId) throw new Error("Instruction source event is immutable");
      continue;
    }
    const receipt = { id, ...binding, instructionSequence, recordedAt: new Date().toISOString() };
    try { await putAuthorizedOnceExact(data, supplements, id, receipt); }
    catch (error) {
      const prior = await readAuthorizedReadOnly<Supplement>(data, supplements, id);
      if (prior.instructionSequence !== instructionSequence) throw error;
      return { source: asSource(prior, parent, id), supplementId: id };
    }
    return { source: asSource(receipt, parent, id), supplementId: id };
  }
}

async function publishSource(data: string, input: UserRequestSourceInput, allowSupplement: boolean): Promise<UserRequestSourceReceipt> {
  assertSelectors(input);
  if (input.source !== "UserPromptSubmit" || typeof input.prompt !== "string" ||
      (input.requestKind !== undefined && input.requestKind !== "instruction" && input.requestKind !== "goal"))
    throw new Error("User request source needs the exact human prompt event");
  const binding = await sourceBinding(input);
  const verifyReplay = (receipt: UserRequestSourceReceipt) => {
    validateReceipt(receipt, binding);
    if (allowSupplement && (receipt.originalText !== input.prompt || receipt.eventId !== input.eventId)) return receipt;
    if (receipt.originalText !== input.prompt || receipt.eventId !== input.eventId || receipt.requestKind !== input.requestKind)
      throw new Error("User request source is immutable for this repository, session and turn");
    return receipt;
  };
  const existing = await readUserRequestSource(data, input);
  if (existing) return verifyReplay(existing);
  const receipt: UserRequestSourceReceipt = { schemaVersion: 1, ...binding, originalText: input.prompt, ...(input.eventId ? { eventId: input.eventId } : {}),
    ...(input.requestKind ? { requestKind: input.requestKind } : {}), recordedAt: new Date().toISOString() };
  try { return await putAuthorizedOnceExact(data, bucket, binding.id, receipt); }
  catch (error) {
    // Another identical source event may have won publication with a different
    // timestamp. Verify its immutable content before accepting that replay.
    const published = await readUserRequestSource(data, input);
    if (!published) throw error;
    return verifyReplay(published);
  }
}

export function hookIntentId(sourceId: string) {
  if (!/^[a-f0-9]{64}$/.test(sourceId)) throw new Error("Invalid hook instruction source id");
  return "intent-" + [sourceId.slice(0, 8), sourceId.slice(8, 12), sourceId.slice(12, 16),
    sourceId.slice(16, 20), sourceId.slice(20, 32)].join("-");
}
