import { type GitHubInvocation } from "./github-host-transport.js";
import type { TaskEvidenceGitTransport } from "./task-evidence-git-publication.js";
type RefCreate = Parameters<TaskEvidenceGitTransport["createRef"]>[0];
export type GitHubEvidencePublicationScope = RefCreate & {
    origin: string;
    candidateDirectory: string;
    maxBytes: number;
};
type Dependencies = {
    invoke?: GitHubInvocation;
    push?: (args: ["push", ...string[]], cwd: string) => Promise<void>;
};
export declare function createGitHubEvidencePublicationTransport(input: GitHubEvidencePublicationScope, dependencies?: Dependencies): TaskEvidenceGitTransport;
export {};
