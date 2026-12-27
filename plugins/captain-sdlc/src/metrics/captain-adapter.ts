import { createHash } from "node:crypto";
import { opendir } from "node:fs/promises";
import path from "node:path";
import { readAuthorizedReadOnly } from "../authority.js";
import { checkpointScopes, proofScopes, type Run } from "../lifecycle.js";
import { assertRunRevisionTransition, executionHead } from "../run-validation.js";
import { readMetricsInput } from "./input.js";
import { maxObservations, maxSourceBytes, observationSchema, type Observation } from "./contract.js";

export interface CaptainObservationOptions {
  authorityRoot: string;
  intentId: string;
  repository: string;
}

interface RunWatermark {
  schemaVersion: 1;
  intentId: string;
  runId: string;
  revision: number;
  runSha256: string;
  previousRevisionSha256?: string;
}

const maxRunRevisions = 512;
const maxInventoryEntries = 25_000;
const revisionBucket = "run-revisions";
const watermarkBucket = "run-watermarks";
const sha256 = /^[a-f0-9]{64}$/;
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

async function selectedRevisions(root: string, bucket: string, intentId: string): Promise<number[]> {
  const revisions: number[] = [];
  const prefix = intentId + "-";
  try {
    const directory = await opendir(path.join(root, bucket));
    let inspected = 0;
    for await (const entry of directory) {
      if (++inspected > maxInventoryEntries) throw new Error("Captain metrics authority inventory exceeds the scan bound");
      if (!entry.name.startsWith(prefix)) continue;
      const match = /^(0|[1-9][0-9]*)\.json$/.exec(entry.name.slice(prefix.length));
      if (!match) continue;
      const revision = Number(match[1]);
      if (revision >= maxRunRevisions || revisions.length >= maxRunRevisions) {
        throw new Error("Captain metrics run exceeds its revision limit");
      }
      revisions.push(revision);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  return revisions.sort((left, right) => left - right);
}

function exactProof(run: Run): boolean {
  const source = run.committedState;
  const proof = run.evidence.filter(item => item.kind === "proof_passed").at(-1);
  return Boolean(source && source.status === "" && proof?.head === source.head && proof?.tree === source.tree);
}

function acceptance(run: Run): { timestamp?: string } | undefined {
  if (run.phase !== "complete" || run.status !== "green" || !exactProof(run)) return;
  const requiredChecks = run.policy.hitlChecks?.map(item => item.id) ?? [];
  if (!requiredChecks.length) return {};
  const review = run.evidence.filter(item => item.kind === "plan_review").at(-1);
  const checkIds = review?.checkIds;
  if (review?.decision !== "accept" || review.proofHead !== run.committedState?.head ||
      !Array.isArray(checkIds) || checkIds.length !== requiredChecks.length ||
      !requiredChecks.every(id => checkIds.includes(id))) return;
  return typeof review.recordedAt === "string" ? { timestamp: review.recordedAt } : {};
}

/** Project one Captain run without refreshing status, migrating receipts or writing authority. */
export async function readCaptainObservations(options: CaptainObservationOptions): Promise<Observation[]> {
  const { authorityRoot, intentId, repository } = options;
  if (!/^[A-Za-z0-9_-]{1,120}$/.test(intentId)) throw new Error("Invalid Captain metrics intent selector");
  const [revisions, watermarks] = await Promise.all([
    selectedRevisions(authorityRoot, revisionBucket, intentId),
    selectedRevisions(authorityRoot, watermarkBucket, intentId),
  ]);
  if (!revisions.length || revisions.some((value, index) => value !== index)) {
    throw new Error("Captain metrics requires a contiguous signed run revision chain");
  }
  if (watermarks.length !== revisions.length || watermarks.some((value, index) => value !== revisions[index])) {
    throw new Error("Captain metrics run revisions and watermarks disagree; retry after the authority writer settles");
  }

  let remainingBytes = maxSourceBytes;
  function read<T>(bucket: string, key: string): Promise<T> {
    return readAuthorizedReadOnly<T>(authorityRoot, bucket, key, async (file, kind) => {
      const limit = kind === "key" ? 1024 : remainingBytes;
      const text = await readMetricsInput(file, limit, true);
      if (kind === "envelope") remainingBytes -= Buffer.byteLength(text, "utf8");
      return text;
    });
  }

  const observations: Observation[] = [];
  const checkAttempts = new Set<string>();
  let previous: Run | undefined;
  let previousDigest: string | undefined;
  let accepted: Observation | undefined;
  let unfinished: Observation | undefined;

  for (const revision of revisions) {
    const key = intentId + "-" + revision;
    const run = await read<Run>(revisionBucket, key);
    const watermark = await read<RunWatermark>(watermarkBucket, key);
    const runDigest = digest(run);
    if (run.intentId !== intentId || run.revision !== revision || run.previousRevisionSha256 !== previousDigest ||
        watermark.schemaVersion !== 1 || watermark.intentId !== intentId || watermark.runId !== run.runId ||
        watermark.revision !== revision || watermark.previousRevisionSha256 !== previousDigest ||
        watermark.runSha256 !== runDigest) throw new Error("Captain metrics signed run revision binding is invalid");
    assertRunRevisionTransition(previous, run);
    const taskId = run.taskId;
    if (!taskId || !Array.isArray(run.evidence)) throw new Error("Captain metrics requires a signed task identity and evidence history");
    const priorEvidence = previous?.evidence ?? [];
    if (run.evidence.length < priorEvidence.length ||
        JSON.stringify(run.evidence.slice(0, priorEvidence.length)) !== JSON.stringify(priorEvidence)) {
      throw new Error("Captain metrics signed run evidence is not append-only");
    }

    const artifactId = revisionBucket + "/" + key;
    const observation = (id: string, source: string, attemptId = "captain-r" + revision) => ({
      schemaVersion: 1 as const,
      id,
      reference: { schemaVersion: 1 as const, repository, taskId, runId: run.runId,
        attemptId, revision: source, artifactId },
      producer: { name: "captain", version: "authority-v" + run.schemaVersion },
      evidence: { id: artifactId, authority: "captain" as const, sha256: runDigest },
      confidence: "exact" as const,
    });
    if (!previous) observations.push(observationSchema.parse({
      ...observation("captain-task-start", run.baseHead), kind: "task", outcome: "approved-start", timestamp: run.startedAt,
    }));

    const appended = run.evidence.slice(priorEvidence.length);
    const source = run.committedState;
    const proofCompleted = source && appended.some(item => item.kind === "proof_passed") && exactProof(run);
    const scopes = proofScopes(run);
    for (const [offset, item] of appended.entries()) {
      if (!source || typeof item.scope !== "string" || typeof item.exitCode !== "number" ||
          !Number.isSafeInteger(item.exitCode) || typeof item.commandSha256 !== "string" ||
          !sha256.test(item.commandSha256)) continue;
      const checkpoint = item.kind === "checkpoint_verification" &&
        checkpointScopes.some(scope => scope === item.scope) && item.head === source.head && item.tree === source.tree;
      const configuredCommand = run.policy.commands[item.scope];
      const fullProof = item.kind === undefined && scopes.includes(item.scope) &&
        (item.proofReceiptVersion === undefined
          ? proofCompleted && item.exitCode === 0
          : item.proofReceiptVersion === 1 && source.status === "" && item.head === source.head &&
            item.tree === source.tree && typeof configuredCommand === "string" && configuredCommand.length > 0 &&
            item.commandSha256 === createHash("sha256").update(configuredCommand).digest("hex"));
      if (!checkpoint && !fullProof) continue;

      const reason = checkpoint ? "checkpoint-check" : "proof-check";
      const checkIdentity = JSON.stringify([source.head, reason, item.scope]);
      const retry = checkAttempts.has(checkIdentity);
      checkAttempts.add(checkIdentity);
      const attemptId = "captain-r" + revision + "-e" + (priorEvidence.length + offset);
      observations.push(observationSchema.parse({
        ...observation("captain-" + reason, source.head, attemptId),
        kind: "span", activity: item.scope === "build" ? "build" : "verification",
        reason, phase: item.scope, tool: "captain", outcome: item.exitCode === 0 ? "passed" : "failed",
        ...(retry ? { retry: true } : {}),
      }));
    }

    if (previous && (previous.status === "paused") !== (run.status === "paused")) {
      const reason = run.status === "paused" ? "pause" : "resume";
      const interrupted = appended.some(item => item.kind === "session_interruption");
      observations.push(observationSchema.parse({
        ...observation("captain-" + reason, executionHead(run)), kind: "span", activity: "lifecycle",
        reason, outcome: interrupted ? "interrupted" : "completed", tool: "captain",
      }));
    }

    const completion = acceptance(run);
    if (completion) {
      const head = run.committedState!.head;
      if (accepted?.reference.revision !== head) accepted = observationSchema.parse({
        ...observation("captain-task-accepted", head), kind: "task", outcome: "accepted", ...completion,
      });
    } else {
      accepted = undefined;
      if (revision === revisions.length - 1) unfinished = observationSchema.parse({
        ...observation("captain-task-unfinished", executionHead(run)), kind: "task", outcome: "unfinished",
      });
    }
    if (observations.length >= maxObservations) throw new Error("Captain metrics observation limit exceeded");
    previous = run;
    previousDigest = runDigest;
  }

  const terminal = accepted ?? unfinished;
  if (terminal) observations.push(terminal);
  return observations;
}



/** Summarize a task from a Run already authenticated by LifecycleStore. */
export function projectAuthenticatedTaskMarker(run: Run, repository: string): Observation[] {
  if (!run.taskId) return [];
  const artifactId = revisionBucket + "/" + run.intentId + "-" + run.revision;
  const completion = acceptance(run);
  const common = {
    schemaVersion: 1 as const, kind: "task" as const,
    producer: { name: "captain", version: "authority-v" + run.schemaVersion },
    evidence: { id: artifactId, authority: "captain", sha256: digest(run) },
    confidence: "exact" as const,
  };
  const reference = {
    schemaVersion: 1 as const, repository, taskId: run.taskId, runId: run.runId,
    attemptId: "captain-task-boundary", revision: run.baseHead, revisionRole: "base",
  };
  const approved = observationSchema.parse({
    ...common, id: "captain-task-start", reference, outcome: "approved-start", timestamp: run.startedAt,
  });
  const current = observationSchema.parse({
    ...common, id: "captain-task-status", outcome: completion ? "accepted" : "unfinished",
    reference: { ...reference, revision: completion ? run.committedState!.head : run.baseHead,
      revisionRole: completion ? "tested" : "base" },
    ...completion,
  });
  return [approved, current];
}
