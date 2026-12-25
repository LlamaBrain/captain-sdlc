import { createHash } from "node:crypto";
import { z } from "zod";
import { aggregateMetrics, normalizeObservations } from "./aggregate.js";
import { maxObservations, maxSourceBytes, observationKey, observationSchema, type Observation } from "./contract.js";

const format = "captain-metrics-portable";
const attestationKind = "captain-metrics-projection-attestation";
const maxArtifactsPerObservation = 32;
const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:/@+#-]{0,179}$/);
const revision = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
const sha256 = z.string().regex(/^[a-f0-9]{64}$/);
const byteDigest = z.object({ sha256, byteLength: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER) }).strict();
const custodyPath = z.string().max(500).refine(value => !/[\\:\p{Cc}\p{Cf}]/u.test(value)
  && value.split("/").every(part => part !== "" && part !== "." && part !== ".."));

export const portableEvidenceRefSchema = byteDigest.extend({
  repository: id, commit: revision, path: custodyPath,
}).strict();
export type PortableEvidenceRef = z.infer<typeof portableEvidenceRefSchema>;
type ByteDigest = z.infer<typeof byteDigest>;

export const portableMetricsBindingSchema = z.object({
  intentId: id.optional(), baseSha: revision.optional(), testedSha: revision.optional(), integratedSha: revision.optional(),
  artifacts: z.array(portableEvidenceRefSchema).max(maxArtifactsPerObservation).optional(),
}).strict();
export type PortableMetricsBinding = z.infer<typeof portableMetricsBindingSchema>;

const entrySchema = portableMetricsBindingSchema.extend({
  id, producer: z.object({ name: id, version: id }).strict(), repository: id, taskId: id.optional(),
  runId: id, attemptId: id, checkId: id.optional(), sourceRunId: id.optional(), sourceRevision: revision,
  sourceRevisionRole: z.enum(["base", "tested", "artifact"]).optional(),
  sourceSha256: sha256.optional(),
  observation: byteDigest,
  origin: z.object({ kind: z.literal("captain-signed-run-payload"), receiptSha256: sha256 }).strict().optional(),
}).strict();
const manifestSchema = z.object({
  schemaVersion: z.literal(1), format: z.literal(format), reportAlgorithmVersion: z.literal(1), bundle: byteDigest,
  entries: z.array(entrySchema).max(maxObservations), captainProjection: byteDigest.optional(),
}).strict();
const bundleSchema = z.object({
  schemaVersion: z.literal(1), observations: z.array(observationSchema).max(maxObservations),
}).strict();
export const portableMetricsAttestationSchema = z.object({
  schemaVersion: z.literal(1), kind: z.literal(attestationKind), manifest: portableEvidenceRefSchema,
  bundle: byteDigest, captainProjection: byteDigest,
}).strict();
export type PortableMetricsAttestation = z.infer<typeof portableMetricsAttestationSchema>;
type Entry = z.infer<typeof entrySchema>;
export type PortableMetricsManifest = z.infer<typeof manifestSchema>;

export type PortableMetricsExportOptions = {
  observations: readonly Observation[];
  /** Selected records obtained from the Captain authority reader in the current trusted process. */
  authenticatedCaptain?: readonly Observation[];
  /** Keys use the existing `observationKey` function. Each binding describes one selected record. */
  bindings?: ReadonlyMap<string, PortableMetricsBinding>;
};

export type PortableMetricsReplayOptions = {
  manifest: Uint8Array;
  bundle: Uint8Array;
  attestation?: Uint8Array;
  /** References come from the caller's independently trusted CAP-003 custody, outside the input files. */
  trust?: { manifest: PortableEvidenceRef; attestation?: PortableEvidenceRef };
};

function encode(value: unknown): Buffer {
  return Buffer.from(JSON.stringify(value) + "\n", "utf8");
}

function digest(bytes: Uint8Array): ByteDigest {
  return { sha256: createHash("sha256").update(bytes).digest("hex"), byteLength: bytes.byteLength };
}

function sameDigest(left: ByteDigest, right: ByteDigest): boolean {
  return left.sha256 === right.sha256 && left.byteLength === right.byteLength;
}

function compare(left: string, right: string): number {
  return left < right ? -1 : left === right ? 0 : 1;
}

function readBytes<T>(schema: z.ZodType<T>, bytes: Uint8Array, name: string, limit: number, list?: string): T {
  if (bytes.byteLength > limit) throw new Error(`Portable metrics ${name} exceeds its byte bound`);
  let data: unknown;
  try {
    data = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new Error(`Portable metrics ${name} is not valid UTF-8 JSON`);
  }
  if (list && data && typeof data === "object") {
    const rows = (data as Record<string, unknown>)[list];
    if (Array.isArray(rows) && rows.length > maxObservations) throw new Error(`Portable metrics ${name} exceeds its count bound`);
  }
  const parsed = schema.safeParse(data);
  if (!parsed.success) throw new Error(`Invalid portable metrics ${name} schema`);
  return parsed.data;
}

