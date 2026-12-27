type State = "verified" | "missing" | "changed" | "inaccessible" | "ownership-unverified" | "outside-limit";
type Item = {
    kind: "git" | "archive" | "archive_file";
    path: string;
    state: State;
    evidence_id: string;
    head?: string;
    branch?: string;
    common_git_dir?: string;
    bytes?: number;
    expected_sha256?: string;
    next_action: string;
};
type Root = {
    path: string;
    state: "observed" | "inaccessible" | "partial";
    available_bytes?: number;
};
export declare function inventoryRecoveryRoots(selected: readonly string[], knownCommonGitDir?: string): Promise<{
    read_only: true;
    observed_at: string;
    roots: Root[];
    items: Item[];
}>;
export {};
