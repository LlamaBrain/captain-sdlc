import { buildHistoryCheckpoint, readHistoryReport, writeHistoryCheckpoint } from "./history.js";
import { portableEvidenceRefSchema, portableMetricsBindingSchema, replayPortableMetrics } from "./portable.js";
import { writePortableMetrics } from "./portable-storage.js";

import { createHash } from "node:crypto";
import { parseArgs } from "node:util";
import { z } from "zod";
import { aggregateMetrics, normalizeObservations } from "./aggregate.js";
import { readCaptainObservations } from "./captain-adapter.js";
import { captureMetrics } from "./capture.js";
import { activities, maxSourceBytes, metricsReference, observationSchema, type Observation } from "./contract.js";
import { combineInputDiagnostics, readBundles, readMetricsInput, type InputDiagnostic } from "./input.js";
import { projectUnityBuild } from "./unity-adapter.js";
import { formatMetricsReport } from "./text-report.js";
import { projectAithGate, projectNodeTap } from "./test-adapters.js";
import { adaptCodexUsage, adaptParallelBurnUsage } from "./usage-adapters.js";

const help = [
  "Captain engineering metrics",
  "  import --format tap|aith|unity|codex|parallel-burn --context FILE INPUT",
  "  captain --authority-root DIRECTORY --intent ID --repository OWNER/REPOSITORY",
  "  capture --context FILE --output DIRECTORY -- EXECUTABLE [ARGUMENTS...]",
  "  history --directory STORE [--authority-root DIRECTORY] [--custody-context FILE] [--text]",
  "  history-add --directory STORE --context FILE INPUT",
  "  portable-export --directory DIRECTORY [--captain-context FILE] [--bindings FILE] [INPUT...]",
  "  portable-replay --manifest FILE --bundle FILE [--trust FILE --attestation FILE]",
  "  merge FILE [FILE...]",
  "  report [--text] [--captain-context FILE] FILE [FILE...]",
  "  hosted-discover --github-query FILE [--previous SNAPSHOT] [--snapshot-only]",
  "  hosted-discover --replay SNAPSHOT [--context FILE]",
  "  hosted-propose --replay SNAPSHOT --request FILE [--context FILE] [--previous PROPOSAL]",
  "  Hosted Actions guidance in docs/quota-aware-verification.md and docs/hosted-actions-discovery.md",
].join("\n");

const importContext = z.object({
  reference: metricsReference,
  evidenceId: z.string().min(1).max(180),
  producerVersion: z.string().max(40).optional(),
  suite: z.string().max(180).optional(),
  exitCode: z.number().int().optional(),
  startedAt: z.string().datetime({ offset: true }).optional(),
  endedAt: z.string().datetime({ offset: true }).optional(),
  sessionId: z.string().min(1).max(180).optional(),
  rootTurnId: z.string().min(1).max(180).optional(),
}).strict();

function required(value: string | undefined, option: string): string {
  if (!value) throw new Error("required option: " + option);
  return value;
}

function one(values: string[]) {
  if (values.length !== 1) throw new Error("select exactly one input file");
  return values[0];
}

function writeJSON(value: unknown, limit = maxSourceBytes) {
  const text = JSON.stringify(value) + "\n";
  if (Buffer.byteLength(text) > limit) throw new Error("metrics export exceeds the output bound");
  process.stdout.write(text);
}

function writeBundle(input: unknown[], notes: InputDiagnostic[]) {
  const diagnostics = [...notes];
  const normalized = normalizeObservations(input, code => {
    if (code === "invalid-observation" || code === "producer-identity-conflict") diagnostics.push({ code, count: 1 });
  });
  writeJSON({ schemaVersion: 1, observations: normalized.observations, diagnostics: combineInputDiagnostics(diagnostics) });
}

