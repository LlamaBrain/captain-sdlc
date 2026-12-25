import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { z } from "zod";
import { maxObservations, maxSourceBytes, observationSchema } from "./contract.js";

export async function readMetricsInput(path: string, limit = maxSourceBytes, preserveBom = false): Promise<string> {
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const metadata = await file.stat();
    if (!metadata.isFile() || metadata.size > limit) throw new Error("metrics input must be a bounded regular file");
    const buffer = Buffer.allocUnsafe(metadata.size + 1);
    let position = 0;
    while (position < buffer.length) {
      const { bytesRead } = await file.read(buffer, position, buffer.length - position);
      if (!bytesRead) break;
      position += bytesRead;
    }
    if (position !== metadata.size) throw new Error("metrics input changed size while being read");
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: preserveBom }).decode(buffer.subarray(0, position));
  } finally {
    await file.close();
  }
}

const inputDiagnostic = z.object({
  code: z.enum(["producer-diagnostic", "invalid-observation", "producer-identity-conflict"]),
  count: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
}).strict();
export type InputDiagnostic = z.infer<typeof inputDiagnostic>;

export function readBundle(text: string): { observations: unknown[]; diagnostics: InputDiagnostic[] } {
  const input: unknown = JSON.parse(text);
  const bundle = input && typeof input === "object" && "observations" in input ? input : null;
  const observations = bundle?.observations ?? (Array.isArray(input) ? input : [input]);
  if (bundle && (!("schemaVersion" in bundle) || bundle.schemaVersion !== 1)) throw new Error("unsupported metrics bundle version");
  if (!Array.isArray(observations) || observations.length > maxObservations) throw new Error("invalid metrics observation list");
  const notes = bundle && "diagnostics" in bundle ? bundle.diagnostics : [];
  return { observations, diagnostics: z.array(inputDiagnostic).max(3).parse(notes) };
}

export function combineInputDiagnostics(notes: InputDiagnostic[]): InputDiagnostic[] {
  const counts = new Map<InputDiagnostic["code"], number>();
  for (const { code, count } of notes) {
    counts.set(code, Math.min(Number.MAX_SAFE_INTEGER, (counts.get(code) ?? 0) + count));
  }
  return [...counts].sort(([a], [b]) => a.localeCompare(b)).map(([code, count]) => ({ code, count }));
}

export async function readBundles(paths: string[]) {
  if (!paths.length || paths.length > 16) throw new Error("select between one and sixteen input files");
  const observations: unknown[] = [];
  const diagnostics: InputDiagnostic[] = [];
  let remaining = maxSourceBytes, invalidRecords = 0, scanned = 0;
  for (const path of paths) {
    const source = await readMetricsInput(path, remaining, true);
    remaining -= Buffer.byteLength(source);
    const next = readBundle(source.replace(/^\uFEFF/, ""));
    scanned += next.observations.length;
    if (scanned > maxObservations) throw new Error("combined observation limit exceeded");
    for (const value of next.observations) {
      const record = observationSchema.safeParse(value);
      if (record.success) observations.push(record.data);
      else invalidRecords++;
    }
    diagnostics.push(...next.diagnostics);
  }
  if (invalidRecords) diagnostics.push({ code: "invalid-observation", count: invalidRecords });
  return { observations, diagnostics: combineInputDiagnostics(diagnostics) };
}




