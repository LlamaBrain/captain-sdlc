import { createHash } from "node:crypto";
import { parseArgs } from "node:util";
import { z } from "zod";
import { aggregateMetrics, normalizeObservations } from "./aggregate.js";
import { readCaptainObservations } from "./captain-adapter.js";
import { captureMetrics } from "./capture.js";
import { activities, maxSourceBytes, metricsReference, type Observation } from "./contract.js";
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
  "  merge FILE [FILE...]",
  "  report [--text] [--captain-context FILE] FILE [FILE...]",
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







