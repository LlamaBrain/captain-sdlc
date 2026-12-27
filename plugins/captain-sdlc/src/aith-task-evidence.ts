import { createHash } from "node:crypto";
import { validArtifactPath, type TaskEvidenceBinding } from "./task-evidence.js";

type ExpectedEvidence = {
  binding: TaskEvidenceBinding;
  project: string;
  tested: string;
  producerVersion: string;
};

type ScopedVisual = { correlationId: string; workflowId: string; stepId: string };
type SelectedFile = { path: string; sha256: string; byteLength: number; bytes: Uint8Array };
type CaptureTiming = {
  correlationId: string;
  workflowId: string;
  path: string;
  sha256: string;
  timestampUtc: string;
};

export type AithEvidenceArtifactSelection = SelectedFile & (
  | { base: "trace" }
  | ({ base: "runtime_smoke_run"; captureTiming?: CaptureTiming } & ScopedVisual)
);

export type AithTaskEvidenceInput = {
  traceLine: Uint8Array;
  /** Exact task, repository, tested revision and producer version from the caller's verified context. */
  expected: ExpectedEvidence;
  /** The caller must authenticate this exact mapping through existing signed authority. */
  mapping?: ExpectedEvidence & { eventId: string; eventSha256: string };
  /** The caller supplies authorized, contained byte snapshots and any verified capture timing receipt. */
  artifacts: readonly AithEvidenceArtifactSelection[];
  maxSelectedBytes: number;
};

type VisualOutcome = "pass" | "fail" | "inconclusive";
type ArtifactReference = Omit<SelectedFile, "bytes"> & (
  | { base: "trace" }
  | ({ base: "runtime_smoke_run"; visualOutcome: VisualOutcome; captureRecordedAt?: string } & ScopedVisual)
);

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const gitOid = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const gitPrefix = /^[0-9a-f]{4,63}$/;
const sha256 = /^[0-9a-f]{64}$/;
const version = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[A-Za-z0-9.-]+)?(?:\+[A-Za-z0-9.-]+)?$/;
const repositoryName = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/;
const id = /^[A-Za-z0-9][A-Za-z0-9._#-]{0,255}$/;
const windowsDevice = /^(?:CON|PRN|AUX|NUL|CLOCK\$|CONIN\$|CONOUT\$|COM[0-9¹²³]|LPT[0-9¹²³])$/;
const maxTraceBytes = 1_048_576;

function requireMatch(condition: unknown, code: string): asserts condition {
  if (!condition) throw Object.assign(new Error(`AITH task evidence ${code}`), { code });
}

function record(value: unknown, code = "invalid-trace"): Record<string, unknown> {
  requireMatch(value && typeof value === "object" && !Array.isArray(value), code);
  return value as Record<string, unknown>;
}

function exact(pattern: RegExp, value: unknown): value is string {
  return typeof value === "string" && value === value.trim() && pattern.test(value);
}

function utc(value: unknown): value is string {
  return exact(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,7})?Z$/, value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 19) === value.slice(0, 19);
}

function label(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 256 && value.trim() === value && !/[\u0000-\u001f\u007f]/.test(value);
}

function digest(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function parseLine(bytes: Uint8Array) {
  requireMatch(bytes instanceof Uint8Array && bytes.byteLength > 0 && bytes.byteLength <= maxTraceBytes, "invalid-trace");
  const snapshot = Buffer.from(bytes);
  let text: string;
  let parsed: unknown;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(snapshot).replace(/\r?\n$/, "");
    requireMatch(!/[\r\n]/.test(text), "invalid-trace");
    parsed = JSON.parse(text);
  } catch { requireMatch(false, "invalid-trace"); }
  // JSON.parse otherwise accepts overwritten keys, which are ambiguous across readers.
  const objects: Array<Set<string> | undefined> = [];
  for (const match of text.matchAll(/"(?:\\.|[^"\\])*"|[{}\[\]]/g)) {
    const token = match[0];
    if (token === "{") objects.push(new Set());
    else if (token === "[") objects.push(undefined);
    else if (token === "}" || token === "]") objects.pop();
    else if (/^\s*:/.test(text.slice(match.index + token.length))) {
      const keys = objects.at(-1);
      const key: string = JSON.parse(token);
      requireMatch(keys && !keys.has(key), "invalid-trace");
      keys.add(key);
    }
  }
  return { event: record(parsed), eventSha256: digest(snapshot) };
}

