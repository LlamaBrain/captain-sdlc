import type { GitHubIssueObservation } from "./github-host-transport.js";
import type { HostedRepository } from "./hosted-squash.js";
import type { ExternalTaskReference, Run } from "./lifecycle.js";
import { resolveRepositoryNativeLineageBinding } from "./repository-native-lineage-binding.js";
import { readConfiguredTaskIssue } from "./repository-native-policy.js";

export async function readNativeTaskIssue<Observation extends Pick<GitHubIssueObservation, "repository" | "visibility" | "number" | "nodeId">>(
    run: Run, selector: ExternalTaskReference, readIssue: (repository: HostedRepository, number: number) => Promise<Observation>) {
  const policy = run.policy.repositoryNative;
  const mapped = await resolveRepositoryNativeLineageBinding({
    projectRoot: run.projectRoot, baseHead: run.baseHead, policy, selector, expectedTaskId: run.taskId,
  });
  if (mapped.status === "blocked" || mapped.status === "not_found") {
    return { state: "blocked" as const, reason: mapped.status === "blocked" ? mapped.reason : "legacy_task_not_found" };
  }
  const observed = await readConfiguredTaskIssue(policy, mapped.status === "mapped" ? mapped.selector : selector, readIssue);
  if (observed.state !== "observed" || mapped.status !== "mapped") return observed;
  if (observed.issue.nodeId !== mapped.expectedIssueNodeId) return { state: "blocked" as const, reason: "issue_node_changed" };
  return { ...observed, lineage: { selected_key: mapped.matchedKey, plan: mapped.plan,
    ...(mapped.parentTaskId ? { parent_task_id: mapped.parentTaskId } : {}),
    ...(mapped.splitFromTaskId ? { split_from_task_id: mapped.splitFromTaskId } : {}) } };
}
