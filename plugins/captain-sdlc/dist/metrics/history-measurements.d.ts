import { z } from "zod";
import { type Observation } from "./contract.js";
declare const timingRow: z.ZodObject<{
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
}>;
declare const phaseRow: z.ZodObject<{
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
}>;
declare const usageRow: z.ZodObject<{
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
}>;
export declare const historyMeasurementsSchema: z.ZodObject<{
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
}>;
type TimingRow = z.infer<typeof timingRow>;
type PhaseRow = z.infer<typeof phaseRow>;
type UsageRow = z.infer<typeof usageRow>;
type SnapshotMeasurements = z.infer<typeof historyMeasurementsSchema>;
type Measurements = Omit<SnapshotMeasurements, "scopeCount"> & {
    scopeCount: number;
};
type AccumulatedMeasurements = Omit<Measurements, "activities" | "phases" | "usage"> & {
    activities: Map<TimingRow["activity"], TimingRow>;
    phases: Map<string, PhaseRow>;
    usage: Map<string, UsageRow>;
};
export declare function newHistoryMeasurements(): AccumulatedMeasurements;
export declare function addHistoryMeasurements(sum: AccumulatedMeasurements, next: Measurements): void;
export declare function historyMeasurementReport(sum: AccumulatedMeasurements): {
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
export declare function measureHistoryScope(observations: readonly Observation[]): {
    measurements: {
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
    };
    wallObservations: number;
    elapsedObservations: number;
    retries: number;
};
export {};
