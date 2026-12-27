import { z } from "zod";

export const maxSourceBytes = 16 * 1024 * 1024;
export const maxObservations = 20_000;
export const activities = ["design", "implementation", "build", "verification", "rework", "lifecycle",
  "tool-friction", "waiting", "human-attention"] as const;

const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:/@+#-]{0,179}$/);
const label = z.string().min(1).max(180).regex(/^[^\x00-\x1f\x7f]+$/);
const timestamp = z.string().datetime({ offset: true }).refine(value => Number.isFinite(Date.parse(value)));
const duration = z.number().finite().nonnegative().max(Number.MAX_SAFE_INTEGER);
const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);

export const metricsReference = z.object({
  schemaVersion: z.literal(1),
  repository: id,
  taskId: id.optional(),
  runId: id,
  attemptId: id,
  revision: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/),
  revisionRole: z.enum(["base", "tested", "artifact"]).optional(),
  artifactId: id.optional(),
  milestone: id.optional(),
  project: id.optional(),
  taskType: id.optional(),
  engine: id.optional(),
  estimateBucket: z.enum(["sand", "pebble", "stone", "rock", "boulder", "mountain"]).optional(),
  hardware: label.optional(),
  lane: id.optional(),
  buildMode: z.enum(["full", "incremental"]).optional(),
}).strict();

const common = z.object({
  schemaVersion: z.literal(1),
  id,
  reference: metricsReference,
  producer: z.object({ name: id, version: id }).strict(),
  confidence: z.enum(["exact", "derived", "estimated", "unavailable"]),
  evidence: z.object({
    id,
    authority: z.enum(["captain", "runner", "provider", "operator"]).optional(),
    sha256: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  }).strict(),
  timestamp: timestamp.optional(),
});

const span = common.extend({
  kind: z.literal("span"),
  activity: z.enum(activities),
  reason: id,
  outcome: z.enum(["completed", "passed", "failed", "skipped", "cancelled", "interrupted", "open", "blocked", "unknown"]),
  end: timestamp.optional(),
  elapsedMs: duration.optional(),
  parentId: id.optional(),
  dependsOn: z.array(id).max(64).optional(),
  dependencyRefs: z.array(z.object({ producer: id, id }).strict()).max(64).optional(),
  tool: id.optional(),
  flowId: id.optional(),
  wallClock: z.enum(["comparable", "uncertain"]).optional(),
  timingRole: z.enum(["activity", "envelope"]).optional(),
  suite: label.optional(),
  testCase: label.optional(),
  phase: id.optional(),
  sourceRunId: id.optional(),
  sourceStageId: id.optional(),
  retry: z.boolean().optional(),
  resources: z.object({ peakRssBytes: count.optional(), cpuMs: duration.optional() }).strict().optional(),
  counts: z.object({ passed: count, failed: count, skipped: count, cancelled: count }).strict().optional(),
}).strict();

const usage = common.extend({
  kind: z.literal("usage"),
  provider: id,
  model: id.optional(),
  usage: z.object({
    input: count.optional(), output: count.optional(), cachedInput: count.optional(),
    cacheWrite: count.optional(), reasoningOutput: count.optional(),
  }).strict(),
}).strict();

const task = common.extend({
  kind: z.literal("task"),
  outcome: z.enum(["approved-start", "accepted", "cancelled", "unfinished"]),
}).strict();

export const observationSchema = z.discriminatedUnion("kind", [span, usage, task]).superRefine((value, ctx) => {
  if (value.kind === "task" && !value.reference.taskId) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["reference", "taskId"], message: "task boundaries require a known task identity" });
  }
  if (value.kind !== "span") return;
  if (value.end && (!value.timestamp || Date.parse(value.end) < Date.parse(value.timestamp))) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["end"], message: "span end must follow its known start" });
  }
  if (value.activity === "human-attention" && value.evidence.authority !== "operator") {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["evidence"], message: "human attention requires explicit operator evidence" });
  }
  if (value.outcome === "open" && value.end) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["end"], message: "an open span has no end" });
  }
});

export type MetricsReference = z.infer<typeof metricsReference>;
export type Observation = z.infer<typeof observationSchema>;
export type Span = Extract<Observation, { kind: "span" }>;
export type Usage = Extract<Observation, { kind: "usage" }>;
export type Activity = (typeof activities)[number];

export function attemptKey(reference: MetricsReference): string {
  return JSON.stringify([reference.repository, reference.taskId, reference.runId, reference.attemptId, reference.revision]);
}

export function observationKey(value: Observation, id = value.id, producer = value.producer.name): string {
  return JSON.stringify([attemptKey(value.reference), producer, id]);
}







