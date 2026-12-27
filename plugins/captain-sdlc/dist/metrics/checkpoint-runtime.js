import { realpath } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { projectAuthenticatedTaskMarker } from "./captain-adapter.js";
import { projectCheckpointMetrics } from "./checkpoint-observer.js";
import { metricsReference, observationKey } from "./contract.js";
import { buildHistoryCheckpoint, writeHistoryCheckpoint, writeHistoryTaskMarker } from "./history.js";
import { writePortableMetrics } from "./portable-storage.js";
import { readMetricsInput } from "./input.js";
const localConfig = metricsReference.pick({ repository: true, project: true, milestone: true, lane: true, hardware: true })
    .extend({
    commonGitDir: z.string().min(1).max(2048).refine(path.isAbsolute),
    historyRoot: z.string().min(1).max(2048).refine(path.isAbsolute),
    retainPortable: z.boolean().default(false),
    ticket: z.object({
        producerVersion: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/),
        suite: z.string().min(1).max(160),
    }).strict().optional(),
}).strict();
const configurationSchema = z.object({ schemaVersion: z.literal(1), repositories: z.array(localConfig).max(16) }).strict();
function inside(parent, child) {
    const relative = path.relative(parent, child);
    return relative === "" || (!path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(".." + path.sep));
}
async function resolvedDestination(directory) {
    try {
        return await realpath(directory);
    }
    catch (error) {
        const parent = path.dirname(directory);
        if (error.code !== "ENOENT" || parent === directory)
            throw error;
        return path.join(await resolvedDestination(parent), path.basename(directory));
    }
}
export function createCheckpointObserver(configFile, authorityRoot) {
    if (!configFile)
        return undefined;
    let configuration;
    const warn = (message) => process.stderr.write("Captain metrics: " + message + "\n");
    async function selected(run) {
        configuration ??= readMetricsInput(configFile, 32 * 1024)
            .then(source => configurationSchema.parse(JSON.parse(source)));
        const settings = (await configuration).repositories.find(value => path.relative(value.commonGitDir, run.commonGitDir) === "");
        if (!settings)
            return;
        const destination = await resolvedDestination(settings.historyRoot);
        for (const source of [run.worktreePath, run.commonGitDir, authorityRoot]) {
            if (inside(await realpath(source), destination))
                throw new Error("metrics history destination overlaps protected storage");
        }
        return { ...settings, destination };
    }
    async function task(run) {
        try {
            const settings = await selected(run);
            if (!settings || !run.taskId)
                return;
            const authenticatedProjection = projectAuthenticatedTaskMarker(run, settings.repository).map(observation => ({
                ...observation,
                reference: { ...observation.reference, milestone: settings.milestone, project: settings.project },
            }));
            const marker = authenticatedProjection.at(-1);
            await writeHistoryTaskMarker(settings.destination, {
                reference: marker.reference,
                sourceId: "captain-task:" + run.runId,
                generation: run.revision,
                observedAt: marker.timestamp ?? run.startedAt,
                evidenceId: marker.evidence.id,
                captainIntentId: run.intentId,
                authorityRoot,
                authenticatedProjection,
            });
            if (settings.retainPortable && marker.kind === "task" && marker.outcome === "accepted") {
                await writePortableMetrics(path.join(settings.destination, "portable", "task-" + marker.evidence.sha256), {
                    observations: [], authenticatedCaptain: authenticatedProjection,
                    bindings: new Map(authenticatedProjection.map(value => [observationKey(value), {
                            intentId: run.intentId, baseSha: run.baseHead, testedSha: marker.reference.revision,
                        }])),
                });
            }
        }
        catch {
            warn("the local task marker could not be recorded.");
        }
    }
    async function gate(event) {
        try {
            const settings = await selected(event.run);
            if (!settings)
                return;
            const projected = projectCheckpointMetrics(event, settings);
            const observations = projected.observations.map(observation => ({
                ...observation, reference: {
                    ...observation.reference, milestone: settings.milestone, project: settings.project,
                    hardware: settings.hardware, lane: settings.lane,
                },
            }));
            const metadata = { ...projected.metadata, reference: observations[0].reference };
            await writeHistoryCheckpoint(settings.destination, buildHistoryCheckpoint(observations, metadata));
            if (event.stage === "checkpoint" || event.scope === "build")
                await task(event.run);
            if (settings.retainPortable) {
                await writePortableMetrics(path.join(settings.destination, "portable", metadata.sourceId), {
                    observations, bindings: new Map(observations.map(value => [observationKey(value), { intentId: event.run.intentId, baseSha: event.run.baseHead }])),
                });
            }
            if (projected.diagnostics.length)
                warn("the checkpoint retained command timing with incomplete producer data.");
        }
        catch {
            warn("the local checkpoint measurement could not be recorded.");
        }
    }
    return { gate, task };
}
