import { createHash } from "node:crypto";
import path from "node:path";
import { readdir, stat } from "node:fs/promises";
import { putAuthorizedOnceExact, readAuthorizedReadOnly } from "./authority.js";
import { git } from "./workspace.js";
import { steersExistingWork } from "./user-request.js";

export type UserRequestSourceInput = {
  projectRoot: string; sessionId: string; turnId: string; prompt: string;
  requestKind?: "instruction" | "goal"; source: "UserPromptSubmit";
};
export type UserRequestSourceQuery = {
  projectRoot: string; sessionId: string; turnId: string; sourceId?: string;
};
export type UserRequestSourceReceipt = {
  schemaVersion: 1; id: string; originalText: string; commonGitDir: string;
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
  return bindingForRepository(commonGitDir, input);
}

function bindingForRepository(commonGitDir: string, input: { sessionId: string; turnId: string }) {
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
export async function readUserRequestSource(data: string, query: UserRequestSourceQuery): Promise<UserRequestSourceReceipt | undefined> {
  const binding = await sourceBinding(query);
  if (query.sourceId !== undefined && query.sourceId !== binding.id)
    throw new Error("User request source id does not match the exact repository, session and turn");
  // Missing evidence is advisory. Existing evidence must authenticate; a missing
  // signing key or a read failure must never be relabeled as absent evidence.
  try { await stat(path.join(data, bucket, binding.id + ".json")); }
  catch (error: any) { if (error.code === "ENOENT") return undefined; throw error; }
  return validateReceipt(await readAuthorizedReadOnly<UserRequestSourceReceipt>(data, bucket, binding.id), binding);
}
export async function recordUserRequestSource(data: string, input: UserRequestSourceInput): Promise<UserRequestSourceReceipt> {
  return publishSource(data, input, false);
}

const supplements = "user-request-supplements";
const order = "instruction-order";
const stream = "dispatch-instruction-order";
const watermarks = "dispatch-instruction-marks";
type Instruction = { id: string; parent: string; instructionSequence: number };
type Entry = { group: string; position: number; sourceId: string; turnId: string; id: string; prefix: number; holdOnly?: boolean; repeatOf?: number };
const streamGroup = (source: UserRequestSourceReceipt) => hash([pathKey(source.commonGitDir), source.sessionId]);

async function listing(data: string, category: string): Promise<string[]> {
  return readdir(path.join(data, category)).catch(error => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
}
async function extent(data: string, group: string) {
  const count = async (category: string) => (await listing(data, category))
    .filter(name => name.startsWith(group + "-") && name.endsWith(".json")).length;
  return Promise.all([count(stream), count(watermarks)]);
}

class PendingOrder extends Error {}

// A peer may be publishing a slot and its receipt. Reread for a bounded interval
// without writing on its behalf. Invalid signatures and conflicting records fail immediately.
async function duringPublication<T>(read: () => Promise<T>): Promise<T> {
  for (let delay = 8; ; delay *= 2) {
    try {
      const value = await read();
      if (value !== undefined || delay > 128) return value;
    } catch (error: any) {
      if (delay > 128 || (!(error instanceof PendingOrder) && error.code !== "ENOENT")) throw error;
    }
    await new Promise(resolve => setTimeout(resolve, delay));
  }
}

async function readStream(data: string, group: string, repair?: string) {
  const [slots, marks] = await extent(data, group);
  const result: Entry[] = [];
  const seen = new Map<string, Entry>();
  for (let position = 1; position <= Math.max(slots, marks); position++) {
    const slot = group + "-" + position;
    const read = (category: string) => readAuthorizedReadOnly<Entry>(data, category, slot).catch(error => {
      if (error.code === "ENOENT") return;
      throw error;
    });
    const [entry, mark] = await Promise.all([read(stream), read(watermarks)]);
    const value = entry ?? mark;
    if (!value || value.group !== group || value.position !== position || !/^[a-f0-9]{64}$/.test(value.id) ||
        (entry && mark && hash(entry) !== hash(mark))) throw new Error("Invalid instruction stream");
    const first = seen.get(value.id);
    if (value.repeatOf !== first?.position || (first && (first.sourceId !== value.sourceId || first.turnId !== value.turnId)))
      throw new Error("Invalid instruction replay");
    if (!entry || !mark) {
      // Only a matching input replay may restore its missing immutable copy.
      if (value.id !== repair) throw new PendingOrder("Incomplete instruction order");
      await putAuthorizedOnceExact(data, entry ? watermarks : stream, slot, value);
    }
    if (!first) seen.set(value.id, value);
    result.push(value);
  }
  return result;
}

type Supplement = UserRequestSourceReceipt & { sourceId: string; sourceSha256: string; instructionSequence?: number };
async function readSupplement(data: string, parent: UserRequestSourceReceipt, id: string, expected?: number) {
  const receipt = await readAuthorizedReadOnly<Supplement>(data, supplements, id);
  const { id: recorded, recordedAt, instructionSequence, ...binding } = receipt;
  if ((expected !== undefined && instructionSequence !== expected) || recorded !== id || hash(binding) !== id ||
      binding.sourceId !== parent.id || binding.sourceSha256 !== hash(parent))
    throw new Error("Supplement does not match the authenticated source and order");
  if (instructionSequence !== undefined) {
    const slot = await readAuthorizedReadOnly<Instruction>(data, order, parent.id + "-" + instructionSequence);
    if (slot.id !== id || slot.parent !== parent.id || slot.instructionSequence !== instructionSequence)
      throw new Error("Invalid parent instruction order");
  }
  return validateReceipt(receipt, { ...parent, id });
}

// Earlier releases can have signed parent ordinals without a cross-turn stream.
// Authenticate the prefix as a boundary, never infer a position for those events.
async function verifyPrefix(data: string, parent: UserRequestSourceReceipt, count: number) {
  for (let n = 1; n <= count; n++) {
    const slot = await readAuthorizedReadOnly<Instruction>(data, order, parent.id + "-" + n);
    await readSupplement(data, parent, slot.id, n);
  }
}

// Replaying a proposal keeps its first position. An indistinguishable control
// can hold intervening work, including a repeat of a historical instruction.
async function reserveInstruction(data: string, source: UserRequestSourceReceipt, id: string, text: string, existing = false) {
  const group = streamGroup(source);
  for (;;) {
    const prior = await duringPublication(() => readStream(data, group, id));
    const first = prior.find(item => item.id === id);
    if (first && (first.sourceId !== source.id || first.turnId !== source.turnId))
      throw new Error("Instruction replay changed its original source");
    const position = prior.length + 1;
    const holdOnly = first ? first.holdOnly : existing;
    if (holdOnly && !steersExistingWork(text)) return;
    const siblings = prior.filter(item => item.sourceId === source.id);
    let prefix = siblings[0]?.prefix ?? 0;
    if (!siblings.length && (existing || source.id !== id)) {
      prefix = (await listing(data, order)).filter(name => name.startsWith(source.id + "-") && name.endsWith(".json")).length;
      await verifyPrefix(data, source, prefix);
    }
    if (!first || (prior.at(-1)?.id !== id && steersExistingWork(text))) {
      const entry = { group, position, sourceId: source.id, turnId: source.turnId, id, prefix,
        ...(holdOnly ? { holdOnly: true } : {}), ...(first ? { repeatOf: first.position } : {}) };
      const slot = group + "-" + position;
      try { await putAuthorizedOnceExact(data, stream, slot, entry); }
      catch (error) {
        const other = await readAuthorizedReadOnly<Entry>(data, stream, slot);
        if (other.position !== position || other.group !== group || other.id === id) throw error;
        continue;
      }
      await putAuthorizedOnceExact(data, watermarks, slot, entry);
    }
    if (holdOnly) return;
    return prefix + siblings.filter(item => item.id !== source.id && !item.holdOnly &&
      item.repeatOf === undefined && item.position < (first?.position ?? position)).length + 1;
  }
}

/** Verify observed children without assigning historical sources new positions. */
export async function readDispatchInstructions(data: string, source: UserRequestSourceReceipt) {
  return duringPublication(() => instructionSnapshot(data, source));
}

async function instructionSnapshot(data: string, source: UserRequestSourceReceipt) {
  const group = streamGroup(source);
  const entries = await readStream(data, group);
  const parents = new Map<string, { source: UserRequestSourceReceipt; count: number }>();
  const messages: { id: string; sourceId: string; text: string; holdOnly?: boolean }[] = [];
  for (const { id, sourceId, turnId, repeatOf, prefix, holdOnly } of entries) {
    const binding = bindingForRepository(source.commonGitDir, { sessionId: source.sessionId, turnId });
    if (binding.id !== sourceId) throw new Error("Instruction source is outside its repository and session");
    if (repeatOf !== undefined) {
      const held = messages[repeatOf - 1];
      if (!held || held.id !== id || !steersExistingWork(held.text)) throw new Error("Invalid repeated control");
      messages.push(held);
      continue;
    }
    let parent = parents.get(sourceId);
    if (!parent) {
      const receipt = await readAuthorizedReadOnly<UserRequestSourceReceipt>(data, bucket, sourceId);
      parent = { source: validateReceipt(receipt, binding), count: prefix };
      await verifyPrefix(data, parent.source, prefix);
      parents.set(sourceId, parent);
    }
    const event = id === sourceId ? parent.source :
      await readSupplement(data, parent.source, id, holdOnly ? undefined : ++parent.count);
    if (holdOnly && !steersExistingWork(event.originalText)) throw new Error("Invalid historical control");
    messages.push({ id, sourceId, text: event.originalText, holdOnly });
  }
  // One listing covers every parent. A partially published child or a concurrent
  // turn incomplete at the snapshot boundary must leave the operation pending.
  for (const name of await listing(data, order)) {
    if (!name.endsWith(".json")) continue;
    const parent = parents.get(name.slice(0, 64));
    if (parent) parent.count--;
  }
  if ([...parents.values()].some(parent => parent.count !== 0)) return;
  if ((await extent(data, group)).every(size => size === entries.length)) return messages;
}

/** A new message in a live turn is evidence, never a replacement request or a grant. */
export async function recordPromptSubmission(data: string, input: UserRequestSourceInput) {
  const source = await publishSource(data, input, true);
  if (source.originalText === input.prompt) return { source };
  const binding = {
    schemaVersion: 1, sourceId: source.id, sourceSha256: hash(source), source: source.source,
    commonGitDir: source.commonGitDir, sessionId: source.sessionId, turnId: source.turnId,
    originalText: input.prompt, ...(input.requestKind ? { requestKind: input.requestKind } : {}),
  };
  const id = hash(binding);
  const existing = await stat(path.join(data, supplements, id + ".json")).catch(error => {
    if (error.code === "ENOENT") return;
    throw error;
  });
  if (existing) await readSupplement(data, source, id);
  const instructionSequence = await reserveInstruction(data, source, id, input.prompt, Boolean(existing));
  if (!instructionSequence) return { source, supplementId: id };
  await putAuthorizedOnceExact(data, order, source.id + "-" + instructionSequence, { id, parent: source.id, instructionSequence });
  const receipt = { id, ...binding, instructionSequence, recordedAt: new Date().toISOString() };
  try { await putAuthorizedOnceExact(data, supplements, id, receipt); }
  catch {
    // Concurrent delivery or replay can have a different publication time.
    await readSupplement(data, source, id, instructionSequence);
  }
  return { source, supplementId: id };
}

async function publishSource(data: string, input: UserRequestSourceInput, allowSupplement: boolean): Promise<UserRequestSourceReceipt> {
  assertSelectors(input);
  if (input.source !== "UserPromptSubmit" || typeof input.prompt !== "string" ||
      (input.requestKind !== undefined && input.requestKind !== "instruction" && input.requestKind !== "goal"))
    throw new Error("User request source needs the exact human prompt event");
  const binding = await sourceBinding(input);
  const verifyReplay = (receipt: UserRequestSourceReceipt) => {
    validateReceipt(receipt, binding);
    if (allowSupplement && receipt.originalText !== input.prompt) return receipt;
    if (receipt.originalText !== input.prompt || receipt.requestKind !== input.requestKind)
      throw new Error("User request source is immutable for this repository, session and turn");
    return receipt;
  };
  const existing = await readUserRequestSource(data, input);
  if (existing) {
    const original = verifyReplay(existing);
    if (allowSupplement && original.originalText === input.prompt)
      await reserveInstruction(data, original, original.id, original.originalText, true);
    return original;
  }
  const receipt: UserRequestSourceReceipt = { schemaVersion: 1, ...binding, originalText: input.prompt,
    ...(input.requestKind ? { requestKind: input.requestKind } : {}), recordedAt: new Date().toISOString() };
  if (allowSupplement) await reserveInstruction(data, receipt, receipt.id, input.prompt);
  try { return await putAuthorizedOnceExact(data, bucket, binding.id, receipt); }
  catch (error) {
    // Another identical source event may have won publication with a different
    // timestamp. Verify its immutable content before accepting that replay.
    const published = await readUserRequestSource(data, input);
    if (!published) throw error;
    return verifyReplay(published);
  }
}
