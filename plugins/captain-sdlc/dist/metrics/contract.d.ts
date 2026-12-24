import { z } from "zod";
export declare const maxSourceBytes: number;
export declare const maxObservations = 20000;
export declare const activities: readonly ["design", "implementation", "build", "verification", "rework", "lifecycle", "tool-friction", "waiting", "human-attention"];
export declare const metricsReference: z.ZodObject<{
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
    milestone?: string | undefined;
    taskId?: string | undefined;
    project?: string | undefined;
    revisionRole?: "base" | "tested" | "artifact" | undefined;
    artifactId?: string | undefined;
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
    milestone?: string | undefined;
    taskId?: string | undefined;
    project?: string | undefined;
    revisionRole?: "base" | "tested" | "artifact" | undefined;
    artifactId?: string | undefined;
    taskType?: string | undefined;
    engine?: string | undefined;
    estimateBucket?: "sand" | "pebble" | "stone" | "rock" | "boulder" | "mountain" | undefined;
    hardware?: string | undefined;
    lane?: string | undefined;
    buildMode?: "full" | "incremental" | undefined;
}>;
export declare const observationSchema: z.ZodEffects<z.ZodDiscriminatedUnion<"kind", [z.ZodObject<{
    schemaVersion: z.ZodLiteral<1>;
    id: z.ZodString;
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
        milestone?: string | undefined;
        taskId?: string | undefined;
        project?: string | undefined;
        revisionRole?: "base" | "tested" | "artifact" | undefined;
        artifactId?: string | undefined;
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
        milestone?: string | undefined;
        taskId?: string | undefined;
        project?: string | undefined;
        revisionRole?: "base" | "tested" | "artifact" | undefined;
        artifactId?: string | undefined;
        taskType?: string | undefined;
        engine?: string | undefined;
        estimateBucket?: "sand" | "pebble" | "stone" | "rock" | "boulder" | "mountain" | undefined;
        hardware?: string | undefined;
        lane?: string | undefined;
        buildMode?: "full" | "incremental" | undefined;
    }>;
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
    confidence: z.ZodEnum<["exact", "derived", "estimated", "unavailable"]>;
    evidence: z.ZodObject<{
        id: z.ZodString;
        authority: z.ZodOptional<z.ZodEnum<["captain", "runner", "provider", "operator"]>>;
        sha256: z.ZodOptional<z.ZodString>;
    }, "strict", z.ZodTypeAny, {
        id: string;
        sha256?: string | undefined;
        authority?: "operator" | "provider" | "captain" | "runner" | undefined;
    }, {
        id: string;
        sha256?: string | undefined;
        authority?: "operator" | "provider" | "captain" | "runner" | undefined;
    }>;
    timestamp: z.ZodOptional<z.ZodEffects<z.ZodString, string, string>>;
} & {
    kind: z.ZodLiteral<"span">;
    activity: z.ZodEnum<["design", "implementation", "build", "verification", "rework", "lifecycle", "tool-friction", "waiting", "human-attention"]>;
    reason: z.ZodString;
    outcome: z.ZodEnum<["completed", "passed", "failed", "skipped", "cancelled", "interrupted", "open", "blocked", "unknown"]>;
    end: z.ZodOptional<z.ZodEffects<z.ZodString, string, string>>;
    elapsedMs: z.ZodOptional<z.ZodNumber>;
    parentId: z.ZodOptional<z.ZodString>;
    dependsOn: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
    dependencyRefs: z.ZodOptional<z.ZodArray<z.ZodObject<{
        producer: z.ZodString;
        id: z.ZodString;
    }, "strict", z.ZodTypeAny, {
        id: string;
        producer: string;
    }, {
        id: string;
        producer: string;
    }>, "many">>;
    tool: z.ZodOptional<z.ZodString>;
    flowId: z.ZodOptional<z.ZodString>;
    wallClock: z.ZodOptional<z.ZodEnum<["comparable", "uncertain"]>>;
    timingRole: z.ZodOptional<z.ZodEnum<["activity", "envelope"]>>;
    suite: z.ZodOptional<z.ZodString>;
    testCase: z.ZodOptional<z.ZodString>;
    phase: z.ZodOptional<z.ZodString>;
    sourceRunId: z.ZodOptional<z.ZodString>;
    sourceStageId: z.ZodOptional<z.ZodString>;
    retry: z.ZodOptional<z.ZodBoolean>;
    resources: z.ZodOptional<z.ZodObject<{
        peakRssBytes: z.ZodOptional<z.ZodNumber>;
        cpuMs: z.ZodOptional<z.ZodNumber>;
    }, "strict", z.ZodTypeAny, {
        peakRssBytes?: number | undefined;
        cpuMs?: number | undefined;
    }, {
        peakRssBytes?: number | undefined;
        cpuMs?: number | undefined;
    }>>;
    counts: z.ZodOptional<z.ZodObject<{
        passed: z.ZodNumber;
        failed: z.ZodNumber;
        skipped: z.ZodNumber;
        cancelled: z.ZodNumber;
    }, "strict", z.ZodTypeAny, {
        failed: number;
        passed: number;
        cancelled: number;
        skipped: number;
    }, {
        failed: number;
        passed: number;
        cancelled: number;
        skipped: number;
    }>>;
}, "strict", z.ZodTypeAny, {
    reason: string;
    kind: "span";
    id: string;
    evidence: {
        id: string;
        sha256?: string | undefined;
        authority?: "operator" | "provider" | "captain" | "runner" | undefined;
    };
    schemaVersion: 1;
    producer: {
        name: string;
        version: string;
    };
    activity: "build" | "lifecycle" | "implementation" | "design" | "verification" | "rework" | "tool-friction" | "waiting" | "human-attention";
    reference: {
        revision: string;
        schemaVersion: 1;
        repository: string;
        runId: string;
        attemptId: string;
        milestone?: string | undefined;
        taskId?: string | undefined;
        project?: string | undefined;
        revisionRole?: "base" | "tested" | "artifact" | undefined;
        artifactId?: string | undefined;
        taskType?: string | undefined;
        engine?: string | undefined;
        estimateBucket?: "sand" | "pebble" | "stone" | "rock" | "boulder" | "mountain" | undefined;
        hardware?: string | undefined;
        lane?: string | undefined;
        buildMode?: "full" | "incremental" | undefined;
    };
    confidence: "unavailable" | "exact" | "derived" | "estimated";
    outcome: "blocked" | "unknown" | "open" | "completed" | "failed" | "passed" | "cancelled" | "skipped" | "interrupted";
    end?: string | undefined;
    phase?: string | undefined;
    tool?: string | undefined;
    timestamp?: string | undefined;
    elapsedMs?: number | undefined;
    parentId?: string | undefined;
    dependsOn?: string[] | undefined;
    dependencyRefs?: {
        id: string;
        producer: string;
    }[] | undefined;
    flowId?: string | undefined;
    wallClock?: "uncertain" | "comparable" | undefined;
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
        failed: number;
        passed: number;
        cancelled: number;
        skipped: number;
    } | undefined;
}, {
    reason: string;
    kind: "span";
    id: string;
    evidence: {
        id: string;
        sha256?: string | undefined;
        authority?: "operator" | "provider" | "captain" | "runner" | undefined;
    };
    schemaVersion: 1;
    producer: {
        name: string;
        version: string;
    };
    activity: "build" | "lifecycle" | "implementation" | "design" | "verification" | "rework" | "tool-friction" | "waiting" | "human-attention";
    reference: {
        revision: string;
        schemaVersion: 1;
        repository: string;
        runId: string;
        attemptId: string;
        milestone?: string | undefined;
        taskId?: string | undefined;
        project?: string | undefined;
        revisionRole?: "base" | "tested" | "artifact" | undefined;
        artifactId?: string | undefined;
        taskType?: string | undefined;
        engine?: string | undefined;
        estimateBucket?: "sand" | "pebble" | "stone" | "rock" | "boulder" | "mountain" | undefined;
        hardware?: string | undefined;
        lane?: string | undefined;
        buildMode?: "full" | "incremental" | undefined;
    };
    confidence: "unavailable" | "exact" | "derived" | "estimated";
    outcome: "blocked" | "unknown" | "open" | "completed" | "failed" | "passed" | "cancelled" | "skipped" | "interrupted";
    end?: string | undefined;
    phase?: string | undefined;
    tool?: string | undefined;
    timestamp?: string | undefined;
    elapsedMs?: number | undefined;
    parentId?: string | undefined;
    dependsOn?: string[] | undefined;
    dependencyRefs?: {
        id: string;
        producer: string;
    }[] | undefined;
    flowId?: string | undefined;
    wallClock?: "uncertain" | "comparable" | undefined;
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
        failed: number;
        passed: number;
        cancelled: number;
        skipped: number;
    } | undefined;
}>, z.ZodObject<{
    schemaVersion: z.ZodLiteral<1>;
    id: z.ZodString;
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
        milestone?: string | undefined;
        taskId?: string | undefined;
        project?: string | undefined;
        revisionRole?: "base" | "tested" | "artifact" | undefined;
        artifactId?: string | undefined;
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
        milestone?: string | undefined;
        taskId?: string | undefined;
        project?: string | undefined;
        revisionRole?: "base" | "tested" | "artifact" | undefined;
        artifactId?: string | undefined;
        taskType?: string | undefined;
        engine?: string | undefined;
        estimateBucket?: "sand" | "pebble" | "stone" | "rock" | "boulder" | "mountain" | undefined;
        hardware?: string | undefined;
        lane?: string | undefined;
        buildMode?: "full" | "incremental" | undefined;
    }>;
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
    confidence: z.ZodEnum<["exact", "derived", "estimated", "unavailable"]>;
    evidence: z.ZodObject<{
        id: z.ZodString;
        authority: z.ZodOptional<z.ZodEnum<["captain", "runner", "provider", "operator"]>>;
        sha256: z.ZodOptional<z.ZodString>;
    }, "strict", z.ZodTypeAny, {
        id: string;
        sha256?: string | undefined;
        authority?: "operator" | "provider" | "captain" | "runner" | undefined;
    }, {
        id: string;
        sha256?: string | undefined;
        authority?: "operator" | "provider" | "captain" | "runner" | undefined;
    }>;
    timestamp: z.ZodOptional<z.ZodEffects<z.ZodString, string, string>>;
} & {
    kind: z.ZodLiteral<"usage">;
    provider: z.ZodString;
    model: z.ZodOptional<z.ZodString>;
    usage: z.ZodObject<{
        input: z.ZodOptional<z.ZodNumber>;
        output: z.ZodOptional<z.ZodNumber>;
        cachedInput: z.ZodOptional<z.ZodNumber>;
        cacheWrite: z.ZodOptional<z.ZodNumber>;
        reasoningOutput: z.ZodOptional<z.ZodNumber>;
    }, "strict", z.ZodTypeAny, {
        output?: number | undefined;
        input?: number | undefined;
        cachedInput?: number | undefined;
        cacheWrite?: number | undefined;
        reasoningOutput?: number | undefined;
    }, {
        output?: number | undefined;
        input?: number | undefined;
        cachedInput?: number | undefined;
        cacheWrite?: number | undefined;
        reasoningOutput?: number | undefined;
    }>;
}, "strict", z.ZodTypeAny, {
    kind: "usage";
    id: string;
    evidence: {
        id: string;
        sha256?: string | undefined;
        authority?: "operator" | "provider" | "captain" | "runner" | undefined;
    };
    schemaVersion: 1;
    producer: {
        name: string;
        version: string;
    };
    provider: string;
    usage: {
        output?: number | undefined;
        input?: number | undefined;
        cachedInput?: number | undefined;
        cacheWrite?: number | undefined;
        reasoningOutput?: number | undefined;
    };
    reference: {
        revision: string;
        schemaVersion: 1;
        repository: string;
        runId: string;
        attemptId: string;
        milestone?: string | undefined;
        taskId?: string | undefined;
        project?: string | undefined;
        revisionRole?: "base" | "tested" | "artifact" | undefined;
        artifactId?: string | undefined;
        taskType?: string | undefined;
        engine?: string | undefined;
        estimateBucket?: "sand" | "pebble" | "stone" | "rock" | "boulder" | "mountain" | undefined;
        hardware?: string | undefined;
        lane?: string | undefined;
        buildMode?: "full" | "incremental" | undefined;
    };
    confidence: "unavailable" | "exact" | "derived" | "estimated";
    timestamp?: string | undefined;
    model?: string | undefined;
}, {
    kind: "usage";
    id: string;
    evidence: {
        id: string;
        sha256?: string | undefined;
        authority?: "operator" | "provider" | "captain" | "runner" | undefined;
    };
    schemaVersion: 1;
    producer: {
        name: string;
        version: string;
    };
    provider: string;
    usage: {
        output?: number | undefined;
        input?: number | undefined;
        cachedInput?: number | undefined;
        cacheWrite?: number | undefined;
        reasoningOutput?: number | undefined;
    };
    reference: {
        revision: string;
        schemaVersion: 1;
        repository: string;
        runId: string;
        attemptId: string;
        milestone?: string | undefined;
        taskId?: string | undefined;
        project?: string | undefined;
        revisionRole?: "base" | "tested" | "artifact" | undefined;
        artifactId?: string | undefined;
        taskType?: string | undefined;
        engine?: string | undefined;
        estimateBucket?: "sand" | "pebble" | "stone" | "rock" | "boulder" | "mountain" | undefined;
        hardware?: string | undefined;
        lane?: string | undefined;
        buildMode?: "full" | "incremental" | undefined;
    };
    confidence: "unavailable" | "exact" | "derived" | "estimated";
    timestamp?: string | undefined;
    model?: string | undefined;
}>, z.ZodObject<{
    schemaVersion: z.ZodLiteral<1>;
    id: z.ZodString;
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
        milestone?: string | undefined;
        taskId?: string | undefined;
        project?: string | undefined;
        revisionRole?: "base" | "tested" | "artifact" | undefined;
        artifactId?: string | undefined;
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
        milestone?: string | undefined;
        taskId?: string | undefined;
        project?: string | undefined;
        revisionRole?: "base" | "tested" | "artifact" | undefined;
        artifactId?: string | undefined;
        taskType?: string | undefined;
        engine?: string | undefined;
        estimateBucket?: "sand" | "pebble" | "stone" | "rock" | "boulder" | "mountain" | undefined;
        hardware?: string | undefined;
        lane?: string | undefined;
        buildMode?: "full" | "incremental" | undefined;
    }>;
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
    confidence: z.ZodEnum<["exact", "derived", "estimated", "unavailable"]>;
    evidence: z.ZodObject<{
        id: z.ZodString;
        authority: z.ZodOptional<z.ZodEnum<["captain", "runner", "provider", "operator"]>>;
        sha256: z.ZodOptional<z.ZodString>;
    }, "strict", z.ZodTypeAny, {
        id: string;
        sha256?: string | undefined;
        authority?: "operator" | "provider" | "captain" | "runner" | undefined;
    }, {
        id: string;
        sha256?: string | undefined;
        authority?: "operator" | "provider" | "captain" | "runner" | undefined;
    }>;
    timestamp: z.ZodOptional<z.ZodEffects<z.ZodString, string, string>>;
} & {
    kind: z.ZodLiteral<"task">;
    outcome: z.ZodEnum<["approved-start", "accepted", "cancelled", "unfinished"]>;
}, "strict", z.ZodTypeAny, {
    kind: "task";
    id: string;
    evidence: {
        id: string;
        sha256?: string | undefined;
        authority?: "operator" | "provider" | "captain" | "runner" | undefined;
    };
    schemaVersion: 1;
    producer: {
        name: string;
        version: string;
    };
    reference: {
        revision: string;
        schemaVersion: 1;
        repository: string;
        runId: string;
        attemptId: string;
        milestone?: string | undefined;
        taskId?: string | undefined;
        project?: string | undefined;
        revisionRole?: "base" | "tested" | "artifact" | undefined;
        artifactId?: string | undefined;
        taskType?: string | undefined;
        engine?: string | undefined;
        estimateBucket?: "sand" | "pebble" | "stone" | "rock" | "boulder" | "mountain" | undefined;
        hardware?: string | undefined;
        lane?: string | undefined;
        buildMode?: "full" | "incremental" | undefined;
    };
    confidence: "unavailable" | "exact" | "derived" | "estimated";
    outcome: "cancelled" | "approved-start" | "accepted" | "unfinished";
    timestamp?: string | undefined;
}, {
    kind: "task";
    id: string;
    evidence: {
        id: string;
        sha256?: string | undefined;
        authority?: "operator" | "provider" | "captain" | "runner" | undefined;
    };
    schemaVersion: 1;
    producer: {
        name: string;
        version: string;
    };
    reference: {
        revision: string;
        schemaVersion: 1;
        repository: string;
        runId: string;
        attemptId: string;
        milestone?: string | undefined;
        taskId?: string | undefined;
        project?: string | undefined;
        revisionRole?: "base" | "tested" | "artifact" | undefined;
        artifactId?: string | undefined;
        taskType?: string | undefined;
        engine?: string | undefined;
        estimateBucket?: "sand" | "pebble" | "stone" | "rock" | "boulder" | "mountain" | undefined;
        hardware?: string | undefined;
        lane?: string | undefined;
        buildMode?: "full" | "incremental" | undefined;
    };
    confidence: "unavailable" | "exact" | "derived" | "estimated";
    outcome: "cancelled" | "approved-start" | "accepted" | "unfinished";
    timestamp?: string | undefined;
}>]>, {
    reason: string;
    kind: "span";
    id: string;
    evidence: {
        id: string;
        sha256?: string | undefined;
        authority?: "operator" | "provider" | "captain" | "runner" | undefined;
    };
    schemaVersion: 1;
    producer: {
        name: string;
        version: string;
    };
    activity: "build" | "lifecycle" | "implementation" | "design" | "verification" | "rework" | "tool-friction" | "waiting" | "human-attention";
    reference: {
        revision: string;
        schemaVersion: 1;
        repository: string;
        runId: string;
        attemptId: string;
        milestone?: string | undefined;
        taskId?: string | undefined;
        project?: string | undefined;
        revisionRole?: "base" | "tested" | "artifact" | undefined;
        artifactId?: string | undefined;
        taskType?: string | undefined;
        engine?: string | undefined;
        estimateBucket?: "sand" | "pebble" | "stone" | "rock" | "boulder" | "mountain" | undefined;
        hardware?: string | undefined;
        lane?: string | undefined;
        buildMode?: "full" | "incremental" | undefined;
    };
    confidence: "unavailable" | "exact" | "derived" | "estimated";
    outcome: "blocked" | "unknown" | "open" | "completed" | "failed" | "passed" | "cancelled" | "skipped" | "interrupted";
    end?: string | undefined;
    phase?: string | undefined;
    tool?: string | undefined;
    timestamp?: string | undefined;
    elapsedMs?: number | undefined;
    parentId?: string | undefined;
    dependsOn?: string[] | undefined;
    dependencyRefs?: {
        id: string;
        producer: string;
    }[] | undefined;
    flowId?: string | undefined;
    wallClock?: "uncertain" | "comparable" | undefined;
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
        failed: number;
        passed: number;
        cancelled: number;
        skipped: number;
    } | undefined;
} | {
    kind: "usage";
    id: string;
    evidence: {
        id: string;
        sha256?: string | undefined;
        authority?: "operator" | "provider" | "captain" | "runner" | undefined;
    };
    schemaVersion: 1;
    producer: {
        name: string;
        version: string;
    };
    provider: string;
    usage: {
        output?: number | undefined;
        input?: number | undefined;
        cachedInput?: number | undefined;
        cacheWrite?: number | undefined;
        reasoningOutput?: number | undefined;
    };
    reference: {
        revision: string;
        schemaVersion: 1;
        repository: string;
        runId: string;
        attemptId: string;
        milestone?: string | undefined;
        taskId?: string | undefined;
        project?: string | undefined;
        revisionRole?: "base" | "tested" | "artifact" | undefined;
        artifactId?: string | undefined;
        taskType?: string | undefined;
        engine?: string | undefined;
        estimateBucket?: "sand" | "pebble" | "stone" | "rock" | "boulder" | "mountain" | undefined;
        hardware?: string | undefined;
        lane?: string | undefined;
        buildMode?: "full" | "incremental" | undefined;
    };
    confidence: "unavailable" | "exact" | "derived" | "estimated";
    timestamp?: string | undefined;
    model?: string | undefined;
} | {
    kind: "task";
    id: string;
    evidence: {
        id: string;
        sha256?: string | undefined;
        authority?: "operator" | "provider" | "captain" | "runner" | undefined;
    };
    schemaVersion: 1;
    producer: {
        name: string;
        version: string;
    };
    reference: {
        revision: string;
        schemaVersion: 1;
        repository: string;
        runId: string;
        attemptId: string;
        milestone?: string | undefined;
        taskId?: string | undefined;
        project?: string | undefined;
        revisionRole?: "base" | "tested" | "artifact" | undefined;
        artifactId?: string | undefined;
        taskType?: string | undefined;
        engine?: string | undefined;
        estimateBucket?: "sand" | "pebble" | "stone" | "rock" | "boulder" | "mountain" | undefined;
        hardware?: string | undefined;
        lane?: string | undefined;
        buildMode?: "full" | "incremental" | undefined;
    };
    confidence: "unavailable" | "exact" | "derived" | "estimated";
    outcome: "cancelled" | "approved-start" | "accepted" | "unfinished";
    timestamp?: string | undefined;
}, {
    reason: string;
    kind: "span";
    id: string;
    evidence: {
        id: string;
        sha256?: string | undefined;
        authority?: "operator" | "provider" | "captain" | "runner" | undefined;
    };
    schemaVersion: 1;
    producer: {
        name: string;
        version: string;
    };
    activity: "build" | "lifecycle" | "implementation" | "design" | "verification" | "rework" | "tool-friction" | "waiting" | "human-attention";
    reference: {
        revision: string;
        schemaVersion: 1;
        repository: string;
        runId: string;
        attemptId: string;
        milestone?: string | undefined;
        taskId?: string | undefined;
        project?: string | undefined;
        revisionRole?: "base" | "tested" | "artifact" | undefined;
        artifactId?: string | undefined;
        taskType?: string | undefined;
        engine?: string | undefined;
        estimateBucket?: "sand" | "pebble" | "stone" | "rock" | "boulder" | "mountain" | undefined;
        hardware?: string | undefined;
        lane?: string | undefined;
        buildMode?: "full" | "incremental" | undefined;
    };
    confidence: "unavailable" | "exact" | "derived" | "estimated";
    outcome: "blocked" | "unknown" | "open" | "completed" | "failed" | "passed" | "cancelled" | "skipped" | "interrupted";
    end?: string | undefined;
    phase?: string | undefined;
    tool?: string | undefined;
    timestamp?: string | undefined;
    elapsedMs?: number | undefined;
    parentId?: string | undefined;
    dependsOn?: string[] | undefined;
    dependencyRefs?: {
        id: string;
        producer: string;
    }[] | undefined;
    flowId?: string | undefined;
    wallClock?: "uncertain" | "comparable" | undefined;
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
        failed: number;
        passed: number;
        cancelled: number;
        skipped: number;
    } | undefined;
} | {
    kind: "usage";
    id: string;
    evidence: {
        id: string;
        sha256?: string | undefined;
        authority?: "operator" | "provider" | "captain" | "runner" | undefined;
    };
    schemaVersion: 1;
    producer: {
        name: string;
        version: string;
    };
    provider: string;
    usage: {
        output?: number | undefined;
        input?: number | undefined;
        cachedInput?: number | undefined;
        cacheWrite?: number | undefined;
        reasoningOutput?: number | undefined;
    };
    reference: {
        revision: string;
        schemaVersion: 1;
        repository: string;
        runId: string;
        attemptId: string;
        milestone?: string | undefined;
        taskId?: string | undefined;
        project?: string | undefined;
        revisionRole?: "base" | "tested" | "artifact" | undefined;
        artifactId?: string | undefined;
        taskType?: string | undefined;
        engine?: string | undefined;
        estimateBucket?: "sand" | "pebble" | "stone" | "rock" | "boulder" | "mountain" | undefined;
        hardware?: string | undefined;
        lane?: string | undefined;
        buildMode?: "full" | "incremental" | undefined;
    };
    confidence: "unavailable" | "exact" | "derived" | "estimated";
    timestamp?: string | undefined;
    model?: string | undefined;
} | {
    kind: "task";
    id: string;
    evidence: {
        id: string;
        sha256?: string | undefined;
        authority?: "operator" | "provider" | "captain" | "runner" | undefined;
    };
    schemaVersion: 1;
    producer: {
        name: string;
        version: string;
    };
    reference: {
        revision: string;
        schemaVersion: 1;
        repository: string;
        runId: string;
        attemptId: string;
        milestone?: string | undefined;
        taskId?: string | undefined;
        project?: string | undefined;
        revisionRole?: "base" | "tested" | "artifact" | undefined;
        artifactId?: string | undefined;
        taskType?: string | undefined;
        engine?: string | undefined;
        estimateBucket?: "sand" | "pebble" | "stone" | "rock" | "boulder" | "mountain" | undefined;
        hardware?: string | undefined;
        lane?: string | undefined;
        buildMode?: "full" | "incremental" | undefined;
    };
    confidence: "unavailable" | "exact" | "derived" | "estimated";
    outcome: "cancelled" | "approved-start" | "accepted" | "unfinished";
    timestamp?: string | undefined;
}>;
export type MetricsReference = z.infer<typeof metricsReference>;
export type Observation = z.infer<typeof observationSchema>;
export type Span = Extract<Observation, {
    kind: "span";
}>;
export type Usage = Extract<Observation, {
    kind: "usage";
}>;
export type Activity = (typeof activities)[number];
export declare function attemptKey(reference: MetricsReference): string;
export declare function observationKey(value: Observation, id?: string, producer?: string): string;
