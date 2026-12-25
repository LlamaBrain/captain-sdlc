import { z } from "zod";
import { type IssueIdentity, type SignedTaskAssociation, type TaskAssociationResult, type TaskScope } from "./task-association.js";
export declare const repositoryNativeLineagePath = ".captain-sdlc/task-lineage.json";
declare const authoritySchema: z.ZodObject<{
    repositoryId: z.ZodNumber;
    targetRef: z.ZodEffects<z.ZodString, string, string>;
    commit: z.ZodString;
    manifestSha256: z.ZodString;
    approvedPlan: z.ZodObject<{
        path: z.ZodEffects<z.ZodString, string, string>;
        sha256: z.ZodString;
    }, "strict", z.ZodTypeAny, {
        sha256: string;
        path: string;
    }, {
        sha256: string;
        path: string;
    }>;
}, "strict", z.ZodTypeAny, {
    targetRef: string;
    commit: string;
    repositoryId: number;
    manifestSha256: string;
    approvedPlan: {
        sha256: string;
        path: string;
    };
}, {
    targetRef: string;
    commit: string;
    repositoryId: number;
    manifestSha256: string;
    approvedPlan: {
        sha256: string;
        path: string;
    };
}>;
declare const keySchema: z.ZodObject<{
    key: z.ZodEffects<z.ZodString, string, string>;
    state: z.ZodEnum<["current", "retired"]>;
}, "strict", z.ZodTypeAny, {
    key: string;
    state: "retired" | "current";
}, {
    key: string;
    state: "retired" | "current";
}>;
declare const manifestSchema: z.ZodObject<{
    schemaVersion: z.ZodLiteral<1>;
    repositoryId: z.ZodNumber;
    targetRef: z.ZodEffects<z.ZodString, string, string>;
    plan: z.ZodObject<{
        path: z.ZodEffects<z.ZodString, string, string>;
        sha256: z.ZodString;
    }, "strict", z.ZodTypeAny, {
        sha256: string;
        path: string;
    }, {
        sha256: string;
        path: string;
    }>;
    tasks: z.ZodArray<z.ZodObject<{
        taskId: z.ZodEffects<z.ZodString, string, string>;
        issue: z.ZodObject<{
            repositoryId: z.ZodNumber;
            number: z.ZodNumber;
            nodeId: z.ZodString;
        }, "strict", z.ZodTypeAny, {
            number: number;
            repositoryId: number;
            nodeId: string;
        }, {
            number: number;
            repositoryId: number;
            nodeId: string;
        }>;
        legacyKeys: z.ZodArray<z.ZodObject<{
            key: z.ZodEffects<z.ZodString, string, string>;
            state: z.ZodEnum<["current", "retired"]>;
        }, "strict", z.ZodTypeAny, {
            key: string;
            state: "retired" | "current";
        }, {
            key: string;
            state: "retired" | "current";
        }>, "many">;
        parentTaskId: z.ZodOptional<z.ZodEffects<z.ZodString, string, string>>;
        splitFromTaskId: z.ZodOptional<z.ZodEffects<z.ZodString, string, string>>;
    }, "strict", z.ZodTypeAny, {
        taskId: string;
        issue: {
            number: number;
            repositoryId: number;
            nodeId: string;
        };
        legacyKeys: {
            key: string;
            state: "retired" | "current";
        }[];
        parentTaskId?: string | undefined;
        splitFromTaskId?: string | undefined;
    }, {
        taskId: string;
        issue: {
            number: number;
            repositoryId: number;
            nodeId: string;
        };
        legacyKeys: {
            key: string;
            state: "retired" | "current";
        }[];
        parentTaskId?: string | undefined;
        splitFromTaskId?: string | undefined;
    }>, "many">;
}, "strict", z.ZodTypeAny, {
    targetRef: string;
    schemaVersion: 1;
    repositoryId: number;
    tasks: {
        taskId: string;
        issue: {
            number: number;
            repositoryId: number;
            nodeId: string;
        };
        legacyKeys: {
            key: string;
            state: "retired" | "current";
        }[];
        parentTaskId?: string | undefined;
        splitFromTaskId?: string | undefined;
    }[];
    plan: {
        sha256: string;
        path: string;
    };
}, {
    targetRef: string;
    schemaVersion: 1;
    repositoryId: number;
    tasks: {
        taskId: string;
        issue: {
            number: number;
            repositoryId: number;
            nodeId: string;
        };
        legacyKeys: {
            key: string;
            state: "retired" | "current";
        }[];
        parentTaskId?: string | undefined;
        splitFromTaskId?: string | undefined;
    }[];
    plan: {
        sha256: string;
        path: string;
    };
}>;
export type RepositoryNativeLineageManifest = z.infer<typeof manifestSchema>;
export type RepositoryNativeLineageAuthority = z.infer<typeof authoritySchema>;
type LineageKey = z.infer<typeof keySchema>;
export type RepositoryNativeLineageInput = {
    mode?: "local-only" | "repository-native";
    repositoryId: number;
    targetRef: string;
    key: string;
    expectedTaskId?: string;
    /** Pinned by the caller's existing trusted lifecycle and approved plan policy. */
    authority?: RepositoryNativeLineageAuthority;
    /** Issue bindings previously authenticated by the signed task authority. */
    signedAssociations: readonly SignedTaskAssociation[];
};
/** Read only a regular blob from this exact revision of this canonical repository. */
export type RepositoryNativeLineageRead = (locator: {
    repositoryId: number;
    targetRef: string;
    commit: string;
    path: string;
}) => Promise<Uint8Array | null>;
type LineageReason = Extract<TaskAssociationResult, {
    status: "blocked";
}>["reason"] | "invalid_selector" | "invalid_authority" | "invalid_manifest" | "committed_manifest_unavailable" | "manifest_digest_mismatch" | "plan_binding_mismatch" | "committed_plan_unavailable" | "plan_digest_mismatch" | "task_collision" | "issue_collision" | "legacy_key_collision" | "unknown_lineage_task" | "lineage_cycle" | "task_mismatch";
type LineageSelection = {
    scope: TaskScope;
    issue: IssueIdentity;
    plan: {
        path: string;
        sha256: string;
        commit: string;
    };
    matchedKey: LineageKey;
    legacyKeys: readonly LineageKey[];
    parentTaskId?: string;
    splitFromTaskId?: string;
};
export type RepositoryNativeLineageResult = {
    status: "local_only" | "unconfigured" | "not_found";
} | {
    status: "blocked";
    reason: LineageReason;
} | ({
    status: "mapped" | "associated";
} & LineageSelection);
/** Taskout and Flay pass an exact historical key. A mapped issue remains a lead until signed task evidence confirms it. */
export declare function resolveRepositoryNativeLineage(input: RepositoryNativeLineageInput, read: RepositoryNativeLineageRead): Promise<RepositoryNativeLineageResult>;
export {};
