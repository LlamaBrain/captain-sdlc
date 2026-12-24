import { createHash } from "node:crypto";
import type { GitHubIssueObservation, GitHubTaskVisibility } from "./github-host-transport.js";
import type { GitHubNativeProjectSelection, GitHubNativeProjectStatusField } from "./github-native-project.js";
import type { HostedRepository } from "./hosted-squash.js";
import type { ExternalTaskReference } from "./lifecycle.js";
import { validArtifactPath } from "./task-evidence.js";

export type RepositoryNativeEvidencePolicy = {
  sourceRoots: readonly string[];
  maxSelectedBytes: number;
  maxRetainedBytes: number;
};
export type RepositoryNativeLineagePolicy = { manifestSha256: string; approvedPlan: { path: string; sha256: string } };

export type RepositoryNativePolicy = {
  schemaVersion: 1;
  repository: HostedRepository;
  visibility: GitHubTaskVisibility;
  targetRef: string;
  project?: GitHubNativeProjectSelection;
  evidence?: RepositoryNativeEvidencePolicy;
  lineage?: RepositoryNativeLineagePolicy;
};

const fullNamePattern = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/;
const issueKeyPattern = /^([A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100})#([1-9][0-9]*)$/;
const refComponentPattern = /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/;
const ownerPattern = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/;
const providerId = /^[A-Za-z0-9+/_=-]{1,256}$/;
const sha256 = /^[a-f0-9]{64}$/;

function record(input: unknown): Record<string, unknown> | undefined {
  if (input === null || typeof input !== "object" || Array.isArray(input)) return undefined;
  return input as Record<string, unknown>;
}

function onlyKeys(input: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(input).every(key => keys.includes(key));
}

function validTargetRef(ref: unknown): ref is string {
  return typeof ref === "string" && ref.length <= 1024 && ref.startsWith("refs/heads/") && !ref.includes("..") &&
    !ref.endsWith(".") && ref.slice("refs/heads/".length).split("/").every(component =>
      refComponentPattern.test(component) && !component.endsWith(".lock"));
}

function readProject(input: unknown): GitHubNativeProjectSelection {
  const project = record(input);
  const invalid = () => new Error("Invalid repository-native policy Project selection");
  if (!project || !onlyKeys(project, ["owner_type", "owner_login", "number", "node_id", "visibility", "status_field"]) ||
      (project.owner_type !== "user" && project.owner_type !== "organization") ||
      typeof project.owner_login !== "string" || !ownerPattern.test(project.owner_login) ||
      typeof project.number !== "number" || !Number.isInteger(project.number) || project.number <= 0 || project.number > 2147483647 ||
      typeof project.node_id !== "string" || !providerId.test(project.node_id) ||
      (project.visibility !== "public" && project.visibility !== "private")) throw invalid();
  let statusField: GitHubNativeProjectStatusField | undefined;
  if (project.status_field !== undefined) {
    const field = record(project.status_field);
    const options = field?.allowed_option_ids;
    if (!field || !onlyKeys(field, ["node_id", "name", "allowed_option_ids"]) ||
        typeof field.node_id !== "string" || !providerId.test(field.node_id) ||
        typeof field.name !== "string" || !field.name || field.name.length > 128 ||
        field.name.trim() !== field.name || /[\u0000-\u001f\u007f]/.test(field.name) ||
        !Array.isArray(options) || options.length === 0 || options.length > 50 ||
        options.some(id => typeof id !== "string" || !providerId.test(id)) || new Set(options).size !== options.length) throw invalid();
    statusField = { nodeId: field.node_id, name: field.name, allowedOptionIds: options };
  }
  return { ownerType: project.owner_type, ownerLogin: project.owner_login, number: project.number, nodeId: project.node_id,
    visibility: project.visibility, ...(statusField ? { statusField } : {}) };
}

function readEvidence(input: unknown): RepositoryNativeEvidencePolicy {
  const evidence = record(input);
  const roots = evidence?.source_roots;
  const selected = evidence?.max_selected_bytes;
  const retained = evidence?.max_retained_bytes;
  if (!evidence || !onlyKeys(evidence, ["source_roots", "max_selected_bytes", "max_retained_bytes"]) ||
      !Array.isArray(roots) || roots.length === 0 || roots.length > 16 ||
      roots.some(root => typeof root !== "string" || root.length > 240 || !validArtifactPath(root)) ||
      new Set(roots.map(root => root.toLowerCase())).size !== roots.length ||
      typeof selected !== "number" || !Number.isSafeInteger(selected) || selected <= 0 || selected > 64_000_000 ||
      typeof retained !== "number" || !Number.isSafeInteger(retained) || retained < selected || retained > 512_000_000) {
    throw new Error("Invalid repository-native policy evidence selection");
  }
  return { sourceRoots: [...roots], maxSelectedBytes: selected, maxRetainedBytes: retained };
}

