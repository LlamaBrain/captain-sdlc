import type { GitHubHostTransport } from "./github-host-transport.js";
import type { HostedRepository } from "./hosted-squash.js";
export declare const exactOid: RegExp;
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
    archived_replacement?: {
        archived_ref: string;
        archived_head: string;
        replacement_head: string;
        historical_common_git_dir: string;
    };
};
export type SupersedingIntegration = {
    prepared_head: string;
    prepared_target: string;
    landed_parent: string;
    destination_head: string;
    prepared_paths: string[];
    hosted?: {
        repository: HostedRepository;
        number: number;
        target_ref: string;
        target_head: string;
        source_head: string;
    };
    archived_replacement?: NonNullable<PrepSupersessionArgs["archived_replacement"]> & {
        retained_common_git_dir: string;
        replacement_tree: string;
    };
};
export declare function validateSupersessionArgs(args: PrepSupersessionArgs): void;
export declare function verifySupersedingIntegration(args: PrepSupersessionArgs, selection: {
    cwd: string;
    commonGitDir: string;
    targetBranch: string;
    targetBase: string;
    sourceHead: string;
    retainedHead: string;
    historicalHost?: HostedRepository;
}, host: GitHubHostTransport): Promise<SupersedingIntegration>;