function hasCaptainClaim(value: Observation): boolean {
  return value.kind === "task" || value.producer.name === "captain" || value.evidence.authority === "captain";
}

function orderedObservations(values: Observation[]): Observation[] {
  const result = normalizeObservations(values, () => {});
  if (result.conflictedIdentities) throw new Error("Portable metrics observations contain conflicting producer identities");
  return result.observations.sort((left, right) => compare(observationKey(left), observationKey(right)));
}

function entry(value: Observation, binding: PortableMetricsBinding | undefined): Entry {
  const { repository, taskId, runId, attemptId, revision: sourceRevision, revisionRole } = value.reference;
  const baseSha = revisionRole === "base" ? sourceRevision : binding?.baseSha;
  const testedSha = revisionRole === "tested" ? sourceRevision : binding?.testedSha;
  if (binding?.baseSha && binding.baseSha !== baseSha) throw new Error("Portable metrics base revision disagrees with the observation");
  if (binding?.testedSha && binding.testedSha !== testedSha) throw new Error("Portable metrics tested revision disagrees with the observation");
  const artifacts = binding?.artifacts?.slice().sort((left, right) => compare(
    JSON.stringify([left.repository, left.commit, left.path]), JSON.stringify([right.repository, right.commit, right.path]),
  ));
  if (artifacts?.some((value, index) => {
    const prior = artifacts[index - 1];
    return prior && value.repository === prior.repository && value.commit === prior.commit && value.path === prior.path;
  })) throw new Error("Portable metrics catalog contains duplicate custody paths");

  let origin: Entry["origin"];
  if (hasCaptainClaim(value)) {
    if (value.producer.name !== "captain" || value.evidence.authority !== "captain" || !value.evidence.sha256) {
      throw new Error("Selected authenticated Captain projection requires a signed receipt digest");
    }
    origin = { kind: "captain-signed-run-payload", receiptSha256: value.evidence.sha256 };
  }
  const paths = [value.evidence.id, value.reference.artifactId];
  if (paths.some(path => path && /^(?:[A-Za-z]:[/\\]|[/\\])/.test(path))) {
    throw new Error("Portable metrics evidence IDs must exclude private absolute paths");
  }

  return entrySchema.parse({
    id: value.id, producer: value.producer, repository, taskId, runId, attemptId,
    checkId: value.kind === "span" ? value.sourceStageId ?? value.id : undefined,
    sourceRunId: value.kind === "span" ? value.sourceRunId : undefined,
    sourceRevision, sourceRevisionRole: revisionRole, intentId: binding?.intentId, baseSha, testedSha, integratedSha: binding?.integratedSha,
    artifacts, sourceSha256: value.evidence.sha256, observation: digest(encode(value)), origin,
  });
}

function projection(entries: Entry[]): ByteDigest | undefined {
  const authenticated = entries.flatMap(value => value.origin ? [{ observation: value.observation, origin: value.origin }] : []);
  if (authenticated.length) return digest(encode(authenticated));
}

/** Build compact manifest and bundle bytes. Custody and attestation are added externally, when authorized. */
export function buildPortableMetrics({ observations, authenticatedCaptain = [], bindings }: PortableMetricsExportOptions) {
  if (observations.length + authenticatedCaptain.length > maxObservations || (bindings?.size ?? 0) > maxObservations) {
    throw new Error("Portable metrics observations exceed the count bound");
  }
  let sourceBytes = 0;
  const parseObservation = (raw: Observation) => {
    const value = observationSchema.parse(raw);
    sourceBytes += encode(value).byteLength;
    if (sourceBytes > maxSourceBytes) throw new Error("Portable metrics source observations exceed the byte bound");
    return value;
  };
  const candidates = observations.map(parseObservation);
  const authenticated = authenticatedCaptain.map(parseObservation);
  if (candidates.some(hasCaptainClaim) || authenticated.some(value => !hasCaptainClaim(value))) {
    throw new Error("Captain evidence must come from the selected authenticated Captain projection");
  }
  const selected = orderedObservations([...candidates, ...authenticated]);
  const remaining = new Map(bindings);
  let entryBytes = 0;
  const entries = selected.map(value => {
    const key = observationKey(value);
    const metadata = remaining.get(key);
    remaining.delete(key);
    const record = entry(value, metadata && portableMetricsBindingSchema.parse(metadata));
    entryBytes += encode(record).byteLength;
    if (entryBytes > maxSourceBytes) throw new Error("Portable metrics manifest entries exceed the byte bound");
    return record;
  });
  if (remaining.size) throw new Error("Portable metrics binding does not name a selected observation");
  const bundle = encode({ schemaVersion: 1, observations: selected });
  const bundleDigest = digest(bundle);
  const manifest = encode({ schemaVersion: 1, format, reportAlgorithmVersion: 1, bundle: bundleDigest, entries, captainProjection: projection(entries) });
  if (bundle.byteLength > maxSourceBytes || manifest.byteLength > maxSourceBytes) {
    throw new Error("Portable metrics export exceeds the per-file byte bound");
  }
  return { manifest, bundle, manifestDigest: digest(manifest), bundleDigest };
}

