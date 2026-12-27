import type { projectCaptainEvidenceAttempt } from "./captain-evidence-projection.js";
import { buildTaskEvidenceManifest, type TaskEvidenceManifest } from "./task-evidence.js";
import { gitEvidenceManifestPath } from "./task-evidence-git-publication.js";
import type { projectTaskEvidenceContext } from "./task-evidence-context.js";
import type { TaskEvidenceIntegrationResult } from "./task-evidence-integration.js";

type Projection = ReturnType<typeof projectCaptainEvidenceAttempt>;
type SelectedArtifact = Omit<TaskEvidenceManifest["artifacts"][number], "bytes" | "sha256"> & { bytes: Uint8Array };

export type TaskEvidenceCaptureSelection = {
  origin: Projection;
  target: string;
  destinationVisibility: "public" | "private";
  artifacts: readonly SelectedArtifact[];
  context?: ReturnType<typeof projectTaskEvidenceContext>;
  integration?: Extract<TaskEvidenceIntegrationResult, { state: "integrated" }>;
};

export const taskEvidenceRecordPath = "task-record.json";
const reserved = new Set([taskEvidenceRecordPath, gitEvidenceManifestPath]);

/** Assemble selected bytes before the candidate, approval and custody operations. */
export function makeTaskEvidenceSelection(input: TaskEvidenceCaptureSelection) {
  const { origin, target, destinationVisibility } = input;
  if (destinationVisibility !== "public" && destinationVisibility !== "private") throw new Error("Evidence visibility is unavailable");
  const paths = new Set<string>();
  const artifacts = input.artifacts.map(artifact => {
    const alias = artifact.path.toLowerCase();
    if (reserved.has(alias)) throw new Error("Selected evidence path is reserved for the manifest or task record");
    if (paths.has(alias)) throw new Error("Selected evidence has a case-insensitive path alias");
    paths.add(alias);
    if (artifact.visibility === "local-only" || (destinationVisibility === "public" && artifact.visibility !== "public-safe")) {
      throw new Error("Destination visibility does not allow selected evidence");
    }
    return { ...artifact, bytes: Uint8Array.from(artifact.bytes) };
  });
  const revisions = { ...origin.revisions, target, ...(input.integration ? { integrated: input.integration.integrated } : {}) };
  const taskRecord = {
    schemaVersion: origin.schemaVersion, binding: origin.binding, sourceRef: origin.sourceRef, targetRef: origin.targetRef, revisions,
    verification: origin.verification, qa: input.context?.acceptance ?? origin.qa, origin: origin.origin,
    ...(input.context ? { context: input.context } : {}),
    ...(input.integration ? { integration: { pullRequest: input.integration.pullRequest, disposition: input.integration.disposition } } : {}),
  };
  artifacts.push({
    path: taskEvidenceRecordPath, bytes: Buffer.from(`${JSON.stringify(taskRecord)}\n`, "utf8"),
    mediaType: "application/json", encoding: "utf-8", required: true,
    visibility: destinationVisibility === "public" ? "public-safe" : "private",
  });
  artifacts.sort((left, right) => left.path < right.path ? -1 : left.path === right.path ? 0 : 1);
  const manifest = buildTaskEvidenceManifest({ binding: origin.binding, revisions, verification: origin.verification, artifacts });
  return { artifacts, manifest };
}
