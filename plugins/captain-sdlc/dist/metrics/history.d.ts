import { type Observation } from "./contract.js";
export { buildHistoryCheckpoint, writeHistoryCheckpoint, writeHistoryTaskMarker } from "./history-checkpoint.js";
export type { HistoryCheckpoint, HistoryCheckpointMetadata, HistoryTaskMarker, HistoryTaskMarkerOptions } from "./history-checkpoint.js";
type CaptainLocator = {
    repository: string;
    intentId: string;
};
export type PortableHistoryInput = {
    observations: readonly Observation[];
    authenticatedCaptain?: readonly Observation[];
};
export interface HistoryReportOptions {
    authorityRoot?: string;
    authenticatedCaptain?: Iterable<Observation> | AsyncIterable<Observation>;
    loadCaptain?: (locator: CaptainLocator) => Promise<readonly Observation[]>;
    portable?: Iterable<PortableHistoryInput> | AsyncIterable<PortableHistoryInput>;
}
type Outcome = "accepted" | "cancelled" | "unfinished" | "unverified";
type Counts = {
    population: number;
} & Record<Outcome, number>;
type HistoryIssue = "unreadable-latest-snapshot" | "invalid-history-scope" | "unverified-task-projection" | "captain-lookup-failed" | "conflicting-task-boundary" | "reversed-task-boundaries" | "conflicting-milestone" | "invalid-portable-observation" | "portable-batch-limit" | "conflicting-portable-scope";
export declare function readHistoryReport(directory: string, options?: HistoryReportOptions): Promise<{
    schemaVersion: 1;
    coverage: {
        firstObservedAt: null;
        lastObservedAt: null;
        latestSourceSnapshots: number;
        latestTaskMarkers: number;
        supersededSnapshots: number;
        unreadableLatestSnapshots: number;
        unassociatedSourceSnapshots: number;
        inputObservations: number;
        observations: number;
        wallObservations: number;
        elapsedObservations: number;
        retries: number;
        duplicateObservations: number;
        conflictingIdentities: number;
        invalidObservations: number;
        portableTaskClaims: number;
        attempts: number;
        verifiedTaskBoundaries: number;
        verifiedTaskMarkers: number;
        verifiedLeadTime: number;
    };
    population: Counts;
    measurements: {
        activities: {
            elapsedMs: {
                samples: number;
                total: number | null;
                overflow: boolean;
            };
            activity: "verification" | "design" | "implementation" | "build" | "rework" | "lifecycle" | "tool-friction" | "waiting" | "human-attention";
            observations: number;
            processMs: {
                samples: number;
                total: number | null;
                overflow: boolean;
            };
        }[];
        phases: {
            phase: string;
            elapsedMs: {
                samples: number;
                total: number | null;
                overflow: boolean;
            };
            activity: "verification" | "design" | "implementation" | "build" | "rework" | "lifecycle" | "tool-friction" | "waiting" | "human-attention";
            observations: number;
            processMs: {
                samples: number;
                total: number | null;
                overflow: boolean;
            };
        }[];
        usage: {
            provider: string;
            model: string | null;
            observations: number;
            tokens: {
                input: {
                    observed: number;
                    missing: number;
                    overflow: boolean;
                    tokens: number | null;
                };
                output: {
                    observed: number;
                    missing: number;
                    overflow: boolean;
                    tokens: number | null;
                };
                cachedInput: {
                    observed: number;
                    missing: number;
                    overflow: boolean;
                    tokens: number | null;
                };
                cacheWrite: {
                    observed: number;
                    missing: number;
                    overflow: boolean;
                    tokens: number | null;
                };
                reasoningOutput: {
                    observed: number;
                    missing: number;
                    overflow: boolean;
                    tokens: number | null;
                };
            };
        }[];
        processMs: {
            samples: number;
            total: number | null;
            overflow: boolean;
        };
        scopeCount: number;
        omittedPhaseGroups: number;
        omittedUsageGroups: number;
        omittedUsageObservations: number;
        timeBasis: "cumulative-per-source-scope";
        activeWallMs: null;
        overlapMs: null;
    };
    rollups: {
        repository: {
            leadTime: {
                sampleCount: number;
                totalMs: number | null;
                medianMs: number | null;
                maxMs: number | null;
                p95Ms: number | null;
                p99Ms: number | null;
            };
            measurements: {
                activities: {
                    elapsedMs: {
                        samples: number;
                        total: number | null;
                        overflow: boolean;
                    };
                    activity: "verification" | "design" | "implementation" | "build" | "rework" | "lifecycle" | "tool-friction" | "waiting" | "human-attention";
                    observations: number;
                    processMs: {
                        samples: number;
                        total: number | null;
                        overflow: boolean;
                    };
                }[];
                phases: {
                    phase: string;
                    elapsedMs: {
                        samples: number;
                        total: number | null;
                        overflow: boolean;
                    };
                    activity: "verification" | "design" | "implementation" | "build" | "rework" | "lifecycle" | "tool-friction" | "waiting" | "human-attention";
                    observations: number;
                    processMs: {
                        samples: number;
                        total: number | null;
                        overflow: boolean;
                    };
                }[];
                usage: {
                    provider: string;
                    model: string | null;
                    observations: number;
                    tokens: {
                        input: {
                            observed: number;
                            missing: number;
                            overflow: boolean;
                            tokens: number | null;
                        };
                        output: {
                            observed: number;
                            missing: number;
                            overflow: boolean;
                            tokens: number | null;
                        };
                        cachedInput: {
                            observed: number;
                            missing: number;
                            overflow: boolean;
                            tokens: number | null;
                        };
                        cacheWrite: {
                            observed: number;
                            missing: number;
                            overflow: boolean;
                            tokens: number | null;
                        };
                        reasoningOutput: {
                            observed: number;
                            missing: number;
                            overflow: boolean;
                            tokens: number | null;
                        };
                    };
                }[];
                processMs: {
                    samples: number;
                    total: number | null;
                    overflow: boolean;
                };
                scopeCount: number;
                omittedPhaseGroups: number;
                omittedUsageGroups: number;
                omittedUsageObservations: number;
                timeBasis: "cumulative-per-source-scope";
                activeWallMs: null;
                overlapMs: null;
            };
            population: number;
            cancelled: number;
            accepted: number;
            unfinished: number;
            unverified: number;
            key: string;
        }[];
        milestone: {
            leadTime: {
                sampleCount: number;
                totalMs: number | null;
                medianMs: number | null;
                maxMs: number | null;
                p95Ms: number | null;
                p99Ms: number | null;
            };
            measurements: {
                activities: {
                    elapsedMs: {
                        samples: number;
                        total: number | null;
                        overflow: boolean;
                    };
                    activity: "verification" | "design" | "implementation" | "build" | "rework" | "lifecycle" | "tool-friction" | "waiting" | "human-attention";
                    observations: number;
                    processMs: {
                        samples: number;
                        total: number | null;
                        overflow: boolean;
                    };
                }[];
                phases: {
                    phase: string;
                    elapsedMs: {
                        samples: number;
                        total: number | null;
                        overflow: boolean;
                    };
                    activity: "verification" | "design" | "implementation" | "build" | "rework" | "lifecycle" | "tool-friction" | "waiting" | "human-attention";
                    observations: number;
                    processMs: {
                        samples: number;
                        total: number | null;
                        overflow: boolean;
                    };
                }[];
                usage: {
                    provider: string;
                    model: string | null;
                    observations: number;
                    tokens: {
                        input: {
                            observed: number;
                            missing: number;
                            overflow: boolean;
                            tokens: number | null;
                        };
                        output: {
                            observed: number;
                            missing: number;
                            overflow: boolean;
                            tokens: number | null;
                        };
                        cachedInput: {
                            observed: number;
                            missing: number;
                            overflow: boolean;
                            tokens: number | null;
                        };
                        cacheWrite: {
                            observed: number;
                            missing: number;
                            overflow: boolean;
                            tokens: number | null;
                        };
                        reasoningOutput: {
                            observed: number;
                            missing: number;
                            overflow: boolean;
                            tokens: number | null;
                        };
                    };
                }[];
                processMs: {
                    samples: number;
                    total: number | null;
                    overflow: boolean;
                };
                scopeCount: number;
                omittedPhaseGroups: number;
                omittedUsageGroups: number;
                omittedUsageObservations: number;
                timeBasis: "cumulative-per-source-scope";
                activeWallMs: null;
                overlapMs: null;
            };
            population: number;
            cancelled: number;
            accepted: number;
            unfinished: number;
            unverified: number;
            key: string;
        }[];
        approvedStartDayUtc: {
            leadTime: {
                sampleCount: number;
                totalMs: number | null;
                medianMs: number | null;
                maxMs: number | null;
                p95Ms: number | null;
                p99Ms: number | null;
            };
            measurements: {
                activities: {
                    elapsedMs: {
                        samples: number;
                        total: number | null;
                        overflow: boolean;
                    };
                    activity: "verification" | "design" | "implementation" | "build" | "rework" | "lifecycle" | "tool-friction" | "waiting" | "human-attention";
                    observations: number;
                    processMs: {
                        samples: number;
                        total: number | null;
                        overflow: boolean;
                    };
                }[];
                phases: {
                    phase: string;
                    elapsedMs: {
                        samples: number;
                        total: number | null;
                        overflow: boolean;
                    };
                    activity: "verification" | "design" | "implementation" | "build" | "rework" | "lifecycle" | "tool-friction" | "waiting" | "human-attention";
                    observations: number;
                    processMs: {
                        samples: number;
                        total: number | null;
                        overflow: boolean;
                    };
                }[];
                usage: {
                    provider: string;
                    model: string | null;
                    observations: number;
                    tokens: {
                        input: {
                            observed: number;
                            missing: number;
                            overflow: boolean;
                            tokens: number | null;
                        };
                        output: {
                            observed: number;
                            missing: number;
                            overflow: boolean;
                            tokens: number | null;
                        };
                        cachedInput: {
                            observed: number;
                            missing: number;
                            overflow: boolean;
                            tokens: number | null;
                        };
                        cacheWrite: {
                            observed: number;
                            missing: number;
                            overflow: boolean;
                            tokens: number | null;
                        };
                        reasoningOutput: {
                            observed: number;
                            missing: number;
                            overflow: boolean;
                            tokens: number | null;
                        };
                    };
                }[];
                processMs: {
                    samples: number;
                    total: number | null;
                    overflow: boolean;
                };
                scopeCount: number;
                omittedPhaseGroups: number;
                omittedUsageGroups: number;
                omittedUsageObservations: number;
                timeBasis: "cumulative-per-source-scope";
                activeWallMs: null;
                overlapMs: null;
            };
            population: number;
            cancelled: number;
            accepted: number;
            unfinished: number;
            unverified: number;
            key: string;
        }[];
        terminalDayUtc: {
            leadTime: {
                sampleCount: number;
                totalMs: number | null;
                medianMs: number | null;
                maxMs: number | null;
                p95Ms: number | null;
                p99Ms: number | null;
            };
            measurements: {
                activities: {
                    elapsedMs: {
                        samples: number;
                        total: number | null;
                        overflow: boolean;
                    };
                    activity: "verification" | "design" | "implementation" | "build" | "rework" | "lifecycle" | "tool-friction" | "waiting" | "human-attention";
                    observations: number;
                    processMs: {
                        samples: number;
                        total: number | null;
                        overflow: boolean;
                    };
                }[];
                phases: {
                    phase: string;
                    elapsedMs: {
                        samples: number;
                        total: number | null;
                        overflow: boolean;
                    };
                    activity: "verification" | "design" | "implementation" | "build" | "rework" | "lifecycle" | "tool-friction" | "waiting" | "human-attention";
                    observations: number;
                    processMs: {
                        samples: number;
                        total: number | null;
                        overflow: boolean;
                    };
                }[];
                usage: {
                    provider: string;
                    model: string | null;
                    observations: number;
                    tokens: {
                        input: {
                            observed: number;
                            missing: number;
                            overflow: boolean;
                            tokens: number | null;
                        };
                        output: {
                            observed: number;
                            missing: number;
                            overflow: boolean;
                            tokens: number | null;
                        };
                        cachedInput: {
                            observed: number;
                            missing: number;
                            overflow: boolean;
                            tokens: number | null;
                        };
                        cacheWrite: {
                            observed: number;
                            missing: number;
                            overflow: boolean;
                            tokens: number | null;
                        };
                        reasoningOutput: {
                            observed: number;
                            missing: number;
                            overflow: boolean;
                            tokens: number | null;
                        };
                    };
                }[];
                processMs: {
                    samples: number;
                    total: number | null;
                    overflow: boolean;
                };
                scopeCount: number;
                omittedPhaseGroups: number;
                omittedUsageGroups: number;
                omittedUsageObservations: number;
                timeBasis: "cumulative-per-source-scope";
                activeWallMs: null;
                overlapMs: null;
            };
            population: number;
            cancelled: number;
            accepted: number;
            unfinished: number;
            unverified: number;
            key: string;
        }[];
    };
    diagnostics: {
        code: HistoryIssue;
        count: number;
    }[];
}>;
