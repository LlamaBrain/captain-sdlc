import { type Observation } from "./contract.js";
import { type Diagnostic } from "./intervals.js";
export declare function normalizeObservations(input: unknown[], diagnostic: Diagnostic): {
    observations: ({
        reason: string;
        kind: "span";
        schemaVersion: 1;
        id: string;
        reference: {
            revision: string;
            schemaVersion: 1;
            repository: string;
            runId: string;
            attemptId: string;
            taskId?: string | undefined;
            revisionRole?: "base" | "tested" | "artifact" | undefined;
            artifactId?: string | undefined;
            milestone?: string | undefined;
            project?: string | undefined;
            taskType?: string | undefined;
            engine?: string | undefined;
            estimateBucket?: "sand" | "pebble" | "stone" | "rock" | "boulder" | "mountain" | undefined;
            hardware?: string | undefined;
            lane?: string | undefined;
            buildMode?: "full" | "incremental" | undefined;
        };
        producer: {
            name: string;
            version: string;
        };
        confidence: "unavailable" | "exact" | "derived" | "estimated";
        evidence: {
            id: string;
            sha256?: string | undefined;
            authority?: "captain" | "runner" | "provider" | "operator" | undefined;
        };
        activity: "design" | "implementation" | "build" | "verification" | "rework" | "lifecycle" | "tool-friction" | "waiting" | "human-attention";
        outcome: "blocked" | "unknown" | "completed" | "passed" | "failed" | "skipped" | "cancelled" | "interrupted" | "open";
        timestamp?: string | undefined;
        end?: string | undefined;
        elapsedMs?: number | undefined;
        parentId?: string | undefined;
        dependsOn?: string[] | undefined;
        dependencyRefs?: {
            id: string;
            producer: string;
        }[] | undefined;
        tool?: string | undefined;
        flowId?: string | undefined;
        wallClock?: "comparable" | "uncertain" | undefined;
        timingRole?: "envelope" | "activity" | undefined;
        suite?: string | undefined;
        testCase?: string | undefined;
        phase?: string | undefined;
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
        kind: "usage";
        schemaVersion: 1;
        id: string;
        reference: {
            revision: string;
            schemaVersion: 1;
            repository: string;
            runId: string;
            attemptId: string;
            taskId?: string | undefined;
            revisionRole?: "base" | "tested" | "artifact" | undefined;
            artifactId?: string | undefined;
            milestone?: string | undefined;
            project?: string | undefined;
            taskType?: string | undefined;
            engine?: string | undefined;
            estimateBucket?: "sand" | "pebble" | "stone" | "rock" | "boulder" | "mountain" | undefined;
            hardware?: string | undefined;
            lane?: string | undefined;
            buildMode?: "full" | "incremental" | undefined;
        };
        producer: {
            name: string;
            version: string;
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
        kind: "task";
        schemaVersion: 1;
        id: string;
        reference: {
            revision: string;
            schemaVersion: 1;
            repository: string;
            runId: string;
            attemptId: string;
            taskId?: string | undefined;
            revisionRole?: "base" | "tested" | "artifact" | undefined;
            artifactId?: string | undefined;
            milestone?: string | undefined;
            project?: string | undefined;
            taskType?: string | undefined;
            engine?: string | undefined;
            estimateBucket?: "sand" | "pebble" | "stone" | "rock" | "boulder" | "mountain" | undefined;
            hardware?: string | undefined;
            lane?: string | undefined;
            buildMode?: "full" | "incremental" | undefined;
        };
        producer: {
            name: string;
            version: string;
        };
        confidence: "unavailable" | "exact" | "derived" | "estimated";
        evidence: {
            id: string;
            sha256?: string | undefined;
            authority?: "captain" | "runner" | "provider" | "operator" | undefined;
        };
        outcome: "cancelled" | "approved-start" | "accepted" | "unfinished";
        timestamp?: string | undefined;
    })[];
    duplicates: number;
    conflictedIdentities: number;
};
export declare function aggregateMetrics(input: unknown[], authenticatedCaptain?: Observation[]): {
    schemaVersion: 1;
    association: "pending";
    observationCount: number;
    duplicates: number;
    conflictedIdentities: number;
    unverifiedTaskBoundaries: number;
    diagnostics: {
        code: string;
        count: number;
        evidence: string[];
    }[];
    tasks: {
        timeline: ({
            reason: string;
            kind: "span";
            schemaVersion: 1;
            id: string;
            reference: {
                revision: string;
                schemaVersion: 1;
                repository: string;
                runId: string;
                attemptId: string;
                taskId?: string | undefined;
                revisionRole?: "base" | "tested" | "artifact" | undefined;
                artifactId?: string | undefined;
                milestone?: string | undefined;
                project?: string | undefined;
                taskType?: string | undefined;
                engine?: string | undefined;
                estimateBucket?: "sand" | "pebble" | "stone" | "rock" | "boulder" | "mountain" | undefined;
                hardware?: string | undefined;
                lane?: string | undefined;
                buildMode?: "full" | "incremental" | undefined;
            };
            producer: {
                name: string;
                version: string;
            };
            confidence: "unavailable" | "exact" | "derived" | "estimated";
            evidence: {
                id: string;
                sha256?: string | undefined;
                authority?: "captain" | "runner" | "provider" | "operator" | undefined;
            };
            activity: "design" | "implementation" | "build" | "verification" | "rework" | "lifecycle" | "tool-friction" | "waiting" | "human-attention";
            outcome: "blocked" | "unknown" | "completed" | "passed" | "failed" | "skipped" | "cancelled" | "interrupted" | "open";
            timestamp?: string | undefined;
            end?: string | undefined;
            elapsedMs?: number | undefined;
            parentId?: string | undefined;
            dependsOn?: string[] | undefined;
            dependencyRefs?: {
                id: string;
                producer: string;
            }[] | undefined;
            tool?: string | undefined;
            flowId?: string | undefined;
            wallClock?: "comparable" | "uncertain" | undefined;
            timingRole?: "envelope" | "activity" | undefined;
            suite?: string | undefined;
            testCase?: string | undefined;
            phase?: string | undefined;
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
            kind: "usage";
            schemaVersion: 1;
            id: string;
            reference: {
                revision: string;
                schemaVersion: 1;
                repository: string;
                runId: string;
                attemptId: string;
                taskId?: string | undefined;
                revisionRole?: "base" | "tested" | "artifact" | undefined;
                artifactId?: string | undefined;
                milestone?: string | undefined;
                project?: string | undefined;
                taskType?: string | undefined;
                engine?: string | undefined;
                estimateBucket?: "sand" | "pebble" | "stone" | "rock" | "boulder" | "mountain" | undefined;
                hardware?: string | undefined;
                lane?: string | undefined;
                buildMode?: "full" | "incremental" | undefined;
            };
            producer: {
                name: string;
                version: string;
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
            kind: "task";
            schemaVersion: 1;
            id: string;
            reference: {
                revision: string;
                schemaVersion: 1;
                repository: string;
                runId: string;
                attemptId: string;
                taskId?: string | undefined;
                revisionRole?: "base" | "tested" | "artifact" | undefined;
                artifactId?: string | undefined;
                milestone?: string | undefined;
                project?: string | undefined;
                taskType?: string | undefined;
                engine?: string | undefined;
                estimateBucket?: "sand" | "pebble" | "stone" | "rock" | "boulder" | "mountain" | undefined;
                hardware?: string | undefined;
                lane?: string | undefined;
                buildMode?: "full" | "incremental" | undefined;
            };
            producer: {
                name: string;
                version: string;
            };
            confidence: "unavailable" | "exact" | "derived" | "estimated";
            evidence: {
                id: string;
                sha256?: string | undefined;
                authority?: "captain" | "runner" | "provider" | "operator" | undefined;
            };
            outcome: "cancelled" | "approved-start" | "accepted" | "unfinished";
            timestamp?: string | undefined;
        })[];
        observations: number;
        attempts: number;
        retries: number;
        unknownWallSpans: number;
        unknownElapsedSpans: number;
        blockedCriticalPathMs: null;
        observedBlockedDependencyChainMs: number | null;
        explicitHumanMs: number | null;
        activeWallMs: number | null;
        overlapMs: number | null;
        waitingOverlapWithWorkMs: number | null;
        activities: Record<"design" | "implementation" | "build" | "verification" | "rework" | "lifecycle" | "tool-friction" | "waiting" | "human-attention", {
            observed: number;
            wallSamples: number;
            elapsedSamples: number;
            inclusiveMs: number | null;
            exclusiveMs: number | null;
            processMs: number | null;
        }>;
        processMs: number | null;
        outcome: "cancelled" | "accepted" | "unfinished";
        startedAt: string;
        acceptedAt: string | null;
        leadMs: number | null;
        terminalReference: {
            revision: string;
            schemaVersion: 1;
            repository: string;
            runId: string;
            attemptId: string;
            taskId?: string | undefined;
            revisionRole?: "base" | "tested" | "artifact" | undefined;
            artifactId?: string | undefined;
            milestone?: string | undefined;
            project?: string | undefined;
            taskType?: string | undefined;
            engine?: string | undefined;
            estimateBucket?: "sand" | "pebble" | "stone" | "rock" | "boulder" | "mountain" | undefined;
            hardware?: string | undefined;
            lane?: string | undefined;
            buildMode?: "full" | "incremental" | undefined;
        };
        repository: string;
        taskId: string | undefined;
    }[];
    unassociated: {
        timeline: ({
            reason: string;
            kind: "span";
            schemaVersion: 1;
            id: string;
            reference: {
                revision: string;
                schemaVersion: 1;
                repository: string;
                runId: string;
                attemptId: string;
                taskId?: string | undefined;
                revisionRole?: "base" | "tested" | "artifact" | undefined;
                artifactId?: string | undefined;
                milestone?: string | undefined;
                project?: string | undefined;
                taskType?: string | undefined;
                engine?: string | undefined;
                estimateBucket?: "sand" | "pebble" | "stone" | "rock" | "boulder" | "mountain" | undefined;
                hardware?: string | undefined;
                lane?: string | undefined;
                buildMode?: "full" | "incremental" | undefined;
            };
            producer: {
                name: string;
                version: string;
            };
            confidence: "unavailable" | "exact" | "derived" | "estimated";
            evidence: {
                id: string;
                sha256?: string | undefined;
                authority?: "captain" | "runner" | "provider" | "operator" | undefined;
            };
            activity: "design" | "implementation" | "build" | "verification" | "rework" | "lifecycle" | "tool-friction" | "waiting" | "human-attention";
            outcome: "blocked" | "unknown" | "completed" | "passed" | "failed" | "skipped" | "cancelled" | "interrupted" | "open";
            timestamp?: string | undefined;
            end?: string | undefined;
            elapsedMs?: number | undefined;
            parentId?: string | undefined;
            dependsOn?: string[] | undefined;
            dependencyRefs?: {
                id: string;
                producer: string;
            }[] | undefined;
            tool?: string | undefined;
            flowId?: string | undefined;
            wallClock?: "comparable" | "uncertain" | undefined;
            timingRole?: "envelope" | "activity" | undefined;
            suite?: string | undefined;
            testCase?: string | undefined;
            phase?: string | undefined;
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
            kind: "usage";
            schemaVersion: 1;
            id: string;
            reference: {
                revision: string;
                schemaVersion: 1;
                repository: string;
                runId: string;
                attemptId: string;
                taskId?: string | undefined;
                revisionRole?: "base" | "tested" | "artifact" | undefined;
                artifactId?: string | undefined;
                milestone?: string | undefined;
                project?: string | undefined;
                taskType?: string | undefined;
                engine?: string | undefined;
                estimateBucket?: "sand" | "pebble" | "stone" | "rock" | "boulder" | "mountain" | undefined;
                hardware?: string | undefined;
                lane?: string | undefined;
                buildMode?: "full" | "incremental" | undefined;
            };
            producer: {
                name: string;
                version: string;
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
            kind: "task";
            schemaVersion: 1;
            id: string;
            reference: {
                revision: string;
                schemaVersion: 1;
                repository: string;
                runId: string;
                attemptId: string;
                taskId?: string | undefined;
                revisionRole?: "base" | "tested" | "artifact" | undefined;
                artifactId?: string | undefined;
                milestone?: string | undefined;
                project?: string | undefined;
                taskType?: string | undefined;
                engine?: string | undefined;
                estimateBucket?: "sand" | "pebble" | "stone" | "rock" | "boulder" | "mountain" | undefined;
                hardware?: string | undefined;
                lane?: string | undefined;
                buildMode?: "full" | "incremental" | undefined;
            };
            producer: {
                name: string;
                version: string;
            };
            confidence: "unavailable" | "exact" | "derived" | "estimated";
            evidence: {
                id: string;
                sha256?: string | undefined;
                authority?: "captain" | "runner" | "provider" | "operator" | undefined;
            };
            outcome: "cancelled" | "approved-start" | "accepted" | "unfinished";
            timestamp?: string | undefined;
        })[];
        observations: number;
        attempts: number;
        retries: number;
        unknownWallSpans: number;
        unknownElapsedSpans: number;
        blockedCriticalPathMs: null;
        observedBlockedDependencyChainMs: number | null;
        explicitHumanMs: number | null;
        activeWallMs: number | null;
        overlapMs: number | null;
        waitingOverlapWithWorkMs: number | null;
        activities: Record<"design" | "implementation" | "build" | "verification" | "rework" | "lifecycle" | "tool-friction" | "waiting" | "human-attention", {
            observed: number;
            wallSamples: number;
            elapsedSamples: number;
            inclusiveMs: number | null;
            exclusiveMs: number | null;
            processMs: number | null;
        }>;
        processMs: number | null;
        outcome: "cancelled" | "accepted" | "unfinished";
        startedAt: string;
        acceptedAt: string | null;
        leadMs: number | null;
        terminalReference: {
            revision: string;
            schemaVersion: 1;
            repository: string;
            runId: string;
            attemptId: string;
            taskId?: string | undefined;
            revisionRole?: "base" | "tested" | "artifact" | undefined;
            artifactId?: string | undefined;
            milestone?: string | undefined;
            project?: string | undefined;
            taskType?: string | undefined;
            engine?: string | undefined;
            estimateBucket?: "sand" | "pebble" | "stone" | "rock" | "boulder" | "mountain" | undefined;
            hardware?: string | undefined;
            lane?: string | undefined;
            buildMode?: "full" | "incremental" | undefined;
        };
        repository: string;
        taskId: string | undefined;
    }[];
    rollups: {
        [k: string]: {
            accepted: number;
            cancelled: number;
            unfinished: number;
            terminalInAnotherStratum: number;
            leadTime: {
                sampleCount: number;
                totalMs: number | null;
                medianMs: number | null;
                maxMs: number | null;
                p95Ms: number | null;
                p99Ms: number | null;
            };
            key: string;
            population: number;
        }[];
    };
    activityRollups: {
        dimension: string;
        key: string;
        population: number;
        retries: number;
        process: {
            sampleCount: number;
            totalMs: number | null;
            medianMs: number | null;
            maxMs: number | null;
            p95Ms: number | null;
            p99Ms: number | null;
        };
    }[];
    bottlenecks: {
        cumulativeShareOfMeasuredBurden: number | null;
        activity: "design" | "implementation" | "build" | "verification" | "rework" | "lifecycle" | "tool-friction" | "waiting" | "human-attention";
        reason: string;
        workload: {
            repository: string;
            revision: string;
            project: string | null;
            taskType: string | null;
            estimateBucket: "sand" | "pebble" | "stone" | "rock" | "boulder" | "mountain" | null;
            engine: string | null;
            hardware: string | null;
            lane: string | null;
            buildMode: "full" | "incremental" | null;
            tool: string | null;
            producer: {
                name: string;
                version: string;
            };
        };
        recurrence: number;
        timing: {
            sampleCount: number;
            totalMs: number | null;
            medianMs: number | null;
            maxMs: number | null;
            p95Ms: number | null;
            p99Ms: number | null;
        };
        retries: number;
        criticalPathMs: null;
        confidence: ("unavailable" | "exact" | "derived" | "estimated")[];
        evidence: string[];
    }[];
    verification: {
        workload: {
            repository: string;
            revision: string;
            project: string | null;
            taskType: string | null;
            estimateBucket: "sand" | "pebble" | "stone" | "rock" | "boulder" | "mountain" | null;
            engine: string | null;
            hardware: string | null;
            lane: string | null;
            buildMode: "full" | "incremental" | null;
            tool: string | null;
            producer: {
                name: string;
                version: string;
            };
        };
        activity: "design" | "implementation" | "build" | "verification" | "rework" | "lifecycle" | "tool-friction" | "waiting" | "human-attention";
        suite: string | null;
        testCase: string | null;
        phase: string | null;
        timingRole: "envelope" | "activity";
        population: number;
        timing: {
            sampleCount: number;
            totalMs: number | null;
            medianMs: number | null;
            maxMs: number | null;
            p95Ms: number | null;
            p99Ms: number | null;
        };
        outcomes: {
            [k: string]: number;
        };
        retries: number;
        evidence: string[];
    }[];
    usage: {
        provider: string;
        model: string | null;
        observations: number;
        evidence: string[];
        tokens: {
            [k: string]: {
                observed: number;
                missing: number;
                tokens: number | null;
                overflow: boolean;
            };
        };
        equivalentCost: null;
        actualExpense: null;
    }[];
};
