import type { GitReader } from "./git-safe-status.js";
export declare function readGitPaths(root: string, git: GitReader, selectors: string[][]): Promise<string[]>;
