import type { SignedDraftPublication } from "./draft-publication.js";
import type { Intent, Run } from "./lifecycle.js";
import { type SignedTaskAssociation } from "./task-association.js";
import type { UserRequestStatus } from "./user-request.js";
export type TaskEvidenceContextInput = {
    run: Run;
    intent: Intent;
    request?: UserRequestStatus;
    draft?: SignedDraftPublication;
    issueAssociation?: SignedTaskAssociation;
    sourceHead: string;
    targetHead: string;
    /** Explicit downstream selection. Never populate from original request or review text. */
    scopeSummary?: {
        text: string;
        visibility: "public-safe" | "private";
    };
};
/** Project already signature-verified local inputs without consulting a live provider. */
export declare function projectTaskEvidenceContext(input: TaskEvidenceContextInput): {
    acceptance: {
        sourceHead: string;
        acceptedCheckIds: string[];
        needsChangesCheckIds: string[];
        unreviewedCheckIds: string[];
    };
    provenance: {
        summarySha256?: string | undefined;
        issueAssociationSha256?: string | undefined;
        draftSha256?: string | undefined;
        draftRevision?: number | undefined;
        runRevision: number;
        intentSha256: string;
        scopeSource: "signed-user-request";
        requestStatus: ("expressed" | "unclear" | "revoked") | "stale";
        requestReceiptSha256: string;
    } | {
        summarySha256?: string | undefined;
        issueAssociationSha256?: string | undefined;
        draftSha256?: string | undefined;
        draftRevision?: number | undefined;
        runRevision: number;
        intentSha256: string;
        requestStatus?: ("expressed" | "unclear" | "revoked") | "stale" | "missing" | undefined;
        scopeSource: "signed-intent";
        requestReceiptSha256?: undefined;
    };
    pullRequest?: {
        number: number;
        repository: {
            id: number;
            fullName: string;
        };
        sourceRef: string;
        targetRef: string;
        sourceHead: string;
        targetHead: string;
        stateAtObservation: "ready" | "draft";
        observedAt: string;
    } | undefined;
    issue?: {
        nodeId?: string | undefined;
        selector: {
            provider: "github";
            key: string;
        };
        repositoryId: number;
        number: number;
    } | undefined;
    scopeSummary?: string | undefined;
    approvedPlans: {
        path: string;
        sha256: string;
    }[];
    requestTargetRef?: string | undefined;
    schemaVersion: 1;
    scopeSha256: string;
};
