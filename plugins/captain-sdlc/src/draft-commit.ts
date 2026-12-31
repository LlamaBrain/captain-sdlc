import { createHash, randomUUID } from "node:crypto";
import { putAuthorizedOnceExact, readAuthorizedReadOnly } from "./authority.js";
import type { HostedRepository } from "./hosted-squash.js";

export type DraftDisposition = "suppress" | "no-match" | "local-only" | "integration";
const directive = /\[(?:skip ci|ci skip|no ci|skip actions|actions skip)\]|^skip-checks:\s*true$/im;
export function draftCommitMessage(subject: string, disposition: DraftDisposition) {
  if (disposition === "integration" && directive.test(subject)) throw Error("Remove draft suppression before integration");
  if (disposition !== "suppress" || subject.includes("[skip ci]")) return subject;
  return subject + "\n\n[skip ci]";
}

export type ChildSelection = {
  task: string; owner: string; repository: HostedRepository; ref: string;
  parent: string; tree: string; base: string; purpose: "suppress" | "integration";
};
export interface DraftChildHost {
  inspect(): Promise<ChildSelection & { local: string; remote: string; authorization: string | null; eligible: boolean }>;
  sign(message: string): Promise<string>;
  verify(head: string): Promise<{ head: string; tree: string; parents: string[]; signed: boolean; message: string }>;
}
const sha = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const oid = (head: string) => /^[a-f0-9]{40}$/.test(head);
const same = (a: ChildSelection, b: ChildSelection) => a.task === b.task && a.owner === b.owner &&
  a.repository.id === b.repository.id && a.repository.fullName === b.repository.fullName && a.ref === b.ref &&
  a.parent === b.parent && a.base === b.base && a.tree === b.tree && a.purpose === b.purpose;

// An interrupted signer with no durable outcome is a hold. Never sign again on uncertain delivery.
export async function prepareDraftChild(data: string, selection: ChildSelection, host: DraftChildHost) {
  const pinned = structuredClone(selection);
  const { task, owner, repository, ref, parent, tree, purpose } = pinned;
  if (!task || !owner || ![parent, tree, pinned.base].every(oid) || !/^refs\/heads\/[\w./-]+$/.test(ref) ||
      ref.includes("..") || !["suppress","integration"].includes(purpose)) throw Error("Invalid draft child binding");
  const inspect = async () => {
    const now = await host.inspect();
    if (!now.eligible || !now.authorization || !same(pinned, now)) throw Error("Missing exact child authority or permission");
    if (now.local !== parent || now.remote !== parent) throw Error("Draft child head pin drift");
    return now.authorization;
  };
  const approval = await inspect();
  const id = sha([repository.id, ref, parent]);
  const message = draftCommitMessage(purpose === "suppress" ? "chore: publish verified draft" :
    "chore: qualify integrated change", purpose);
  const proposed = { selection: pinned, approval, message, nonce: randomUUID() };
  const claim = await putAuthorizedOnceExact(data, "draft-child-claims", id, proposed)
    .catch(() => readAuthorizedReadOnly<typeof proposed>(data, "draft-child-claims", id));
  if (!same(claim.selection, pinned) || approval !== claim.approval || claim.message !== message)
    throw Error("Draft child already reserved for another authority or purpose");
  const capture = async () => {
    if (await inspect() !== approval) throw Error("Draft child approval changed");
    const head = await host.sign(message);
    return putAuthorizedOnceExact(data, "draft-child-candidates", id, { claim: sha(claim), head });
  };
  const result = claim.nonce === proposed.nonce ? await capture() :
    await readAuthorizedReadOnly<{ claim: string; head: string }>(data, "draft-child-candidates", id)
      .catch(() => { throw Error("Existing child claim is unresolved. Reconcile its signed outcome before continuing."); });
  if (result.claim !== sha(claim) || !oid(result.head) || result.head === parent) throw Error("Invalid signed child outcome");
  const child = await host.verify(result.head);
  if (child.head !== result.head || !child.signed || child.parents.length !== 1 || child.parents[0] !== parent ||
      child.tree !== tree || child.message !== message) throw Error("Draft child signature, parent, tree or message changed");
  if (await inspect() !== approval) throw Error("Draft child approval withdrawn");
  return putAuthorizedOnceExact(data, "draft-child-records", id,
    { ...pinned, head: child.head, claim: result.claim, requiresVerification: true as const });
}
