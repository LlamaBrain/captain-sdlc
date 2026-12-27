import { createHash } from "node:crypto";
import { z } from "zod";
import type { HostedRepository } from "./hosted-squash.js";
import { gitEvidenceManifestBytes, gitEvidenceManifestPath } from "./task-evidence-git-publication.js";
import { validArtifactPath, type TaskEvidenceReader } from "./task-evidence.js";

type EvidenceReference = { repository: HostedRepository; commit: string; path: string; sha256: string; byteLength: number };
type Recovery = { reference: EvidenceReference; ref: string; visibility: "public" | "private"; maxBytes: number };
type Reader = TaskEvidenceReader & { readRef(repository: HostedRepository, ref: string): Promise<string | null> };
const oid = /^[a-f0-9]{40}$/;
const hashPattern = /^[a-f0-9]{64}$/;
const stableId = z.string().regex(/^[a-zA-Z0-9._#-]{1,256}$/);
const issueNodeId = z.string().regex(/^[A-Za-z0-9+/_=-]{1,256}$/);
const text = z.string().min(1).max(160).regex(/^[^\u0000-\u001f\u007f]+$/);
const headRef = z.string().regex(/^refs\/heads\/[A-Za-z0-9_-][A-Za-z0-9._-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9._-]*)*$/)
  .refine(value => value === value.trim() && !value.includes("..") && !/\.(?:lock)?(?:\/|$)/.test(value));
const targetRef = z.string().max(1024).pipe(headRef);
const repoSchema = z.object({ id: z.number().int().positive(),
  fullName: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/) });
const review = z.object({ sourceHead: z.string().regex(oid).optional(), acceptedCheckIds: z.array(stableId).max(100),
  needsChangesCheckIds: z.array(stableId).max(100), unreviewedCheckIds: z.array(stableId).max(100) });
const contextSchema = z.object({
  schemaVersion: z.literal(1), scopeSha256: z.string().regex(hashPattern), requestTargetRef: headRef.optional(),
  scopeSummary: z.string().min(1).max(240).regex(/^[^\u0000-\u001f\u007f]+$/).optional(),
  approvedPlans: z.array(z.object({ path: z.string().max(512).refine(validArtifactPath), sha256: z.string().regex(hashPattern) })).max(100),
  issue: z.object({ selector: z.object({ provider: z.literal("github"), key: text }), repositoryId: z.number().int().positive(),
    number: z.number().int().positive(), nodeId: issueNodeId.optional() }).optional(),
  pullRequest: z.object({ number: z.number().int().positive(), repository: repoSchema, sourceRef: headRef, targetRef,
    sourceHead: z.string().regex(oid), targetHead: z.string().regex(oid), stateAtObservation: z.enum(["draft", "ready"]),
    observedAt: z.string().datetime() }).optional(),
  acceptance: review,
  provenance: z.object({ scopeSource: z.enum(["signed-user-request", "signed-intent"]), runRevision: z.number().int().nonnegative(),
    intentSha256: z.string().regex(hashPattern), requestStatus: text.optional(), requestReceiptSha256: z.string().regex(hashPattern).optional(),
    draftSha256: z.string().regex(hashPattern).optional(), draftRevision: z.number().int().nonnegative().optional(),
    issueAssociationSha256: z.string().regex(hashPattern).optional(), summarySha256: z.string().regex(hashPattern).optional() }),
});
const recordSchema = z.object({
  schemaVersion: z.literal(1),
  binding: z.object({ repository: repoSchema, taskId: stableId, intentId: stableId, runId: stableId, attemptId: stableId }),
  revisions: z.object({ tested: z.string().regex(oid), testedTree: z.string().regex(oid), base: z.string().regex(oid),
    target: z.string().regex(oid), integrated: z.string().regex(oid).optional() }),
  sourceRef: headRef, targetRef,
  verification: z.object({ producer: text, version: text, scenario: text.optional(), phase: text, check: text, outcome: z.enum(["passed", "failed"]),
    recordedAt: z.string().datetime(), commandSha256: z.string().regex(hashPattern).optional(), exitCode: z.number().int().optional() }),
  qa: review,
  context: contextSchema.optional(),
  integration: z.object({ pullRequest: z.number().int().positive(), disposition: z.enum(["pending", "blocked", "complete"]) }).optional(),
  origin: z.object({ receiptIndex: z.number().int().nonnegative(), receiptSha256: z.string().regex(hashPattern) }),
});
const manifestSchema = z.object({ schemaVersion: z.literal(1), artifacts: z.array(z.object({
  path: z.string().min(1).max(240), bytes: z.number().int().nonnegative().max(9_000_000), sha256: z.string().regex(hashPattern),
})).min(1).max(33) });

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const sameRepository = (a: HostedRepository, b: HostedRepository) => a.id === b.id && a.fullName === b.fullName;
const blocked = (reason: string, path?: string) => ({ state: "blocked" as const, reason, ...(path === undefined ? {} : { path }) });
const parse = (bytes: Uint8Array) => JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));

