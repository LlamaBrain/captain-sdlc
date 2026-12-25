import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, open, realpath } from "node:fs/promises";
import { constants } from "node:os";
import path from "node:path";
import { git, readOnlyWorktreeStatus, withReadOnlyGit } from "../workspace.js";
import { observationKey, observationSchema, type Activity, type MetricsReference, type Span } from "./contract.js";

export type CaptureMetricsOptions = {
  reference: MetricsReference;
  id: string;
  evidenceId: string;
  activity: Activity;
  reason: string;
  cwd: string;
  executable: string;
  args: string[];
  outputDirectory: string;
  tool?: string;
  timingRole?: Span["timingRole"];
  retry?: boolean;
  dependsOn?: string[];
};

const maxCaptureRecordBytes = 32 * 1024;

class CaptureUnavailable extends Error {}

async function exactCleanRevision(root: string, revision: string) {
  await withReadOnlyGit(async () => {
    const args = ["rev-parse", "--verify", "HEAD^{commit}"];
    if (await git(args, root) !== revision) throw new CaptureUnavailable("The checkout HEAD differs from the requested revision.");
    const { status, uninspected } = await readOnlyWorktreeStatus(root, false, "none");
    if (status || uninspected.length > 0) throw new CaptureUnavailable("The checkout has changes or unverified source paths.");
    if (await git(args, root) !== revision) throw new CaptureUnavailable("The checkout HEAD changed during inspection.");
  });
}

function inside(parent: string, candidate: string): boolean {
  const relative = path.relative(parent, candidate);
  return relative === "" || (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

async function destination(directory: string): Promise<string> {
  try {
    return await realpath(directory);
  } catch (error) {
    const parent = path.dirname(directory);
    if ((error as NodeJS.ErrnoException).code !== "ENOENT" || parent === directory) throw error;
    return path.join(await destination(parent), path.basename(directory));
  }
}

async function writeRecord(file: string, span: Span) {
  const serialized = `${JSON.stringify(observationSchema.parse(span))}\n`;
  if (Buffer.byteLength(serialized, "utf8") > maxCaptureRecordBytes) throw new CaptureUnavailable("The capture record exceeds 32 KiB.");
  const handle = await open(file, "wx", 0o600).catch((error) => {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      throw new CaptureUnavailable("The observation already exists. Use a new ID for a distinct invocation.");
    }
    throw error;
  });
  try {
    await handle.writeFile(serialized);
    await handle.sync();
  } finally {
    await handle.close();
  }
}

type ChildOutcome = { code: number; outcome: "completed" | "failed" | "interrupted" };

function startFailure(error: unknown): ChildOutcome {
  const missing = (error as NodeJS.ErrnoException).code === "ENOENT";
  console.error(missing ? "The capture command executable was not found." : "The capture command could not start.");
  return { code: missing ? 127 : 126, outcome: "failed" };
}

async function run(options: CaptureMetricsOptions): Promise<ChildOutcome> {
  try {
    const child = spawn(options.executable, options.args, { cwd: options.cwd, stdio: "inherit", shell: false, windowsHide: true });
    return await new Promise((resolve) => {
      let failedStart: ChildOutcome | undefined;
      let interrupted = false;
      function forwardSignal(signal: NodeJS.Signals) { interrupted = child.kill(signal) || interrupted; }
      process.on("SIGINT", forwardSignal);
      process.on("SIGTERM", forwardSignal);
      child.on("error", (error) => {
        if (child.pid === undefined) failedStart = startFailure(error);
      });
      child.once("close", (code, signal) => {
        process.off("SIGINT", forwardSignal);
        process.off("SIGTERM", forwardSignal);
        resolve(failedStart ?? (signal
          ? { code: 128 + constants.signals[signal], outcome: "interrupted" }
          : { code: code ?? 1, outcome: interrupted ? "interrupted" : code === 0 ? "completed" : "failed" }));
      });
    });
  } catch (error) {
    return startFailure(error);
  }
}

async function startCapture(options: CaptureMetricsOptions): Promise<{ root: string; terminalFile: string; span: Span }> {
  const { activity, reason, reference, id, evidenceId, tool, timingRole, retry, dependsOn } = options;
  const [root, gitDir, commonGitDir] = (await withReadOnlyGit(() => git([
    "rev-parse", "--path-format=absolute", "--show-toplevel", "--git-dir", "--git-common-dir",
  ], options.cwd))).split(/\r?\n/);
  if (![root, gitDir, commonGitDir].every((directory) => directory && path.isAbsolute(directory))) {
    throw new CaptureUnavailable("The worktree and Git directories could not be resolved.");
  }
  await exactCleanRevision(root, reference.revision);

  const span: Span = {
    schemaVersion: 1, kind: "span", activity, reason, reference, id, tool, timingRole, retry, dependsOn,
    producer: { name: "captain-metrics-capture", version: "1" }, confidence: "exact",
    evidence: { id: evidenceId, authority: "runner" }, outcome: "open",
  };
  const stem = createHash("sha256").update(observationKey(span)).digest("hex");
  const directory = await destination(path.resolve(options.cwd, options.outputDirectory));
  if (inside(gitDir, directory) || inside(commonGitDir, directory)) {
    throw new CaptureUnavailable("Choose a metrics output directory outside Git metadata.");
  }
  const startFile = path.join(directory, `${stem}.started.json`);
  const terminalFile = path.join(directory, `${stem}.completed.json`);
  if (inside(root, directory)) {
    try {
      const candidates = [startFile, terminalFile].map((file) => path.relative(root, file).split(path.sep).join("/"));
      const ignored = await withReadOnlyGit(() => git(["check-ignore", "--", ...candidates], root));
      if (ignored.split(/\r?\n/).length !== candidates.length) throw new Error("capture output is not entirely ignored");
    } catch {
      throw new CaptureUnavailable("Choose a Git-ignored output directory or a directory outside the worktree.");
    }
  }
  await mkdir(directory, { recursive: true, mode: 0o700 });
  if (path.relative(directory, await realpath(directory)) !== "") throw new CaptureUnavailable("The metrics output directory changed during capture setup.");
  span.timestamp = new Date().toISOString();
  await writeRecord(startFile, span);
  return { root, terminalFile, span };
}

function captureWarning(error: unknown, stage: "start" | "complete") {
  const detail = error instanceof CaptureUnavailable ? error.message
    : "The repository checks or local record write failed.";
  console.error(`Could not ${stage} the metrics capture. ${detail}`);
}

/** Run an explicitly selected executable and measure this invocation without retaining its arguments or output. */
export async function captureMetrics(options: CaptureMetricsOptions): Promise<number> {
  const started = await startCapture(options).catch((error) => { captureWarning(error, "start"); });
  const startedAt = new Date().toISOString();
  const monotonicStart = performance.now();
  const result = await run(options);
  const elapsedMs = performance.now() - monotonicStart;
  const end = new Date().toISOString();
  if (started) {
    try {
      await exactCleanRevision(started.root, options.reference.revision);
      const comparable = Date.parse(end) >= Date.parse(startedAt) && Date.parse(startedAt) >= Date.parse(started.span.timestamp!);
      const alignedEnd = comparable ? end : undefined;
      if (!alignedEnd) console.error("The wall clock moved backward during capture. Only monotonic elapsed time is available.");
      await writeRecord(started.terminalFile, { ...started.span, outcome: result.outcome, timestamp: startedAt, end: alignedEnd, elapsedMs,
        ...(comparable ? {} : { wallClock: "uncertain" }) });
    } catch (error) {
      captureWarning(error, "complete");
    }
  }
  return result.code;
}



