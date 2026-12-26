import { z } from "zod";
import type { HostedActionsSnapshot } from "./hosted-actions-collector.js";
declare const optimizationSchema: z.ZodObject<{
    successFloorMs: z.ZodNumber;
    minimumImprovementMs: z.ZodNumber;
    budgetMs: z.ZodNumber;
    spentMs: z.ZodNumber;
    samplesMs: z.ZodArray<z.ZodNumber, "many">;
    mandatoryProof: z.ZodArray<z.ZodString, "many">;
    signedHandoff: z.ZodNullable<z.ZodString>;
}, "strict", z.ZodTypeAny, {
    successFloorMs: number;
    minimumImprovementMs: number;
    budgetMs: number;
    spentMs: number;
    samplesMs: number[];
    mandatoryProof: string[];
    signedHandoff: string | null;
}, {
    successFloorMs: number;
    minimumImprovementMs: number;
    budgetMs: number;
    spentMs: number;
    samplesMs: number[];
    mandatoryProof: string[];
    signedHandoff: string | null;
}>;
export declare const hostedActionsAnalysisContext: z.ZodObject<{
    proofs: z.ZodDefault<z.ZodArray<z.ZodObject<{
        runId: z.ZodNumber;
        attempt: z.ZodNumber;
        jobId: z.ZodNumber;
    } & {
        repositoryId: z.ZodNumber;
        taskId: z.ZodOptional<z.ZodString>;
        purpose: z.ZodString;
        jobKey: z.ZodString;
        lineage: z.ZodString;
        baseSha: z.ZodNullable<z.ZodString>;
        testedSha: z.ZodString;
        workflowSha: z.ZodString;
        configuration: z.ZodString;
        dependencies: z.ZodUnion<[z.ZodString, z.ZodLiteral<"none">]>;
        artifacts: z.ZodUnion<[z.ZodString, z.ZodLiteral<"none">]>;
        runnerProfile: z.ZodString;
        checkName: z.ZodString;
        checkAppId: z.ZodNumber;
        requirement: z.ZodEnum<["optional", "required", "independent", "release"]>;
        evidenceReference: z.ZodString;
        supersededBy: z.ZodOptional<z.ZodObject<{
            runId: z.ZodNumber;
            attempt: z.ZodNumber;
            jobId: z.ZodNumber;
        }, "strict", z.ZodTypeAny, {
            runId: number;
            attempt: number;
            jobId: number;
        }, {
            runId: number;
            attempt: number;
            jobId: number;
        }>>;
    }, "strict", z.ZodTypeAny, {
        artifacts: string;
        runId: number;
        attempt: number;
        repositoryId: number;
        lineage: string;
        dependencies: string;
        baseSha: string | null;
        testedSha: string;
        jobId: number;
        purpose: string;
        jobKey: string;
        workflowSha: string;
        configuration: string;
        runnerProfile: string;
        checkName: string;
        checkAppId: number;
        requirement: "required" | "release" | "optional" | "independent";
        evidenceReference: string;
        taskId?: string | undefined;
        supersededBy?: {
            runId: number;
            attempt: number;
            jobId: number;
        } | undefined;
    }, {
        artifacts: string;
        runId: number;
        attempt: number;
        repositoryId: number;
        lineage: string;
        dependencies: string;
        baseSha: string | null;
        testedSha: string;
        jobId: number;
        purpose: string;
        jobKey: string;
        workflowSha: string;
        configuration: string;
        runnerProfile: string;
        checkName: string;
        checkAppId: number;
        requirement: "required" | "release" | "optional" | "independent";
        evidenceReference: string;
        taskId?: string | undefined;
        supersededBy?: {
            runId: number;
            attempt: number;
            jobId: number;
        } | undefined;
    }>, "many">>;
    optimization: z.ZodOptional<z.ZodObject<{
        successFloorMs: z.ZodNumber;
        minimumImprovementMs: z.ZodNumber;
        budgetMs: z.ZodNumber;
        spentMs: z.ZodNumber;
        samplesMs: z.ZodArray<z.ZodNumber, "many">;
        mandatoryProof: z.ZodArray<z.ZodString, "many">;
        signedHandoff: z.ZodNullable<z.ZodString>;
    }, "strict", z.ZodTypeAny, {
        successFloorMs: number;
        minimumImprovementMs: number;
        budgetMs: number;
        spentMs: number;
        samplesMs: number[];
        mandatoryProof: string[];
        signedHandoff: string | null;
    }, {
        successFloorMs: number;
        minimumImprovementMs: number;
        budgetMs: number;
        spentMs: number;
        samplesMs: number[];
        mandatoryProof: string[];
        signedHandoff: string | null;
    }>>;
}, "strict", z.ZodTypeAny, {
    proofs: {
        artifacts: string;
        runId: number;
        attempt: number;
        repositoryId: number;
        lineage: string;
        dependencies: string;
        baseSha: string | null;
        testedSha: string;
        jobId: number;
        purpose: string;
        jobKey: string;
        workflowSha: string;
        configuration: string;
        runnerProfile: string;
        checkName: string;
        checkAppId: number;
        requirement: "required" | "release" | "optional" | "independent";
        evidenceReference: string;
        taskId?: string | undefined;
        supersededBy?: {
            runId: number;
            attempt: number;
            jobId: number;
        } | undefined;
    }[];
    optimization?: {
        successFloorMs: number;
        minimumImprovementMs: number;
        budgetMs: number;
        spentMs: number;
        samplesMs: number[];
        mandatoryProof: string[];
        signedHandoff: string | null;
    } | undefined;
}, {
    proofs?: {
        artifacts: string;
        runId: number;
        attempt: number;
        repositoryId: number;
        lineage: string;
        dependencies: string;
        baseSha: string | null;
        testedSha: string;
        jobId: number;
        purpose: string;
        jobKey: string;
        workflowSha: string;
        configuration: string;
        runnerProfile: string;
        checkName: string;
        checkAppId: number;
        requirement: "required" | "release" | "optional" | "independent";
        evidenceReference: string;
        taskId?: string | undefined;
        supersededBy?: {
            runId: number;
            attempt: number;
            jobId: number;
        } | undefined;
    }[] | undefined;
    optimization?: {
        successFloorMs: number;
        minimumImprovementMs: number;
        budgetMs: number;
        spentMs: number;
        samplesMs: number[];
        mandatoryProof: string[];
        signedHandoff: string | null;
    } | undefined;
}>;
type Context = z.input<typeof hostedActionsAnalysisContext>;
type Classification = "overlapping-trigger" | "overlapping-stage" | "unchanged-rerun" | "superseded-head" | "failed-verification" | "required-verification";
export declare function recommendHostedStop(input: z.infer<typeof optimizationSchema>): {
    reason: string | null;
    disposition: string;
    mandatoryProof: string[];
    signedHandoff: string | null;
};
export declare function analyzeHostedActions(snapshot: HostedActionsSnapshot, input?: Context): {
    schemaVersion: number;
    source: "operator" | "github" | "fixture";
    observedAt: string;
    window: {
        end: string;
        start: string;
    };
    billing: {
        observedMinutes: null;
        quotaPercent: null;
        source: string;
    };
    executionMs: number | null;
    queueMs: number | null;
    setupMs: number | null;
    cancelledExecutionMs: number | null;
    overlappingExecutionMs: number | null;
    recoverableRunnerMs: number | null;
    coverage: {
        runs: number;
        attempts: number;
        state: "unavailable" | "complete" | "partial";
        gaps: {
            code: string;
            nextRead: string;
        }[];
        repository: {
            id: number;
            fullName: string;
        };
    }[];
    unknownTiming: {
        execution: number;
        queue: number;
        setup: number;
    };
    observations: ({
        id: string;
        kind: "span";
        schemaVersion: 1;
        producer: {
            version: string;
            name: string;
        };
        outcome: "passed" | "failed" | "blocked" | "unknown" | "completed" | "skipped" | "cancelled" | "interrupted" | "open";
        reason: string;
        reference: {
            repository: string;
            schemaVersion: 1;
            runId: string;
            attemptId: string;
            revision: string;
            taskId?: string | undefined;
            project?: string | undefined;
            revisionRole?: "tested" | "base" | "artifact" | undefined;
            artifactId?: string | undefined;
            milestone?: string | undefined;
            taskType?: string | undefined;
            engine?: string | undefined;
            estimateBucket?: "sand" | "pebble" | "stone" | "rock" | "boulder" | "mountain" | undefined;
            hardware?: string | undefined;
            lane?: string | undefined;
            buildMode?: "full" | "incremental" | undefined;
        };
        confidence: "unavailable" | "exact" | "derived" | "estimated";
        evidence: {
            id: string;
            sha256?: string | undefined;
            authority?: "captain" | "runner" | "provider" | "operator" | undefined;
        };
        activity: "verification" | "design" | "implementation" | "build" | "rework" | "lifecycle" | "tool-friction" | "waiting" | "human-attention";
        phase?: string | undefined;
        tool?: string | undefined;
        timestamp?: string | undefined;
        elapsedMs?: number | undefined;
        end?: string | undefined;
        parentId?: string | undefined;
        dependsOn?: string[] | undefined;
        dependencyRefs?: {
            id: string;
            producer: string;
        }[] | undefined;
        flowId?: string | undefined;
        wallClock?: "comparable" | "uncertain" | undefined;
        timingRole?: "envelope" | "activity" | undefined;
        suite?: string | undefined;
        testCase?: string | undefined;
        sourceRunId?: string | undefined;
        sourceStageId?: string | undefined;
        retry?: boolean | undefined;
        resources?: {
            peakRssBytes?: number | undefined;
            cpuMs?: number | undefined;
        } | undefined;
        counts?: {
            passed: number;
            failed: number;
            skipped: number;
            cancelled: number;
        } | undefined;
    } | {
        id: string;
        kind: "usage";
        schemaVersion: 1;
        producer: {
            version: string;
            name: string;
        };
        reference: {
            repository: string;
            schemaVersion: 1;
            runId: string;
            attemptId: string;
            revision: string;
            taskId?: string | undefined;
            project?: string | undefined;
            revisionRole?: "tested" | "base" | "artifact" | undefined;
            artifactId?: string | undefined;
            milestone?: string | undefined;
            taskType?: string | undefined;
            engine?: string | undefined;
            estimateBucket?: "sand" | "pebble" | "stone" | "rock" | "boulder" | "mountain" | undefined;
            hardware?: string | undefined;
            lane?: string | undefined;
            buildMode?: "full" | "incremental" | undefined;
        };
        confidence: "unavailable" | "exact" | "derived" | "estimated";
        provider: string;
        evidence: {
            id: string;
            sha256?: string | undefined;
            authority?: "captain" | "runner" | "provider" | "operator" | undefined;
        };
        usage: {
            input?: number | undefined;
            output?: number | undefined;
            cachedInput?: number | undefined;
            cacheWrite?: number | undefined;
            reasoningOutput?: number | undefined;
        };
        timestamp?: string | undefined;
        model?: string | undefined;
    } | {
        id: string;
        kind: "task";
        schemaVersion: 1;
        producer: {
            version: string;
            name: string;
        };
        outcome: "cancelled" | "approved-start" | "accepted" | "unfinished";
        reference: {
            repository: string;
            schemaVersion: 1;
            runId: string;
            attemptId: string;
            revision: string;
            taskId?: string | undefined;
            project?: string | undefined;
            revisionRole?: "tested" | "base" | "artifact" | undefined;
            artifactId?: string | undefined;
            milestone?: string | undefined;
            taskType?: string | undefined;
            engine?: string | undefined;
            estimateBucket?: "sand" | "pebble" | "stone" | "rock" | "boulder" | "mountain" | undefined;
            hardware?: string | undefined;
            lane?: string | undefined;
            buildMode?: "full" | "incremental" | undefined;
        };
        confidence: "unavailable" | "exact" | "derived" | "estimated";
        evidence: {
            id: string;
            sha256?: string | undefined;
            authority?: "captain" | "runner" | "provider" | "operator" | undefined;
        };
        timestamp?: string | undefined;
    })[];
    analysisDiagnostics: {
        duplicateJobs: number;
        conflictingJobs: number;
        conflictingProofs: number;
        invalidObservations: number;
        unresolvedProofs: number;
    };
    findings: {
        id: string;
        classification: Classification;
        disposition: "retained" | "candidate" | "incomplete";
        repository: string;
        feature: string;
        targetTask: string;
        taskRefs: string[];
        evidence: {
            workflowId: number;
            workflowPath: string | null;
            workflowDefinitions: {
                path: string;
                revision: string;
                blob: string;
                url: string;
            }[];
            referencedWorkflows: {
                path: string;
                sha: string;
            }[] | null;
            runArtifacts: {
                entries: {
                    id: number;
                    name: string;
                    url: string;
                    sizeBytes: number;
                    expired: boolean;
                    digest: string | null;
                }[];
                complete: boolean;
            } | null;
            event: string;
            pullRequests: {
                number: number;
                baseSha: string | null;
                headSha: string | null;
                headRef: string | null;
                headRepositoryId: number | null;
                baseRef: string | null;
                baseRepositoryId: number | null;
            }[];
            headSha: string;
            jobHeadSha: string | null;
            runnerLabels: string[];
            runnerId: number | null;
            runnerGroupId: number | null;
            checkRunId: number | null;
            observationSource: "operator" | "github" | "cache" | "fixture";
            runUrl: string;
            jobUrl: string;
            conclusion: string | null;
            queueMs: number | null;
            executionMs: number | null;
            setupMs: number | null;
            proof: {
                artifacts: string;
                runId: number;
                attempt: number;
                repositoryId: number;
                lineage: string;
                dependencies: string;
                baseSha: string | null;
                testedSha: string;
                jobId: number;
                purpose: string;
                jobKey: string;
                workflowSha: string;
                configuration: string;
                runnerProfile: string;
                checkName: string;
                checkAppId: number;
                requirement: "required" | "release" | "optional" | "independent";
                evidenceReference: string;
                taskId?: string | undefined;
                supersededBy?: {
                    runId: number;
                    attempt: number;
                    jobId: number;
                } | undefined;
            } | null;
            runId: number;
            attempt: number;
            jobId: number;
            repositoryId: number;
        }[];
        reason: string;
        confidence: string;
        rootCause: string;
        historicalRunnerMs: number | null;
        recoverableRunnerMs: number | null;
        criticalPathImpactMs: null;
        frequency: number;
        billingIsKnown: boolean;
        uncertainty: string;
        remedy: string;
        safeguards: string[];
        validation: {
            before: {
                headSha: string;
                testedSha: string | null;
                checkName: string | null;
                checkAppId: number | null;
                runId: number;
                attempt: number;
                jobId: number;
            }[];
            after: string;
        };
    }[];
    omittedFindings: number;
    findingGroups: {
        rootCause: string;
        frequency: number;
        repositories: string[];
    }[];
    optimization: {
        reason: string | null;
        disposition: string;
        mandatoryProof: string[];
        signedHandoff: string | null;
    } | null;
    provenance: {
        providerJobs: number;
        cachedJobs: number;
        replayedJobs: number;
    };
    overhead: {
        analysisMs: number;
        elapsedMs: number;
        requests: number;
        reusedAttempts: number;
        retainedJobBytes?: number | undefined;
    };
};
export type HostedActionsReport = ReturnType<typeof analyzeHostedActions>;
export {};