function readLineage(input: unknown): RepositoryNativeLineagePolicy {
  const lineage = record(input);
  const plan = record(lineage?.approved_plan);
  if (!lineage || !onlyKeys(lineage, ["manifest_sha256", "approved_plan"]) ||
      typeof lineage.manifest_sha256 !== "string" || !sha256.test(lineage.manifest_sha256) ||
      !plan || !onlyKeys(plan, ["path", "sha256"]) || typeof plan.path !== "string" || plan.path.length > 512 ||
      !/^[A-Za-z0-9._/& -]+$/.test(plan.path) || !validArtifactPath(plan.path) ||
      typeof plan.sha256 !== "string" || !sha256.test(plan.sha256)) {
    throw new Error("Invalid repository-native policy lineage selection");
  }
  return { manifestSha256: lineage.manifest_sha256, approvedPlan: { path: plan.path, sha256: plan.sha256 } };
}

export function readRepositoryNativePolicy(input: unknown): RepositoryNativePolicy | undefined {
  if (input === undefined) return undefined;
  const raw = record(input);
  if (raw?.schema_version !== 1) throw new Error("Invalid repository-native policy version");
  if (raw.mode === "local-only" && onlyKeys(raw, ["schema_version", "mode"])) return undefined;
  const repository = record(raw.repository);
  if (raw.mode !== "github" || !onlyKeys(raw, ["schema_version", "mode", "repository", "visibility", "target_ref", "project", "evidence", "lineage"]) ||
      !repository || !onlyKeys(repository, ["id", "fullName"]) ||
      typeof repository.id !== "number" || !Number.isSafeInteger(repository.id) || repository.id <= 0 ||
      typeof repository.fullName !== "string" || !fullNamePattern.test(repository.fullName) || /\/(?:\.|\.\.)$/.test(repository.fullName) ||
      (raw.visibility !== "public" && raw.visibility !== "private") || !validTargetRef(raw.target_ref)) {
    throw new Error("Invalid repository-native policy configuration");
  }
  return { schemaVersion: 1, repository: { id: repository.id, fullName: repository.fullName },
    visibility: raw.visibility, targetRef: raw.target_ref,
    ...(raw.project === undefined ? {} : { project: readProject(raw.project) }),
    ...(raw.evidence === undefined ? {} : { evidence: readEvidence(raw.evidence) }),
    ...(raw.lineage === undefined ? {} : { lineage: readLineage(raw.lineage) }) };
}

export type ConfiguredTaskIssue<Observation = GitHubIssueObservation> =
  | { state: "local_only" | "unavailable" }
  | { state: "blocked"; reason: "unsupported_issue_selector" | "provider_identity_changed" }
  | { state: "observed"; issue: Observation };

export function configuredTaskIssueNumber(policy: RepositoryNativePolicy, selector: ExternalTaskReference): number | undefined {
  const match = selector.provider === "github" ? issueKeyPattern.exec(selector.key) : null;
  const number = Number(match?.[2]);
  return match?.[1] === policy.repository.fullName && Number.isSafeInteger(number) && number > 0 ? number : undefined;
}

export function configuredIssueTaskId(policy: RepositoryNativePolicy, selector: ExternalTaskReference): string | undefined {
  const number = configuredTaskIssueNumber(policy, selector);
  if (number === undefined) return undefined;
  const target = createHash("sha256").update(policy.targetRef).digest("hex").slice(0, 16);
  return `github-${policy.repository.id}-issue-${number}-${target}`;
}

export async function readConfiguredTaskIssue<Observation extends Pick<GitHubIssueObservation, "repository" | "visibility" | "number">>(
    policy: RepositoryNativePolicy | undefined, selector: ExternalTaskReference,
    readIssue: (repository: HostedRepository, number: number) => Promise<Observation>): Promise<ConfiguredTaskIssue<Observation>> {
  if (!policy) return { state: "local_only" };
  const number = configuredTaskIssueNumber(policy, selector);
  if (number === undefined) {
    return { state: "blocked", reason: "unsupported_issue_selector" };
  }
  let issue: Observation;
  try { issue = await readIssue(policy.repository, number); }
  catch { return { state: "unavailable" }; }
  if (issue.repository.id !== policy.repository.id || issue.repository.fullName !== policy.repository.fullName ||
      issue.visibility !== policy.visibility || issue.number !== number) {
    return { state: "blocked", reason: "provider_identity_changed" };
  }
  return { state: "observed", issue };
}
