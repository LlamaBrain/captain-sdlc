import { createHash } from "node:crypto";
import { putAuthorizedOnceExact } from "./authority.js";
import type { LifecycleStore } from "./lifecycle.js";
import { captureReferenceArtifacts, publishReferenceArchive } from "./reference-archive.js";
import { validArtifactPath } from "./task-evidence.js";
import { assertWorktreeBinding, gitRaw } from "./workspace.js";

type Capture = { sourcePath: string; sha256: string; byteLength: number };
type Selection = { intentId: string; sessionId: string; captures: readonly Capture[] };
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const key = (value: string) => process.platform === "win32" ? value.toLowerCase() : value;

/** Preserve explicitly selected reference files through the configured CAP-001 archive. */
export async function archiveTaskEvidence(dataRoot: string, store: LifecycleStore, selection: Selection,
    archiveRoot = process.env.CAPTAIN_REFERENCE_ARCHIVE_ROOT) {
  const run = await store.draftPublicationRun(selection.intentId, selection.sessionId);
  if (!archiveRoot) return { state: "blocked" as const, reason: "reference_archive_unconfigured", retain_original: true };
  const archivedPaths = new Set((run.policy.retainedStorage?.referencePaths ?? []).map(key));
  const roots = run.policy.repositoryNative?.evidence?.sourceRoots ?? [];
  const expected = new Map<string, Capture>();
  for (const capture of selection.captures) {
    const relative = capture.sourcePath;
    if (!validArtifactPath(relative) || (!archivedPaths.has(key(relative)) && !roots.some(root => relative.startsWith(`${root}/`)))) {
      throw new Error("Selected file is outside the captured archive policy");
    }
    if (expected.has(key(relative)) || !/^[a-f0-9]{64}$/.test(capture.sha256) ||
        !Number.isSafeInteger(capture.byteLength) || capture.byteLength < 0) throw new Error("Invalid exact archive file selection");
    expected.set(key(relative), capture);
  }
  if (!expected.size || expected.size > 32) throw new Error("Select between one and 32 registered evidence files");
  const binding = await assertWorktreeBinding(run.worktreePath, run.branch, run.commonGitDir, undefined, false, run.gitDir);
  const controlRoots = [dataRoot, run.commonGitDir];
  const artifacts = await captureReferenceArtifacts(run.worktreePath, [...expected.values()].map(capture => capture.sourcePath), controlRoots);
  for (const artifact of artifacts) {
    const selected = expected.get(key(artifact.relative));
    if (artifact.sha256 !== selected?.sha256 || artifact.bytes !== selected.byteLength) throw new Error("Archive source changed from the selected bytes");
  }
  const identity = digest({ runId: run.runId, source: binding.head, base: run.baseHead, artifacts });
  const registration = (await gitRaw(["worktree", "list", "--porcelain", "-z"], run.projectRoot)).split("\0")[0];
  if (!registration.startsWith("worktree ")) throw new Error("Primary repository registry is unavailable for the evidence archive");
  const result = await publishReferenceArchive({
    archiveRoot, projectKey: `captain-${digest(run.commonGitDir).slice(0, 16)}`,
    projectRoot: registration.slice("worktree ".length), commonGitDir: run.commonGitDir, sourceWorktree: run.worktreePath, controlRoots,
    feature: "task-evidence", identity: `task-${identity}`, artifacts,
    provenance: { sourceOid: binding.head, targetOid: run.baseHead, disposition: "selected task reference evidence" },
  });
  const receipt = await putAuthorizedOnceExact(dataRoot, "task-evidence-archive-receipts", identity, {
    schemaVersion: 1, intentId: run.intentId, runId: run.runId, source: binding.head,
    manifestPath: result.manifestPath, manifestSha256: result.manifestSha256, artifacts,
  });
  return { state: "archive-verified" as const, receipt: identity, manifest_path: receipt.manifestPath,
    manifest_sha256: receipt.manifestSha256, archivedBytes: artifacts.reduce((total, artifact) => total + artifact.bytes, 0),
    retain_original: true };
}
