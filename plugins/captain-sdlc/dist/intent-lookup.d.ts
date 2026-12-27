export declare function lookupRepositoryIntent(dataRoot: string, { checkout, query }: {
    checkout: string;
    query: string;
}, operator: boolean): Promise<{
    read_only: boolean;
    repository: {
        primary_checkout: string;
        common_git_dir: string;
    };
    status: string;
    candidates: unknown[] | null;
} | {
    read_only: boolean;
    repository: null;
    status: string;
    candidates: null;
    next_step: {
        command: string;
        arguments: {
            checkout: string;
            query: string;
        };
    };
}>;
