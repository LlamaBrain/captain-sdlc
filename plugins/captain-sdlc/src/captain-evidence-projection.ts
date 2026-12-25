import { createHash } from "node:crypto";
import { checkpointScopes, effectiveGateDisclosure, proofScopes, type Run } from "./lifecycle.js";

const oid = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const exactOid = (value: unknown): value is string => typeof value === "string" && oid.test(value) && /[1-9a-f]/.test(value);

/** The caller selects an entry from a signature-verified Captain run. */
export function projectCaptainEvidenceAttempt(run: Run, receiptIndex: number, projectionVersion: string) {
  const policy = run.policy.repositoryNative;
  if (!policy || !run.taskId) throw new Error("Evidence needs a recognized repository-native task");
  if (!Number.isSafeInteger(receiptIndex) || receiptIndex < 0 || !/^[0-9]+(?:\.[0-9]+){0,2}$/.test(projectionVersion)) {
    throw new Error("Evidence needs an exact attempt index and projection version");
  }
  const receipt = run.evidence[receiptIndex];
  if (!receipt || !exactOid(receipt.head) || !exactOid(receipt.tree) || !exactOid(run.baseHead) ||
      typeof receipt.recordedAt !== "string" || !Number.isFinite(Date.parse(receipt.recordedAt)) ||
      new Date(receipt.recordedAt).toISOString() !== receipt.recordedAt) {
    throw new Error("The signed attempt does not bind the exact tested revision and recording time");
  }
  const { head, tree, recordedAt, scope, commandSha256, exitCode } = receipt;
  const isCheckpoint = receipt.kind === "checkpoint_verification";
  const allowedScopes: readonly string[] = isCheckpoint ? checkpointScopes : proofScopes(run);
  if (typeof scope !== "string" || !allowedScopes.includes(scope) || !Number.isSafeInteger(exitCode) ||
      typeof commandSha256 !== "string" || !/^[a-f0-9]{64}$/.test(commandSha256) ||
      (!isCheckpoint && receipt.kind !== undefined)) {
    throw new Error("Selected receipt is not a supported signed verification attempt");
  }
  const receiptSha256 = digest(receipt);
  const attemptId = digest({ runId: run.runId, receiptIndex, receiptSha256 });
  return {
    schemaVersion: 1 as const,
    binding: { repository: { ...policy.repository }, taskId: run.taskId, intentId: run.intentId, runId: run.runId, attemptId },
    revisions: { tested: head, testedTree: tree, base: run.baseHead },
    targetRef: policy.targetRef,
    sourceRef: `refs/heads/${run.branch}`,
    verification: { producer: "captain-sdlc", version: projectionVersion, scenario: scope,
      phase: isCheckpoint ? "checkpoint" : "proof", check: scope, outcome: exitCode === 0 ? "passed" as const : "failed" as const,
      recordedAt, commandSha256, exitCode },
    qa: effectiveGateDisclosure(run).humanReviewStatus,
    origin: { receiptIndex, receiptSha256 },
  };
}
