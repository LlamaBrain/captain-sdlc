import { z } from "zod";
import { type GitHubInvocation } from "../github-host-transport.js";
declare const jobSchema: z.ZodObject<{
    id: z.ZodNumber;
    name: z.ZodString;
    headSha: z.ZodNullable<z.ZodString>;
    status: z.ZodString;
    conclusion: z.ZodNullable<z.ZodString>;
    createdAt: z.ZodNullable<z.ZodEffects<z.ZodString, string, string>>;
    startedAt: z.ZodNullable<z.ZodEffects<z.ZodString, string, string>>;
    completedAt: z.ZodNullable<z.ZodEffects<z.ZodString, string, string>>;
    url: z.ZodString;
    labels: z.ZodArray<z.ZodString, "many">;
    runnerId: z.ZodNullable<z.ZodNumber>;
    runnerGroupId: z.ZodNullable<z.ZodNumber>;
    checkRunId: z.ZodNullable<z.ZodNumber>;
    steps: z.ZodArray<z.ZodObject<{
        name: z.ZodString;
        number: z.ZodNumber;
        status: z.ZodString;
        conclusion: z.ZodNullable<z.ZodString>;
        startedAt: z.ZodNullable<z.ZodEffects<z.ZodString, string, string>>;
        completedAt: z.ZodNullable<z.ZodEffects<z.ZodString, string, string>>;
    }, "strict", z.ZodTypeAny, {
        number: number;
        status: string;
        name: string;
        conclusion: string | null;
        startedAt: string | null;
        completedAt: string | null;
    }, {
        number: number;
        status: string;
        name: string;
        conclusion: string | null;
        startedAt: string | null;
        completedAt: string | null;
    }>, "many">;
}, "strict", z.ZodTypeAny, {
    id: number;
    status: string;
    name: string;
    url: string;
    conclusion: string | null;
    startedAt: string | null;
    createdAt: string | null;
    completedAt: string | null;
    headSha: string | null;
    labels: string[];
    runnerId: number | null;
    runnerGroupId: number | null;
    checkRunId: number | null;
    steps: {
        number: number;
        status: string;
        name: string;
        conclusion: string | null;
        startedAt: string | null;
        completedAt: string | null;
    }[];
}, {
    id: number;
    status: string;
    name: string;
    url: string;
    conclusion: string | null;
    startedAt: string | null;
    createdAt: string | null;
    completedAt: string | null;
    headSha: string | null;
    labels: string[];
    runnerId: number | null;
    runnerGroupId: number | null;
    checkRunId: number | null;
    steps: {
        number: number;
        status: string;
        name: string;
        conclusion: string | null;
        startedAt: string | null;
        completedAt: string | null;
    }[];
}>;
declare const attemptSchema: z.ZodObject<{
    number: z.ZodNumber;
    status: z.ZodString;
    conclusion: z.ZodNullable<z.ZodString>;
    startedAt: z.ZodNullable<z.ZodEffects<z.ZodString, string, string>>;
    headSha: z.ZodString;
    checkSuiteId: z.ZodNullable<z.ZodNumber>;
    jobs: z.ZodArray<z.ZodObject<{
        id: z.ZodNumber;
        name: z.ZodString;
        headSha: z.ZodNullable<z.ZodString>;
        status: z.ZodString;
        conclusion: z.ZodNullable<z.ZodString>;
        createdAt: z.ZodNullable<z.ZodEffects<z.ZodString, string, string>>;
        startedAt: z.ZodNullable<z.ZodEffects<z.ZodString, string, string>>;
        completedAt: z.ZodNullable<z.ZodEffects<z.ZodString, string, string>>;
        url: z.ZodString;
        labels: z.ZodArray<z.ZodString, "many">;
        runnerId: z.ZodNullable<z.ZodNumber>;
        runnerGroupId: z.ZodNullable<z.ZodNumber>;
        checkRunId: z.ZodNullable<z.ZodNumber>;
        steps: z.ZodArray<z.ZodObject<{
            name: z.ZodString;
            number: z.ZodNumber;
            status: z.ZodString;
            conclusion: z.ZodNullable<z.ZodString>;
            startedAt: z.ZodNullable<z.ZodEffects<z.ZodString, string, string>>;
            completedAt: z.ZodNullable<z.ZodEffects<z.ZodString, string, string>>;
        }, "strict", z.ZodTypeAny, {
            number: number;
            status: string;
            name: string;
            conclusion: string | null;
            startedAt: string | null;
            completedAt: string | null;
        }, {
            number: number;
            status: string;
            name: string;
            conclusion: string | null;
            startedAt: string | null;
            completedAt: string | null;
        }>, "many">;
    }, "strict", z.ZodTypeAny, {
        id: number;
        status: string;
        name: string;
        url: string;
        conclusion: string | null;
        startedAt: string | null;
        createdAt: string | null;
        completedAt: string | null;
        headSha: string | null;
        labels: string[];
        runnerId: number | null;
        runnerGroupId: number | null;
        checkRunId: number | null;
        steps: {
            number: number;
            status: string;
            name: string;
            conclusion: string | null;
            startedAt: string | null;
            completedAt: string | null;
        }[];
    }, {
        id: number;
        status: string;
        name: string;
        url: string;
        conclusion: string | null;
        startedAt: string | null;
        createdAt: string | null;
        completedAt: string | null;
        headSha: string | null;
        labels: string[];
        runnerId: number | null;
        runnerGroupId: number | null;
        checkRunId: number | null;
        steps: {
            number: number;
            status: string;
            name: string;
            conclusion: string | null;
            startedAt: string | null;
            completedAt: string | null;
        }[];
    }>, "many">;
    complete: z.ZodBoolean;
    readAt: z.ZodEffects<z.ZodString, string, string>;
    source: z.ZodOptional<z.ZodEnum<["github", "cache"]>>;
    referencedWorkflows: z.ZodOptional<z.ZodArray<z.ZodObject<{
        path: z.ZodString;
        sha: z.ZodString;
    }, "strict", z.ZodTypeAny, {
        path: string;
        sha: string;
    }, {
        path: string;
        sha: string;
    }>, "many">>;
}, "strict", z.ZodTypeAny, {
    number: number;
    status: string;
    complete: boolean;
    conclusion: string | null;
    startedAt: string | null;
    headSha: string;
    checkSuiteId: number | null;
    jobs: {
        id: number;
        status: string;
        name: string;
        url: string;
        conclusion: string | null;
        startedAt: string | null;
        createdAt: string | null;
        completedAt: string | null;
        headSha: string | null;
        labels: string[];
        runnerId: number | null;
        runnerGroupId: number | null;
        checkRunId: number | null;
        steps: {
            number: number;
            status: string;
            name: string;
            conclusion: string | null;
            startedAt: string | null;
            completedAt: string | null;
        }[];
    }[];
    readAt: string;
    source?: "github" | "cache" | undefined;
    referencedWorkflows?: {
        path: string;
        sha: string;
    }[] | undefined;
}, {
    number: number;
    status: string;
    complete: boolean;
    conclusion: string | null;
    startedAt: string | null;
    headSha: string;
    checkSuiteId: number | null;
    jobs: {
        id: number;
        status: string;
        name: string;
        url: string;
        conclusion: string | null;
        startedAt: string | null;
        createdAt: string | null;
        completedAt: string | null;
        headSha: string | null;
        labels: string[];
        runnerId: number | null;
        runnerGroupId: number | null;
        checkRunId: number | null;
        steps: {
            number: number;
            status: string;
            name: string;
            conclusion: string | null;
            startedAt: string | null;
            completedAt: string | null;
        }[];
    }[];
    readAt: string;
    source?: "github" | "cache" | undefined;
    referencedWorkflows?: {
        path: string;
        sha: string;
    }[] | undefined;
}>;
declare const runSchema: z.ZodObject<{
    id: z.ZodNumber;
    workflowId: z.ZodNumber;
    path: z.ZodNullable<z.ZodString>;
    event: z.ZodString;
    headSha: z.ZodString;
    headBranch: z.ZodNullable<z.ZodString>;
    headRepositoryId: z.ZodNullable<z.ZodNumber>;
    createdAt: z.ZodEffects<z.ZodString, string, string>;
    updatedAt: z.ZodEffects<z.ZodString, string, string>;
    status: z.ZodString;
    conclusion: z.ZodNullable<z.ZodString>;
    runAttempt: z.ZodNumber;
    url: z.ZodString;
    pullRequests: z.ZodArray<z.ZodObject<{
        number: z.ZodNumber;
        headSha: z.ZodNullable<z.ZodString>;
        headRef: z.ZodNullable<z.ZodString>;
        headRepositoryId: z.ZodNullable<z.ZodNumber>;
        baseSha: z.ZodNullable<z.ZodString>;
        baseRef: z.ZodNullable<z.ZodString>;
        baseRepositoryId: z.ZodNullable<z.ZodNumber>;
    }, "strict", z.ZodTypeAny, {
        number: number;
        baseSha: string | null;
        headSha: string | null;
        headRef: string | null;
        headRepositoryId: number | null;
        baseRef: string | null;
        baseRepositoryId: number | null;
    }, {
        number: number;
        baseSha: string | null;
        headSha: string | null;
        headRef: string | null;
        headRepositoryId: number | null;
        baseRef: string | null;
        baseRepositoryId: number | null;
    }>, "many">;
    referencedWorkflows: z.ZodOptional<z.ZodArray<z.ZodObject<{
        path: z.ZodString;
        sha: z.ZodString;
    }, "strict", z.ZodTypeAny, {
        path: string;
        sha: string;
    }, {
        path: string;
        sha: string;
    }>, "many">>;
    attempts: z.ZodArray<z.ZodObject<{
        number: z.ZodNumber;
        status: z.ZodString;
        conclusion: z.ZodNullable<z.ZodString>;
        startedAt: z.ZodNullable<z.ZodEffects<z.ZodString, string, string>>;
        headSha: z.ZodString;
        checkSuiteId: z.ZodNullable<z.ZodNumber>;
        jobs: z.ZodArray<z.ZodObject<{
            id: z.ZodNumber;
            name: z.ZodString;
            headSha: z.ZodNullable<z.ZodString>;
            status: z.ZodString;
            conclusion: z.ZodNullable<z.ZodString>;
            createdAt: z.ZodNullable<z.ZodEffects<z.ZodString, string, string>>;
            startedAt: z.ZodNullable<z.ZodEffects<z.ZodString, string, string>>;
            completedAt: z.ZodNullable<z.ZodEffects<z.ZodString, string, string>>;
            url: z.ZodString;
            labels: z.ZodArray<z.ZodString, "many">;
            runnerId: z.ZodNullable<z.ZodNumber>;
            runnerGroupId: z.ZodNullable<z.ZodNumber>;
            checkRunId: z.ZodNullable<z.ZodNumber>;
            steps: z.ZodArray<z.ZodObject<{
                name: z.ZodString;
                number: z.ZodNumber;
                status: z.ZodString;
                conclusion: z.ZodNullable<z.ZodString>;
                startedAt: z.ZodNullable<z.ZodEffects<z.ZodString, string, string>>;
                completedAt: z.ZodNullable<z.ZodEffects<z.ZodString, string, string>>;
            }, "strict", z.ZodTypeAny, {
                number: number;
                status: string;
                name: string;
                conclusion: string | null;
                startedAt: string | null;
                completedAt: string | null;
            }, {
                number: number;
                status: string;
                name: string;
                conclusion: string | null;
                startedAt: string | null;
                completedAt: string | null;
            }>, "many">;
        }, "strict", z.ZodTypeAny, {
            id: number;
            status: string;
            name: string;
            url: string;
            conclusion: string | null;
            startedAt: string | null;
            createdAt: string | null;
            completedAt: string | null;
            headSha: string | null;
            labels: string[];
            runnerId: number | null;
            runnerGroupId: number | null;
            checkRunId: number | null;
            steps: {
                number: number;
                status: string;
                name: string;
                conclusion: string | null;
                startedAt: string | null;
                completedAt: string | null;
            }[];
        }, {
            id: number;
            status: string;
            name: string;
            url: string;
            conclusion: string | null;
            startedAt: string | null;
            createdAt: string | null;
            completedAt: string | null;
            headSha: string | null;
            labels: string[];
            runnerId: number | null;
            runnerGroupId: number | null;
            checkRunId: number | null;
            steps: {
                number: number;
                status: string;
                name: string;
                conclusion: string | null;
                startedAt: string | null;
                completedAt: string | null;
            }[];
        }>, "many">;
        complete: z.ZodBoolean;
        readAt: z.ZodEffects<z.ZodString, string, string>;
        source: z.ZodOptional<z.ZodEnum<["github", "cache"]>>;
        referencedWorkflows: z.ZodOptional<z.ZodArray<z.ZodObject<{
            path: z.ZodString;
            sha: z.ZodString;
        }, "strict", z.ZodTypeAny, {
            path: string;
            sha: string;
        }, {
            path: string;
            sha: string;
        }>, "many">>;
    }, "strict", z.ZodTypeAny, {
        number: number;
        status: string;
        complete: boolean;
        conclusion: string | null;
        startedAt: string | null;
        headSha: string;
        checkSuiteId: number | null;
        jobs: {
            id: number;
            status: string;
            name: string;
            url: string;
            conclusion: string | null;
            startedAt: string | null;
            createdAt: string | null;
            completedAt: string | null;
            headSha: string | null;
            labels: string[];
            runnerId: number | null;
            runnerGroupId: number | null;
            checkRunId: number | null;
            steps: {
                number: number;
                status: string;
                name: string;
                conclusion: string | null;
                startedAt: string | null;
                completedAt: string | null;
            }[];
        }[];
        readAt: string;
        source?: "github" | "cache" | undefined;
        referencedWorkflows?: {
            path: string;
            sha: string;
        }[] | undefined;
    }, {
        number: number;
        status: string;
        complete: boolean;
        conclusion: string | null;
        startedAt: string | null;
        headSha: string;
        checkSuiteId: number | null;
        jobs: {
            id: number;
            status: string;
            name: string;
            url: string;
            conclusion: string | null;
            startedAt: string | null;
            createdAt: string | null;
            completedAt: string | null;
            headSha: string | null;
            labels: string[];
            runnerId: number | null;
            runnerGroupId: number | null;
            checkRunId: number | null;
            steps: {
                number: number;
                status: string;
                name: string;
                conclusion: string | null;
                startedAt: string | null;
                completedAt: string | null;
            }[];
        }[];
        readAt: string;
        source?: "github" | "cache" | undefined;
        referencedWorkflows?: {
            path: string;
            sha: string;
        }[] | undefined;
    }>, "many">;
    artifacts: z.ZodOptional<z.ZodObject<{
        complete: z.ZodBoolean;
        entries: z.ZodArray<z.ZodObject<{
            id: z.ZodNumber;
            name: z.ZodString;
            sizeBytes: z.ZodNumber;
            expired: z.ZodBoolean;
            digest: z.ZodNullable<z.ZodString>;
            url: z.ZodString;
        }, "strict", z.ZodTypeAny, {
            id: number;
            name: string;
            url: string;
            sizeBytes: number;
            expired: boolean;
            digest: string | null;
        }, {
            id: number;
            name: string;
            url: string;
            sizeBytes: number;
            expired: boolean;
            digest: string | null;
        }>, "many">;
    }, "strict", z.ZodTypeAny, {
        entries: {
            id: number;
            name: string;
            url: string;
            sizeBytes: number;
            expired: boolean;
            digest: string | null;
        }[];
        complete: boolean;
    }, {
        entries: {
            id: number;
            name: string;
            url: string;
            sizeBytes: number;
            expired: boolean;
            digest: string | null;
        }[];
        complete: boolean;
    }>>;
    workflowDefinitions: z.ZodOptional<z.ZodArray<z.ZodObject<{
        path: z.ZodString;
        revision: z.ZodString;
        blob: z.ZodString;
        url: z.ZodString;
    }, "strict", z.ZodTypeAny, {
        path: string;
        revision: string;
        blob: string;
        url: string;
    }, {
        path: string;
        revision: string;
        blob: string;
        url: string;
    }>, "many">>;
}, "strict", z.ZodTypeAny, {
    id: number;
    path: string | null;
    workflowId: number;
    event: string;
    status: string;
    url: string;
    conclusion: string | null;
    createdAt: string;
    attempts: {
        number: number;
        status: string;
        complete: boolean;
        conclusion: string | null;
        startedAt: string | null;
        headSha: string;
        checkSuiteId: number | null;
        jobs: {
            id: number;
            status: string;
            name: string;
            url: string;
            conclusion: string | null;
            startedAt: string | null;
            createdAt: string | null;
            completedAt: string | null;
            headSha: string | null;
            labels: string[];
            runnerId: number | null;
            runnerGroupId: number | null;
            checkRunId: number | null;
            steps: {
                number: number;
                status: string;
                name: string;
                conclusion: string | null;
                startedAt: string | null;
                completedAt: string | null;
            }[];
        }[];
        readAt: string;
        source?: "github" | "cache" | undefined;
        referencedWorkflows?: {
            path: string;
            sha: string;
        }[] | undefined;
    }[];
    headSha: string;
    headRepositoryId: number | null;
    headBranch: string | null;
    updatedAt: string;
    runAttempt: number;
    pullRequests: {
        number: number;
        baseSha: string | null;
        headSha: string | null;
        headRef: string | null;
        headRepositoryId: number | null;
        baseRef: string | null;
        baseRepositoryId: number | null;
    }[];
    artifacts?: {
        entries: {
            id: number;
            name: string;
            url: string;
            sizeBytes: number;
            expired: boolean;
            digest: string | null;
        }[];
        complete: boolean;
    } | undefined;
    referencedWorkflows?: {
        path: string;
        sha: string;
    }[] | undefined;
    workflowDefinitions?: {
        path: string;
        revision: string;
        blob: string;
        url: string;
    }[] | undefined;
}, {
    id: number;
    path: string | null;
    workflowId: number;
    event: string;
    status: string;
    url: string;
    conclusion: string | null;
    createdAt: string;
    attempts: {
        number: number;
        status: string;
        complete: boolean;
        conclusion: string | null;
        startedAt: string | null;
        headSha: string;
        checkSuiteId: number | null;
        jobs: {
            id: number;
            status: string;
            name: string;
            url: string;
            conclusion: string | null;
            startedAt: string | null;
            createdAt: string | null;
            completedAt: string | null;
            headSha: string | null;
            labels: string[];
            runnerId: number | null;
            runnerGroupId: number | null;
            checkRunId: number | null;
            steps: {
                number: number;
                status: string;
                name: string;
                conclusion: string | null;
                startedAt: string | null;
                completedAt: string | null;
            }[];
        }[];
        readAt: string;
        source?: "github" | "cache" | undefined;
        referencedWorkflows?: {
            path: string;
            sha: string;
        }[] | undefined;
    }[];
    headSha: string;
    headRepositoryId: number | null;
    headBranch: string | null;
    updatedAt: string;
    runAttempt: number;
    pullRequests: {
        number: number;
        baseSha: string | null;
        headSha: string | null;
        headRef: string | null;
        headRepositoryId: number | null;
        baseRef: string | null;
        baseRepositoryId: number | null;
    }[];
    artifacts?: {
        entries: {
            id: number;
            name: string;
            url: string;
            sizeBytes: number;
            expired: boolean;
            digest: string | null;
        }[];
        complete: boolean;
    } | undefined;
    referencedWorkflows?: {
        path: string;
        sha: string;
    }[] | undefined;
    workflowDefinitions?: {
        path: string;
        revision: string;
        blob: string;
        url: string;
    }[] | undefined;
}>;
declare const repositorySchema: z.ZodObject<{
    repository: z.ZodObject<{
        id: z.ZodNumber;
        fullName: z.ZodEffects<z.ZodString, string, string>;
    }, "strict", z.ZodTypeAny, {
        id: number;
        fullName: string;
    }, {
        id: number;
        fullName: string;
    }>;
    runs: z.ZodArray<z.ZodObject<{
        id: z.ZodNumber;
        workflowId: z.ZodNumber;
        path: z.ZodNullable<z.ZodString>;
        event: z.ZodString;
        headSha: z.ZodString;
        headBranch: z.ZodNullable<z.ZodString>;
        headRepositoryId: z.ZodNullable<z.ZodNumber>;
        createdAt: z.ZodEffects<z.ZodString, string, string>;
        updatedAt: z.ZodEffects<z.ZodString, string, string>;
        status: z.ZodString;
        conclusion: z.ZodNullable<z.ZodString>;
        runAttempt: z.ZodNumber;
        url: z.ZodString;
        pullRequests: z.ZodArray<z.ZodObject<{
            number: z.ZodNumber;
            headSha: z.ZodNullable<z.ZodString>;
            headRef: z.ZodNullable<z.ZodString>;
            headRepositoryId: z.ZodNullable<z.ZodNumber>;
            baseSha: z.ZodNullable<z.ZodString>;
            baseRef: z.ZodNullable<z.ZodString>;
            baseRepositoryId: z.ZodNullable<z.ZodNumber>;
        }, "strict", z.ZodTypeAny, {
            number: number;
            baseSha: string | null;
            headSha: string | null;
            headRef: string | null;
            headRepositoryId: number | null;
            baseRef: string | null;
            baseRepositoryId: number | null;
        }, {
            number: number;
            baseSha: string | null;
            headSha: string | null;
            headRef: string | null;
            headRepositoryId: number | null;
            baseRef: string | null;
            baseRepositoryId: number | null;
        }>, "many">;
        referencedWorkflows: z.ZodOptional<z.ZodArray<z.ZodObject<{
            path: z.ZodString;
            sha: z.ZodString;
        }, "strict", z.ZodTypeAny, {
            path: string;
            sha: string;
        }, {
            path: string;
            sha: string;
        }>, "many">>;
        attempts: z.ZodArray<z.ZodObject<{
            number: z.ZodNumber;
            status: z.ZodString;
            conclusion: z.ZodNullable<z.ZodString>;
            startedAt: z.ZodNullable<z.ZodEffects<z.ZodString, string, string>>;
            headSha: z.ZodString;
            checkSuiteId: z.ZodNullable<z.ZodNumber>;
            jobs: z.ZodArray<z.ZodObject<{
                id: z.ZodNumber;
                name: z.ZodString;
                headSha: z.ZodNullable<z.ZodString>;
                status: z.ZodString;
                conclusion: z.ZodNullable<z.ZodString>;
                createdAt: z.ZodNullable<z.ZodEffects<z.ZodString, string, string>>;
                startedAt: z.ZodNullable<z.ZodEffects<z.ZodString, string, string>>;
                completedAt: z.ZodNullable<z.ZodEffects<z.ZodString, string, string>>;
                url: z.ZodString;
                labels: z.ZodArray<z.ZodString, "many">;
                runnerId: z.ZodNullable<z.ZodNumber>;
                runnerGroupId: z.ZodNullable<z.ZodNumber>;
                checkRunId: z.ZodNullable<z.ZodNumber>;
                steps: z.ZodArray<z.ZodObject<{
                    name: z.ZodString;
                    number: z.ZodNumber;
                    status: z.ZodString;
                    conclusion: z.ZodNullable<z.ZodString>;
                    startedAt: z.ZodNullable<z.ZodEffects<z.ZodString, string, string>>;
                    completedAt: z.ZodNullable<z.ZodEffects<z.ZodString, string, string>>;
                }, "strict", z.ZodTypeAny, {
                    number: number;
                    status: string;
                    name: string;
                    conclusion: string | null;
                    startedAt: string | null;
                    completedAt: string | null;
                }, {
                    number: number;
                    status: string;
                    name: string;
                    conclusion: string | null;
                    startedAt: string | null;
                    completedAt: string | null;
                }>, "many">;
            }, "strict", z.ZodTypeAny, {
                id: number;
                status: string;
                name: string;
                url: string;
                conclusion: string | null;
                startedAt: string | null;
                createdAt: string | null;
                completedAt: string | null;
                headSha: string | null;
                labels: string[];
                runnerId: number | null;
                runnerGroupId: number | null;
                checkRunId: number | null;
                steps: {
                    number: number;
                    status: string;
                    name: string;
                    conclusion: string | null;
                    startedAt: string | null;
                    completedAt: string | null;
                }[];
            }, {
                id: number;
                status: string;
                name: string;
                url: string;
                conclusion: string | null;
                startedAt: string | null;
                createdAt: string | null;
                completedAt: string | null;
                headSha: string | null;
                labels: string[];
                runnerId: number | null;
                runnerGroupId: number | null;
                checkRunId: number | null;
                steps: {
                    number: number;
                    status: string;
                    name: string;
                    conclusion: string | null;
                    startedAt: string | null;
                    completedAt: string | null;
                }[];
            }>, "many">;
            complete: z.ZodBoolean;
            readAt: z.ZodEffects<z.ZodString, string, string>;
            source: z.ZodOptional<z.ZodEnum<["github", "cache"]>>;
            referencedWorkflows: z.ZodOptional<z.ZodArray<z.ZodObject<{
                path: z.ZodString;
                sha: z.ZodString;
            }, "strict", z.ZodTypeAny, {
                path: string;
                sha: string;
            }, {
                path: string;
                sha: string;
            }>, "many">>;
        }, "strict", z.ZodTypeAny, {
            number: number;
            status: string;
            complete: boolean;
            conclusion: string | null;
            startedAt: string | null;
            headSha: string;
            checkSuiteId: number | null;
            jobs: {
                id: number;
                status: string;
                name: string;
                url: string;
                conclusion: string | null;
                startedAt: string | null;
                createdAt: string | null;
                completedAt: string | null;
                headSha: string | null;
                labels: string[];
                runnerId: number | null;
                runnerGroupId: number | null;
                checkRunId: number | null;
                steps: {
                    number: number;
                    status: string;
                    name: string;
                    conclusion: string | null;
                    startedAt: string | null;
                    completedAt: string | null;
                }[];
            }[];
            readAt: string;
            source?: "github" | "cache" | undefined;
            referencedWorkflows?: {
                path: string;
                sha: string;
            }[] | undefined;
        }, {
            number: number;
            status: string;
            complete: boolean;
            conclusion: string | null;
            startedAt: string | null;
            headSha: string;
            checkSuiteId: number | null;
            jobs: {
                id: number;
                status: string;
                name: string;
                url: string;
                conclusion: string | null;
                startedAt: string | null;
                createdAt: string | null;
                completedAt: string | null;
                headSha: string | null;
                labels: string[];
                runnerId: number | null;
                runnerGroupId: number | null;
                checkRunId: number | null;
                steps: {
                    number: number;
                    status: string;
                    name: string;
                    conclusion: string | null;
                    startedAt: string | null;
                    completedAt: string | null;
                }[];
            }[];
            readAt: string;
            source?: "github" | "cache" | undefined;
            referencedWorkflows?: {
                path: string;
                sha: string;
            }[] | undefined;
        }>, "many">;
        artifacts: z.ZodOptional<z.ZodObject<{
            complete: z.ZodBoolean;
            entries: z.ZodArray<z.ZodObject<{
                id: z.ZodNumber;
                name: z.ZodString;
                sizeBytes: z.ZodNumber;
                expired: z.ZodBoolean;
                digest: z.ZodNullable<z.ZodString>;
                url: z.ZodString;
            }, "strict", z.ZodTypeAny, {
                id: number;
                name: string;
                url: string;
                sizeBytes: number;
                expired: boolean;
                digest: string | null;
            }, {
                id: number;
                name: string;
                url: string;
                sizeBytes: number;
                expired: boolean;
                digest: string | null;
            }>, "many">;
        }, "strict", z.ZodTypeAny, {
            entries: {
                id: number;
                name: string;
                url: string;
                sizeBytes: number;
                expired: boolean;
                digest: string | null;
            }[];
            complete: boolean;
        }, {
            entries: {
                id: number;
                name: string;
                url: string;
                sizeBytes: number;
                expired: boolean;
                digest: string | null;
            }[];
            complete: boolean;
        }>>;
        workflowDefinitions: z.ZodOptional<z.ZodArray<z.ZodObject<{
            path: z.ZodString;
            revision: z.ZodString;
            blob: z.ZodString;
            url: z.ZodString;
        }, "strict", z.ZodTypeAny, {
            path: string;
            revision: string;
            blob: string;
            url: string;
        }, {
            path: string;
            revision: string;
            blob: string;
            url: string;
        }>, "many">>;
    }, "strict", z.ZodTypeAny, {
        id: number;
        path: string | null;
        workflowId: number;
        event: string;
        status: string;
        url: string;
        conclusion: string | null;
        createdAt: string;
        attempts: {
            number: number;
            status: string;
            complete: boolean;
            conclusion: string | null;
            startedAt: string | null;
            headSha: string;
            checkSuiteId: number | null;
            jobs: {
                id: number;
                status: string;
                name: string;
                url: string;
                conclusion: string | null;
                startedAt: string | null;
                createdAt: string | null;
                completedAt: string | null;
                headSha: string | null;
                labels: string[];
                runnerId: number | null;
                runnerGroupId: number | null;
                checkRunId: number | null;
                steps: {
                    number: number;
                    status: string;
                    name: string;
                    conclusion: string | null;
                    startedAt: string | null;
                    completedAt: string | null;
                }[];
            }[];
            readAt: string;
            source?: "github" | "cache" | undefined;
            referencedWorkflows?: {
                path: string;
                sha: string;
            }[] | undefined;
        }[];
        headSha: string;
        headRepositoryId: number | null;
        headBranch: string | null;
        updatedAt: string;
        runAttempt: number;
        pullRequests: {
            number: number;
            baseSha: string | null;
            headSha: string | null;
            headRef: string | null;
            headRepositoryId: number | null;
            baseRef: string | null;
            baseRepositoryId: number | null;
        }[];
        artifacts?: {
            entries: {
                id: number;
                name: string;
                url: string;
                sizeBytes: number;
                expired: boolean;
                digest: string | null;
            }[];
            complete: boolean;
        } | undefined;
        referencedWorkflows?: {
            path: string;
            sha: string;
        }[] | undefined;
        workflowDefinitions?: {
            path: string;
            revision: string;
            blob: string;
            url: string;
        }[] | undefined;
    }, {
        id: number;
        path: string | null;
        workflowId: number;
        event: string;
        status: string;
        url: string;
        conclusion: string | null;
        createdAt: string;
        attempts: {
            number: number;
            status: string;
            complete: boolean;
            conclusion: string | null;
            startedAt: string | null;
            headSha: string;
            checkSuiteId: number | null;
            jobs: {
                id: number;
                status: string;
                name: string;
                url: string;
                conclusion: string | null;
                startedAt: string | null;
                createdAt: string | null;
                completedAt: string | null;
                headSha: string | null;
                labels: string[];
                runnerId: number | null;
                runnerGroupId: number | null;
                checkRunId: number | null;
                steps: {
                    number: number;
                    status: string;
                    name: string;
                    conclusion: string | null;
                    startedAt: string | null;
                    completedAt: string | null;
                }[];
            }[];
            readAt: string;
            source?: "github" | "cache" | undefined;
            referencedWorkflows?: {
                path: string;
                sha: string;
            }[] | undefined;
        }[];
        headSha: string;
        headRepositoryId: number | null;
        headBranch: string | null;
        updatedAt: string;
        runAttempt: number;
        pullRequests: {
            number: number;
            baseSha: string | null;
            headSha: string | null;
            headRef: string | null;
            headRepositoryId: number | null;
            baseRef: string | null;
            baseRepositoryId: number | null;
        }[];
        artifacts?: {
            entries: {
                id: number;
                name: string;
                url: string;
                sizeBytes: number;
                expired: boolean;
                digest: string | null;
            }[];
            complete: boolean;
        } | undefined;
        referencedWorkflows?: {
            path: string;
            sha: string;
        }[] | undefined;
        workflowDefinitions?: {
            path: string;
            revision: string;
            blob: string;
            url: string;
        }[] | undefined;
    }>, "many">;
    coverage: z.ZodObject<{
        state: z.ZodEnum<["complete", "partial", "unavailable"]>;
        gaps: z.ZodArray<z.ZodObject<{
            code: z.ZodString;
            nextRead: z.ZodString;
        }, "strict", z.ZodTypeAny, {
            code: string;
            nextRead: string;
        }, {
            code: string;
            nextRead: string;
        }>, "many">;
    }, "strict", z.ZodTypeAny, {
        state: "unavailable" | "complete" | "partial";
        gaps: {
            code: string;
            nextRead: string;
        }[];
    }, {
        state: "unavailable" | "complete" | "partial";
        gaps: {
            code: string;
            nextRead: string;
        }[];
    }>;
}, "strict", z.ZodTypeAny, {
    repository: {
        id: number;
        fullName: string;
    };
    coverage: {
        state: "unavailable" | "complete" | "partial";
        gaps: {
            code: string;
            nextRead: string;
        }[];
    };
    runs: {
        id: number;
        path: string | null;
        workflowId: number;
        event: string;
        status: string;
        url: string;
        conclusion: string | null;
        createdAt: string;
        attempts: {
            number: number;
            status: string;
            complete: boolean;
            conclusion: string | null;
            startedAt: string | null;
            headSha: string;
            checkSuiteId: number | null;
            jobs: {
                id: number;
                status: string;
                name: string;
                url: string;
                conclusion: string | null;
                startedAt: string | null;
                createdAt: string | null;
                completedAt: string | null;
                headSha: string | null;
                labels: string[];
                runnerId: number | null;
                runnerGroupId: number | null;
                checkRunId: number | null;
                steps: {
                    number: number;
                    status: string;
                    name: string;
                    conclusion: string | null;
                    startedAt: string | null;
                    completedAt: string | null;
                }[];
            }[];
            readAt: string;
            source?: "github" | "cache" | undefined;
            referencedWorkflows?: {
                path: string;
                sha: string;
            }[] | undefined;
        }[];
        headSha: string;
        headRepositoryId: number | null;
        headBranch: string | null;
        updatedAt: string;
        runAttempt: number;
        pullRequests: {
            number: number;
            baseSha: string | null;
            headSha: string | null;
            headRef: string | null;
            headRepositoryId: number | null;
            baseRef: string | null;
            baseRepositoryId: number | null;
        }[];
        artifacts?: {
            entries: {
                id: number;
                name: string;
                url: string;
                sizeBytes: number;
                expired: boolean;
                digest: string | null;
            }[];
            complete: boolean;
        } | undefined;
        referencedWorkflows?: {
            path: string;
            sha: string;
        }[] | undefined;
        workflowDefinitions?: {
            path: string;
            revision: string;
            blob: string;
            url: string;
        }[] | undefined;
    }[];
}, {
    repository: {
        id: number;
        fullName: string;
    };
    coverage: {
        state: "unavailable" | "complete" | "partial";
        gaps: {
            code: string;
            nextRead: string;
        }[];
    };
    runs: {
        id: number;
        path: string | null;
        workflowId: number;
        event: string;
        status: string;
        url: string;
        conclusion: string | null;
        createdAt: string;
        attempts: {
            number: number;
            status: string;
            complete: boolean;
            conclusion: string | null;
            startedAt: string | null;
            headSha: string;
            checkSuiteId: number | null;
            jobs: {
                id: number;
                status: string;
                name: string;
                url: string;
                conclusion: string | null;
                startedAt: string | null;
                createdAt: string | null;
                completedAt: string | null;
                headSha: string | null;
                labels: string[];
                runnerId: number | null;
                runnerGroupId: number | null;
                checkRunId: number | null;
                steps: {
                    number: number;
                    status: string;
                    name: string;
                    conclusion: string | null;
                    startedAt: string | null;
                    completedAt: string | null;
                }[];
            }[];
            readAt: string;
            source?: "github" | "cache" | undefined;
            referencedWorkflows?: {
                path: string;
                sha: string;
            }[] | undefined;
        }[];
        headSha: string;
        headRepositoryId: number | null;
        headBranch: string | null;
        updatedAt: string;
        runAttempt: number;
        pullRequests: {
            number: number;
            baseSha: string | null;
            headSha: string | null;
            headRef: string | null;
            headRepositoryId: number | null;
            baseRef: string | null;
            baseRepositoryId: number | null;
        }[];
        artifacts?: {
            entries: {
                id: number;
                name: string;
                url: string;
                sizeBytes: number;
                expired: boolean;
                digest: string | null;
            }[];
            complete: boolean;
        } | undefined;
        referencedWorkflows?: {
            path: string;
            sha: string;
        }[] | undefined;
        workflowDefinitions?: {
            path: string;
            revision: string;
            blob: string;
            url: string;
        }[] | undefined;
    }[];
}>;
export declare const hostedActionsSnapshotSchema: z.ZodObject<{
    schemaVersion: z.ZodLiteral<1>;
    source: z.ZodEnum<["github", "fixture", "operator"]>;
    observedAt: z.ZodEffects<z.ZodString, string, string>;
    window: z.ZodEffects<z.ZodObject<{
        start: z.ZodEffects<z.ZodString, string, string>;
        end: z.ZodEffects<z.ZodString, string, string>;
    }, "strict", z.ZodTypeAny, {
        end: string;
        start: string;
    }, {
        end: string;
        start: string;
    }>, {
        end: string;
        start: string;
    }, {
        end: string;
        start: string;
    }>;
    repositories: z.ZodArray<z.ZodObject<{
        repository: z.ZodObject<{
            id: z.ZodNumber;
            fullName: z.ZodEffects<z.ZodString, string, string>;
        }, "strict", z.ZodTypeAny, {
            id: number;
            fullName: string;
        }, {
            id: number;
            fullName: string;
        }>;
        runs: z.ZodArray<z.ZodObject<{
            id: z.ZodNumber;
            workflowId: z.ZodNumber;
            path: z.ZodNullable<z.ZodString>;
            event: z.ZodString;
            headSha: z.ZodString;
            headBranch: z.ZodNullable<z.ZodString>;
            headRepositoryId: z.ZodNullable<z.ZodNumber>;
            createdAt: z.ZodEffects<z.ZodString, string, string>;
            updatedAt: z.ZodEffects<z.ZodString, string, string>;
            status: z.ZodString;
            conclusion: z.ZodNullable<z.ZodString>;
            runAttempt: z.ZodNumber;
            url: z.ZodString;
            pullRequests: z.ZodArray<z.ZodObject<{
                number: z.ZodNumber;
                headSha: z.ZodNullable<z.ZodString>;
                headRef: z.ZodNullable<z.ZodString>;
                headRepositoryId: z.ZodNullable<z.ZodNumber>;
                baseSha: z.ZodNullable<z.ZodString>;
                baseRef: z.ZodNullable<z.ZodString>;
                baseRepositoryId: z.ZodNullable<z.ZodNumber>;
            }, "strict", z.ZodTypeAny, {
                number: number;
                baseSha: string | null;
                headSha: string | null;
                headRef: string | null;
                headRepositoryId: number | null;
                baseRef: string | null;
                baseRepositoryId: number | null;
            }, {
                number: number;
                baseSha: string | null;
                headSha: string | null;
                headRef: string | null;
                headRepositoryId: number | null;
                baseRef: string | null;
                baseRepositoryId: number | null;
            }>, "many">;
            referencedWorkflows: z.ZodOptional<z.ZodArray<z.ZodObject<{
                path: z.ZodString;
                sha: z.ZodString;
            }, "strict", z.ZodTypeAny, {
                path: string;
                sha: string;
            }, {
                path: string;
                sha: string;
            }>, "many">>;
            attempts: z.ZodArray<z.ZodObject<{
                number: z.ZodNumber;
                status: z.ZodString;
                conclusion: z.ZodNullable<z.ZodString>;
                startedAt: z.ZodNullable<z.ZodEffects<z.ZodString, string, string>>;
                headSha: z.ZodString;
                checkSuiteId: z.ZodNullable<z.ZodNumber>;
                jobs: z.ZodArray<z.ZodObject<{
                    id: z.ZodNumber;
                    name: z.ZodString;
                    headSha: z.ZodNullable<z.ZodString>;
                    status: z.ZodString;
                    conclusion: z.ZodNullable<z.ZodString>;
                    createdAt: z.ZodNullable<z.ZodEffects<z.ZodString, string, string>>;
                    startedAt: z.ZodNullable<z.ZodEffects<z.ZodString, string, string>>;
                    completedAt: z.ZodNullable<z.ZodEffects<z.ZodString, string, string>>;
                    url: z.ZodString;
                    labels: z.ZodArray<z.ZodString, "many">;
                    runnerId: z.ZodNullable<z.ZodNumber>;
                    runnerGroupId: z.ZodNullable<z.ZodNumber>;
                    checkRunId: z.ZodNullable<z.ZodNumber>;
                    steps: z.ZodArray<z.ZodObject<{
                        name: z.ZodString;
                        number: z.ZodNumber;
                        status: z.ZodString;
                        conclusion: z.ZodNullable<z.ZodString>;
                        startedAt: z.ZodNullable<z.ZodEffects<z.ZodString, string, string>>;
                        completedAt: z.ZodNullable<z.ZodEffects<z.ZodString, string, string>>;
                    }, "strict", z.ZodTypeAny, {
                        number: number;
                        status: string;
                        name: string;
                        conclusion: string | null;
                        startedAt: string | null;
                        completedAt: string | null;
                    }, {
                        number: number;
                        status: string;
                        name: string;
                        conclusion: string | null;
                        startedAt: string | null;
                        completedAt: string | null;
                    }>, "many">;
                }, "strict", z.ZodTypeAny, {
                    id: number;
                    status: string;
                    name: string;
                    url: string;
                    conclusion: string | null;
                    startedAt: string | null;
                    createdAt: string | null;
                    completedAt: string | null;
                    headSha: string | null;
                    labels: string[];
                    runnerId: number | null;
                    runnerGroupId: number | null;
                    checkRunId: number | null;
                    steps: {
                        number: number;
                        status: string;
                        name: string;
                        conclusion: string | null;
                        startedAt: string | null;
                        completedAt: string | null;
                    }[];
                }, {
                    id: number;
                    status: string;
                    name: string;
                    url: string;
                    conclusion: string | null;
                    startedAt: string | null;
                    createdAt: string | null;
                    completedAt: string | null;
                    headSha: string | null;
                    labels: string[];
                    runnerId: number | null;
                    runnerGroupId: number | null;
                    checkRunId: number | null;
                    steps: {
                        number: number;
                        status: string;
                        name: string;
                        conclusion: string | null;
                        startedAt: string | null;
                        completedAt: string | null;
                    }[];
                }>, "many">;
                complete: z.ZodBoolean;
                readAt: z.ZodEffects<z.ZodString, string, string>;
                source: z.ZodOptional<z.ZodEnum<["github", "cache"]>>;
                referencedWorkflows: z.ZodOptional<z.ZodArray<z.ZodObject<{
                    path: z.ZodString;
                    sha: z.ZodString;
                }, "strict", z.ZodTypeAny, {
                    path: string;
                    sha: string;
                }, {
                    path: string;
                    sha: string;
                }>, "many">>;
            }, "strict", z.ZodTypeAny, {
                number: number;
                status: string;
                complete: boolean;
                conclusion: string | null;
                startedAt: string | null;
                headSha: string;
                checkSuiteId: number | null;
                jobs: {
                    id: number;
                    status: string;
                    name: string;
                    url: string;
                    conclusion: string | null;
                    startedAt: string | null;
                    createdAt: string | null;
                    completedAt: string | null;
                    headSha: string | null;
                    labels: string[];
                    runnerId: number | null;
                    runnerGroupId: number | null;
                    checkRunId: number | null;
                    steps: {
                        number: number;
                        status: string;
                        name: string;
                        conclusion: string | null;
                        startedAt: string | null;
                        completedAt: string | null;
                    }[];
                }[];
                readAt: string;
                source?: "github" | "cache" | undefined;
                referencedWorkflows?: {
                    path: string;
                    sha: string;
                }[] | undefined;
            }, {
                number: number;
                status: string;
                complete: boolean;
                conclusion: string | null;
                startedAt: string | null;
                headSha: string;
                checkSuiteId: number | null;
                jobs: {
                    id: number;
                    status: string;
                    name: string;
                    url: string;
                    conclusion: string | null;
                    startedAt: string | null;
                    createdAt: string | null;
                    completedAt: string | null;
                    headSha: string | null;
                    labels: string[];
                    runnerId: number | null;
                    runnerGroupId: number | null;
                    checkRunId: number | null;
                    steps: {
                        number: number;
                        status: string;
                        name: string;
                        conclusion: string | null;
                        startedAt: string | null;
                        completedAt: string | null;
                    }[];
                }[];
                readAt: string;
                source?: "github" | "cache" | undefined;
                referencedWorkflows?: {
                    path: string;
                    sha: string;
                }[] | undefined;
            }>, "many">;
            artifacts: z.ZodOptional<z.ZodObject<{
                complete: z.ZodBoolean;
                entries: z.ZodArray<z.ZodObject<{
                    id: z.ZodNumber;
                    name: z.ZodString;
                    sizeBytes: z.ZodNumber;
                    expired: z.ZodBoolean;
                    digest: z.ZodNullable<z.ZodString>;
                    url: z.ZodString;
                }, "strict", z.ZodTypeAny, {
                    id: number;
                    name: string;
                    url: string;
                    sizeBytes: number;
                    expired: boolean;
                    digest: string | null;
                }, {
                    id: number;
                    name: string;
                    url: string;
                    sizeBytes: number;
                    expired: boolean;
                    digest: string | null;
                }>, "many">;
            }, "strict", z.ZodTypeAny, {
                entries: {
                    id: number;
                    name: string;
                    url: string;
                    sizeBytes: number;
                    expired: boolean;
                    digest: string | null;
                }[];
                complete: boolean;
            }, {
                entries: {
                    id: number;
                    name: string;
                    url: string;
                    sizeBytes: number;
                    expired: boolean;
                    digest: string | null;
                }[];
                complete: boolean;
            }>>;
            workflowDefinitions: z.ZodOptional<z.ZodArray<z.ZodObject<{
                path: z.ZodString;
                revision: z.ZodString;
                blob: z.ZodString;
                url: z.ZodString;
            }, "strict", z.ZodTypeAny, {
                path: string;
                revision: string;
                blob: string;
                url: string;
            }, {
                path: string;
                revision: string;
                blob: string;
                url: string;
            }>, "many">>;
        }, "strict", z.ZodTypeAny, {
            id: number;
            path: string | null;
            workflowId: number;
            event: string;
            status: string;
            url: string;
            conclusion: string | null;
            createdAt: string;
            attempts: {
                number: number;
                status: string;
                complete: boolean;
                conclusion: string | null;
                startedAt: string | null;
                headSha: string;
                checkSuiteId: number | null;
                jobs: {
                    id: number;
                    status: string;
                    name: string;
                    url: string;
                    conclusion: string | null;
                    startedAt: string | null;
                    createdAt: string | null;
                    completedAt: string | null;
                    headSha: string | null;
                    labels: string[];
                    runnerId: number | null;
                    runnerGroupId: number | null;
                    checkRunId: number | null;
                    steps: {
                        number: number;
                        status: string;
                        name: string;
                        conclusion: string | null;
                        startedAt: string | null;
                        completedAt: string | null;
                    }[];
                }[];
                readAt: string;
                source?: "github" | "cache" | undefined;
                referencedWorkflows?: {
                    path: string;
                    sha: string;
                }[] | undefined;
            }[];
            headSha: string;
            headRepositoryId: number | null;
            headBranch: string | null;
            updatedAt: string;
            runAttempt: number;
            pullRequests: {
                number: number;
                baseSha: string | null;
                headSha: string | null;
                headRef: string | null;
                headRepositoryId: number | null;
                baseRef: string | null;
                baseRepositoryId: number | null;
            }[];
            artifacts?: {
                entries: {
                    id: number;
                    name: string;
                    url: string;
                    sizeBytes: number;
                    expired: boolean;
                    digest: string | null;
                }[];
                complete: boolean;
            } | undefined;
            referencedWorkflows?: {
                path: string;
                sha: string;
            }[] | undefined;
            workflowDefinitions?: {
                path: string;
                revision: string;
                blob: string;
                url: string;
            }[] | undefined;
        }, {
            id: number;
            path: string | null;
            workflowId: number;
            event: string;
            status: string;
            url: string;
            conclusion: string | null;
            createdAt: string;
            attempts: {
                number: number;
                status: string;
                complete: boolean;
                conclusion: string | null;
                startedAt: string | null;
                headSha: string;
                checkSuiteId: number | null;
                jobs: {
                    id: number;
                    status: string;
                    name: string;
                    url: string;
                    conclusion: string | null;
                    startedAt: string | null;
                    createdAt: string | null;
                    completedAt: string | null;
                    headSha: string | null;
                    labels: string[];
                    runnerId: number | null;
                    runnerGroupId: number | null;
                    checkRunId: number | null;
                    steps: {
                        number: number;
                        status: string;
                        name: string;
                        conclusion: string | null;
                        startedAt: string | null;
                        completedAt: string | null;
                    }[];
                }[];
                readAt: string;
                source?: "github" | "cache" | undefined;
                referencedWorkflows?: {
                    path: string;
                    sha: string;
                }[] | undefined;
            }[];
            headSha: string;
            headRepositoryId: number | null;
            headBranch: string | null;
            updatedAt: string;
            runAttempt: number;
            pullRequests: {
                number: number;
                baseSha: string | null;
                headSha: string | null;
                headRef: string | null;
                headRepositoryId: number | null;
                baseRef: string | null;
                baseRepositoryId: number | null;
            }[];
            artifacts?: {
                entries: {
                    id: number;
                    name: string;
                    url: string;
                    sizeBytes: number;
                    expired: boolean;
                    digest: string | null;
                }[];
                complete: boolean;
            } | undefined;
            referencedWorkflows?: {
                path: string;
                sha: string;
            }[] | undefined;
            workflowDefinitions?: {
                path: string;
                revision: string;
                blob: string;
                url: string;
            }[] | undefined;
        }>, "many">;
        coverage: z.ZodObject<{
            state: z.ZodEnum<["complete", "partial", "unavailable"]>;
            gaps: z.ZodArray<z.ZodObject<{
                code: z.ZodString;
                nextRead: z.ZodString;
            }, "strict", z.ZodTypeAny, {
                code: string;
                nextRead: string;
            }, {
                code: string;
                nextRead: string;
            }>, "many">;
        }, "strict", z.ZodTypeAny, {
            state: "unavailable" | "complete" | "partial";
            gaps: {
                code: string;
                nextRead: string;
            }[];
        }, {
            state: "unavailable" | "complete" | "partial";
            gaps: {
                code: string;
                nextRead: string;
            }[];
        }>;
    }, "strict", z.ZodTypeAny, {
        repository: {
            id: number;
            fullName: string;
        };
        coverage: {
            state: "unavailable" | "complete" | "partial";
            gaps: {
                code: string;
                nextRead: string;
            }[];
        };
        runs: {
            id: number;
            path: string | null;
            workflowId: number;
            event: string;
            status: string;
            url: string;
            conclusion: string | null;
            createdAt: string;
            attempts: {
                number: number;
                status: string;
                complete: boolean;
                conclusion: string | null;
                startedAt: string | null;
                headSha: string;
                checkSuiteId: number | null;
                jobs: {
                    id: number;
                    status: string;
                    name: string;
                    url: string;
                    conclusion: string | null;
                    startedAt: string | null;
                    createdAt: string | null;
                    completedAt: string | null;
                    headSha: string | null;
                    labels: string[];
                    runnerId: number | null;
                    runnerGroupId: number | null;
                    checkRunId: number | null;
                    steps: {
                        number: number;
                        status: string;
                        name: string;
                        conclusion: string | null;
                        startedAt: string | null;
                        completedAt: string | null;
                    }[];
                }[];
                readAt: string;
                source?: "github" | "cache" | undefined;
                referencedWorkflows?: {
                    path: string;
                    sha: string;
                }[] | undefined;
            }[];
            headSha: string;
            headRepositoryId: number | null;
            headBranch: string | null;
            updatedAt: string;
            runAttempt: number;
            pullRequests: {
                number: number;
                baseSha: string | null;
                headSha: string | null;
                headRef: string | null;
                headRepositoryId: number | null;
                baseRef: string | null;
                baseRepositoryId: number | null;
            }[];
            artifacts?: {
                entries: {
                    id: number;
                    name: string;
                    url: string;
                    sizeBytes: number;
                    expired: boolean;
                    digest: string | null;
                }[];
                complete: boolean;
            } | undefined;
            referencedWorkflows?: {
                path: string;
                sha: string;
            }[] | undefined;
            workflowDefinitions?: {
                path: string;
                revision: string;
                blob: string;
                url: string;
            }[] | undefined;
        }[];
    }, {
        repository: {
            id: number;
            fullName: string;
        };
        coverage: {
            state: "unavailable" | "complete" | "partial";
            gaps: {
                code: string;
                nextRead: string;
            }[];
        };
        runs: {
            id: number;
            path: string | null;
            workflowId: number;
            event: string;
            status: string;
            url: string;
            conclusion: string | null;
            createdAt: string;
            attempts: {
                number: number;
                status: string;
                complete: boolean;
                conclusion: string | null;
                startedAt: string | null;
                headSha: string;
                checkSuiteId: number | null;
                jobs: {
                    id: number;
                    status: string;
                    name: string;
                    url: string;
                    conclusion: string | null;
                    startedAt: string | null;
                    createdAt: string | null;
                    completedAt: string | null;
                    headSha: string | null;
                    labels: string[];
                    runnerId: number | null;
                    runnerGroupId: number | null;
                    checkRunId: number | null;
                    steps: {
                        number: number;
                        status: string;
                        name: string;
                        conclusion: string | null;
                        startedAt: string | null;
                        completedAt: string | null;
                    }[];
                }[];
                readAt: string;
                source?: "github" | "cache" | undefined;
                referencedWorkflows?: {
                    path: string;
                    sha: string;
                }[] | undefined;
            }[];
            headSha: string;
            headRepositoryId: number | null;
            headBranch: string | null;
            updatedAt: string;
            runAttempt: number;
            pullRequests: {
                number: number;
                baseSha: string | null;
                headSha: string | null;
                headRef: string | null;
                headRepositoryId: number | null;
                baseRef: string | null;
                baseRepositoryId: number | null;
            }[];
            artifacts?: {
                entries: {
                    id: number;
                    name: string;
                    url: string;
                    sizeBytes: number;
                    expired: boolean;
                    digest: string | null;
                }[];
                complete: boolean;
            } | undefined;
            referencedWorkflows?: {
                path: string;
                sha: string;
            }[] | undefined;
            workflowDefinitions?: {
                path: string;
                revision: string;
                blob: string;
                url: string;
            }[] | undefined;
        }[];
    }>, "many">;
    overhead: z.ZodObject<{
        requests: z.ZodNumber;
        elapsedMs: z.ZodNumber;
        reusedAttempts: z.ZodNumber;
        retainedJobBytes: z.ZodOptional<z.ZodNumber>;
    }, "strict", z.ZodTypeAny, {
        elapsedMs: number;
        requests: number;
        reusedAttempts: number;
        retainedJobBytes?: number | undefined;
    }, {
        elapsedMs: number;
        requests: number;
        reusedAttempts: number;
        retainedJobBytes?: number | undefined;
    }>;
}, "strict", z.ZodTypeAny, {
    schemaVersion: 1;
    source: "operator" | "github" | "fixture";
    observedAt: string;
    repositories: {
        repository: {
            id: number;
            fullName: string;
        };
        coverage: {
            state: "unavailable" | "complete" | "partial";
            gaps: {
                code: string;
                nextRead: string;
            }[];
        };
        runs: {
            id: number;
            path: string | null;
            workflowId: number;
            event: string;
            status: string;
            url: string;
            conclusion: string | null;
            createdAt: string;
            attempts: {
                number: number;
                status: string;
                complete: boolean;
                conclusion: string | null;
                startedAt: string | null;
                headSha: string;
                checkSuiteId: number | null;
                jobs: {
                    id: number;
                    status: string;
                    name: string;
                    url: string;
                    conclusion: string | null;
                    startedAt: string | null;
                    createdAt: string | null;
                    completedAt: string | null;
                    headSha: string | null;
                    labels: string[];
                    runnerId: number | null;
                    runnerGroupId: number | null;
                    checkRunId: number | null;
                    steps: {
                        number: number;
                        status: string;
                        name: string;
                        conclusion: string | null;
                        startedAt: string | null;
                        completedAt: string | null;
                    }[];
                }[];
                readAt: string;
                source?: "github" | "cache" | undefined;
                referencedWorkflows?: {
                    path: string;
                    sha: string;
                }[] | undefined;
            }[];
            headSha: string;
            headRepositoryId: number | null;
            headBranch: string | null;
            updatedAt: string;
            runAttempt: number;
            pullRequests: {
                number: number;
                baseSha: string | null;
                headSha: string | null;
                headRef: string | null;
                headRepositoryId: number | null;
                baseRef: string | null;
                baseRepositoryId: number | null;
            }[];
            artifacts?: {
                entries: {
                    id: number;
                    name: string;
                    url: string;
                    sizeBytes: number;
                    expired: boolean;
                    digest: string | null;
                }[];
                complete: boolean;
            } | undefined;
            referencedWorkflows?: {
                path: string;
                sha: string;
            }[] | undefined;
            workflowDefinitions?: {
                path: string;
                revision: string;
                blob: string;
                url: string;
            }[] | undefined;
        }[];
    }[];
    window: {
        end: string;
        start: string;
    };
    overhead: {
        elapsedMs: number;
        requests: number;
        reusedAttempts: number;
        retainedJobBytes?: number | undefined;
    };
}, {
    schemaVersion: 1;
    source: "operator" | "github" | "fixture";
    observedAt: string;
    repositories: {
        repository: {
            id: number;
            fullName: string;
        };
        coverage: {
            state: "unavailable" | "complete" | "partial";
            gaps: {
                code: string;
                nextRead: string;
            }[];
        };
        runs: {
            id: number;
            path: string | null;
            workflowId: number;
            event: string;
            status: string;
            url: string;
            conclusion: string | null;
            createdAt: string;
            attempts: {
                number: number;
                status: string;
                complete: boolean;
                conclusion: string | null;
                startedAt: string | null;
                headSha: string;
                checkSuiteId: number | null;
                jobs: {
                    id: number;
                    status: string;
                    name: string;
                    url: string;
                    conclusion: string | null;
                    startedAt: string | null;
                    createdAt: string | null;
                    completedAt: string | null;
                    headSha: string | null;
                    labels: string[];
                    runnerId: number | null;
                    runnerGroupId: number | null;
                    checkRunId: number | null;
                    steps: {
                        number: number;
                        status: string;
                        name: string;
                        conclusion: string | null;
                        startedAt: string | null;
                        completedAt: string | null;
                    }[];
                }[];
                readAt: string;
                source?: "github" | "cache" | undefined;
                referencedWorkflows?: {
                    path: string;
                    sha: string;
                }[] | undefined;
            }[];
            headSha: string;
            headRepositoryId: number | null;
            headBranch: string | null;
            updatedAt: string;
            runAttempt: number;
            pullRequests: {
                number: number;
                baseSha: string | null;
                headSha: string | null;
                headRef: string | null;
                headRepositoryId: number | null;
                baseRef: string | null;
                baseRepositoryId: number | null;
            }[];
            artifacts?: {
                entries: {
                    id: number;
                    name: string;
                    url: string;
                    sizeBytes: number;
                    expired: boolean;
                    digest: string | null;
                }[];
                complete: boolean;
            } | undefined;
            referencedWorkflows?: {
                path: string;
                sha: string;
            }[] | undefined;
            workflowDefinitions?: {
                path: string;
                revision: string;
                blob: string;
                url: string;
            }[] | undefined;
        }[];
    }[];
    window: {
        end: string;
        start: string;
    };
    overhead: {
        elapsedMs: number;
        requests: number;
        reusedAttempts: number;
        retainedJobBytes?: number | undefined;
    };
}>;
declare const limitSchema: z.ZodObject<{
    pageSize: z.ZodNumber;
    runPages: z.ZodNumber;
    jobPages: z.ZodNumber;
    maxRunsPerRepository: z.ZodNumber;
    maxAttemptsPerRun: z.ZodNumber;
    maxRequests: z.ZodNumber;
    maxElapsedMs: z.ZodNumber;
    cacheTtlMs: z.ZodNumber;
}, "strict", z.ZodTypeAny, {
    pageSize: number;
    runPages: number;
    jobPages: number;
    maxRunsPerRepository: number;
    maxAttemptsPerRun: number;
    maxRequests: number;
    maxElapsedMs: number;
    cacheTtlMs: number;
}, {
    pageSize: number;
    runPages: number;
    jobPages: number;
    maxRunsPerRepository: number;
    maxAttemptsPerRun: number;
    maxRequests: number;
    maxElapsedMs: number;
    cacheTtlMs: number;
}>;
export declare const hostedActionsQuerySchema: z.ZodEffects<z.ZodObject<{
    repositories: z.ZodArray<z.ZodObject<{
        id: z.ZodNumber;
        fullName: z.ZodEffects<z.ZodString, string, string>;
    }, "strict", z.ZodTypeAny, {
        id: number;
        fullName: string;
    }, {
        id: number;
        fullName: string;
    }>, "many">;
    start: z.ZodEffects<z.ZodString, string, string>;
    end: z.ZodEffects<z.ZodString, string, string>;
    limits: z.ZodOptional<z.ZodObject<{
        pageSize: z.ZodOptional<z.ZodNumber>;
        runPages: z.ZodOptional<z.ZodNumber>;
        jobPages: z.ZodOptional<z.ZodNumber>;
        maxRunsPerRepository: z.ZodOptional<z.ZodNumber>;
        maxAttemptsPerRun: z.ZodOptional<z.ZodNumber>;
        maxRequests: z.ZodOptional<z.ZodNumber>;
        maxElapsedMs: z.ZodOptional<z.ZodNumber>;
        cacheTtlMs: z.ZodOptional<z.ZodNumber>;
    }, "strict", z.ZodTypeAny, {
        pageSize?: number | undefined;
        runPages?: number | undefined;
        jobPages?: number | undefined;
        maxRunsPerRepository?: number | undefined;
        maxAttemptsPerRun?: number | undefined;
        maxRequests?: number | undefined;
        maxElapsedMs?: number | undefined;
        cacheTtlMs?: number | undefined;
    }, {
        pageSize?: number | undefined;
        runPages?: number | undefined;
        jobPages?: number | undefined;
        maxRunsPerRepository?: number | undefined;
        maxAttemptsPerRun?: number | undefined;
        maxRequests?: number | undefined;
        maxElapsedMs?: number | undefined;
        cacheTtlMs?: number | undefined;
    }>>;
    seeds: z.ZodOptional<z.ZodArray<z.ZodObject<{
        repositoryId: z.ZodNumber;
        runId: z.ZodNumber;
    }, "strict", z.ZodTypeAny, {
        runId: number;
        repositoryId: number;
    }, {
        runId: number;
        repositoryId: number;
    }>, "many">>;
    enrichSeeds: z.ZodOptional<z.ZodBoolean>;
    previous: z.ZodOptional<z.ZodObject<{
        schemaVersion: z.ZodLiteral<1>;
        source: z.ZodEnum<["github", "fixture", "operator"]>;
        observedAt: z.ZodEffects<z.ZodString, string, string>;
        window: z.ZodEffects<z.ZodObject<{
            start: z.ZodEffects<z.ZodString, string, string>;
            end: z.ZodEffects<z.ZodString, string, string>;
        }, "strict", z.ZodTypeAny, {
            end: string;
            start: string;
        }, {
            end: string;
            start: string;
        }>, {
            end: string;
            start: string;
        }, {
            end: string;
            start: string;
        }>;
        repositories: z.ZodArray<z.ZodObject<{
            repository: z.ZodObject<{
                id: z.ZodNumber;
                fullName: z.ZodEffects<z.ZodString, string, string>;
            }, "strict", z.ZodTypeAny, {
                id: number;
                fullName: string;
            }, {
                id: number;
                fullName: string;
            }>;
            runs: z.ZodArray<z.ZodObject<{
                id: z.ZodNumber;
                workflowId: z.ZodNumber;
                path: z.ZodNullable<z.ZodString>;
                event: z.ZodString;
                headSha: z.ZodString;
                headBranch: z.ZodNullable<z.ZodString>;
                headRepositoryId: z.ZodNullable<z.ZodNumber>;
                createdAt: z.ZodEffects<z.ZodString, string, string>;
                updatedAt: z.ZodEffects<z.ZodString, string, string>;
                status: z.ZodString;
                conclusion: z.ZodNullable<z.ZodString>;
                runAttempt: z.ZodNumber;
                url: z.ZodString;
                pullRequests: z.ZodArray<z.ZodObject<{
                    number: z.ZodNumber;
                    headSha: z.ZodNullable<z.ZodString>;
                    headRef: z.ZodNullable<z.ZodString>;
                    headRepositoryId: z.ZodNullable<z.ZodNumber>;
                    baseSha: z.ZodNullable<z.ZodString>;
                    baseRef: z.ZodNullable<z.ZodString>;
                    baseRepositoryId: z.ZodNullable<z.ZodNumber>;
                }, "strict", z.ZodTypeAny, {
                    number: number;
                    baseSha: string | null;
                    headSha: string | null;
                    headRef: string | null;
                    headRepositoryId: number | null;
                    baseRef: string | null;
                    baseRepositoryId: number | null;
                }, {
                    number: number;
                    baseSha: string | null;
                    headSha: string | null;
                    headRef: string | null;
                    headRepositoryId: number | null;
                    baseRef: string | null;
                    baseRepositoryId: number | null;
                }>, "many">;
                referencedWorkflows: z.ZodOptional<z.ZodArray<z.ZodObject<{
                    path: z.ZodString;
                    sha: z.ZodString;
                }, "strict", z.ZodTypeAny, {
                    path: string;
                    sha: string;
                }, {
                    path: string;
                    sha: string;
                }>, "many">>;
                attempts: z.ZodArray<z.ZodObject<{
                    number: z.ZodNumber;
                    status: z.ZodString;
                    conclusion: z.ZodNullable<z.ZodString>;
                    startedAt: z.ZodNullable<z.ZodEffects<z.ZodString, string, string>>;
                    headSha: z.ZodString;
                    checkSuiteId: z.ZodNullable<z.ZodNumber>;
                    jobs: z.ZodArray<z.ZodObject<{
                        id: z.ZodNumber;
                        name: z.ZodString;
                        headSha: z.ZodNullable<z.ZodString>;
                        status: z.ZodString;
                        conclusion: z.ZodNullable<z.ZodString>;
                        createdAt: z.ZodNullable<z.ZodEffects<z.ZodString, string, string>>;
                        startedAt: z.ZodNullable<z.ZodEffects<z.ZodString, string, string>>;
                        completedAt: z.ZodNullable<z.ZodEffects<z.ZodString, string, string>>;
                        url: z.ZodString;
                        labels: z.ZodArray<z.ZodString, "many">;
                        runnerId: z.ZodNullable<z.ZodNumber>;
                        runnerGroupId: z.ZodNullable<z.ZodNumber>;
                        checkRunId: z.ZodNullable<z.ZodNumber>;
                        steps: z.ZodArray<z.ZodObject<{
                            name: z.ZodString;
                            number: z.ZodNumber;
                            status: z.ZodString;
                            conclusion: z.ZodNullable<z.ZodString>;
                            startedAt: z.ZodNullable<z.ZodEffects<z.ZodString, string, string>>;
                            completedAt: z.ZodNullable<z.ZodEffects<z.ZodString, string, string>>;
                        }, "strict", z.ZodTypeAny, {
                            number: number;
                            status: string;
                            name: string;
                            conclusion: string | null;
                            startedAt: string | null;
                            completedAt: string | null;
                        }, {
                            number: number;
                            status: string;
                            name: string;
                            conclusion: string | null;
                            startedAt: string | null;
                            completedAt: string | null;
                        }>, "many">;
                    }, "strict", z.ZodTypeAny, {
                        id: number;
                        status: string;
                        name: string;
                        url: string;
                        conclusion: string | null;
                        startedAt: string | null;
                        createdAt: string | null;
                        completedAt: string | null;
                        headSha: string | null;
                        labels: string[];
                        runnerId: number | null;
                        runnerGroupId: number | null;
                        checkRunId: number | null;
                        steps: {
                            number: number;
                            status: string;
                            name: string;
                            conclusion: string | null;
                            startedAt: string | null;
                            completedAt: string | null;
                        }[];
                    }, {
                        id: number;
                        status: string;
                        name: string;
                        url: string;
                        conclusion: string | null;
                        startedAt: string | null;
                        createdAt: string | null;
                        completedAt: string | null;
                        headSha: string | null;
                        labels: string[];
                        runnerId: number | null;
                        runnerGroupId: number | null;
                        checkRunId: number | null;
                        steps: {
                            number: number;
                            status: string;
                            name: string;
                            conclusion: string | null;
                            startedAt: string | null;
                            completedAt: string | null;
                        }[];
                    }>, "many">;
                    complete: z.ZodBoolean;
                    readAt: z.ZodEffects<z.ZodString, string, string>;
                    source: z.ZodOptional<z.ZodEnum<["github", "cache"]>>;
                    referencedWorkflows: z.ZodOptional<z.ZodArray<z.ZodObject<{
                        path: z.ZodString;
                        sha: z.ZodString;
                    }, "strict", z.ZodTypeAny, {
                        path: string;
                        sha: string;
                    }, {
                        path: string;
                        sha: string;
                    }>, "many">>;
                }, "strict", z.ZodTypeAny, {
                    number: number;
                    status: string;
                    complete: boolean;
                    conclusion: string | null;
                    startedAt: string | null;
                    headSha: string;
                    checkSuiteId: number | null;
                    jobs: {
                        id: number;
                        status: string;
                        name: string;
                        url: string;
                        conclusion: string | null;
                        startedAt: string | null;
                        createdAt: string | null;
                        completedAt: string | null;
                        headSha: string | null;
                        labels: string[];
                        runnerId: number | null;
                        runnerGroupId: number | null;
                        checkRunId: number | null;
                        steps: {
                            number: number;
                            status: string;
                            name: string;
                            conclusion: string | null;
                            startedAt: string | null;
                            completedAt: string | null;
                        }[];
                    }[];
                    readAt: string;
                    source?: "github" | "cache" | undefined;
                    referencedWorkflows?: {
                        path: string;
                        sha: string;
                    }[] | undefined;
                }, {
                    number: number;
                    status: string;
                    complete: boolean;
                    conclusion: string | null;
                    startedAt: string | null;
                    headSha: string;
                    checkSuiteId: number | null;
                    jobs: {
                        id: number;
                        status: string;
                        name: string;
                        url: string;
                        conclusion: string | null;
                        startedAt: string | null;
                        createdAt: string | null;
                        completedAt: string | null;
                        headSha: string | null;
                        labels: string[];
                        runnerId: number | null;
                        runnerGroupId: number | null;
                        checkRunId: number | null;
                        steps: {
                            number: number;
                            status: string;
                            name: string;
                            conclusion: string | null;
                            startedAt: string | null;
                            completedAt: string | null;
                        }[];
                    }[];
                    readAt: string;
                    source?: "github" | "cache" | undefined;
                    referencedWorkflows?: {
                        path: string;
                        sha: string;
                    }[] | undefined;
                }>, "many">;
                artifacts: z.ZodOptional<z.ZodObject<{
                    complete: z.ZodBoolean;
                    entries: z.ZodArray<z.ZodObject<{
                        id: z.ZodNumber;
                        name: z.ZodString;
                        sizeBytes: z.ZodNumber;
                        expired: z.ZodBoolean;
                        digest: z.ZodNullable<z.ZodString>;
                        url: z.ZodString;
                    }, "strict", z.ZodTypeAny, {
                        id: number;
                        name: string;
                        url: string;
                        sizeBytes: number;
                        expired: boolean;
                        digest: string | null;
                    }, {
                        id: number;
                        name: string;
                        url: string;
                        sizeBytes: number;
                        expired: boolean;
                        digest: string | null;
                    }>, "many">;
                }, "strict", z.ZodTypeAny, {
                    entries: {
                        id: number;
                        name: string;
                        url: string;
                        sizeBytes: number;
                        expired: boolean;
                        digest: string | null;
                    }[];
                    complete: boolean;
                }, {
                    entries: {
                        id: number;
                        name: string;
                        url: string;
                        sizeBytes: number;
                        expired: boolean;
                        digest: string | null;
                    }[];
                    complete: boolean;
                }>>;
                workflowDefinitions: z.ZodOptional<z.ZodArray<z.ZodObject<{
                    path: z.ZodString;
                    revision: z.ZodString;
                    blob: z.ZodString;
                    url: z.ZodString;
                }, "strict", z.ZodTypeAny, {
                    path: string;
                    revision: string;
                    blob: string;
                    url: string;
                }, {
                    path: string;
                    revision: string;
                    blob: string;
                    url: string;
                }>, "many">>;
            }, "strict", z.ZodTypeAny, {
                id: number;
                path: string | null;
                workflowId: number;
                event: string;
                status: string;
                url: string;
                conclusion: string | null;
                createdAt: string;
                attempts: {
                    number: number;
                    status: string;
                    complete: boolean;
                    conclusion: string | null;
                    startedAt: string | null;
                    headSha: string;
                    checkSuiteId: number | null;
                    jobs: {
                        id: number;
                        status: string;
                        name: string;
                        url: string;
                        conclusion: string | null;
                        startedAt: string | null;
                        createdAt: string | null;
                        completedAt: string | null;
                        headSha: string | null;
                        labels: string[];
                        runnerId: number | null;
                        runnerGroupId: number | null;
                        checkRunId: number | null;
                        steps: {
                            number: number;
                            status: string;
                            name: string;
                            conclusion: string | null;
                            startedAt: string | null;
                            completedAt: string | null;
                        }[];
                    }[];
                    readAt: string;
                    source?: "github" | "cache" | undefined;
                    referencedWorkflows?: {
                        path: string;
                        sha: string;
                    }[] | undefined;
                }[];
                headSha: string;
                headRepositoryId: number | null;
                headBranch: string | null;
                updatedAt: string;
                runAttempt: number;
                pullRequests: {
                    number: number;
                    baseSha: string | null;
                    headSha: string | null;
                    headRef: string | null;
                    headRepositoryId: number | null;
                    baseRef: string | null;
                    baseRepositoryId: number | null;
                }[];
                artifacts?: {
                    entries: {
                        id: number;
                        name: string;
                        url: string;
                        sizeBytes: number;
                        expired: boolean;
                        digest: string | null;
                    }[];
                    complete: boolean;
                } | undefined;
                referencedWorkflows?: {
                    path: string;
                    sha: string;
                }[] | undefined;
                workflowDefinitions?: {
                    path: string;
                    revision: string;
                    blob: string;
                    url: string;
                }[] | undefined;
            }, {
                id: number;
                path: string | null;
                workflowId: number;
                event: string;
                status: string;
                url: string;
                conclusion: string | null;
                createdAt: string;
                attempts: {
                    number: number;
                    status: string;
                    complete: boolean;
                    conclusion: string | null;
                    startedAt: string | null;
                    headSha: string;
                    checkSuiteId: number | null;
                    jobs: {
                        id: number;
                        status: string;
                        name: string;
                        url: string;
                        conclusion: string | null;
                        startedAt: string | null;
                        createdAt: string | null;
                        completedAt: string | null;
                        headSha: string | null;
                        labels: string[];
                        runnerId: number | null;
                        runnerGroupId: number | null;
                        checkRunId: number | null;
                        steps: {
                            number: number;
                            status: string;
                            name: string;
                            conclusion: string | null;
                            startedAt: string | null;
                            completedAt: string | null;
                        }[];
                    }[];
                    readAt: string;
                    source?: "github" | "cache" | undefined;
                    referencedWorkflows?: {
                        path: string;
                        sha: string;
                    }[] | undefined;
                }[];
                headSha: string;
                headRepositoryId: number | null;
                headBranch: string | null;
                updatedAt: string;
                runAttempt: number;
                pullRequests: {
                    number: number;
                    baseSha: string | null;
                    headSha: string | null;
                    headRef: string | null;
                    headRepositoryId: number | null;
                    baseRef: string | null;
                    baseRepositoryId: number | null;
                }[];
                artifacts?: {
                    entries: {
                        id: number;
                        name: string;
                        url: string;
                        sizeBytes: number;
                        expired: boolean;
                        digest: string | null;
                    }[];
                    complete: boolean;
                } | undefined;
                referencedWorkflows?: {
                    path: string;
                    sha: string;
                }[] | undefined;
                workflowDefinitions?: {
                    path: string;
                    revision: string;
                    blob: string;
                    url: string;
                }[] | undefined;
            }>, "many">;
            coverage: z.ZodObject<{
                state: z.ZodEnum<["complete", "partial", "unavailable"]>;
                gaps: z.ZodArray<z.ZodObject<{
                    code: z.ZodString;
                    nextRead: z.ZodString;
                }, "strict", z.ZodTypeAny, {
                    code: string;
                    nextRead: string;
                }, {
                    code: string;
                    nextRead: string;
                }>, "many">;
            }, "strict", z.ZodTypeAny, {
                state: "unavailable" | "complete" | "partial";
                gaps: {
                    code: string;
                    nextRead: string;
                }[];
            }, {
                state: "unavailable" | "complete" | "partial";
                gaps: {
                    code: string;
                    nextRead: string;
                }[];
            }>;
        }, "strict", z.ZodTypeAny, {
            repository: {
                id: number;
                fullName: string;
            };
            coverage: {
                state: "unavailable" | "complete" | "partial";
                gaps: {
                    code: string;
                    nextRead: string;
                }[];
            };
            runs: {
                id: number;
                path: string | null;
                workflowId: number;
                event: string;
                status: string;
                url: string;
                conclusion: string | null;
                createdAt: string;
                attempts: {
                    number: number;
                    status: string;
                    complete: boolean;
                    conclusion: string | null;
                    startedAt: string | null;
                    headSha: string;
                    checkSuiteId: number | null;
                    jobs: {
                        id: number;
                        status: string;
                        name: string;
                        url: string;
                        conclusion: string | null;
                        startedAt: string | null;
                        createdAt: string | null;
                        completedAt: string | null;
                        headSha: string | null;
                        labels: string[];
                        runnerId: number | null;
                        runnerGroupId: number | null;
                        checkRunId: number | null;
                        steps: {
                            number: number;
                            status: string;
                            name: string;
                            conclusion: string | null;
                            startedAt: string | null;
                            completedAt: string | null;
                        }[];
                    }[];
                    readAt: string;
                    source?: "github" | "cache" | undefined;
                    referencedWorkflows?: {
                        path: string;
                        sha: string;
                    }[] | undefined;
                }[];
                headSha: string;
                headRepositoryId: number | null;
                headBranch: string | null;
                updatedAt: string;
                runAttempt: number;
                pullRequests: {
                    number: number;
                    baseSha: string | null;
                    headSha: string | null;
                    headRef: string | null;
                    headRepositoryId: number | null;
                    baseRef: string | null;
                    baseRepositoryId: number | null;
                }[];
                artifacts?: {
                    entries: {
                        id: number;
                        name: string;
                        url: string;
                        sizeBytes: number;
                        expired: boolean;
                        digest: string | null;
                    }[];
                    complete: boolean;
                } | undefined;
                referencedWorkflows?: {
                    path: string;
                    sha: string;
                }[] | undefined;
                workflowDefinitions?: {
                    path: string;
                    revision: string;
                    blob: string;
                    url: string;
                }[] | undefined;
            }[];
        }, {
            repository: {
                id: number;
                fullName: string;
            };
            coverage: {
                state: "unavailable" | "complete" | "partial";
                gaps: {
                    code: string;
                    nextRead: string;
                }[];
            };
            runs: {
                id: number;
                path: string | null;
                workflowId: number;
                event: string;
                status: string;
                url: string;
                conclusion: string | null;
                createdAt: string;
                attempts: {
                    number: number;
                    status: string;
                    complete: boolean;
                    conclusion: string | null;
                    startedAt: string | null;
                    headSha: string;
                    checkSuiteId: number | null;
                    jobs: {
                        id: number;
                        status: string;
                        name: string;
                        url: string;
                        conclusion: string | null;
                        startedAt: string | null;
                        createdAt: string | null;
                        completedAt: string | null;
                        headSha: string | null;
                        labels: string[];
                        runnerId: number | null;
                        runnerGroupId: number | null;
                        checkRunId: number | null;
                        steps: {
                            number: number;
                            status: string;
                            name: string;
                            conclusion: string | null;
                            startedAt: string | null;
                            completedAt: string | null;
                        }[];
                    }[];
                    readAt: string;
                    source?: "github" | "cache" | undefined;
                    referencedWorkflows?: {
                        path: string;
                        sha: string;
                    }[] | undefined;
                }[];
                headSha: string;
                headRepositoryId: number | null;
                headBranch: string | null;
                updatedAt: string;
                runAttempt: number;
                pullRequests: {
                    number: number;
                    baseSha: string | null;
                    headSha: string | null;
                    headRef: string | null;
                    headRepositoryId: number | null;
                    baseRef: string | null;
                    baseRepositoryId: number | null;
                }[];
                artifacts?: {
                    entries: {
                        id: number;
                        name: string;
                        url: string;
                        sizeBytes: number;
                        expired: boolean;
                        digest: string | null;
                    }[];
                    complete: boolean;
                } | undefined;
                referencedWorkflows?: {
                    path: string;
                    sha: string;
                }[] | undefined;
                workflowDefinitions?: {
                    path: string;
                    revision: string;
                    blob: string;
                    url: string;
                }[] | undefined;
            }[];
        }>, "many">;
        overhead: z.ZodObject<{
            requests: z.ZodNumber;
            elapsedMs: z.ZodNumber;
            reusedAttempts: z.ZodNumber;
            retainedJobBytes: z.ZodOptional<z.ZodNumber>;
        }, "strict", z.ZodTypeAny, {
            elapsedMs: number;
            requests: number;
            reusedAttempts: number;
            retainedJobBytes?: number | undefined;
        }, {
            elapsedMs: number;
            requests: number;
            reusedAttempts: number;
            retainedJobBytes?: number | undefined;
        }>;
    }, "strict", z.ZodTypeAny, {
        schemaVersion: 1;
        source: "operator" | "github" | "fixture";
        observedAt: string;
        repositories: {
            repository: {
                id: number;
                fullName: string;
            };
            coverage: {
                state: "unavailable" | "complete" | "partial";
                gaps: {
                    code: string;
                    nextRead: string;
                }[];
            };
            runs: {
                id: number;
                path: string | null;
                workflowId: number;
                event: string;
                status: string;
                url: string;
                conclusion: string | null;
                createdAt: string;
                attempts: {
                    number: number;
                    status: string;
                    complete: boolean;
                    conclusion: string | null;
                    startedAt: string | null;
                    headSha: string;
                    checkSuiteId: number | null;
                    jobs: {
                        id: number;
                        status: string;
                        name: string;
                        url: string;
                        conclusion: string | null;
                        startedAt: string | null;
                        createdAt: string | null;
                        completedAt: string | null;
                        headSha: string | null;
                        labels: string[];
                        runnerId: number | null;
                        runnerGroupId: number | null;
                        checkRunId: number | null;
                        steps: {
                            number: number;
                            status: string;
                            name: string;
                            conclusion: string | null;
                            startedAt: string | null;
                            completedAt: string | null;
                        }[];
                    }[];
                    readAt: string;
                    source?: "github" | "cache" | undefined;
                    referencedWorkflows?: {
                        path: string;
                        sha: string;
                    }[] | undefined;
                }[];
                headSha: string;
                headRepositoryId: number | null;
                headBranch: string | null;
                updatedAt: string;
                runAttempt: number;
                pullRequests: {
                    number: number;
                    baseSha: string | null;
                    headSha: string | null;
                    headRef: string | null;
                    headRepositoryId: number | null;
                    baseRef: string | null;
                    baseRepositoryId: number | null;
                }[];
                artifacts?: {
                    entries: {
                        id: number;
                        name: string;
                        url: string;
                        sizeBytes: number;
                        expired: boolean;
                        digest: string | null;
                    }[];
                    complete: boolean;
                } | undefined;
                referencedWorkflows?: {
                    path: string;
                    sha: string;
                }[] | undefined;
                workflowDefinitions?: {
                    path: string;
                    revision: string;
                    blob: string;
                    url: string;
                }[] | undefined;
            }[];
        }[];
        window: {
            end: string;
            start: string;
        };
        overhead: {
            elapsedMs: number;
            requests: number;
            reusedAttempts: number;
            retainedJobBytes?: number | undefined;
        };
    }, {
        schemaVersion: 1;
        source: "operator" | "github" | "fixture";
        observedAt: string;
        repositories: {
            repository: {
                id: number;
                fullName: string;
            };
            coverage: {
                state: "unavailable" | "complete" | "partial";
                gaps: {
                    code: string;
                    nextRead: string;
                }[];
            };
            runs: {
                id: number;
                path: string | null;
                workflowId: number;
                event: string;
                status: string;
                url: string;
                conclusion: string | null;
                createdAt: string;
                attempts: {
                    number: number;
                    status: string;
                    complete: boolean;
                    conclusion: string | null;
                    startedAt: string | null;
                    headSha: string;
                    checkSuiteId: number | null;
                    jobs: {
                        id: number;
                        status: string;
                        name: string;
                        url: string;
                        conclusion: string | null;
                        startedAt: string | null;
                        createdAt: string | null;
                        completedAt: string | null;
                        headSha: string | null;
                        labels: string[];
                        runnerId: number | null;
                        runnerGroupId: number | null;
                        checkRunId: number | null;
                        steps: {
                            number: number;
                            status: string;
                            name: string;
                            conclusion: string | null;
                            startedAt: string | null;
                            completedAt: string | null;
                        }[];
                    }[];
                    readAt: string;
                    source?: "github" | "cache" | undefined;
                    referencedWorkflows?: {
                        path: string;
                        sha: string;
                    }[] | undefined;
                }[];
                headSha: string;
                headRepositoryId: number | null;
                headBranch: string | null;
                updatedAt: string;
                runAttempt: number;
                pullRequests: {
                    number: number;
                    baseSha: string | null;
                    headSha: string | null;
                    headRef: string | null;
                    headRepositoryId: number | null;
                    baseRef: string | null;
                    baseRepositoryId: number | null;
                }[];
                artifacts?: {
                    entries: {
                        id: number;
                        name: string;
                        url: string;
                        sizeBytes: number;
                        expired: boolean;
                        digest: string | null;
                    }[];
                    complete: boolean;
                } | undefined;
                referencedWorkflows?: {
                    path: string;
                    sha: string;
                }[] | undefined;
                workflowDefinitions?: {
                    path: string;
                    revision: string;
                    blob: string;
                    url: string;
                }[] | undefined;
            }[];
        }[];
        window: {
            end: string;
            start: string;
        };
        overhead: {
            elapsedMs: number;
            requests: number;
            reusedAttempts: number;
            retainedJobBytes?: number | undefined;
        };
    }>>;
}, "strict", z.ZodTypeAny, {
    end: string;
    start: string;
    repositories: {
        id: number;
        fullName: string;
    }[];
    limits?: {
        pageSize?: number | undefined;
        runPages?: number | undefined;
        jobPages?: number | undefined;
        maxRunsPerRepository?: number | undefined;
        maxAttemptsPerRun?: number | undefined;
        maxRequests?: number | undefined;
        maxElapsedMs?: number | undefined;
        cacheTtlMs?: number | undefined;
    } | undefined;
    previous?: {
        schemaVersion: 1;
        source: "operator" | "github" | "fixture";
        observedAt: string;
        repositories: {
            repository: {
                id: number;
                fullName: string;
            };
            coverage: {
                state: "unavailable" | "complete" | "partial";
                gaps: {
                    code: string;
                    nextRead: string;
                }[];
            };
            runs: {
                id: number;
                path: string | null;
                workflowId: number;
                event: string;
                status: string;
                url: string;
                conclusion: string | null;
                createdAt: string;
                attempts: {
                    number: number;
                    status: string;
                    complete: boolean;
                    conclusion: string | null;
                    startedAt: string | null;
                    headSha: string;
                    checkSuiteId: number | null;
                    jobs: {
                        id: number;
                        status: string;
                        name: string;
                        url: string;
                        conclusion: string | null;
                        startedAt: string | null;
                        createdAt: string | null;
                        completedAt: string | null;
                        headSha: string | null;
                        labels: string[];
                        runnerId: number | null;
                        runnerGroupId: number | null;
                        checkRunId: number | null;
                        steps: {
                            number: number;
                            status: string;
                            name: string;
                            conclusion: string | null;
                            startedAt: string | null;
                            completedAt: string | null;
                        }[];
                    }[];
                    readAt: string;
                    source?: "github" | "cache" | undefined;
                    referencedWorkflows?: {
                        path: string;
                        sha: string;
                    }[] | undefined;
                }[];
                headSha: string;
                headRepositoryId: number | null;
                headBranch: string | null;
                updatedAt: string;
                runAttempt: number;
                pullRequests: {
                    number: number;
                    baseSha: string | null;
                    headSha: string | null;
                    headRef: string | null;
                    headRepositoryId: number | null;
                    baseRef: string | null;
                    baseRepositoryId: number | null;
                }[];
                artifacts?: {
                    entries: {
                        id: number;
                        name: string;
                        url: string;
                        sizeBytes: number;
                        expired: boolean;
                        digest: string | null;
                    }[];
                    complete: boolean;
                } | undefined;
                referencedWorkflows?: {
                    path: string;
                    sha: string;
                }[] | undefined;
                workflowDefinitions?: {
                    path: string;
                    revision: string;
                    blob: string;
                    url: string;
                }[] | undefined;
            }[];
        }[];
        window: {
            end: string;
            start: string;
        };
        overhead: {
            elapsedMs: number;
            requests: number;
            reusedAttempts: number;
            retainedJobBytes?: number | undefined;
        };
    } | undefined;
    seeds?: {
        runId: number;
        repositoryId: number;
    }[] | undefined;
    enrichSeeds?: boolean | undefined;
}, {
    end: string;
    start: string;
    repositories: {
        id: number;
        fullName: string;
    }[];
    limits?: {
        pageSize?: number | undefined;
        runPages?: number | undefined;
        jobPages?: number | undefined;
        maxRunsPerRepository?: number | undefined;
        maxAttemptsPerRun?: number | undefined;
        maxRequests?: number | undefined;
        maxElapsedMs?: number | undefined;
        cacheTtlMs?: number | undefined;
    } | undefined;
    previous?: {
        schemaVersion: 1;
        source: "operator" | "github" | "fixture";
        observedAt: string;
        repositories: {
            repository: {
                id: number;
                fullName: string;
            };
            coverage: {
                state: "unavailable" | "complete" | "partial";
                gaps: {
                    code: string;
                    nextRead: string;
                }[];
            };
            runs: {
                id: number;
                path: string | null;
                workflowId: number;
                event: string;
                status: string;
                url: string;
                conclusion: string | null;
                createdAt: string;
                attempts: {
                    number: number;
                    status: string;
                    complete: boolean;
                    conclusion: string | null;
                    startedAt: string | null;
                    headSha: string;
                    checkSuiteId: number | null;
                    jobs: {
                        id: number;
                        status: string;
                        name: string;
                        url: string;
                        conclusion: string | null;
                        startedAt: string | null;
                        createdAt: string | null;
                        completedAt: string | null;
                        headSha: string | null;
                        labels: string[];
                        runnerId: number | null;
                        runnerGroupId: number | null;
                        checkRunId: number | null;
                        steps: {
                            number: number;
                            status: string;
                            name: string;
                            conclusion: string | null;
                            startedAt: string | null;
                            completedAt: string | null;
                        }[];
                    }[];
                    readAt: string;
                    source?: "github" | "cache" | undefined;
                    referencedWorkflows?: {
                        path: string;
                        sha: string;
                    }[] | undefined;
                }[];
                headSha: string;
                headRepositoryId: number | null;
                headBranch: string | null;
                updatedAt: string;
                runAttempt: number;
                pullRequests: {
                    number: number;
                    baseSha: string | null;
                    headSha: string | null;
                    headRef: string | null;
                    headRepositoryId: number | null;
                    baseRef: string | null;
                    baseRepositoryId: number | null;
                }[];
                artifacts?: {
                    entries: {
                        id: number;
                        name: string;
                        url: string;
                        sizeBytes: number;
                        expired: boolean;
                        digest: string | null;
                    }[];
                    complete: boolean;
                } | undefined;
                referencedWorkflows?: {
                    path: string;
                    sha: string;
                }[] | undefined;
                workflowDefinitions?: {
                    path: string;
                    revision: string;
                    blob: string;
                    url: string;
                }[] | undefined;
            }[];
        }[];
        window: {
            end: string;
            start: string;
        };
        overhead: {
            elapsedMs: number;
            requests: number;
            reusedAttempts: number;
            retainedJobBytes?: number | undefined;
        };
    } | undefined;
    seeds?: {
        runId: number;
        repositoryId: number;
    }[] | undefined;
    enrichSeeds?: boolean | undefined;
}>, {
    end: string;
    start: string;
    repositories: {
        id: number;
        fullName: string;
    }[];
    limits?: {
        pageSize?: number | undefined;
        runPages?: number | undefined;
        jobPages?: number | undefined;
        maxRunsPerRepository?: number | undefined;
        maxAttemptsPerRun?: number | undefined;
        maxRequests?: number | undefined;
        maxElapsedMs?: number | undefined;
        cacheTtlMs?: number | undefined;
    } | undefined;
    previous?: {
        schemaVersion: 1;
        source: "operator" | "github" | "fixture";
        observedAt: string;
        repositories: {
            repository: {
                id: number;
                fullName: string;
            };
            coverage: {
                state: "unavailable" | "complete" | "partial";
                gaps: {
                    code: string;
                    nextRead: string;
                }[];
            };
            runs: {
                id: number;
                path: string | null;
                workflowId: number;
                event: string;
                status: string;
                url: string;
                conclusion: string | null;
                createdAt: string;
                attempts: {
                    number: number;
                    status: string;
                    complete: boolean;
                    conclusion: string | null;
                    startedAt: string | null;
                    headSha: string;
                    checkSuiteId: number | null;
                    jobs: {
                        id: number;
                        status: string;
                        name: string;
                        url: string;
                        conclusion: string | null;
                        startedAt: string | null;
                        createdAt: string | null;
                        completedAt: string | null;
                        headSha: string | null;
                        labels: string[];
                        runnerId: number | null;
                        runnerGroupId: number | null;
                        checkRunId: number | null;
                        steps: {
                            number: number;
                            status: string;
                            name: string;
                            conclusion: string | null;
                            startedAt: string | null;
                            completedAt: string | null;
                        }[];
                    }[];
                    readAt: string;
                    source?: "github" | "cache" | undefined;
                    referencedWorkflows?: {
                        path: string;
                        sha: string;
                    }[] | undefined;
                }[];
                headSha: string;
                headRepositoryId: number | null;
                headBranch: string | null;
                updatedAt: string;
                runAttempt: number;
                pullRequests: {
                    number: number;
                    baseSha: string | null;
                    headSha: string | null;
                    headRef: string | null;
                    headRepositoryId: number | null;
                    baseRef: string | null;
                    baseRepositoryId: number | null;
                }[];
                artifacts?: {
                    entries: {
                        id: number;
                        name: string;
                        url: string;
                        sizeBytes: number;
                        expired: boolean;
                        digest: string | null;
                    }[];
                    complete: boolean;
                } | undefined;
                referencedWorkflows?: {
                    path: string;
                    sha: string;
                }[] | undefined;
                workflowDefinitions?: {
                    path: string;
                    revision: string;
                    blob: string;
                    url: string;
                }[] | undefined;
            }[];
        }[];
        window: {
            end: string;
            start: string;
        };
        overhead: {
            elapsedMs: number;
            requests: number;
            reusedAttempts: number;
            retainedJobBytes?: number | undefined;
        };
    } | undefined;
    seeds?: {
        runId: number;
        repositoryId: number;
    }[] | undefined;
    enrichSeeds?: boolean | undefined;
}, {
    end: string;
    start: string;
    repositories: {
        id: number;
        fullName: string;
    }[];
    limits?: {
        pageSize?: number | undefined;
        runPages?: number | undefined;
        jobPages?: number | undefined;
        maxRunsPerRepository?: number | undefined;
        maxAttemptsPerRun?: number | undefined;
        maxRequests?: number | undefined;
        maxElapsedMs?: number | undefined;
        cacheTtlMs?: number | undefined;
    } | undefined;
    previous?: {
        schemaVersion: 1;
        source: "operator" | "github" | "fixture";
        observedAt: string;
        repositories: {
            repository: {
                id: number;
                fullName: string;
            };
            coverage: {
                state: "unavailable" | "complete" | "partial";
                gaps: {
                    code: string;
                    nextRead: string;
                }[];
            };
            runs: {
                id: number;
                path: string | null;
                workflowId: number;
                event: string;
                status: string;
                url: string;
                conclusion: string | null;
                createdAt: string;
                attempts: {
                    number: number;
                    status: string;
                    complete: boolean;
                    conclusion: string | null;
                    startedAt: string | null;
                    headSha: string;
                    checkSuiteId: number | null;
                    jobs: {
                        id: number;
                        status: string;
                        name: string;
                        url: string;
                        conclusion: string | null;
                        startedAt: string | null;
                        createdAt: string | null;
                        completedAt: string | null;
                        headSha: string | null;
                        labels: string[];
                        runnerId: number | null;
                        runnerGroupId: number | null;
                        checkRunId: number | null;
                        steps: {
                            number: number;
                            status: string;
                            name: string;
                            conclusion: string | null;
                            startedAt: string | null;
                            completedAt: string | null;
                        }[];
                    }[];
                    readAt: string;
                    source?: "github" | "cache" | undefined;
                    referencedWorkflows?: {
                        path: string;
                        sha: string;
                    }[] | undefined;
                }[];
                headSha: string;
                headRepositoryId: number | null;
                headBranch: string | null;
                updatedAt: string;
                runAttempt: number;
                pullRequests: {
                    number: number;
                    baseSha: string | null;
                    headSha: string | null;
                    headRef: string | null;
                    headRepositoryId: number | null;
                    baseRef: string | null;
                    baseRepositoryId: number | null;
                }[];
                artifacts?: {
                    entries: {
                        id: number;
                        name: string;
                        url: string;
                        sizeBytes: number;
                        expired: boolean;
                        digest: string | null;
                    }[];
                    complete: boolean;
                } | undefined;
                referencedWorkflows?: {
                    path: string;
                    sha: string;
                }[] | undefined;
                workflowDefinitions?: {
                    path: string;
                    revision: string;
                    blob: string;
                    url: string;
                }[] | undefined;
            }[];
        }[];
        window: {
            end: string;
            start: string;
        };
        overhead: {
            elapsedMs: number;
            requests: number;
            reusedAttempts: number;
            retainedJobBytes?: number | undefined;
        };
    } | undefined;
    seeds?: {
        runId: number;
        repositoryId: number;
    }[] | undefined;
    enrichSeeds?: boolean | undefined;
}>;
export type HostedActionsLimits = z.infer<typeof limitSchema>;
export type HostedActionsQuery = z.infer<typeof hostedActionsQuerySchema>;
export type HostedActionsSnapshot = z.infer<typeof hostedActionsSnapshotSchema>;
export type HostedActionsRepository = z.infer<typeof repositorySchema>;
export type HostedActionsRun = z.infer<typeof runSchema>;
export type HostedActionsAttempt = z.infer<typeof attemptSchema>;
export type HostedActionsJob = z.infer<typeof jobSchema>;
export declare function collectHostedActions(input: HostedActionsQuery, { invoke, now }?: {
    invoke?: GitHubInvocation;
    now?: () => number;
}): Promise<HostedActionsSnapshot>;
export {};
