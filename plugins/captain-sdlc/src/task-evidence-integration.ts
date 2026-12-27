import path from "node:path";
import type { HostedRepository } from "./hosted-squash.js";
import type { MergeRecord, RetirementRecovery } from "./merge-workflow.js";

export type TaskEvidenceIntegrationSelection = {
  mergeId: string;
  repository: HostedRepository;
  commonGitDir: string;
  sourceRef: string;
  testedHead: string;
  testedTree: string;
  targetRef: string;
  targetBase: string;
};

export type TaskEvidenceIntegrationResult =
  | { state: "integrated"; integrated: string; pullRequest: number; disposition: RetirementRecovery["state"] }
  | { state: "unavailable"; reason: "merge_not_found" | "integration_not_recorded" }
  | { state: "blocked"; reason: "invalid_selection" | "signed_record_unverified" | "binding_mismatch" |
      "historical_proof_unverified" | "legacy_retirement_unverified" };

type Source = NonNullable<MergeRecord["ready_inputs"]>["source"];
type HistoricalIntegration = {
  record: MergeRecord;
  deliveredSource?: Source;
  verifyHistorical(): Promise<void>;
  disposition(): RetirementRecovery["state"];
};

const objectId = /^(?!0+$)(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const repoName = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/;
const headRef = /^refs\/heads\/[A-Za-z0-9_-][A-Za-z0-9._-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9._-]*)*$/;
const validRef = (ref: string) => typeof ref === "string" && ref.length <= 1024 && headRef.test(ref) &&
  !ref.includes("..") && !/\.(?:lock)?(?:\/|$)/.test(ref);
const validOid = (oid: string) => typeof oid === "string" && objectId.test(oid);
const sameRepository = (left: HostedRepository | undefined, right: HostedRepository) =>
  left?.id === right.id && left.fullName === right.fullName;

function samePath(left: unknown, right: string): boolean {
  if (typeof left !== "string" || !path.isAbsolute(left)) return false;
  return process.platform === "win32" ? path.resolve(left).toLowerCase() === path.resolve(right).toLowerCase()
    : path.resolve(left) === path.resolve(right);
}

function validSelection(selection: TaskEvidenceIntegrationSelection): boolean {
  return typeof selection.mergeId === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(selection.mergeId) &&
    Number.isSafeInteger(selection.repository?.id) && selection.repository.id > 0 &&
    typeof selection.repository.fullName === "string" && repoName.test(selection.repository.fullName) && !/\/(?:\.|\.\.)$/.test(selection.repository.fullName) &&
    typeof selection.commonGitDir === "string" && path.isAbsolute(selection.commonGitDir) && !selection.commonGitDir.includes("\0") &&
    validRef(selection.sourceRef) && validRef(selection.targetRef) && selection.sourceRef !== selection.targetRef &&
    validOid(selection.testedHead) && validOid(selection.testedTree) && validOid(selection.targetBase);
}

function sourceMatches(source: Source | undefined, selection: TaskEvidenceIntegrationSelection): boolean {
  return !!source && source.head === selection.testedHead && source.tree === selection.testedTree &&
    source.branchHead === selection.testedHead && `refs/heads/${source.branch}` === selection.sourceRef && samePath(source.commonGitDir, selection.commonGitDir);
}

/** Project a signed historical link supplied by the merge store. No host query or retirement is part of this read. */
export async function projectTaskEvidenceIntegration(input: TaskEvidenceIntegrationSelection,
  readSigned: (mergeId: string) => Promise<HistoricalIntegration | undefined>): Promise<TaskEvidenceIntegrationResult> {
  if (!validSelection(input)) return { state: "blocked", reason: "invalid_selection" };
  const selection = { ...input, repository: { id: input.repository.id, fullName: input.repository.fullName } };
  let historical: HistoricalIntegration | undefined;
  try { historical = await readSigned(selection.mergeId); }
  catch { return { state: "blocked", reason: "signed_record_unverified" }; }
  if (!historical) return { state: "unavailable", reason: "merge_not_found" };

  const { record, deliveredSource } = historical;
  const hosted = record.hosted_integration;
  if (record.state !== "merged" || !hosted) return { state: "unavailable", reason: "integration_not_recorded" };
  if (record.merge_id !== selection.mergeId || !sameRepository(record.hosted_repository, selection.repository) ||
      !sameRepository(hosted.repository, selection.repository) || !samePath(record.source_binding?.commonGitDir, selection.commonGitDir) ||
      !samePath(record.target_binding?.commonGitDir, selection.commonGitDir) || !sourceMatches(record.ready_inputs?.source, selection) ||
      !sourceMatches(deliveredSource, selection) || record.target_binding.head !== selection.targetBase ||
      `refs/heads/${record.source_binding.branch}` !== selection.sourceRef || `refs/heads/${record.target_branch}` !== selection.targetRef ||
      `refs/heads/${record.target_binding.branch}` !== selection.targetRef || hosted.sourceRef !== selection.sourceRef ||
      hosted.targetRef !== selection.targetRef || hosted.approvedHead !== selection.testedHead || hosted.approvedBase !== selection.targetBase) {
    return { state: "blocked", reason: "binding_mismatch" };
  }
  if (hosted.kind !== "hosted-squash" || !validOid(hosted.landed) || !validOid(hosted.landedParent) || !validOid(hosted.targetHead) ||
      !Number.isSafeInteger(hosted.number) || hosted.number <= 0 || !Array.isArray(record.scopes) || !record.scopes.length ||
      (record.cleanup && !Array.isArray(record.cleanup.removed_worktrees))) {
    return { state: "blocked", reason: "historical_proof_unverified" };
  }

  // The historical fallback for a removed predecessor without its head rebuilds cleanup candidates and may repair watermarks.
  if (record.cleanup?.removed_worktrees.some(root => !samePath(root, record.source_worktree) && !validOid(record.cleanup?.removed_heads?.[root] ?? ""))) {
    return { state: "blocked", reason: "legacy_retirement_unverified" };
  }
  try {
    await historical.verifyHistorical();
    return { state: "integrated", integrated: hosted.landed, pullRequest: hosted.number, disposition: historical.disposition() };
  } catch { return { state: "blocked", reason: "historical_proof_unverified" }; }
}
