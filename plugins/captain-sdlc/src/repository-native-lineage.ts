import { createHash } from "node:crypto";
import { z } from "zod";
import { approvedPlanDigest } from "./lifecycle.js";
import { reconcileTaskAssociation, type IssueIdentity, type SignedTaskAssociation, type TaskAssociationResult, type TaskScope } from "./task-association.js";
import { validArtifactPath } from "./task-evidence.js";

export const repositoryNativeLineagePath = ".captain-sdlc/task-lineage.json";

const maxCommittedBytes = 1024 * 1024;
const maxTasks = 1024;
const maxKeysPerTask = 128;
const sha256 = z.string().regex(/^[a-f0-9]{64}$/);
const objectId = z.string().regex(/^(?!0+$)(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
const repositoryId = z.number().int().positive().safe();
const exactText = z.string().min(1).max(512).refine(value => value === value.trim() && !/[\x00-\x1f\x7f]/.test(value));
const targetRef = z.string().max(512).regex(/^refs\/heads\/[A-Za-z0-9_-][A-Za-z0-9._-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9._-]*)*$/)
  .refine(value => !value.includes("..") && !/\.(?:lock)?(?:\/|$)/.test(value));
const planPath = z.string().max(512).regex(/^[A-Za-z0-9._/& -]+$/).refine(validArtifactPath);
const planSchema = z.object({ path: planPath, sha256 }).strict();
const authoritySchema = z.object({ repositoryId, targetRef, commit: objectId, manifestSha256: sha256, approvedPlan: planSchema }).strict();
const issueSchema = z.object({ repositoryId, number: z.number().int().positive().safe(), nodeId: z.string().regex(/^[A-Za-z0-9+/_=-]{1,256}$/) }).strict();
const keySchema = z.object({ key: exactText, state: z.enum(["current", "retired"]) }).strict();
const taskSchema = z.object({ taskId: exactText, issue: issueSchema, legacyKeys: z.array(keySchema).max(maxKeysPerTask),
  parentTaskId: exactText.optional(), splitFromTaskId: exactText.optional() }).strict();
const manifestSchema = z.object({ schemaVersion: z.literal(1), repositoryId, targetRef, plan: planSchema,
  tasks: z.array(taskSchema).max(maxTasks) }).strict();

export type RepositoryNativeLineageManifest = z.infer<typeof manifestSchema>;
export type RepositoryNativeLineageAuthority = z.infer<typeof authoritySchema>;
type LineageKey = z.infer<typeof keySchema>;
type LineageTask = z.infer<typeof taskSchema>;

export type RepositoryNativeLineageInput = {
  mode?: "local-only" | "repository-native";
  repositoryId: number;
  targetRef: string;
  key: string;
  expectedTaskId?: string;
  /** Pinned by the caller's existing trusted lifecycle and approved plan policy. */
  authority?: RepositoryNativeLineageAuthority;
  /** Issue bindings previously authenticated by the signed task authority. */
  signedAssociations: readonly SignedTaskAssociation[];
};

/** Read only a regular blob from this exact revision of this canonical repository. */
export type RepositoryNativeLineageRead = (locator: { repositoryId: number; targetRef: string; commit: string; path: string }) => Promise<Uint8Array | null>;

type LineageReason = Extract<TaskAssociationResult, { status: "blocked" }>["reason"] |
  "invalid_selector" | "invalid_authority" | "invalid_manifest" | "committed_manifest_unavailable" |
  "manifest_digest_mismatch" | "plan_binding_mismatch" | "committed_plan_unavailable" | "plan_digest_mismatch" |
  "task_collision" | "issue_collision" | "legacy_key_collision" | "unknown_lineage_task" | "lineage_cycle" | "task_mismatch";

type LineageSelection = {
  scope: TaskScope;
  issue: IssueIdentity;
  plan: { path: string; sha256: string; commit: string };
  matchedKey: LineageKey;
  legacyKeys: readonly LineageKey[];
  parentTaskId?: string;
  splitFromTaskId?: string;
};

export type RepositoryNativeLineageResult =
  | { status: "local_only" | "unconfigured" | "not_found" }
  | { status: "blocked"; reason: LineageReason }
  | ({ status: "mapped" | "associated" } & LineageSelection);

class LineageBlock extends Error {
  constructor(readonly reason: LineageReason) { super(reason); }
}

function requireLineage(condition: unknown, reason: LineageReason): asserts condition {
  if (!condition) throw new LineageBlock(reason);
}

async function committedBytes(read: RepositoryNativeLineageRead, authority: RepositoryNativeLineageAuthority, path: string,
  unavailable: "committed_manifest_unavailable" | "committed_plan_unavailable") {
  let bytes: Uint8Array | null;
  try { bytes = await read({ repositoryId: authority.repositoryId, targetRef: authority.targetRef, commit: authority.commit, path }); }
  catch { throw new LineageBlock(unavailable); }
  requireLineage(bytes instanceof Uint8Array && bytes.byteLength > 0 && bytes.byteLength <= maxCommittedBytes, unavailable);
  return bytes;
}

function parseManifest(bytes: Uint8Array): RepositoryNativeLineageManifest {
  let document: unknown;
  try { document = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
  catch { throw new LineageBlock("invalid_manifest"); }
  const manifest = manifestSchema.safeParse(document);
  requireLineage(manifest.success, "invalid_manifest");
  return manifest.data;
}

function validateRelations(tasks: ReadonlyMap<string, LineageTask>) {
  const dependents = new Map<string, string[]>();
  const dependencyCounts = new Map<string, number>();
  const roots: string[] = [];
  for (const task of tasks.values()) {
    const dependencies = new Set([task.parentTaskId, task.splitFromTaskId].filter((id): id is string => id !== undefined));
    dependencyCounts.set(task.taskId, dependencies.size);
    if (dependencies.size === 0) roots.push(task.taskId);
    for (const dependency of dependencies) {
      requireLineage(tasks.has(dependency), "unknown_lineage_task");
      const following = dependents.get(dependency) ?? [];
      following.push(task.taskId);
      dependents.set(dependency, following);
    }
  }
  for (let index = 0; index < roots.length; index++) {
    for (const taskId of dependents.get(roots[index]) ?? []) {
      const remaining = (dependencyCounts.get(taskId) ?? 0) - 1;
      dependencyCounts.set(taskId, remaining);
      if (remaining === 0) roots.push(taskId);
    }
  }
  requireLineage(roots.length === tasks.size, "lineage_cycle");
}

function indexManifest(manifest: RepositoryNativeLineageManifest) {
  const tasks = new Map<string, LineageTask>();
  const keys = new Map<string, { task: LineageTask; matchedKey: LineageKey }>();
  const issueNumbers = new Set<number>();
  const issueNodes = new Set<string>();
  for (const task of manifest.tasks) {
    requireLineage(!tasks.has(task.taskId), "task_collision");
    requireLineage(task.issue.repositoryId === manifest.repositoryId, "repository_mismatch");
    requireLineage(!issueNumbers.has(task.issue.number) && !issueNodes.has(task.issue.nodeId), "issue_collision");
    tasks.set(task.taskId, task);
    issueNumbers.add(task.issue.number);
    issueNodes.add(task.issue.nodeId);
    for (const matchedKey of task.legacyKeys) {
      requireLineage(!keys.has(matchedKey.key), "legacy_key_collision");
      keys.set(matchedKey.key, { task, matchedKey });
    }
  }
  validateRelations(tasks);
  return keys;
}

/** Taskout and Flay pass an exact historical key. A mapped issue remains a lead until signed task evidence confirms it. */
export async function resolveRepositoryNativeLineage(input: RepositoryNativeLineageInput,
  read: RepositoryNativeLineageRead): Promise<RepositoryNativeLineageResult> {
  if (input.mode !== "repository-native") return { status: "local_only" };
  if (!input.authority) return { status: "unconfigured" };
  try {
    const { key, expectedTaskId } = input;
    requireLineage(repositoryId.safeParse(input.repositoryId).success && targetRef.safeParse(input.targetRef).success &&
      exactText.safeParse(key).success && exactText.optional().safeParse(expectedTaskId).success, "invalid_selector");
    const trusted = authoritySchema.safeParse(input.authority);
    requireLineage(trusted.success, "invalid_authority");
    const authority = trusted.data;
    requireLineage(authority.repositoryId === input.repositoryId, "repository_mismatch");
    requireLineage(authority.targetRef === input.targetRef, "target_mismatch");

    const manifestBytes = await committedBytes(read, authority, repositoryNativeLineagePath, "committed_manifest_unavailable");
    requireLineage(createHash("sha256").update(manifestBytes).digest("hex") === authority.manifestSha256, "manifest_digest_mismatch");
    const manifest = parseManifest(manifestBytes);
    requireLineage(manifest.repositoryId === authority.repositoryId, "repository_mismatch");
    requireLineage(manifest.targetRef === authority.targetRef, "target_mismatch");
    requireLineage(manifest.plan.path === authority.approvedPlan.path && manifest.plan.sha256 === authority.approvedPlan.sha256, "plan_binding_mismatch");
    const keyIndex = indexManifest(manifest);

    const planBytes = await committedBytes(read, authority, authority.approvedPlan.path, "committed_plan_unavailable");
    let text: string;
    try { text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(planBytes); }
    catch { throw new LineageBlock("plan_digest_mismatch"); }
    requireLineage(approvedPlanDigest(text) === authority.approvedPlan.sha256, "plan_digest_mismatch");

    const selected = keyIndex.get(key);
    if (!selected) return { status: "not_found" };
    const { task, matchedKey } = selected;
    requireLineage(expectedTaskId === undefined || expectedTaskId === task.taskId, "task_mismatch");

    const scope = { repositoryId: authority.repositoryId, targetRef: authority.targetRef, taskId: task.taskId };
    const signedAssociations = input.signedAssociations;
    requireLineage(!signedAssociations.some(association => association.scope.repositoryId === scope.repositoryId &&
      association.scope.targetRef === scope.targetRef && association.scope.taskId !== scope.taskId &&
      association.legacyKeys?.includes(key)), "conflicting_signed_link");
    const signed = reconcileTaskAssociation({ mode: "repository-native", scope, signedAssociations, selector: { kind: "issue", issue: task.issue } });
    if (signed.status === "blocked") return signed;

    return { status: signed.status === "associated" ? "associated" : "mapped", scope, issue: task.issue,
      plan: { ...authority.approvedPlan, commit: authority.commit }, matchedKey, legacyKeys: task.legacyKeys,
      ...(task.parentTaskId ? { parentTaskId: task.parentTaskId } : {}), ...(task.splitFromTaskId ? { splitFromTaskId: task.splitFromTaskId } : {}) };
  } catch (error) {
    if (error instanceof LineageBlock) return { status: "blocked", reason: error.reason };
    throw error;
  }
}
