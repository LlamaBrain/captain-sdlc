import { createHash } from "node:crypto";
import { z } from "zod";
import { maxSourceBytes, type MetricsReference, type Span } from "./contract.js";

const buildEvidence = z.object({
  SchemaVersion: z.literal(1),
  Revision: z.string(),
  UnityVersion: z.string().regex(/^[A-Za-z0-9.]{1,30}$/),
  ProfileId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/),
  BuildResult: z.enum(["Succeeded", "Failed", "Cancelled", "Unknown"]),
  Success: z.boolean(),
  ArtifactSha256: z.string().regex(/^[a-f0-9]{64}$/i).nullable().optional(),
  BuildSteps: z.array(z.string()).max(2000),
});

const phases: Record<string, string> = {
  "Build player": "player-build",
  "Preprocess Player": "preprocess-player",
  "Build Player Scripts": "build-player-scripts",
  "Build player script assemblies": "player-script-assemblies",
  "Compile scripts": "compile-scripts",
  "Verify Build setup": "verify-build-setup",
  "Building scenes": "build-scenes",
  "Write asset files": "write-asset-files",
  "Writing asset files": "write-asset-files",
  "Postprocess built player": "postprocess-player",
  "Package assets": "package-assets",
};

export function projectUnityBuild(text: string, context: { reference: MetricsReference; evidenceId: string }) {
  const empty = (message: string) => ({ observations: [] as Span[], diagnostics: [message] });
  if (Buffer.byteLength(text) > maxSourceBytes) return empty("Unity build report exceeds the input bound");
  let value: unknown;
  try { value = JSON.parse(text); } catch { return empty("Invalid Unity build report JSON"); }
  const parsed = buildEvidence.safeParse(value);
  if (!parsed.success) return empty("Unsupported Unity build report");
  const report = parsed.data;
  if (context.reference.revision !== report.Revision) return empty("Unity build revision does not match the selected reference");
  if (report.Success !== (report.BuildResult === "Succeeded") || (report.Success && !report.ArtifactSha256)) {
    return empty("Unity build outcome and artifact fields disagree");
  }

  const output: Span[] = [];
  const reference = { ...context.reference, artifactId: context.reference.artifactId ?? report.ArtifactSha256?.toLowerCase() };
  const stack: Span[] = [];
  let malformed = 0;
  for (const [index, row] of report.BuildSteps.entries()) {
    // Match only the bounded timing prefix. The producer appends editor diagnostics after it.
    const timing = /^([^\r\n]{1,130}) \(depth=(\d{1,2}), duration=(\d{2}):([0-5]\d):([0-5]\d)(\.\d{1,7})?\)(?::|$)/.exec(row);
    if (!timing || Number(timing[2]) > stack.length) {
      malformed++;
      continue;
    }
    const [, name, depthText, hours, minutes, seconds, fraction] = timing;
    const depth = Number(depthText);
    const elapsedMs = 3_600_000 * Number(hours) + 60_000 * Number(minutes)
      + 1000 * (Number(seconds) + Number(fraction ?? "0"));
    const phase = Object.hasOwn(phases, name) ? phases[name] : "other-build-step";
    const id = createHash("sha256").update(JSON.stringify([report.ProfileId, index])).digest("hex");
    const outcome = depth === 0
      ? { Succeeded: "passed", Failed: "failed", Cancelled: "cancelled", Unknown: "unknown" }[report.BuildResult] as Span["outcome"]
      : "unknown";
    const span: Span = {
      schemaVersion: 1, kind: "span", id, reference,
      producer: { name: "unity-build-report", version: "1" },
      evidence: { id: context.evidenceId, authority: "runner" },
      confidence: "exact", activity: "build", reason: phase, phase, elapsedMs,
      outcome, tool: "unity", suite: report.ProfileId, timingRole: depth === 0 ? "envelope" : "activity",
      ...(depth ? { parentId: stack[depth - 1].id } : {}),
    };
    stack.length = depth;
    stack.push(span);
    output.push(span);
  }
  return { observations: output, diagnostics: malformed ? ["Invalid Unity build timing rows: " + malformed] : [] };
}


