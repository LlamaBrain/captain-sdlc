import { createHash } from "node:crypto";
import type { ExternalTaskReference } from "./lifecycle.js";
import { configuredTaskIssueNumber, type RepositoryNativePolicy } from "./repository-native-policy.js";
import { resolveRepositoryNativeLineage, type RepositoryNativeLineageAuthority, type RepositoryNativeLineageRead,
  type RepositoryNativeLineageResult } from "./repository-native-lineage.js";
import { gitRaw } from "./workspace.js";

type LineageBindingPolicy = RepositoryNativePolicy & { lineage?: Pick<RepositoryNativeLineageAuthority, "manifestSha256" | "approvedPlan"> };

export type RepositoryNativeLineageBindingInput = {
  projectRoot: string;
  baseHead: string;
  policy?: LineageBindingPolicy;
  selector: ExternalTaskReference;
  expectedTaskId?: string;
};

type LineageSelection = Extract<RepositoryNativeLineageResult, { status: "mapped" | "associated" }>;
export type RepositoryNativeLineageBindingResult =
  | Exclude<RepositoryNativeLineageResult, LineageSelection>
  | { status: "not_applicable" }
  | { status: "blocked"; reason: "invalid_base_commit" | "invalid_repository_policy" }
  | (Omit<LineageSelection, "status"> & {
    status: "mapped";
    legacySelector: ExternalTaskReference;
    selector: ExternalTaskReference;
    expectedIssueNodeId: string;
  });

const legacyProviders = new Set(["taskout", "flay", "interrogate"]);
const objectId = /^(?!0+$)(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const regularBlob = /^100(?:644|755) blob ([a-f0-9]{40}|[a-f0-9]{64})$/;
const maxBlobBytes = 1024 * 1024;

function readLocalGit(projectRoot: string, args: string[]): Promise<string> {
  return gitRaw(["--no-optional-locks", "--no-lazy-fetch", "--no-replace-objects", "--literal-pathspecs", ...args], projectRoot);
}

function committedLineageReader(projectRoot: string, baseHead: string): RepositoryNativeLineageRead {
  return async locator => {
    if (locator.commit !== baseHead) return null;
    const listing = await readLocalGit(projectRoot, ["ls-tree", "--full-tree", "-z", baseHead, "--", locator.path]);
    const delimiter = listing.indexOf("\t");
    if (delimiter < 0 || listing.slice(delimiter + 1) !== `${locator.path}\0`) return null;
    const blob = regularBlob.exec(listing.slice(0, delimiter))?.[1];
    if (!blob) return null;

    const sizeText = (await readLocalGit(projectRoot, ["cat-file", "-s", blob])).trim();
    const size = Number(sizeText);
    if (!/^[1-9][0-9]*$/.test(sizeText) || !Number.isSafeInteger(size) || size > maxBlobBytes) return null;
    const bytes = Buffer.from(await readLocalGit(projectRoot, ["cat-file", "blob", blob]), "utf8");
    if (bytes.byteLength !== size) return null;

    // gitRaw returns decoded UTF-8. Matching the Git blob OID verifies that decoding did not substitute bytes.
    const observedOid = createHash(blob.length === 40 ? "sha1" : "sha256").update(`blob ${size}\0`).update(bytes).digest("hex");
    return observedOid === blob ? bytes : null;
  };
}

/** Translate an approved legacy mapping into a GitHub selector without contacting the provider or granting execution authority. */
export async function resolveRepositoryNativeLineageBinding(input: RepositoryNativeLineageBindingInput): Promise<RepositoryNativeLineageBindingResult> {
  const legacySelector = { provider: input.selector.provider, key: input.selector.key };
  if (!legacyProviders.has(legacySelector.provider)) return { status: "not_applicable" };
  const configured = input.policy;
  if (!configured) return { status: "local_only" };
  if (!configured.lineage) return { status: "unconfigured" };

  const { projectRoot, baseHead, expectedTaskId } = input;
  const policy = { ...configured, repository: { ...configured.repository },
    lineage: { manifestSha256: configured.lineage.manifestSha256, approvedPlan: { ...configured.lineage.approvedPlan } } };
  if (typeof baseHead !== "string" || !objectId.test(baseHead)) return { status: "blocked", reason: "invalid_base_commit" };
  const kind = await readLocalGit(projectRoot, ["cat-file", "-t", baseHead]).catch(() => "");
  if (kind.trim() !== "commit") return { status: "blocked", reason: "invalid_base_commit" };

  const result = await resolveRepositoryNativeLineage({ mode: "repository-native", repositoryId: policy.repository.id,
    targetRef: policy.targetRef, key: legacySelector.key, expectedTaskId, signedAssociations: [],
    authority: { repositoryId: policy.repository.id, targetRef: policy.targetRef, commit: baseHead, ...policy.lineage },
  }, committedLineageReader(projectRoot, baseHead));
  if (!("scope" in result)) return result;

  const selector = { provider: "github", key: `${policy.repository.fullName}#${result.issue.number}` };
  if (configuredTaskIssueNumber(policy, selector) !== result.issue.number) return { status: "blocked", reason: "invalid_repository_policy" };
  return { ...result, status: "mapped", legacySelector, selector, expectedIssueNodeId: result.issue.nodeId };
}
