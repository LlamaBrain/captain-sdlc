import { z } from "zod";
import { type Observation } from "./contract.js";
export declare const portableEvidenceRefSchema: z.ZodObject<{
    sha256: z.ZodString;
    byteLength: z.ZodNumber;
} & {
    repository: z.ZodString;
    commit: z.ZodString;
    path: z.ZodEffects<z.ZodString, string, string>;
}, "strict", z.ZodTypeAny, {
    sha256: string;
    path: string;
    repository: string;
    commit: string;
    byteLength: number;
}, {
    sha256: string;
    path: string;
    repository: string;
    commit: string;
    byteLength: number;
}>;
export type PortableEvidenceRef = z.infer<typeof portableEvidenceRefSchema>;
export declare const portableMetricsBindingSchema: z.ZodObject<{
    intentId: z.ZodOptional<z.ZodString>;
    baseSha: z.ZodOptional<z.ZodString>;
    testedSha: z.ZodOptional<z.ZodString>;
    integratedSha: z.ZodOptional<z.ZodString>;
    artifacts: z.ZodOptional<z.ZodArray<z.ZodObject<{
        sha256: z.ZodString;
        byteLength: z.ZodNumber;
    } & {
        repository: z.ZodString;
        commit: z.ZodString;
        path: z.ZodEffects<z.ZodString, string, string>;
    }, "strict", z.ZodTypeAny, {
        sha256: string;
        path: string;
        repository: string;
        commit: string;
        byteLength: number;
    }, {
        sha256: string;
        path: string;
        repository: string;
        commit: string;
        byteLength: number;
    }>, "many">>;
}, "strict", z.ZodTypeAny, {
    intentId?: string | undefined;
    artifacts?: {
        sha256: string;
        path: string;
        repository: string;
        commit: string;
        byteLength: number;
    }[] | undefined;
    baseSha?: string | undefined;
    testedSha?: string | undefined;
    integratedSha?: string | undefined;
}, {
    intentId?: string | undefined;
    artifacts?: {
        sha256: string;
        path: string;
        repository: string;
        commit: string;
        byteLength: number;
    }[] | undefined;
    baseSha?: string | undefined;
    testedSha?: string | undefined;
    integratedSha?: string | undefined;
}>;
export type PortableMetricsBinding = z.infer<typeof portableMetricsBindingSchema>;
declare const manifestSchema: z.ZodObject<{
    schemaVersion: z.ZodLiteral<1>;
    format: z.ZodLiteral<"captain-metrics-portable">;
    reportAlgorithmVersion: z.ZodLiteral<1>;
    bundle: z.ZodObject<{
        sha256: z.ZodString;
        byteLength: z.ZodNumber;
    }, "strict", z.ZodTypeAny, {
        sha256: string;
        byteLength: number;
    }, {
        sha256: string;
        byteLength: number;
    }>;
    entries: z.ZodArray<z.ZodObject<{
        intentId: z.ZodOptional<z.ZodString>;
        baseSha: z.ZodOptional<z.ZodString>;
        testedSha: z.ZodOptional<z.ZodString>;
        integratedSha: z.ZodOptional<z.ZodString>;
        artifacts: z.ZodOptional<z.ZodArray<z.ZodObject<{
            sha256: z.ZodString;
            byteLength: z.ZodNumber;
        } & {
            repository: z.ZodString;
            commit: z.ZodString;
            path: z.ZodEffects<z.ZodString, string, string>;
        }, "strict", z.ZodTypeAny, {
            sha256: string;
            path: string;
            repository: string;
            commit: string;
            byteLength: number;
        }, {
            sha256: string;
            path: string;
            repository: string;
            commit: string;
            byteLength: number;
        }>, "many">>;
    } & {
        id: z.ZodString;
        producer: z.ZodObject<{
            name: z.ZodString;
            version: z.ZodString;
        }, "strict", z.ZodTypeAny, {
            name: string;
            version: string;
        }, {
            name: string;
            version: string;
        }>;
        repository: z.ZodString;
        taskId: z.ZodOptional<z.ZodString>;
        runId: z.ZodString;
        attemptId: z.ZodString;
        checkId: z.ZodOptional<z.ZodString>;
        sourceRunId: z.ZodOptional<z.ZodString>;
        sourceRevision: z.ZodString;
        sourceRevisionRole: z.ZodOptional<z.ZodEnum<["base", "tested", "artifact"]>>;
        sourceSha256: z.ZodOptional<z.ZodString>;
        observation: z.ZodObject<{
            sha256: z.ZodString;
            byteLength: z.ZodNumber;
        }, "strict", z.ZodTypeAny, {
            sha256: string;
            byteLength: number;
        }, {
            sha256: string;
            byteLength: number;
        }>;
        origin: z.ZodOptional<z.ZodObject<{
            kind: z.ZodLiteral<"captain-signed-run-payload">;
            receiptSha256: z.ZodString;
        }, "strict", z.ZodTypeAny, {
            kind: "captain-signed-run-payload";
            receiptSha256: string;
        }, {
            kind: "captain-signed-run-payload";
            receiptSha256: string;
        }>>;
    }, "strict", z.ZodTypeAny, {
        repository: string;
        runId: string;
        attemptId: string;
        id: string;
        producer: {
            name: string;
            version: string;
        };
        observation: {
            sha256: string;
            byteLength: number;
        };
        sourceRevision: string;
        intentId?: string | undefined;
        taskId?: string | undefined;
        sourceRunId?: string | undefined;
        artifacts?: {
            sha256: string;
            path: string;
            repository: string;
            commit: string;
            byteLength: number;
        }[] | undefined;
        baseSha?: string | undefined;
        testedSha?: string | undefined;
        integratedSha?: string | undefined;
        checkId?: string | undefined;
        sourceRevisionRole?: "base" | "tested" | "artifact" | undefined;
        sourceSha256?: string | undefined;
        origin?: {
            kind: "captain-signed-run-payload";
            receiptSha256: string;
        } | undefined;
    }, {
        repository: string;
        runId: string;
        attemptId: string;
        id: string;
        producer: {
            name: string;
            version: string;
        };
        observation: {
            sha256: string;
            byteLength: number;
        };
        sourceRevision: string;
        intentId?: string | undefined;
        taskId?: string | undefined;
        sourceRunId?: string | undefined;
        artifacts?: {
            sha256: string;
            path: string;
            repository: string;
            commit: string;
            byteLength: number;
        }[] | undefined;
        baseSha?: string | undefined;
        testedSha?: string | undefined;
        integratedSha?: string | undefined;
        checkId?: string | undefined;
        sourceRevisionRole?: "base" | "tested" | "artifact" | undefined;
        sourceSha256?: string | undefined;
        origin?: {
            kind: "captain-signed-run-payload";
            receiptSha256: string;
        } | undefined;
    }>, "many">;
    captainProjection: z.ZodOptional<z.ZodObject<{
        sha256: z.ZodString;
        byteLength: z.ZodNumber;
    }, "strict", z.ZodTypeAny, {
        sha256: string;
        byteLength: number;
    }, {
        sha256: string;
        byteLength: number;
    }>>;
}, "strict", z.ZodTypeAny, {
    entries: {
        repository: string;
        runId: string;
        attemptId: string;
        id: string;
        producer: {
            name: string;
            version: string;
        };
        observation: {
            sha256: string;
            byteLength: number;
        };
        sourceRevision: string;
        intentId?: string | undefined;
        taskId?: string | undefined;
        sourceRunId?: string | undefined;
        artifacts?: {
            sha256: string;
            path: string;
            repository: string;
            commit: string;
            byteLength: number;
        }[] | undefined;
        baseSha?: string | undefined;
        testedSha?: string | undefined;
        integratedSha?: string | undefined;
        checkId?: string | undefined;
        sourceRevisionRole?: "base" | "tested" | "artifact" | undefined;
        sourceSha256?: string | undefined;
        origin?: {
            kind: "captain-signed-run-payload";
            receiptSha256: string;
        } | undefined;
    }[];
    schemaVersion: 1;
    format: "captain-metrics-portable";
    reportAlgorithmVersion: 1;
    bundle: {
        sha256: string;
        byteLength: number;
    };
    captainProjection?: {
        sha256: string;
        byteLength: number;
    } | undefined;
}, {
    entries: {
        repository: string;
        runId: string;
        attemptId: string;
        id: string;
        producer: {
            name: string;
            version: string;
        };
        observation: {
            sha256: string;
            byteLength: number;
        };
        sourceRevision: string;
        intentId?: string | undefined;
        taskId?: string | undefined;
        sourceRunId?: string | undefined;
        artifacts?: {
            sha256: string;
            path: string;
            repository: string;
            commit: string;
            byteLength: number;
        }[] | undefined;
        baseSha?: string | undefined;
        testedSha?: string | undefined;
        integratedSha?: string | undefined;
        checkId?: string | undefined;
        sourceRevisionRole?: "base" | "tested" | "artifact" | undefined;
        sourceSha256?: string | undefined;
        origin?: {
            kind: "captain-signed-run-payload";
            receiptSha256: string;
        } | undefined;
    }[];
    schemaVersion: 1;
    format: "captain-metrics-portable";
    reportAlgorithmVersion: 1;
    bundle: {
        sha256: string;
        byteLength: number;
    };
    captainProjection?: {
        sha256: string;
        byteLength: number;
    } | undefined;
}>;
export declare const portableMetricsAttestationSchema: z.ZodObject<{
    schemaVersion: z.ZodLiteral<1>;
    kind: z.ZodLiteral<"captain-metrics-projection-attestation">;
    manifest: z.ZodObject<{
        sha256: z.ZodString;
        byteLength: z.ZodNumber;
    } & {
        repository: z.ZodString;
        commit: z.ZodString;
        path: z.ZodEffects<z.ZodString, string, string>;
    }, "strict", z.ZodTypeAny, {
        sha256: string;
        path: string;
        repository: string;
        commit: string;
        byteLength: number;
    }, {
        sha256: string;
        path: string;
        repository: string;
        commit: string;
        byteLength: number;
    }>;
    bundle: z.ZodObject<{
        sha256: z.ZodString;
        byteLength: z.ZodNumber;
    }, "strict", z.ZodTypeAny, {
        sha256: string;
        byteLength: number;
    }, {
        sha256: string;
        byteLength: number;
    }>;
    captainProjection: z.ZodObject<{
        sha256: z.ZodString;
        byteLength: z.ZodNumber;
    }, "strict", z.ZodTypeAny, {
        sha256: string;
        byteLength: number;
    }, {
        sha256: string;
        byteLength: number;
    }>;
}, "strict", z.ZodTypeAny, {
    kind: "captain-metrics-projection-attestation";
    schemaVersion: 1;
    manifest: {
        sha256: string;
        path: string;
        repository: string;
        commit: string;
        byteLength: number;
    };
    bundle: {
        sha256: string;
        byteLength: number;
    };
    captainProjection: {
        sha256: string;
        byteLength: number;
    };
}, {
    kind: "captain-metrics-projection-attestation";
    schemaVersion: 1;
    manifest: {
        sha256: string;
        path: string;
        repository: string;
        commit: string;
        byteLength: number;
    };
    bundle: {
        sha256: string;
        byteLength: number;
    };
    captainProjection: {
        sha256: string;
        byteLength: number;
    };
}>;
export type PortableMetricsAttestation = z.infer<typeof portableMetricsAttestationSchema>;
export type PortableMetricsManifest = z.infer<typeof manifestSchema>;
export type PortableMetricsExportOptions = {
    observations: readonly Observation[];
    /** Selected records obtained from the Captain authority reader in the current trusted process. */
    authenticatedCaptain?: readonly Observation[];
    /** Keys use the existing `observationKey` function. Each binding describes one selected record. */
    bindings?: ReadonlyMap<string, PortableMetricsBinding>;
};
export type PortableMetricsReplayOptions = {
    manifest: Uint8Array;
    bundle: Uint8Array;
    attestation?: Uint8Array;
    /** References come from the caller's independently trusted CAP-003 custody, outside the input files. */
    trust?: {
        manifest: PortableEvidenceRef;
        attestation?: PortableEvidenceRef;
    };
};
/** Build compact manifest and bundle bytes. Custody and attestation are added externally, when authorized. */
export declare function buildPortableMetrics({ observations, authenticatedCaptain, bindings }: PortableMetricsExportOptions): {
    manifest: Buffer<ArrayBufferLike>;
    bundle: Buffer<ArrayBufferLike>;
    manifestDigest: {
        sha256: string;
        byteLength: number;
    };
    bundleDigest: {
        sha256: string;
        byteLength: number;
    };
};
/** Confirm bytes against a previously selected evidence reference. The caller supplies the trusted reference. */
export declare function verifyPortableEvidenceBytes(reference: PortableEvidenceRef, bytes: Uint8Array): boolean;
/** Verify declared bytes and replay with existing accounting. Authenticated origin requires explicit independent custody. */
export declare function replayPortableMetrics(options: PortableMetricsReplayOptions): {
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
    authenticatedCaptain: ({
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
    manifestDigest: {
        sha256: string;
        byteLength: number;
    };
    report: {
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
    integrity: "self-consistent";
    origin: "not-attested";
    manifest: {
        entries: {
            repository: string;
            runId: string;
            attemptId: string;
            id: string;
            producer: {
                name: string;
                version: string;
            };
            observation: {
                sha256: string;
                byteLength: number;
            };
            sourceRevision: string;
            intentId?: string | undefined;
            taskId?: string | undefined;
            sourceRunId?: string | undefined;
            artifacts?: {
                sha256: string;
                path: string;
                repository: string;
                commit: string;
                byteLength: number;
            }[] | undefined;
            baseSha?: string | undefined;
            testedSha?: string | undefined;
            integratedSha?: string | undefined;
            checkId?: string | undefined;
            sourceRevisionRole?: "base" | "tested" | "artifact" | undefined;
            sourceSha256?: string | undefined;
            origin?: {
                kind: "captain-signed-run-payload";
                receiptSha256: string;
            } | undefined;
        }[];
        schemaVersion: 1;
        format: "captain-metrics-portable";
        reportAlgorithmVersion: 1;
        bundle: {
            sha256: string;
            byteLength: number;
        };
        captainProjection?: {
            sha256: string;
            byteLength: number;
        } | undefined;
    };
} | {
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
    authenticatedCaptain: ({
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
    manifestDigest: {
        sha256: string;
        byteLength: number;
    };
    report: {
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
    integrity: "custody-pinned";
    origin: "not-attested";
    manifest: {
        entries: {
            repository: string;
            runId: string;
            attemptId: string;
            id: string;
            producer: {
                name: string;
                version: string;
            };
            observation: {
                sha256: string;
                byteLength: number;
            };
            sourceRevision: string;
            intentId?: string | undefined;
            taskId?: string | undefined;
            sourceRunId?: string | undefined;
            artifacts?: {
                sha256: string;
                path: string;
                repository: string;
                commit: string;
                byteLength: number;
            }[] | undefined;
            baseSha?: string | undefined;
            testedSha?: string | undefined;
            integratedSha?: string | undefined;
            checkId?: string | undefined;
            sourceRevisionRole?: "base" | "tested" | "artifact" | undefined;
            sourceSha256?: string | undefined;
            origin?: {
                kind: "captain-signed-run-payload";
                receiptSha256: string;
            } | undefined;
        }[];
        schemaVersion: 1;
        format: "captain-metrics-portable";
        reportAlgorithmVersion: 1;
        bundle: {
            sha256: string;
            byteLength: number;
        };
        captainProjection?: {
            sha256: string;
            byteLength: number;
        } | undefined;
    };
} | {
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
    authenticatedCaptain: ({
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
    manifestDigest: {
        sha256: string;
        byteLength: number;
    };
    report: {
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
    integrity: "custody-pinned";
    origin: "custodian-attested";
    manifest: {
        entries: {
            repository: string;
            runId: string;
            attemptId: string;
            id: string;
            producer: {
                name: string;
                version: string;
            };
            observation: {
                sha256: string;
                byteLength: number;
            };
            sourceRevision: string;
            intentId?: string | undefined;
            taskId?: string | undefined;
            sourceRunId?: string | undefined;
            artifacts?: {
                sha256: string;
                path: string;
                repository: string;
                commit: string;
                byteLength: number;
            }[] | undefined;
            baseSha?: string | undefined;
            testedSha?: string | undefined;
            integratedSha?: string | undefined;
            checkId?: string | undefined;
            sourceRevisionRole?: "base" | "tested" | "artifact" | undefined;
            sourceSha256?: string | undefined;
            origin?: {
                kind: "captain-signed-run-payload";
                receiptSha256: string;
            } | undefined;
        }[];
        schemaVersion: 1;
        format: "captain-metrics-portable";
        reportAlgorithmVersion: 1;
        bundle: {
            sha256: string;
            byteLength: number;
        };
        captainProjection?: {
            sha256: string;
            byteLength: number;
        } | undefined;
    };
};
export {};
