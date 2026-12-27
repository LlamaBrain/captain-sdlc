import type { GitHubIssueObservation } from "./github-host-transport.js";
import type { HostedRepository } from "./hosted-squash.js";
import type { ExternalTaskReference, Run } from "./lifecycle.js";
export declare function readNativeTaskIssue<Observation extends Pick<GitHubIssueObservation, "repository" | "visibility" | "number" | "nodeId">>(run: Run, selector: ExternalTaskReference, readIssue: (repository: HostedRepository, number: number) => Promise<Observation>): Promise<{
    state: "local_only" | "unavailable";
} | {
    state: "observed";
    issue: Observation;
} | {
    state: "blocked";
    reason: string;
} | {
    lineage: {
        split_from_task_id?: string | undefined;
        parent_task_id?: string | undefined;
        selected_key: {
            key: string;
            state: "retired" | "current";
        };
        plan: {
            path: string;
            sha256: string;
            commit: string;
        };
    };
    state: "observed";
    issue: Observation;
    reason?: undefined;
}>;
