import type { HostedRepository } from "./hosted-squash.js";
import { type TaskEvidenceReader } from "./task-evidence.js";
type EvidenceReference = {
    repository: HostedRepository;
    commit: string;
    path: string;
    sha256: string;
    byteLength: number;
};
type Recovery = {
    reference: EvidenceReference;
    ref: string;
    visibility: "public" | "private";
    maxBytes: number;
};
type Reader = TaskEvidenceReader & {
    readRef(repository: HostedRepository, ref: string): Promise<string | null>;
};
/** Resolve an immutable Git reference with an independent reader. */
export declare function recoverTaskEvidence(input: Recovery, reader: Reader): Promise<{
    path?: string | undefined;
    state: "blocked";
    reason: string;
} | {
    state: "verified";
    reference: EvidenceReference;
    task: {
        sourceRef: string;
        targetRef: string;
        schemaVersion: 1;
        binding: {
            repository: {
                id: number;
                fullName: string;
            };
            taskId: string;
            intentId: string;
            runId: string;
            attemptId: string;
        };
        revisions: {
            tested: string;
            testedTree: string;
            base: string;
            target: string;
            integrated?: string | undefined;
        };
        verification: {
            producer: string;
            version: string;
            phase: string;
            check: string;
            outcome: "passed" | "failed";
            recordedAt: string;
            scenario?: string | undefined;
            exitCode?: number | undefined;
            commandSha256?: string | undefined;
        };
        origin: {
            receiptSha256: string;
            receiptIndex: number;
        };
        qa: {
            acceptedCheckIds: string[];
            needsChangesCheckIds: string[];
            unreviewedCheckIds: string[];
            sourceHead?: string | undefined;
        };
        integration?: {
            pullRequest: number;
            disposition: "blocked" | "complete" | "pending";
        } | undefined;
        context?: {
            schemaVersion: 1;
            approvedPlans: {
                sha256: string;
                path: string;
            }[];
            scopeSha256: string;
            provenance: {
                runRevision: number;
                scopeSource: "signed-user-request" | "signed-intent";
                intentSha256: string;
                summarySha256?: string | undefined;
                requestStatus?: string | undefined;
                requestReceiptSha256?: string | undefined;
                draftSha256?: string | undefined;
                issueAssociationSha256?: string | undefined;
                draftRevision?: number | undefined;
            };
            acceptance: {
                acceptedCheckIds: string[];
                needsChangesCheckIds: string[];
                unreviewedCheckIds: string[];
                sourceHead?: string | undefined;
            };
            issue?: {
                number: number;
                selector: {
                    key: string;
                    provider: "github";
                };
                repositoryId: number;
                nodeId?: string | undefined;
            } | undefined;
            pullRequest?: {
                number: number;
                repository: {
                    id: number;
                    fullName: string;
                };
                sourceRef: string;
                targetRef: string;
                targetHead: string;
                sourceHead: string;
                observedAt: string;
                stateAtObservation: "ready" | "draft";
            } | undefined;
            requestTargetRef?: string | undefined;
            scopeSummary?: string | undefined;
        } | undefined;
    };
    artifacts: {
        sha256: string;
        path: string;
        bytes: number;
    }[];
}>;
export {};
