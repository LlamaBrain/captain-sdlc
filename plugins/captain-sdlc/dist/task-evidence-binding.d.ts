import { createGitHubHostTransport } from "./github-host-transport.js";
import { verifyLiveRepositoryNativePolicy } from "./issue-publication-binding.js";
import type { LifecycleStore, Run } from "./lifecycle.js";
import { type EvidenceCaptureFile } from "./task-evidence-capture.js";
import { type TaskEvidenceContextInput } from "./task-evidence-context.js";
import { createGitHubEvidencePublicationTransport } from "./task-evidence-github-transport.js";
type OwnedSelection = {
    intentId: string;
    sessionId: string;
};
type StageSelection = OwnedSelection & {
    receiptIndex: number;
    captures: readonly EvidenceCaptureFile[];
    scopeSummary?: TaskEvidenceContextInput["scopeSummary"];
    merge?: {
        id: string;
        targetBase: string;
    };
};
type StagedSelection = OwnedSelection & {
    stageId: string;
};
type Dependencies = {
    selectTarget?: typeof selectTarget;
    readContext?: ReturnType<typeof createGitHubHostTransport>["issuePublication"]["readContext"];
    verifyPolicy?: typeof verifyLiveRepositoryNativePolicy;
    evidenceTransport?: typeof createGitHubEvidencePublicationTransport;
};
declare function selectTarget(run: Run): Promise<{
    target: string;
    policyBlob: string;
} | undefined>;
export declare function createTaskEvidenceBindings(dataRoot: string, store: LifecycleStore, dependencies?: Dependencies): {
    stage(selection: StageSelection): Promise<{
        state: "staged";
        stage_id: string;
        ref: string;
        staged_bytes: number;
        retained_bytes: number;
        reference: {
            path: string;
            sha256: string;
            byteLength: number;
            repository: import("./hosted-squash.js").HostedRepository;
            commit: string;
        };
        retain_original: boolean;
    } | {
        state: "local-only";
        retain_original: boolean;
        reason?: undefined;
        retained_bytes?: undefined;
    } | {
        state: "blocked";
        reason: string;
        retain_original: boolean;
        retained_bytes?: undefined;
    } | {
        state: "blocked";
        reason: "task-byte-budget" | "task-reservation-limit";
        retained_bytes: number;
        retain_original: boolean;
    }>;
    preview(selection: StagedSelection): Promise<{
        state: "blocked";
        reason: string;
        retain_original: boolean;
        reference?: undefined;
        ref?: undefined;
        actor_id?: undefined;
        visibility?: undefined;
        artifacts?: undefined;
        task_record?: undefined;
        approval_digest?: undefined;
        authorization_instruction?: undefined;
    } | {
        state: "preview";
        reference: {
            path: string;
            sha256: string;
            byteLength: number;
            repository: import("./hosted-squash.js").HostedRepository;
            commit: string;
        };
        ref: string;
        actor_id: number;
        visibility: "private" | "public";
        artifacts: readonly ({
            path: string;
            mediaType: string;
            encoding: string;
            visibility: "public-safe" | "private" | "local-only";
            required: boolean;
        } & {
            path: string;
            bytes: number;
            sha256: string;
        })[];
        task_record: any;
        approval_digest: string;
        authorization_instruction: string;
        reason?: undefined;
        retain_original?: undefined;
    }>;
    publish(selection: StagedSelection & {
        actorId: number;
    }): Promise<{
        state: "denied";
        reason: string;
    } | {
        manifest_reference?: {
            path: string;
            sha256: string;
            byteLength: number;
            repository: import("./hosted-squash.js").HostedRepository;
            commit: string;
        } | undefined;
        ref?: string | undefined;
        state: "local-only" | "pending" | "blocked";
        retainOriginal: true;
        reason?: string;
        previousReceipt?: string;
        reference?: never;
    } | {
        manifest_reference?: {
            path: string;
            sha256: string;
            byteLength: number;
            repository: import("./hosted-squash.js").HostedRepository;
            commit: string;
        } | undefined;
        ref?: string | undefined;
        state: "verified";
        reference: import("./task-evidence.js").TaskEvidenceCustodyReference;
        receipt: string;
        reason?: never;
        retainOriginal?: never;
        previousReceipt?: never;
    }>;
    resume(run: Run): Promise<{
        retained_bytes: number;
        operations: ({
            stage_id: string;
            state: string;
            reason: string;
        } | {
            stage_id: string;
            state: string;
            reason?: undefined;
        } | {
            manifest_reference?: {
                path: string;
                sha256: string;
                byteLength: number;
                repository: import("./hosted-squash.js").HostedRepository;
                commit: string;
            } | undefined;
            ref?: string | undefined;
            state: "local-only" | "pending" | "blocked";
            retainOriginal: true;
            reason?: string;
            previousReceipt?: string;
            reference?: never;
            stage_id: string;
        } | {
            manifest_reference?: {
                path: string;
                sha256: string;
                byteLength: number;
                repository: import("./hosted-squash.js").HostedRepository;
                commit: string;
            } | undefined;
            ref?: string | undefined;
            state: "verified";
            reference: import("./task-evidence.js").TaskEvidenceCustodyReference;
            receipt: string;
            reason?: never;
            retainOriginal?: never;
            previousReceipt?: never;
            stage_id: string;
        })[];
    } | undefined>;
};
export {};