/** Resolve an immutable Git reference with an independent reader. */
export async function recoverTaskEvidence(input: Recovery, reader: Reader) {
  const { reference, ref, visibility, maxBytes } = input;
  const { repository, commit } = reference;
  if (!repoSchema.safeParse(repository).success || !oid.test(commit) || !hashPattern.test(reference.sha256) ||
      reference.path !== gitEvidenceManifestPath || !/^refs\/heads\/captain\/evidence\/[a-f0-9]{64}$/.test(ref) ||
      (visibility !== "public" && visibility !== "private") || !Number.isSafeInteger(reference.byteLength) ||
      reference.byteLength <= 0 || reference.byteLength > 64_000 || !Number.isSafeInteger(maxBytes) ||
      maxBytes < reference.byteLength || maxBytes > 64_000_000) return blocked("invalid_evidence_reference");
  const read = async (file: { path: string; byteLength: number; sha256: string }) => {
    const observed = await reader.readArtifact({ repository, commit, path: file.path });
    return sameRepository(repository, observed.repository) && observed.commit === commit && observed.path === file.path &&
      observed.bytes instanceof Uint8Array && observed.bytes.byteLength === file.byteLength && sha256(observed.bytes) === file.sha256
      ? observed.bytes : undefined;
  };
  try {
    const initial = await reader.getRepository(repository);
    if (!sameRepository(repository, initial.repository)) return blocked("evidence_repository_changed");
    if (initial.visibility !== visibility) return blocked("evidence_visibility_changed");
    if (await reader.readRef(repository, ref) !== commit) return blocked("evidence_ref_changed");
    const payload = await read(reference);
    if (!payload) return blocked("evidence_manifest_changed");
    let manifest: z.infer<typeof manifestSchema>;
    try {
      manifest = manifestSchema.parse(parse(payload));
      if (sha256(gitEvidenceManifestBytes(manifest)) !== reference.sha256) return blocked("invalid_evidence_manifest");
    } catch {
      return blocked("invalid_evidence_manifest");
    }
    if (manifest.artifacts.reduce((total, entry) => total + entry.bytes, reference.byteLength) > maxBytes) {
      return blocked("evidence_byte_budget");
    }
    let task: z.infer<typeof recordSchema> | undefined;
    for (const artifact of manifest.artifacts) {
      const content = await read({ ...artifact, byteLength: artifact.bytes });
      if (!content) return blocked("evidence_bytes_changed", artifact.path);
      if (artifact.path === "task-record.json") {
        try { task = recordSchema.parse(parse(content)); }
        catch { return blocked("invalid_task_record", artifact.path); }
      }
    }
    if (!task || !sameRepository(repository, task.binding.repository) ||
        (Boolean(task.integration) !== Boolean(task.revisions.integrated)) ||
        (task.qa.sourceHead && task.qa.sourceHead !== task.revisions.tested) ||
        (task.context?.acceptance.sourceHead && task.context.acceptance.sourceHead !== task.revisions.tested) ||
        (task.context?.issue && (task.context.issue.repositoryId !== repository.id ||
          task.context.issue.selector.key !== `${repository.fullName}#${task.context.issue.number}`))) {
      return blocked("invalid_task_record");
    }
    const pull = task.context?.pullRequest;
    if (pull && (!sameRepository(repository, pull.repository) || pull.sourceRef !== task.sourceRef || pull.targetRef !== task.targetRef ||
        pull.sourceHead !== task.revisions.tested || pull.targetHead !== task.revisions.target)) return blocked("invalid_task_record");
    const final = await reader.getRepository(repository);
    if (!sameRepository(repository, final.repository)) return blocked("evidence_repository_changed");
    if (final.visibility !== visibility) return blocked("evidence_visibility_changed");
    if (await reader.readRef(repository, ref) !== commit) return blocked("evidence_ref_changed");
    return { state: "verified" as const, reference, task, artifacts: manifest.artifacts };
  } catch {
    return blocked("evidence_provider_unavailable");
  }
}
