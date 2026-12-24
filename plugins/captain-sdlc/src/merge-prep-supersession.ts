import type { GitHubHostTransport } from "./github-host-transport.js";
import type { HostedRepository } from "./hosted-squash.js";
import path from "node:path";
import { git, gitRaw } from "./workspace.js";

export const exactOid = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const repositoryName = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/;

export type PrepSupersessionArgs = {
  merge_id: string;
  session_id: string;
  expected_revision: number;
  operator_session_id: string;
  authorization_id: string;
  retained_worktree: string;
  integration_branch: string;
  integrated_head: string;
  reason: string;
  pull_request?: number;
  repository?: string;
  repository_id?: number;
  archived_replacement?: { archived_ref: string; archived_head: string; replacement_head: string; historical_common_git_dir: string };
};

export type SupersedingIntegration = {
  prepared_head: string;
  prepared_target: string;
  landed_parent: string;
  destination_head: string;
  prepared_paths: string[];
  hosted?: { repository: HostedRepository; number: number; target_ref: string; target_head: string; source_head: string };
  archived_replacement?: NonNullable<PrepSupersessionArgs["archived_replacement"]> & {
    retained_common_git_dir: string;
    replacement_tree: string;
  };
};

export function validateSupersessionArgs(args: PrepSupersessionArgs) {
  if (!Number.isSafeInteger(args.expected_revision) || args.expected_revision < 0 ||
      !exactOid.test(args.integrated_head) || !/^[a-f0-9]{64}$/.test(args.authorization_id) ||
      !/^[A-Za-z0-9_][A-Za-z0-9._/-]*$/.test(args.integration_branch) || args.integration_branch.startsWith("refs/") ||
      typeof args.reason !== "string" || !args.reason.trim() || args.reason.length > 4000 ||
      !args.retained_worktree || args.retained_worktree.includes("\0")) {
    throw new Error("Supersession requires exact revision, retained destination, integrated commit, signed authorization and reason.");
  }
  const hosted = args.pull_request !== undefined || args.repository !== undefined || args.repository_id !== undefined;
  if (hosted && (!Number.isSafeInteger(args.pull_request) || args.pull_request! <= 0 || !args.repository ||
      !repositoryName.test(args.repository) || args.repository_id !== undefined &&
        (!Number.isSafeInteger(args.repository_id) || args.repository_id <= 0))) {
    throw new Error("Hosted supersession requires an exact GitHub repository and PR selector.");
  }
  const replacement = args.archived_replacement;
  if (replacement && (!args.pull_request || !args.repository || !args.repository_id ||
      !/^refs\/heads\/archive\/[A-Za-z0-9._/-]+$/.test(replacement.archived_ref) ||
      !exactOid.test(replacement.archived_head) || !exactOid.test(replacement.replacement_head) ||
      replacement.archived_head === replacement.replacement_head || typeof replacement.historical_common_git_dir !== "string" ||
      !path.isAbsolute(replacement.historical_common_git_dir))) {
    throw new Error("Archived replacement requires the canonical repository ID, exact PR, archived and replacement identities, and historical Git directory.");
  }
}

async function assertAncestry(cwd: string, before: string, after: string, description: string) {
  try { await git(["merge-base", "--is-ancestor", before, after], cwd); }
  catch (error) { throw new Error(description, { cause: error }); }
}

async function changedPaths(cwd: string, before: string, after: string) {
  const output = await gitRaw(["diff-tree", "-r", "--no-renames", "--ignore-submodules=none", "--no-ext-diff",
    "--no-commit-id", "--name-only", "-z", before, after], cwd);
  const paths = output.split("\0").filter(Boolean);
  if (paths.some(file => file.includes("\ufffd"))) throw new Error("Prepared scope includes a path that cannot be decoded exactly.");
  return new Set(paths);
}

