import { createHash } from "node:crypto";
import { projectNodeTap } from "./test-adapters.js";
function gateId(event) {
    const { run, stage, scope, invocationId } = event;
    return stage + "-r" + run.revision + (invocationId ? "-" + invocationId : "") + "-" + scope;
}
export function projectCheckpointMetrics(event, producer) {
    const { run, scope } = event;
    if (!run.committedState)
        throw new Error("checkpoint metrics requires a committed source revision");
    const attemptId = gateId(event);
    const reference = {
        schemaVersion: 1,
        repository: producer.repository,
        taskId: run.taskId,
        runId: run.runId,
        attemptId,
        revision: run.committedState.head,
        revisionRole: "tested",
    };
    const evidenceId = "captain-check-" + createHash("sha256")
        .update(JSON.stringify([run.intentId, attemptId, reference.revision, run.committedState.tree]))
        .digest("hex");
    const metadata = {
        reference,
        sourceId: evidenceId,
        generation: run.revision,
        observedAt: event.endedAt,
        evidenceId,
        captainIntentId: run.intentId,
    };
    const projected = { observations: [], diagnostics: [] };
    if (scope === "ticket" && producer.ticket) {
        const tap = /(?:^|\n)TAP version 13(?:\r?\n|$)/.exec(event.stdout);
        if (tap) {
            const start = event.stdout[tap.index] === "\n" ? tap.index + 1 : tap.index;
            const report = projectNodeTap(event.stdout.slice(start), {
                ...producer.ticket, reference, evidenceId, exitCode: event.exitCode,
            });
            projected.observations = report.observations;
            projected.diagnostics = report.diagnostics;
        }
        else {
            projected.diagnostics.push("Configured checkpoint ticket omitted a Node TAP report.");
        }
    }
    const gate = {
        schemaVersion: 1,
        kind: "span",
        id: "captain-gate",
        reference,
        producer: { name: "captain-gate", version: "authority-v" + run.schemaVersion },
        evidence: { id: evidenceId, authority: "runner" },
        confidence: "exact",
        timestamp: event.startedAt,
        ...(Date.parse(event.endedAt) >= Date.parse(event.startedAt)
            ? { end: event.endedAt } : { wallClock: "uncertain" }),
        elapsedMs: event.elapsedMs,
        activity: scope === "build" ? "build" : "verification",
        reason: event.stage + "-gate",
        phase: scope,
        tool: "captain",
        outcome: event.exitCode === 0 ? "passed" : "failed",
        timingRole: projected.observations.length ? "envelope" : "activity",
    };
    projected.observations.unshift(gate);
    return { metadata, ...projected };
}