function validPath(value: unknown): value is string {
  return typeof value === "string" && validArtifactPath(value) && value.normalize("NFC") === value &&
    Buffer.from(value, "utf8").toString("utf8") === value && !/[<>"|?*]/.test(value) &&
    value.split("/").every(part => part === part.trim() && Buffer.byteLength(part) <= 255 &&
      !/~\d+(?=\.|$)/.test(part) && !windowsDevice.test(part.split(".", 1)[0].trimEnd().toUpperCase()));
}

function exactPath(paths: Map<string, string>, value: unknown): string {
  requireMatch(validPath(value) && !paths.has(value.toUpperCase()), "invalid-artifact-path");
  paths.set(value.toUpperCase(), value);
  return value;
}

function sameBinding(left: TaskEvidenceBinding, right: TaskEvidenceBinding): boolean {
  return left.repository.id === right.repository.id && left.repository.fullName === right.repository.fullName &&
    left.taskId === right.taskId && left.intentId === right.intentId && left.runId === right.runId && left.attemptId === right.attemptId;
}

function validateTraceBinding(input: AithTaskEvidenceInput, eventId: string, eventSha256: string, refs: Record<string, unknown>, producerVersion: string) {
  const { expected, mapping } = input;
  const { binding, tested, project } = expected;
  requireMatch(Number.isSafeInteger(binding.repository.id) && binding.repository.id > 0 &&
    exact(repositoryName, binding.repository.fullName) && !/\/\.{1,2}$/.test(binding.repository.fullName) &&
    [binding.taskId, binding.intentId, binding.runId, binding.attemptId].every(value => exact(id, value)) &&
    exact(gitOid, tested) && /[1-9a-f]/.test(tested) && label(project) && project === refs.project &&
    producerVersion === expected.producerVersion && refs.release === null, "trace-binding-mismatch");

  const identities = [[refs.task_id, binding.taskId], [refs.run_id, binding.runId], [refs.attempt_id, binding.attemptId]];
  const presentIdentities = identities.filter(([observed]) => observed !== null && observed !== undefined);
  requireMatch(presentIdentities.every(([observed, expected]) => observed === expected) &&
    (refs.intent_id === undefined || refs.intent_id === null || refs.intent_id === binding.intentId), "trace-binding-mismatch");
  const observedCommit = refs.commit;
  const missingCommit = observedCommit === null || observedCommit === undefined;
  const shortCommit = exact(gitPrefix, observedCommit) && observedCommit.length < tested.length && tested.startsWith(observedCommit);
  requireMatch(missingCommit || observedCommit === tested || shortCommit, "trace-binding-mismatch");
  if (presentIdentities.length !== identities.length || observedCommit !== tested) requireMatch(mapping, "mapping-required");
  if (mapping) {
    requireMatch(mapping.eventId === eventId && mapping.eventSha256 === eventSha256 && mapping.project === project &&
      mapping.tested === tested && mapping.producerVersion === producerVersion && sameBinding(mapping.binding, binding), "mapping-mismatch");
  }
}

function visualKey(scope: ScopedVisual, path: string): string {
  return JSON.stringify([scope.correlationId, scope.workflowId, scope.stepId, path]);
}

function declaredArtifacts(payload: Record<string, unknown>) {
  requireMatch(Array.isArray(payload.artifacts), "invalid-trace");
  const tracePaths = new Map<string, string>();
  for (const path of payload.artifacts) exactPath(tracePaths, path);
  const visuals = new Map<string, { sha256: string; outcome: VisualOutcome }>();
  const visualPaths = new Map<string, { path: string; sha256: string }>();
  const entries = payload.visual_verification;
  if (entries === undefined) return { tracePaths, visuals };
  requireMatch(Array.isArray(entries), "invalid-visual-trace");
  let runtime: ScopedVisual | undefined;
  for (const entry of entries) {
    const visual = record(entry, "invalid-visual-trace");
    const { correlation_id: correlationId, workflow_id: workflowId, step_id: stepId, outcome, artifacts } = visual;
    requireMatch(label(correlationId) && label(workflowId) && label(stepId) && label(visual.policy_id) && label(visual.policy_version) &&
      (outcome === "pass" || outcome === "fail" || outcome === "inconclusive") && visual.artifact_base === "runtime_smoke_run" &&
      Array.isArray(artifacts) && artifacts.length > 0, "invalid-visual-trace");
    requireMatch(!runtime || runtime.correlationId === correlationId && runtime.workflowId === workflowId, "invalid-visual-trace");
    const scope = { correlationId, workflowId, stepId };
    runtime = scope;
    const paths = new Map<string, string>();
    for (const entry of artifacts) {
      const artifact = record(entry, "invalid-visual-trace");
      const path = exactPath(paths, artifact.path);
      const key = visualKey(scope, path);
      const alias = path.toUpperCase();
      const prior = visualPaths.get(alias);
      requireMatch(exact(sha256, artifact.sha256) && !visuals.has(key) &&
        (!prior || prior.path === path && prior.sha256 === artifact.sha256), "invalid-visual-trace");
      visualPaths.set(alias, { path, sha256: artifact.sha256 });
      visuals.set(key, { sha256: artifact.sha256, outcome });
    }
  }
  return { tracePaths, visuals };
}

function selectedArtifacts(input: AithTaskEvidenceInput, declared: ReturnType<typeof declaredArtifacts>): ArtifactReference[] {
  let remaining = input.maxSelectedBytes;
  requireMatch(Number.isSafeInteger(remaining) && remaining >= 0, "artifact-budget");
  const selected = new Set<string>();
  return input.artifacts.map(selection => {
    const { base, path, bytes, byteLength, sha256: hash } = selection;
    requireMatch(validPath(path), "invalid-artifact-path");
    requireMatch(exact(sha256, hash) && bytes instanceof Uint8Array && bytes.byteLength === byteLength, "artifact-mismatch");
    requireMatch(byteLength <= remaining, "artifact-budget");
    remaining -= byteLength;
    const metadata = { path, sha256: hash, byteLength };
    let key: string;
    let result: ArtifactReference;
    if (base === "trace") {
      requireMatch(declared.tracePaths.get(path.toUpperCase()) === path, "artifact-mismatch");
      key = `trace:${path}`;
      result = { base, ...metadata };
    } else {
      requireMatch(base === "runtime_smoke_run", "artifact-mismatch");
      const { correlationId, workflowId, stepId, captureTiming } = selection;
      const scope = { correlationId, workflowId, stepId };
      key = visualKey(scope, path);
      const visual = declared.visuals.get(key);
      requireMatch(visual?.sha256 === hash, "artifact-mismatch");
      if (captureTiming) requireMatch(path.startsWith("captures/") && path.endsWith(".png") && captureTiming.path === path &&
        captureTiming.correlationId === correlationId && captureTiming.workflowId === workflowId &&
        captureTiming.sha256 === hash && utc(captureTiming.timestampUtc), "capture-binding-mismatch");
      result = { base, ...scope, ...metadata, visualOutcome: visual.outcome,
        ...(captureTiming ? { captureRecordedAt: captureTiming.timestampUtc } : {}) };
    }
    requireMatch(!selected.has(key) && digest(bytes) === hash, "artifact-mismatch");
    selected.add(key);
    return result;
  });
}

/** Convert one authorized AITH v1 line into ancillary task evidence. Its verdict does not qualify a task. */
export function projectAithTaskEvidence(input: AithTaskEvidenceInput) {
  const { event, eventSha256 } = parseLine(input.traceLine);
  requireMatch(event.schema_version === 1 && event.tool === "ath" && event.kind === "ath.smoke.completed", "unsupported-trace");
  const { event_id: eventId, timestamp: recordedAt, tool_version: producerVersion } = event;
  requireMatch(exact(uuid, eventId) && utc(recordedAt) && label(producerVersion) && exact(version, producerVersion), "invalid-trace");
  validateTraceBinding(input, eventId, eventSha256, record(event.refs), producerVersion);
  const payload = record(event.payload);
  const { result, elapsed_ms: elapsedMs } = payload;
  requireMatch(label(payload.skill) && label(payload.skill_version) && (result === "pass" || result === "fail") &&
    (payload.failed_step === null || result === "fail" && typeof payload.failed_step === "string") &&
    (payload.summary === null || typeof payload.summary === "string") &&
    (elapsedMs === null || elapsedMs === undefined || typeof elapsedMs === "number" && Number.isFinite(elapsedMs) && elapsedMs >= 0), "invalid-trace");

  const { repository, taskId, intentId, runId, attemptId } = input.expected.binding;
  return {
    binding: { repository: { id: repository.id, fullName: repository.fullName }, taskId, intentId, runId, attemptId },
    tested: input.expected.tested,
    source: { eventId, eventSha256, recordedAt, producer: "ath" as const, producerVersion, authority: "ancillary-trace" as const,
      bindingSource: input.mapping ? "signed-mapping" as const : "trace-refs" as const },
    reportedResult: result,
    ...(elapsedMs === undefined || elapsedMs === null ? {} : { elapsedMs }),
    artifacts: selectedArtifacts(input, declaredArtifacts(payload)),
  };
}
