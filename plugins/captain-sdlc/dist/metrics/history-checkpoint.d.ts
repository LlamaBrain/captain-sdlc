import { z } from "zod";
import { type Observation } from "./contract.js";
declare const metadataSchema: z.ZodObject<{
    reference: z.ZodObject<{
        schemaVersion: z.ZodLiteral<1>;
        repository: z.ZodString;
        taskId: z.ZodOptional<z.ZodString>;
        runId: z.ZodString;
        attemptId: z.ZodString;
        revision: z.ZodString;
        revisionRole: z.ZodOptional<z.ZodEnum<["base", "tested", "artifact"]>>;
        artifactId: z.ZodOptional<z.ZodString>;
        milestone: z.ZodOptional<z.ZodString>;
        project: z.ZodOptional<z.ZodString>;
        taskType: z.ZodOptional<z.ZodString>;
        engine: z.ZodOptional<z.ZodString>;
        estimateBucket: z.ZodOptional<z.ZodEnum<["sand", "pebble", "stone", "rock", "boulder", "mountain"]>>;
        hardware: z.ZodOptional<z.ZodString>;
        lane: z.ZodOptional<z.ZodString>;
        buildMode: z.ZodOptional<z.ZodEnum<["full", "incremental"]>>;
    }, "strict", z.ZodTypeAny, {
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
    }, {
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
    }>;
    sourceId: z.ZodString;
    generation: z.ZodNumber;
    observedAt: z.ZodOptional<z.ZodEffects<z.ZodEffects<z.ZodString, string, string>, string, string>>;
    evidenceId: z.ZodString;
    captainIntentId: z.ZodOptional<z.ZodString>;
}, "strict", z.ZodTypeAny, {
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
    generation: number;
    sourceId: string;
    evidenceId: string;
    observedAt?: string | undefined;
    captainIntentId?: string | undefined;
}, {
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
    generation: number;
    sourceId: string;
    evidenceId: string;
    observedAt?: string | undefined;
    captainIntentId?: string | undefined;
}>;
declare const checkpointSchema: z.ZodEffects<z.ZodObject<{
    reference: z.ZodObject<{
        schemaVersion: z.ZodLiteral<1>;
        repository: z.ZodString;
        taskId: z.ZodOptional<z.ZodString>;
        runId: z.ZodString;
        attemptId: z.ZodString;
        revision: z.ZodString;
        revisionRole: z.ZodOptional<z.ZodEnum<["base", "tested", "artifact"]>>;
        artifactId: z.ZodOptional<z.ZodString>;
        milestone: z.ZodOptional<z.ZodString>;
        project: z.ZodOptional<z.ZodString>;
        taskType: z.ZodOptional<z.ZodString>;
        engine: z.ZodOptional<z.ZodString>;
        estimateBucket: z.ZodOptional<z.ZodEnum<["sand", "pebble", "stone", "rock", "boulder", "mountain"]>>;
        hardware: z.ZodOptional<z.ZodString>;
        lane: z.ZodOptional<z.ZodString>;
        buildMode: z.ZodOptional<z.ZodEnum<["full", "incremental"]>>;
    }, "strict", z.ZodTypeAny, {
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
    }, {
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
    }>;
    sourceId: z.ZodString;
    generation: z.ZodNumber;
    observedAt: z.ZodOptional<z.ZodEffects<z.ZodEffects<z.ZodString, string, string>, string, string>>;
    evidenceId: z.ZodString;
    captainIntentId: z.ZodOptional<z.ZodString>;
} & {
    schemaVersion: z.ZodLiteral<1>;
    coverage: z.ZodObject<{
        inputObservations: z.ZodNumber;
        observations: z.ZodNumber;
        wallObservations: z.ZodNumber;
        elapsedObservations: z.ZodNumber;
        retries: z.ZodNumber;
        duplicateObservations: z.ZodNumber;
        conflictingIdentities: z.ZodNumber;
        invalidObservations: z.ZodNumber;
        portableTaskClaims: z.ZodNumber;
    }, "strict", z.ZodTypeAny, {
        observations: number;
        inputObservations: number;
        wallObservations: number;
        elapsedObservations: number;
        retries: number;
        duplicateObservations: number;
        conflictingIdentities: number;
        invalidObservations: number;
        portableTaskClaims: number;
    }, {
        observations: number;
        inputObservations: number;
        wallObservations: number;
        elapsedObservations: number;
        retries: number;
        duplicateObservations: number;
        conflictingIdentities: number;
        invalidObservations: number;
        portableTaskClaims: number;
    }>;
    measurements: z.ZodOptional<z.ZodObject<{
        scopeCount: z.ZodLiteral<1>;
        processMs: z.ZodObject<{
            samples: z.ZodNumber;
            total: z.ZodNullable<z.ZodNumber>;
            overflow: z.ZodBoolean;
        }, "strict", z.ZodTypeAny, {
            samples: number;
            total: number | null;
            overflow: boolean;
        }, {
            samples: number;
            total: number | null;
            overflow: boolean;
        }>;
        activities: z.ZodArray<z.ZodObject<{
            activity: z.ZodEnum<["design", "implementation", "build", "verification", "rework", "lifecycle", "tool-friction", "waiting", "human-attention"]>;
            observations: z.ZodNumber;
            elapsedMs: z.ZodObject<{
                samples: z.ZodNumber;
                total: z.ZodNullable<z.ZodNumber>;
                overflow: z.ZodBoolean;
            }, "strict", z.ZodTypeAny, {
                samples: number;
                total: number | null;
                overflow: boolean;
            }, {
                samples: number;
                total: number | null;
                overflow: boolean;
            }>;
            processMs: z.ZodObject<{
                samples: z.ZodNumber;
                total: z.ZodNullable<z.ZodNumber>;
                overflow: z.ZodBoolean;
            }, "strict", z.ZodTypeAny, {
                samples: number;
                total: number | null;
                overflow: boolean;
            }, {
                samples: number;
                total: number | null;
                overflow: boolean;
            }>;
        }, "strict", z.ZodTypeAny, {
            activity: "design" | "implementation" | "build" | "verification" | "rework" | "lifecycle" | "tool-friction" | "waiting" | "human-attention";
            elapsedMs: {
                samples: number;
                total: number | null;
                overflow: boolean;
            };
            observations: number;
            processMs: {
                samples: number;
                total: number | null;
                overflow: boolean;
            };
        }, {
            activity: "design" | "implementation" | "build" | "verification" | "rework" | "lifecycle" | "tool-friction" | "waiting" | "human-attention";
            elapsedMs: {
                samples: number;
                total: number | null;
                overflow: boolean;
            };
            observations: number;
            processMs: {
                samples: number;
                total: number | null;
                overflow: boolean;
            };
        }>, "many">;
        phases: z.ZodArray<z.ZodObject<{
            activity: z.ZodEnum<["design", "implementation", "build", "verification", "rework", "lifecycle", "tool-friction", "waiting", "human-attention"]>;
            observations: z.ZodNumber;
            elapsedMs: z.ZodObject<{
                samples: z.ZodNumber;
                total: z.ZodNullable<z.ZodNumber>;
                overflow: z.ZodBoolean;
            }, "strict", z.ZodTypeAny, {
                samples: number;
                total: number | null;
                overflow: boolean;
            }, {
                samples: number;
                total: number | null;
                overflow: boolean;
            }>;
            processMs: z.ZodObject<{
                samples: z.ZodNumber;
                total: z.ZodNullable<z.ZodNumber>;
                overflow: z.ZodBoolean;
            }, "strict", z.ZodTypeAny, {
                samples: number;
                total: number | null;
                overflow: boolean;
            }, {
                samples: number;
                total: number | null;
                overflow: boolean;
            }>;
        } & {
            phase: z.ZodString;
        }, "strict", z.ZodTypeAny, {
            activity: "design" | "implementation" | "build" | "verification" | "rework" | "lifecycle" | "tool-friction" | "waiting" | "human-attention";
            elapsedMs: {
                samples: number;
                total: number | null;
                overflow: boolean;
            };
            phase: string;
            observations: number;
            processMs: {
                samples: number;
                total: number | null;
                overflow: boolean;
            };
        }, {
            activity: "design" | "implementation" | "build" | "verification" | "rework" | "lifecycle" | "tool-friction" | "waiting" | "human-attention";
            elapsedMs: {
                samples: number;
                total: number | null;
                overflow: boolean;
            };
            phase: string;
            observations: number;
            processMs: {
                samples: number;
                total: number | null;
                overflow: boolean;
            };
        }>, "many">;
        usage: z.ZodArray<z.ZodObject<{
            provider: z.ZodString;
            model: z.ZodNullable<z.ZodString>;
            observations: z.ZodNumber;
            tokens: z.ZodObject<{
                input: z.ZodObject<{
                    tokens: z.ZodNullable<z.ZodNumber>;
                    observed: z.ZodNumber;
                    missing: z.ZodNumber;
                    overflow: z.ZodBoolean;
                }, "strict", z.ZodTypeAny, {
                    missing: number;
                    observed: number;
                    overflow: boolean;
                    tokens: number | null;
                }, {
                    missing: number;
                    observed: number;
                    overflow: boolean;
                    tokens: number | null;
                }>;
                output: z.ZodObject<{
                    tokens: z.ZodNullable<z.ZodNumber>;
                    observed: z.ZodNumber;
                    missing: z.ZodNumber;
                    overflow: z.ZodBoolean;
                }, "strict", z.ZodTypeAny, {
                    missing: number;
                    observed: number;
                    overflow: boolean;
                    tokens: number | null;
                }, {
                    missing: number;
                    observed: number;
                    overflow: boolean;
                    tokens: number | null;
                }>;
                cachedInput: z.ZodObject<{
                    tokens: z.ZodNullable<z.ZodNumber>;
                    observed: z.ZodNumber;
                    missing: z.ZodNumber;
                    overflow: z.ZodBoolean;
                }, "strict", z.ZodTypeAny, {
                    missing: number;
                    observed: number;
                    overflow: boolean;
                    tokens: number | null;
                }, {
                    missing: number;
                    observed: number;
                    overflow: boolean;
                    tokens: number | null;
                }>;
                cacheWrite: z.ZodObject<{
                    tokens: z.ZodNullable<z.ZodNumber>;
                    observed: z.ZodNumber;
                    missing: z.ZodNumber;
                    overflow: z.ZodBoolean;
                }, "strict", z.ZodTypeAny, {
                    missing: number;
                    observed: number;
                    overflow: boolean;
                    tokens: number | null;
                }, {
                    missing: number;
                    observed: number;
                    overflow: boolean;
                    tokens: number | null;
                }>;
                reasoningOutput: z.ZodObject<{
                    tokens: z.ZodNullable<z.ZodNumber>;
                    observed: z.ZodNumber;
                    missing: z.ZodNumber;
                    overflow: z.ZodBoolean;
                }, "strict", z.ZodTypeAny, {
                    missing: number;
                    observed: number;
                    overflow: boolean;
                    tokens: number | null;
                }, {
                    missing: number;
                    observed: number;
                    overflow: boolean;
                    tokens: number | null;
                }>;
            }, "strict", z.ZodTypeAny, {
                input: {
                    missing: number;
                    observed: number;
                    overflow: boolean;
                    tokens: number | null;
                };
                output: {
                    missing: number;
                    observed: number;
                    overflow: boolean;
                    tokens: number | null;
                };
                cachedInput: {
                    missing: number;
                    observed: number;
                    overflow: boolean;
                    tokens: number | null;
                };
                cacheWrite: {
                    missing: number;
                    observed: number;
                    overflow: boolean;
                    tokens: number | null;
                };
                reasoningOutput: {
                    missing: number;
                    observed: number;
                    overflow: boolean;
                    tokens: number | null;
                };
            }, {
                input: {
                    missing: number;
                    observed: number;
                    overflow: boolean;
                    tokens: number | null;
                };
                output: {
                    missing: number;
                    observed: number;
                    overflow: boolean;
                    tokens: number | null;
                };
                cachedInput: {
                    missing: number;
                    observed: number;
                    overflow: boolean;
                    tokens: number | null;
                };
                cacheWrite: {
                    missing: number;
                    observed: number;
                    overflow: boolean;
                    tokens: number | null;
                };
                reasoningOutput: {
                    missing: number;
                    observed: number;
                    overflow: boolean;
                    tokens: number | null;
                };
            }>;
        }, "strict", z.ZodTypeAny, {
            provider: string;
            model: string | null;
            observations: number;
            tokens: {
                input: {
                    missing: number;
                    observed: number;
                    overflow: boolean;
                    tokens: number | null;
                };
                output: {
                    missing: number;
                    observed: number;
                    overflow: boolean;
                    tokens: number | null;
                };
                cachedInput: {
                    missing: number;
                    observed: number;
                    overflow: boolean;
                    tokens: number | null;
                };
                cacheWrite: {
                    missing: number;
                    observed: number;
                    overflow: boolean;
                    tokens: number | null;
                };
                reasoningOutput: {
                    missing: number;
                    observed: number;
                    overflow: boolean;
                    tokens: number | null;
                };
            };
        }, {
            provider: string;
            model: string | null;
            observations: number;
            tokens: {
                input: {
                    missing: number;
                    observed: number;
                    overflow: boolean;
                    tokens: number | null;
                };
                output: {
                    missing: number;
                    observed: number;
                    overflow: boolean;
                    tokens: number | null;
                };
                cachedInput: {
                    missing: number;
                    observed: number;
                    overflow: boolean;
                    tokens: number | null;
                };
                cacheWrite: {
                    missing: number;
                    observed: number;
                    overflow: boolean;
                    tokens: number | null;
                };
                reasoningOutput: {
                    missing: number;
                    observed: number;
                    overflow: boolean;
                    tokens: number | null;
                };
            };
        }>, "many">;
        omittedPhaseGroups: z.ZodNumber;
        omittedUsageGroups: z.ZodNumber;
        omittedUsageObservations: z.ZodNumber;
    }, "strict", z.ZodTypeAny, {
        usage: {
            provider: string;
            model: string | null;
            observations: number;
            tokens: {
                input: {
                    missing: number;
                    observed: number;
                    overflow: boolean;
                    tokens: number | null;
                };
                output: {
                    missing: number;
                    observed: number;
                    overflow: boolean;
                    tokens: number | null;
                };
                cachedInput: {
                    missing: number;
                    observed: number;
                    overflow: boolean;
                    tokens: number | null;
                };
                cacheWrite: {
                    missing: number;
                    observed: number;
                    overflow: boolean;
                    tokens: number | null;
                };
                reasoningOutput: {
                    missing: number;
                    observed: number;
                    overflow: boolean;
                    tokens: number | null;
                };
            };
        }[];
        activities: {
            activity: "design" | "implementation" | "build" | "verification" | "rework" | "lifecycle" | "tool-friction" | "waiting" | "human-attention";
            elapsedMs: {
                samples: number;
                total: number | null;
                overflow: boolean;
            };
            observations: number;
            processMs: {
                samples: number;
                total: number | null;
                overflow: boolean;
            };
        }[];
        processMs: {
            samples: number;
            total: number | null;
            overflow: boolean;
        };
        scopeCount: 1;
        phases: {
            activity: "design" | "implementation" | "build" | "verification" | "rework" | "lifecycle" | "tool-friction" | "waiting" | "human-attention";
            elapsedMs: {
                samples: number;
                total: number | null;
                overflow: boolean;
            };
            phase: string;
            observations: number;
            processMs: {
                samples: number;
                total: number | null;
                overflow: boolean;
            };
        }[];
        omittedPhaseGroups: number;
        omittedUsageGroups: number;
        omittedUsageObservations: number;
    }, {
        usage: {
            provider: string;
            model: string | null;
            observations: number;
            tokens: {
                input: {
                    missing: number;
                    observed: number;
                    overflow: boolean;
                    tokens: number | null;
                };
                output: {
                    missing: number;
                    observed: number;
                    overflow: boolean;
                    tokens: number | null;
                };
                cachedInput: {
                    missing: number;
                    observed: number;
                    overflow: boolean;
                    tokens: number | null;
                };
                cacheWrite: {
                    missing: number;
                    observed: number;
                    overflow: boolean;
                    tokens: number | null;
                };
                reasoningOutput: {
                    missing: number;
                    observed: number;
                    overflow: boolean;
                    tokens: number | null;
                };
            };
        }[];
        activities: {
            activity: "design" | "implementation" | "build" | "verification" | "rework" | "lifecycle" | "tool-friction" | "waiting" | "human-attention";
            elapsedMs: {
                samples: number;
                total: number | null;
                overflow: boolean;
            };
            observations: number;
            processMs: {
                samples: number;
                total: number | null;
                overflow: boolean;
            };
        }[];
        processMs: {
            samples: number;
            total: number | null;
            overflow: boolean;
        };
        scopeCount: 1;
        phases: {
            activity: "design" | "implementation" | "build" | "verification" | "rework" | "lifecycle" | "tool-friction" | "waiting" | "human-attention";
            elapsedMs: {
                samples: number;
                total: number | null;
                overflow: boolean;
            };
            phase: string;
            observations: number;
            processMs: {
                samples: number;
                total: number | null;
                overflow: boolean;
            };
        }[];
        omittedPhaseGroups: number;
        omittedUsageGroups: number;
        omittedUsageObservations: number;
    }>>;
}, "strict", z.ZodTypeAny, {
    coverage: {
        observations: number;
        inputObservations: number;
        wallObservations: number;
        elapsedObservations: number;
        retries: number;
        duplicateObservations: number;
        conflictingIdentities: number;
        invalidObservations: number;
        portableTaskClaims: number;
    };
    schemaVersion: 1;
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
    generation: number;
    sourceId: string;
    evidenceId: string;
    observedAt?: string | undefined;
    captainIntentId?: string | undefined;
    measurements?: {
        usage: {
            provider: string;
            model: string | null;
            observations: number;
            tokens: {
                input: {
                    missing: number;
                    observed: number;
                    overflow: boolean;
                    tokens: number | null;
                };
                output: {
                    missing: number;
                    observed: number;
                    overflow: boolean;
                    tokens: number | null;
                };
                cachedInput: {
                    missing: number;
                    observed: number;
                    overflow: boolean;
                    tokens: number | null;
                };
                cacheWrite: {
                    missing: number;
                    observed: number;
                    overflow: boolean;
                    tokens: number | null;
                };
                reasoningOutput: {
                    missing: number;
                    observed: number;
                    overflow: boolean;
                    tokens: number | null;
                };
            };
        }[];
        activities: {
            activity: "design" | "implementation" | "build" | "verification" | "rework" | "lifecycle" | "tool-friction" | "waiting" | "human-attention";
            elapsedMs: {
                samples: number;
                total: number | null;
                overflow: boolean;
            };
            observations: number;
            processMs: {
                samples: number;
                total: number | null;
                overflow: boolean;
            };
        }[];
        processMs: {
            samples: number;
            total: number | null;
            overflow: boolean;
        };
        scopeCount: 1;
        phases: {
            activity: "design" | "implementation" | "build" | "verification" | "rework" | "lifecycle" | "tool-friction" | "waiting" | "human-attention";
            elapsedMs: {
                samples: number;
                total: number | null;
                overflow: boolean;
            };
            phase: string;
            observations: number;
            processMs: {
                samples: number;
                total: number | null;
                overflow: boolean;
            };
        }[];
        omittedPhaseGroups: number;
        omittedUsageGroups: number;
        omittedUsageObservations: number;
    } | undefined;
}, {
    coverage: {
        observations: number;
        inputObservations: number;
        wallObservations: number;
        elapsedObservations: number;
        retries: number;
        duplicateObservations: number;
        conflictingIdentities: number;
        invalidObservations: number;
        portableTaskClaims: number;
    };
    schemaVersion: 1;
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
    generation: number;
    sourceId: string;
    evidenceId: string;
    observedAt?: string | undefined;
    captainIntentId?: string | undefined;
    measurements?: {
        usage: {
            provider: string;
            model: string | null;
            observations: number;
            tokens: {
                input: {
                    missing: number;
                    observed: number;
                    overflow: boolean;
                    tokens: number | null;
                };
                output: {
                    missing: number;
                    observed: number;
                    overflow: boolean;
                    tokens: number | null;
                };
                cachedInput: {
                    missing: number;
                    observed: number;
                    overflow: boolean;
                    tokens: number | null;
                };
                cacheWrite: {
                    missing: number;
                    observed: number;
                    overflow: boolean;
                    tokens: number | null;
                };
                reasoningOutput: {
                    missing: number;
                    observed: number;
                    overflow: boolean;
                    tokens: number | null;
                };
            };
        }[];
        activities: {
            activity: "design" | "implementation" | "build" | "verification" | "rework" | "lifecycle" | "tool-friction" | "waiting" | "human-attention";
            elapsedMs: {
                samples: number;
                total: number | null;
                overflow: boolean;
            };
            observations: number;
            processMs: {
                samples: number;
                total: number | null;
                overflow: boolean;
            };
        }[];
        processMs: {
            samples: number;
            total: number | null;
            overflow: boolean;
        };
        scopeCount: 1;
        phases: {
            activity: "design" | "implementation" | "build" | "verification" | "rework" | "lifecycle" | "tool-friction" | "waiting" | "human-attention";
            elapsedMs: {
                samples: number;
                total: number | null;
                overflow: boolean;
            };
            phase: string;
            observations: number;
            processMs: {
                samples: number;
                total: number | null;
                overflow: boolean;
            };
        }[];
        omittedPhaseGroups: number;
        omittedUsageGroups: number;
        omittedUsageObservations: number;
    } | undefined;
}>, {
    coverage: {
        observations: number;
        inputObservations: number;
        wallObservations: number;
        elapsedObservations: number;
        retries: number;
        duplicateObservations: number;
        conflictingIdentities: number;
        invalidObservations: number;
        portableTaskClaims: number;
    };
    schemaVersion: 1;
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
    generation: number;
    sourceId: string;
    evidenceId: string;
    observedAt?: string | undefined;
    captainIntentId?: string | undefined;
    measurements?: {
        usage: {
            provider: string;
            model: string | null;
            observations: number;
            tokens: {
                input: {
                    missing: number;
                    observed: number;
                    overflow: boolean;
                    tokens: number | null;
                };
                output: {
                    missing: number;
                    observed: number;
                    overflow: boolean;
                    tokens: number | null;
                };
                cachedInput: {
                    missing: number;
                    observed: number;
                    overflow: boolean;
                    tokens: number | null;
                };
                cacheWrite: {
                    missing: number;
                    observed: number;
                    overflow: boolean;
                    tokens: number | null;
                };
                reasoningOutput: {
                    missing: number;
                    observed: number;
                    overflow: boolean;
                    tokens: number | null;
                };
            };
        }[];
        activities: {
            activity: "design" | "implementation" | "build" | "verification" | "rework" | "lifecycle" | "tool-friction" | "waiting" | "human-attention";
            elapsedMs: {
                samples: number;
                total: number | null;
                overflow: boolean;
            };
            observations: number;
            processMs: {
                samples: number;
                total: number | null;
                overflow: boolean;
            };
        }[];
        processMs: {
            samples: number;
            total: number | null;
            overflow: boolean;
        };
        scopeCount: 1;
        phases: {
            activity: "design" | "implementation" | "build" | "verification" | "rework" | "lifecycle" | "tool-friction" | "waiting" | "human-attention";
            elapsedMs: {
                samples: number;
                total: number | null;
                overflow: boolean;
            };
            phase: string;
            observations: number;
            processMs: {
                samples: number;
                total: number | null;
                overflow: boolean;
            };
        }[];
        omittedPhaseGroups: number;
        omittedUsageGroups: number;
        omittedUsageObservations: number;
    } | undefined;
}, {
    coverage: {
        observations: number;
        inputObservations: number;
        wallObservations: number;
        elapsedObservations: number;
        retries: number;
        duplicateObservations: number;
        conflictingIdentities: number;
        invalidObservations: number;
        portableTaskClaims: number;
    };
    schemaVersion: 1;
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
    generation: number;
    sourceId: string;
    evidenceId: string;
    observedAt?: string | undefined;
    captainIntentId?: string | undefined;
    measurements?: {
        usage: {
            provider: string;
            model: string | null;
            observations: number;
            tokens: {
                input: {
                    missing: number;
                    observed: number;
                    overflow: boolean;
                    tokens: number | null;
                };
                output: {
                    missing: number;
                    observed: number;
                    overflow: boolean;
                    tokens: number | null;
                };
                cachedInput: {
                    missing: number;
                    observed: number;
                    overflow: boolean;
                    tokens: number | null;
                };
                cacheWrite: {
                    missing: number;
                    observed: number;
                    overflow: boolean;
                    tokens: number | null;
                };
                reasoningOutput: {
                    missing: number;
                    observed: number;
                    overflow: boolean;
                    tokens: number | null;
                };
            };
        }[];
        activities: {
            activity: "design" | "implementation" | "build" | "verification" | "rework" | "lifecycle" | "tool-friction" | "waiting" | "human-attention";
            elapsedMs: {
                samples: number;
                total: number | null;
                overflow: boolean;
            };
            observations: number;
            processMs: {
                samples: number;
                total: number | null;
                overflow: boolean;
            };
        }[];
        processMs: {
            samples: number;
            total: number | null;
            overflow: boolean;
        };
        scopeCount: 1;
        phases: {
            activity: "design" | "implementation" | "build" | "verification" | "rework" | "lifecycle" | "tool-friction" | "waiting" | "human-attention";
            elapsedMs: {
                samples: number;
                total: number | null;
                overflow: boolean;
            };
            phase: string;
            observations: number;
            processMs: {
                samples: number;
                total: number | null;
                overflow: boolean;
            };
        }[];
        omittedPhaseGroups: number;
        omittedUsageGroups: number;
        omittedUsageObservations: number;
    } | undefined;
}>;
declare const markerSchema: z.ZodObject<{
    reference: z.ZodObject<{
        schemaVersion: z.ZodLiteral<1>;
        repository: z.ZodString;
        taskId: z.ZodOptional<z.ZodString>;
        runId: z.ZodString;
        attemptId: z.ZodString;
        revision: z.ZodString;
        revisionRole: z.ZodOptional<z.ZodEnum<["base", "tested", "artifact"]>>;
        artifactId: z.ZodOptional<z.ZodString>;
        milestone: z.ZodOptional<z.ZodString>;
        project: z.ZodOptional<z.ZodString>;
        taskType: z.ZodOptional<z.ZodString>;
        engine: z.ZodOptional<z.ZodString>;
        estimateBucket: z.ZodOptional<z.ZodEnum<["sand", "pebble", "stone", "rock", "boulder", "mountain"]>>;
        hardware: z.ZodOptional<z.ZodString>;
        lane: z.ZodOptional<z.ZodString>;
        buildMode: z.ZodOptional<z.ZodEnum<["full", "incremental"]>>;
    }, "strict", z.ZodTypeAny, {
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
    }, {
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
    }>;
    sourceId: z.ZodString;
    generation: z.ZodNumber;
    observedAt: z.ZodOptional<z.ZodEffects<z.ZodEffects<z.ZodString, string, string>, string, string>>;
    evidenceId: z.ZodString;
    captainIntentId: z.ZodOptional<z.ZodString>;
} & {
    schemaVersion: z.ZodLiteral<1>;
    projectionId: z.ZodString;
}, "strict", z.ZodTypeAny, {
    schemaVersion: 1;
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
    generation: number;
    sourceId: string;
    evidenceId: string;
    projectionId: string;
    observedAt?: string | undefined;
    captainIntentId?: string | undefined;
}, {
    schemaVersion: 1;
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
    generation: number;
    sourceId: string;
    evidenceId: string;
    projectionId: string;
    observedAt?: string | undefined;
    captainIntentId?: string | undefined;
}>;
export type HistoryCheckpointMetadata = z.input<typeof metadataSchema>;
export type HistoryCheckpoint = z.output<typeof checkpointSchema>;
export type HistoryTaskMarker = z.output<typeof markerSchema>;
type Snapshot = HistoryCheckpoint | HistoryTaskMarker;
export type HistoryBoundary = Extract<Observation, {
    kind: "task";
}>;
export type HistoryTaskMarkerOptions = HistoryCheckpointMetadata & {
    authorityRoot: string;
    authenticatedProjection: readonly Observation[];
};
export declare function buildHistoryCheckpoint(input: unknown[], metadata: HistoryCheckpointMetadata): HistoryCheckpoint;
export declare function writeHistoryCheckpoint(directory: string, checkpoint: HistoryCheckpoint): Promise<{
    status: "created" | "replayed";
    path: string;
}>;
export declare function exactHistoryBoundary(value: Observation): value is HistoryBoundary;
/** Accept only live boundaries already authenticated by the Captain runtime. */
export declare function writeHistoryTaskMarker(directory: string, options: HistoryTaskMarkerOptions): Promise<{
    status: "created" | "replayed";
    path: string;
}>;
export declare function readHistoryTaskMarker(authorityRoot: string, marker: HistoryTaskMarker): Promise<HistoryBoundary[]>;
type HistoryIssue = "unreadable-latest-snapshot" | "invalid-history-scope";
type SnapshotReaderResult = {
    snapshot?: Snapshot;
    superseded: number;
    issue?: HistoryIssue;
};
export declare function readHistorySnapshots(directory: string): AsyncGenerator<SnapshotReaderResult>;
export {};