function custodyReference(value: PortableEvidenceRef): PortableEvidenceRef {
  const parsed = portableEvidenceRefSchema.safeParse(value);
  if (!parsed.success) throw new Error("Invalid portable metrics custody reference");
  return parsed.data;
}

/** Confirm bytes against a previously selected evidence reference. The caller supplies the trusted reference. */
export function verifyPortableEvidenceBytes(reference: PortableEvidenceRef, bytes: Uint8Array): boolean {
  const pin = custodyReference(reference);
  return bytes.byteLength === pin.byteLength && sameDigest(pin, digest(bytes));
}

function authenticate(options: PortableMetricsReplayOptions, manifest: PortableMetricsManifest) {
  const { trust, attestation } = options;
  if (!trust && !attestation) return { integrity: "self-consistent", origin: "not-attested" } as const;
  if (!trust || Boolean(trust.attestation) !== Boolean(attestation)) {
    throw new Error("Portable metrics attestation requires independently trusted custody references and attestation bytes");
  }
  const manifestPin = custodyReference(trust.manifest);
  if (!verifyPortableEvidenceBytes(manifestPin, options.manifest)) throw new Error("Portable metrics manifest differs from the trusted custody digest");
  if (!attestation || !trust.attestation) return { integrity: "custody-pinned", origin: "not-attested" } as const;

  const attestationPin = custodyReference(trust.attestation);
  const claim = readBytes(portableMetricsAttestationSchema, attestation, "attestation", 8192);
  if (!verifyPortableEvidenceBytes(attestationPin, attestation)) throw new Error("Portable metrics attestation differs from the trusted custody digest");
  if (!manifest.captainProjection || JSON.stringify(claim.manifest) !== JSON.stringify(manifestPin) ||
      !sameDigest(claim.bundle, manifest.bundle) || !sameDigest(claim.captainProjection, manifest.captainProjection)) {
    throw new Error("The custody attestation does not bind this exact manifest, bundle and Captain projection");
  }
  return { integrity: "custody-pinned", origin: "custodian-attested" } as const;
}

/** Verify declared bytes and replay with existing accounting. Authenticated origin requires explicit independent custody. */
export function replayPortableMetrics(options: PortableMetricsReplayOptions) {
  const manifest = readBytes(manifestSchema, options.manifest, "manifest", maxSourceBytes, "entries");
  if (options.bundle.byteLength > maxSourceBytes) throw new Error("Portable metrics bundle exceeds its byte bound");
  if (!sameDigest(manifest.bundle, digest(options.bundle))) throw new Error("Portable metrics bundle integrity check failed");
  const { observations } = readBytes(bundleSchema, options.bundle, "bundle", maxSourceBytes, "observations");
  if (manifest.entries.length !== observations.length) throw new Error("Portable metrics manifest entry count disagrees with the bundle");
  const selected = orderedObservations(observations);
  if (JSON.stringify(selected) !== JSON.stringify(observations)) throw new Error("Portable metrics bundle observations are not canonical");
  for (const [index, item] of manifest.entries.entries()) {
    const { intentId, baseSha, testedSha, integratedSha, artifacts } = item;
    const rebuilt = entry(selected[index], { intentId, baseSha, testedSha, integratedSha, artifacts });
    if (JSON.stringify(item) !== JSON.stringify(rebuilt)) throw new Error("Portable metrics manifest entry does not match its observation");
  }
  const selectedProjection = projection(manifest.entries);
  if (JSON.stringify(selectedProjection) !== JSON.stringify(manifest.captainProjection)) {
    throw new Error("Portable metrics manifest Captain projection digest disagrees with the selected records");
  }
  const status = authenticate(options, manifest);
  const authenticatedCaptain = status.origin === "custodian-attested" ? selected.filter(hasCaptainClaim) : [];
  const authenticatedBoundaries = authenticatedCaptain.filter(value => value.kind === "task");
  return {
    manifest, ...status, observations: selected, authenticatedCaptain, manifestDigest: digest(options.manifest),
    report: aggregateMetrics(selected, authenticatedBoundaries),
  };
}