export async function verifySupersedingIntegration(
  args: PrepSupersessionArgs,
  selection: { cwd: string; commonGitDir: string; targetBranch: string; targetBase: string; sourceHead: string; retainedHead: string; historicalHost?: HostedRepository },
  host: GitHubHostTransport,
): Promise<SupersedingIntegration> {
  const { cwd, targetBranch, targetBase, sourceHead, retainedHead, historicalHost } = selection;
  const landed = args.integrated_head;
  const replacement = args.archived_replacement;
  if (![targetBase, sourceHead, retainedHead, landed].every(oid => exactOid.test(oid))) throw new Error("Superseding integration is missing one or more exact Git identities.");
  if (!args.pull_request && args.integration_branch !== targetBranch) throw new Error("A different destination requires an authenticated hosted PR binding.");
  const [actualLanded, ...parents] = (await git(["rev-list", "--parents", "-1", landed], cwd)).split(" ");
  if (actualLanded !== landed || !exactOid.test(parents[0] ?? "")) throw new Error("Superseding integration has no exact landed commit and first parent.");
  const landedParent = parents[0];
  await assertAncestry(cwd, targetBase, sourceHead, "Prepared source lost its exact historical target base.");
  await assertAncestry(cwd, targetBase, landedParent, "Superseding integration has an unrelated destination history.");
  const scope = await changedPaths(cwd, targetBase, sourceHead);
  if (!scope.size) throw new Error("Signed ready Merge Prep contains no prepared scope to supersede.");
  if (!replacement) {
    await assertAncestry(cwd, landed, retainedHead, "The selected retained target does not contain the exact superseding integration.");
    const differences = await changedPaths(cwd, sourceHead, landed);
    if ([...scope].some(file => differences.has(file))) throw new Error("Landed content differs from the exact signed prepared scope.");
    const landedScope = await changedPaths(cwd, landedParent, landed);
    if (![...scope].some(file => landedScope.has(file)) && !parents.includes(sourceHead)) {
      throw new Error("The selected landed commit did not integrate any of the signed prepared scope.");
    }
  } else if (replacement.archived_head !== sourceHead) {
    throw new Error("Archive must explicitly retain the exact signed prepared source.");
  }
  const evidence: SupersedingIntegration = { prepared_head: sourceHead, prepared_target: targetBase,
    landed_parent: landedParent, destination_head: retainedHead, prepared_paths: [...scope].sort() };
  if (args.pull_request && args.repository) {
    const repository = historicalHost ?? (args.repository_id ? { id: args.repository_id, fullName: args.repository } : undefined);
    const origin = await git(["config", "--local", "--get-all", "remote.origin.url"], cwd);
    const originRepository = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([^\s]+?)(?:\.git)?$/i.exec(origin)?.[1];
    if (!repository || !Number.isSafeInteger(repository.id) || repository.id <= 0 ||
        repository.fullName !== args.repository || originRepository?.toLowerCase() !== args.repository.toLowerCase() ||
        args.repository_id !== undefined && repository.id !== args.repository_id) {
      throw new Error("Authenticated hosted repository differs from the selected retained repository.");
    }
    const target = `refs/heads/${args.integration_branch}`;
    const pull = await host.readPullRequest(repository, args.pull_request);
    if (pull.number !== args.pull_request || pull.state !== "closed" || !pull.merged || pull.draft || pull.landed !== landed ||
        pull.target.ref !== target || pull.target.repository?.id !== repository.id || pull.target.repository.fullName !== repository.fullName ||
        !exactOid.test(pull.source.head)) throw new Error("Authenticated PR result or destination differs from the exact supersession selection.");
    const targetHead = await host.readBranchHead(repository, target);
    if (!exactOid.test(targetHead)) throw new Error("Authenticated hosted destination has no exact current head.");
    await assertAncestry(cwd, landed, targetHead, "Authenticated hosted target does not retain the selected PR result.");
    evidence.hosted = { repository, number: pull.number, target_ref: target, target_head: targetHead, source_head: pull.source.head };
    if (replacement) {
      if (pull.source.head !== replacement.replacement_head || pull.source.repository?.id !== repository.id ||
          pull.source.repository.fullName !== repository.fullName) {
        throw new Error("Authenticated PR source does not match the exact approved same-repository replacement.");
      }
      await git(["check-ref-format", replacement.archived_ref], cwd);
      const archiveHead = await host.readBranchHead(repository, replacement.archived_ref);
      if (archiveHead !== sourceHead) throw new Error("Canonical hosted archive does not retain the exact original prepared head.");
      const localRef = replacement.archived_ref;
      const trackingRef = `refs/remotes/origin/${localRef.slice("refs/heads/".length)}`;
      const observed = await gitRaw(["for-each-ref", "--format=%(refname)%00%(objectname)%00%(symref)", localRef, trackingRef], cwd);
      for (const row of observed.trim().split(/\r?\n/).filter(Boolean)) {
        const [ref, head, symbolic] = row.split("\0");
        if ((ref === localRef || ref === trackingRef) && (head !== sourceHead || symbolic !== "")) {
          throw new Error("Exact local archive observation changed from the authenticated hosted archive.");
        }
      }
      if (!host.readCommitTree) throw new Error("Archived replacement requires authenticated hosted commit trees.");
      const replacementTree = await host.readCommitTree(repository, replacement.replacement_head);
      const landedTree = await host.readCommitTree(repository, landed);
      if (!exactOid.test(replacementTree) || landedTree !== replacementTree ||
          await git(["rev-parse", "--verify", `${landed}^{tree}`], cwd) !== landedTree) {
        throw new Error("The exact replacement and landed trees differ or lack independently verified Git identity.");
      }
      const tracking = `refs/remotes/origin/${args.integration_branch}`;
      if (await git(["rev-parse", "--verify", `${tracking}^{commit}`], cwd) !== targetHead) {
        throw new Error("The local tracking target does not match the authenticated hosted destination.");
      }
      evidence.destination_head = targetHead;
      evidence.archived_replacement = { ...replacement, historical_common_git_dir: path.resolve(replacement.historical_common_git_dir),
        retained_common_git_dir: selection.commonGitDir, replacement_tree: replacementTree };
    }
  }
  return evidence;
}