async function importObservations(format: string, pathname: string, contextPath: string) {
  const source = await readMetricsInput(pathname, maxSourceBytes, true);
  const text = source.replace(/^\uFEFF/, "");
  const ctx = importContext.parse(JSON.parse(await readMetricsInput(contextPath, 8192)));
  const version = () => required(ctx.producerVersion, "context.producerVersion");
  const sessionId = () => required(ctx.sessionId, "context.sessionId");
  let projected: { observations: Observation[]; diagnostics: string[] };
  switch (format) {
    case "tap":
      projected = projectNodeTap(text, { ...ctx, producerVersion: version() });
      break;
    case "aith":
      projected = projectAithGate(text, { ...ctx, producerVersion: version() });
      break;
    case "unity":
      projected = projectUnityBuild(text, ctx);
      break;
    case "codex":
      if (version() !== "0.180.0") throw new Error("Codex usage supports exporter version 0.180.0");
      projected = adaptCodexUsage(text, { ...ctx, sessionId: sessionId(), rootTurnId: required(ctx.rootTurnId, "context.rootTurnId") });
      break;
    case "parallel-burn":
      if (version() !== "1.2.0") throw new Error("Parallel Burn usage supports producer version 1.2.0");
      projected = adaptParallelBurnUsage(text, { ...ctx, sessionId: sessionId() });
      break;
    default:
      throw new Error("unknown metrics import format");
  }
  const sha256 = createHash("sha256").update(source).digest("hex");
  for (const message of projected.diagnostics.slice(0, 100)) process.stderr.write("Metrics: " + message + "\n");
  const notes: InputDiagnostic[] = projected.diagnostics.length ? [{ code: "producer-diagnostic", count: projected.diagnostics.length }] : [];
  writeBundle(projected.observations.map(value => ({ ...value, evidence: { ...value.evidence, sha256 } })), notes);
}

const captainContext = z.object({
  authorityRoot: z.string().min(1).max(2048),
  intentId: z.string().min(1).max(120),
  repository: z.string().min(1).max(180),
}).strict();

async function authenticatedRuns(paths: string[]): Promise<Observation[]> {
  if (paths.length > 16) throw new Error("select at most sixteen Captain authority contexts");
  const observations: Observation[] = [];
  for (const path of paths) {
    const context = captainContext.parse(JSON.parse(await readMetricsInput(path, 8192)));
    observations.push(...await readCaptainObservations(context));
  }
  return observations;
}

const custodyReference = z.object({
  manifest: portableEvidenceRefSchema,
  attestation: portableEvidenceRefSchema.optional(),
}).strict();

const custodyContext = z.object({
  manifestPath: z.string().min(1).max(2048),
  bundlePath: z.string().min(1).max(2048),
  attestationPath: z.string().min(1).max(2048).optional(),
  trust: custodyReference.optional(),
}).strict();

async function replayFiles(context: z.infer<typeof custodyContext>) {
  const bytes = async (file: string, limit = maxSourceBytes) =>
    Buffer.from(await readMetricsInput(file, limit, true), "utf8");
  return replayPortableMetrics({
    manifest: await bytes(context.manifestPath), bundle: await bytes(context.bundlePath),
    attestation: context.attestationPath ? await bytes(context.attestationPath, 8192) : undefined,
    trust: context.trust,
  });
}

async function* custodyBundles(contexts: string[]) {
  for (const pathname of contexts) {
    const context = custodyContext.parse(JSON.parse(await readMetricsInput(pathname, 8192)));
    const replay = await replayFiles(context);
    if (replay.integrity !== "custody-pinned") throw new Error("history custody inputs require a pinned manifest");
    yield { observations: replay.observations, authenticatedCaptain: replay.authenticatedCaptain };
  }
}

function formatHistory(report: Awaited<ReturnType<typeof readHistoryReport>>) {
  const { population, rollups, coverage } = report;
  const lines = [
    "Engineering throughput history",
    population.population + " tasks, " + population.accepted + " accepted, " + population.cancelled
      + " cancelled, " + population.unfinished + " unfinished, " + population.unverified + " unverified",
    coverage.observations + " observations in " + coverage.latestSourceSnapshots + " current source snapshots",
  ];
  const formatProcess = (value: number | null) => value === null ? "unavailable" : value.toFixed(2) + " ms";
  lines.push("Measured process time across source scopes " + formatProcess(report.measurements.processMs.total));
  for (const [dimension, rows] of Object.entries(rollups)) {
    lines.push("", dimension);
    for (const row of rows.slice(-32)) {
      lines.push("  " + row.key + " | " + row.population + " tasks, " + row.accepted + " accepted, "
        + row.unfinished + " unfinished, " + row.cancelled + " cancelled, " + row.unverified + " unverified | process " + formatProcess(row.measurements.processMs.total));
    }
    if (rows.length > 32) lines.push("  " + (rows.length - 32) + " additional cohorts in the machine-readable report");
  }
  for (const issue of report.diagnostics) lines.push("  " + issue.code + " (" + issue.count + ")");
  return lines.join("\n") + "\n";
}


