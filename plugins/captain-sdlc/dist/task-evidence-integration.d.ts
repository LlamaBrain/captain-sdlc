import type { HostedRepository } from "./hosted-squash.js";
import type { MergeRecord, RetirementRecovery } from "./merge-workflow.js";
export type TaskEvidenceIntegrationSelection = {
    mergeId: string;
    repository: HostedRepository;
    commonGitDir: string;
    sourceRef: string;
    testedHead: string;
    testedTree: string;
    targetRef: string;
    targetBase: string;
};
export type TaskEvidenceIntegrationResult = {
    state: "integrated";
    integrated: string;
    pullRequest: number;
    disposition: RetirementRecovery["state"];
} | {
    state: "unavailable";
    reason: "merge_not_found" | "integration_not_recorded";
} | {
    state: "blocked";
    reason: "invalid_selection" | "signed_record_unverified" | "binding_mismatch" | "historical_proof_unverified" | "legacy_retirement_unverified";
};
type Source = NonNullable<MergeRecord["ready_inputs"]>["source"];
type HistoricalIntegration = {
    record: MergeRecord;
    deliveredSource?: Source;
    verifyHistorical(): Promise<void>;
    disposition(): RetirementRecovery["state"];
};
/** Project a signed historical link supplied by the merge store. No host query or retirement is part of this read. */
export declare function projectTaskEvidenceIntegration(input: TaskEvidenceIntegrationSelection, readSigned: (mergeId: string) => Promise<HistoricalIntegration | undefined>): Promise<TaskEvidenceIntegrationResult>;
export {};