async function readJSON(path: string, limit = maxSourceBytes): Promise<unknown> {
  return JSON.parse(await readMetricsInput(path, limit));
}

async function readHostedReplay(path: string, contextPath?: string) {
  const { analyzeHostedActions, hostedActionsAnalysisContext } = await import("./hosted-actions.js");
  const { hostedActionsSnapshotSchema } = await import("./hosted-actions-collector.js");
  const snapshot = hostedActionsSnapshotSchema.parse(await readJSON(path));
  const context = contextPath
    ? hostedActionsAnalysisContext.parse(await readJSON(contextPath, 512 * 1024))
    : undefined;
  return analyzeHostedActions({ ...snapshot, source: snapshot.source === "fixture" ? "fixture" : "operator" }, context);
}

async function main([command, ...args]: string[]) {
  switch (command) {
    case undefined:
    case "--help":
      process.stdout.write(help + "\n");
      return;
    case "import": {
      const { values, positionals } = parseArgs({
        args, options: { format: { type: "string" }, context: { type: "string" } }, allowPositionals: true,
      });
      await importObservations(required(values.format, "--format"), one(positionals), required(values.context, "--context"));
      return;
    }
    case "captain": {
      const { values } = parseArgs({
        args, options: { "authority-root": { type: "string" }, intent: { type: "string" }, repository: { type: "string" } },
      });
      const observations = await readCaptainObservations({
        authorityRoot: required(values["authority-root"], "--authority-root"),
        intentId: required(values.intent, "--intent"),
        repository: required(values.repository, "--repository"),
      });
      writeBundle(observations, []);
      return;
    }
    case "history": {
      const { values } = parseArgs({
        args, options: {
          directory: { type: "string" }, "authority-root": { type: "string" },
          "custody-context": { type: "string", multiple: true }, text: { type: "boolean" },
        },
      });
      const custody = values["custody-context"];
      const report = await readHistoryReport(required(values.directory, "--directory"), {
        authorityRoot: values["authority-root"],
        portable: custody?.length ? custodyBundles(custody) : undefined,
      });
      if (values.text) process.stdout.write(formatHistory(report));
      else writeJSON(report, maxSourceBytes * 2);
      return;
    }
    case "history-add": {
      const { values, positionals } = parseArgs({
        args, options: { directory: { type: "string" }, context: { type: "string" } }, allowPositionals: true,
      });
      const metadata = JSON.parse(await readMetricsInput(required(values.context, "--context"), 8192));
      const { observations } = await readBundles([one(positionals)]);
      const checkpoint = buildHistoryCheckpoint(observations, metadata);
      const written = await writeHistoryCheckpoint(required(values.directory, "--directory"), checkpoint);
      writeJSON({ schemaVersion: 1, status: written.status, coverage: checkpoint.coverage });
      return;
    }
    case "portable-export": {
      const { values, positionals } = parseArgs({
        args, options: { directory: { type: "string" }, "captain-context": { type: "string", multiple: true },
          bindings: { type: "string" } }, allowPositionals: true,
      });
      const contexts = values["captain-context"] ?? [];
      if (!contexts.length && !positionals.length) throw new Error("portable export needs observations or a Captain context");
      const sources = positionals.length ? await readBundles(positionals) : { observations: [] };
      const bindings = values.bindings ? new Map(z.array(z.tuple([z.string().max(2048), portableMetricsBindingSchema]))
        .max(20_000).parse(JSON.parse(await readMetricsInput(values.bindings)))) : undefined;
      const observations = sources.observations.map(value => observationSchema.parse(value));
      const authenticatedCaptain = await authenticatedRuns(contexts);
      const result = await writePortableMetrics(required(values.directory, "--directory"), {
        observations, authenticatedCaptain, bindings,
      });
      writeJSON({ schemaVersion: 1, ...result });
      return;
    }
    case "portable-replay": {
      const { values } = parseArgs({
        args, options: { manifest: { type: "string" }, bundle: { type: "string" },
          attestation: { type: "string" }, trust: { type: "string" } },
      });
      const context = {
        manifestPath: required(values.manifest, "--manifest"), bundlePath: required(values.bundle, "--bundle"),
        attestationPath: values.attestation,
        trust: values.trust ? custodyReference.parse(JSON.parse(await readMetricsInput(values.trust, 8192))) : undefined,
      };
      const replay = await replayFiles(context);
      writeJSON({ schemaVersion: 1, integrity: replay.integrity, origin: replay.origin,
        manifest: replay.manifestDigest, report: replay.report }, maxSourceBytes * 2);
      return;
    }

    case "capture": {
      const divider = args.indexOf("--");
      if (divider < 0 || !args[divider + 1]) throw new Error("capture needs an executable after --");
      const { values } = parseArgs({
        args: args.slice(0, divider), options: { context: { type: "string" }, output: { type: "string" } },
      });
      const context = z.object({
        reference: metricsReference, id: z.string(), evidenceId: z.string(), activity: z.enum(activities),
        reason: z.string(), tool: z.string().optional(), retry: z.boolean().optional(),
        timingRole: z.enum(["activity", "envelope"]).optional(),
        dependsOn: z.array(z.string()).optional(),
      }).strict().parse(JSON.parse(await readMetricsInput(required(values.context, "--context"), 8192)));
      process.exitCode = await captureMetrics({
        ...context, cwd: process.cwd(), executable: args[divider + 1], args: args.slice(divider + 2),
        outputDirectory: required(values.output, "--output"),
      });
      return;
    }
    case "hosted-discover": {
      const { values } = parseArgs({ args, options: {
        "github-query": { type: "string" }, replay: { type: "string" },
        context: { type: "string" }, previous: { type: "string" },
        "snapshot-only": { type: "boolean" },
      } });
      if (values.replay) {
        if (values["github-query"] || values.previous || values["snapshot-only"]) {
          throw new Error("Replay and live collection options are mutually exclusive");
        }
        writeJSON(await readHostedReplay(values.replay, values.context));
        return;
      }
      if (values.context) throw new Error("Apply evidence context to a replay of the captured snapshot");
      const { collectHostedActions, hostedActionsQuerySchema, hostedActionsSnapshotSchema } =
        await import("./hosted-actions-collector.js");
      const query = hostedActionsQuerySchema.parse(await readJSON(required(values["github-query"], "--github-query"), 32 * 1024));
      const previous = values.previous ? hostedActionsSnapshotSchema.parse(await readJSON(values.previous)) : undefined;
      const snapshot = await collectHostedActions({ ...query, previous });
      if (values["snapshot-only"]) writeJSON(snapshot);
      else {
        const { analyzeHostedActions } = await import("./hosted-actions.js");
        writeJSON(analyzeHostedActions(snapshot));
      }
      return;
    }
    case "hosted-propose": {
      const { values } = parseArgs({ args, options: {
        replay: { type: "string" }, request: { type: "string" },
        context: { type: "string" }, previous: { type: "string" },
      } });
      const { createHostedProposal } = await import("./hosted-actions-proposal.js");
      const request = await readJSON(required(values.request, "--request"), 128 * 1024);
      const report = await readHostedReplay(required(values.replay, "--replay"), values.context);
      const previous = values.previous ? await readJSON(values.previous) : undefined;
      writeJSON(createHostedProposal(report, request, previous));
      return;
    }
    case "merge":
    case "report": {
      const { values, positionals } = parseArgs({
        args, options: { text: { type: "boolean" }, "captain-context": { type: "string", multiple: true } },
        allowPositionals: true,
      });
      const contexts = values["captain-context"] ?? [];
      const { observations, diagnostics } = positionals.length || !contexts.length
        ? await readBundles(positionals) : { observations: [], diagnostics: [] };
      if (command === "merge") {
        if (values.text || contexts.length) throw new Error("report options are unavailable for merge");
        writeBundle(observations, diagnostics);
      } else {
        const report = { ...aggregateMetrics(observations, await authenticatedRuns(contexts)), inputDiagnostics: diagnostics };
        if (values.text) process.stdout.write(formatMetricsReport(report));
        else writeJSON(report, maxSourceBytes * 2);
      }
      return;
    }
    default:
      throw new Error("unknown metrics command");
  }
}

main(process.argv.slice(2)).catch((error: unknown) => {
  const message = error instanceof Error && !(error instanceof SyntaxError) && !(error instanceof z.ZodError)
    && !("code" in error) ? error.message : "invalid or inaccessible metrics input";
  process.stderr.write("Metrics: " + message + "\n");
  process.exitCode = 1;
});
