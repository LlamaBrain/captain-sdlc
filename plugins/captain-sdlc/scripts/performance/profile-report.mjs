import { createHash } from "node:crypto";
import { readFile, readdir, rmdir, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

const compareMs = (a, b) => b.ms - a.ms;

function sharedMetadata(metadata) {
  if (!metadata) return undefined;
  const fields = ["revision", "inputs", "trackedDifferences", "git", "gitLfs", "node", "os", "platform", "arch",
    "processor", "logicalCpus", "workersAvailable", "ramBytes", "processEnabled", "detailEnabled", "traceEnabled",
    "timeoutMs", "elapsedMs", "exitCode", "startedAt", "endedAt", "stopReason", "launchError"];
  return Object.fromEntries(fields.filter(field => field in metadata).map(field => [field, metadata[field]]));
}

function sharedFile(file) {
  if (!file) return undefined;
  if (path.win32.isAbsolute(file) || path.posix.isAbsolute(file) || file.split(/[/\\]/).includes("..")) {
    return "external-file-" + createHash("sha256").update(file).digest("hex").slice(0, 12);
  }
  return file;
}

function sharedName(name) {
  if (!name) return undefined;
  if (/[\p{Cc}\p{Cf}\\]|:\s*\/\/|[A-Z]:[/\\]|(?:^|\s)\/\S+|(?:password|token|secret|authorization)\s*[:=]/iu.test(name)) {
    return "redacted-label-" + createHash("sha256").update(name).digest("hex").slice(0, 12);
  }
  return name;
}

export function balanceFiles(files, count) {
  if (!Number.isSafeInteger(count) || count < 1) throw new RangeError("Expected a positive worker count");
  const sorted = [...files].sort((a, b) => compareMs(a, b) || a.name.localeCompare(b.name));
  const buckets = Array.from({ length: count }, () => ({ ms: 0, files: [] }));
  for (const file of sorted) {
    const next = buckets.reduce((least, candidate) => candidate.ms < least.ms ? candidate : least);
    next.ms += file.ms;
    next.files.push(file.name);
  }
  return { count, serialFileFloorMs: sorted[0]?.ms ?? 0,
    estimatedWallMs: Math.max(...buckets.map(bucket => bucket.ms)), buckets };
}

function workerActivity(files) {
  const boundaries = files.flatMap(file => [[file.started, 1], [file.ended, -1]])
    .sort(([a, aChange], [b, bChange]) => a - b || aChange - bChange);
  if (boundaries.length === 0) return { peak: 0, wallMs: 0, busyWorkerMs: 0, timeByWorkers: {} };
  let active = 0;
  let peak = 0;
  let busyWorkerMs = 0;
  let last = boundaries[0][0];
  const timeByWorkers = {};
  for (const [at, change] of boundaries) {
    const elapsed = at - last;
    if (elapsed > 0) timeByWorkers[active] = (timeByWorkers[active] ?? 0) + elapsed;
    busyWorkerMs += active * elapsed;
    active += change;
    peak = Math.max(peak, active);
    last = at;
  }
  return { peak, wallMs: last - boundaries[0][0], busyWorkerMs, timeByWorkers };
}

function mergeOperations(rows = []) {
  const summed = new Map();
  for (const { operations } of rows) {
    for (const [name, values] of Object.entries(operations)) {
      const total = summed.get(name) ?? { name, count: 0, ms: 0 };
      total.count += values.count;
      total.ms += values.ms;
      summed.set(name, total);
    }
  }
  return [...summed.values()].sort(compareMs);
}

function summarizeResources(resources) {
  const counters = new Map();
  for (const sample of resources) {
    for (const [name, value] of Object.entries(sample.counters)) {
      if (!Number.isFinite(value)) continue;
      const isIdle = name.endsWith("% idle time");
      const measure = isIdle ? name.replace("% idle time", "busy %") : name;
      const series = counters.get(measure) ?? [];
      series.push(isIdle ? Math.min(100, Math.max(0, 100 - value)) : value);
      counters.set(measure, series);
    }
  }
  return Object.fromEntries([...counters].map(([name, series]) => {
    series.sort((a, b) => a - b);
    return [name, { samples: series.length, avg: series.reduce((sum, value) => sum + value, 0) / series.length,
      p95: series[Math.ceil(series.length * 0.95) - 1], max: series.at(-1) }];
  }));
}

function fileEnvelope(event) {
  return event.file && event.nesting === 0 && event.line === 1 && event.column === 1 &&
    (!event.name || event.name === event.file);
}

export function summarize({ events = [], processes = [], metadata, resources = [], gitLfs = [], fixture = [] }) {
  const fileStarts = new Map();
  const files = [];
  const cases = [];
  let totals;
  for (const event of events) {
    if (fileEnvelope(event)) {
      if (event.type === "test:dequeue") fileStarts.set(event.file, event.at);
      else if (event.type === "test:complete") {
        const started = fileStarts.get(event.file);
        files.push({ name: sharedFile(event.file), started: started ?? event.at - event.ms,
          ended: event.at, ms: event.ms, passed: event.passed });
      }
    } else if (event.type === "test:complete" && event.file) {
      cases.push({ name: sharedName(event.name), file: sharedFile(event.file),
        line: event.line, nesting: event.nesting, ms: event.ms,
        outcome: event.skip ? "skipped" : event.todo ? "todo" : event.cancelled ? "cancelled" :
          event.passed ? "passed" : "failed" });
    } else if (event.type === "test:summary" && !event.file) {
      totals = event.counts;
    }
  }
  const operations = mergeOperations([...processes, ...fixture]);
  const cpu = processes.reduce((total, sample) => total +
    (sample.usage.userCPUTime + sample.usage.systemCPUTime) / 1000, 0);
  const peakNodeRssKiB = Math.max(0, ...processes.map(sample => sample.usage.maxRSS));
  return {
    metadata: sharedMetadata(metadata), totals, files: files.sort(compareMs), cases: cases.sort(compareMs),
    workerActivity: workerActivity(files), rows: processes.length, nodeCpuMs: cpu, peakNodeRssKiB,
    operations, gitLfs: mergeOperations(gitLfs), resources, resourceSummary: summarizeResources(resources),
    projectedStaticShards: [1, 2, 4, 8, 12, 16].map(count => balanceFiles(files, count)),
  };
}

async function readOptional(file, readContents) {
  try {
    return readContents(await readFile(file, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return undefined;
    throw error;
  }
}

function fromLines(text) {
  const lines = text.split(/\r?\n/);
  // A stopped producer may leave an unfinished last line.
  if (lines.at(-1) !== "") lines.pop();
  return lines.filter(Boolean).map(line => JSON.parse(line));
}

async function traceFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true }).catch(error => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  return entries.filter(entry => entry.isFile() && /^\d{8}T\d{6}\.\d{6}Z-H[\da-f]+-P[\da-f]+$/i.test(entry.name))
    .map(entry => path.join(directory, entry.name));
}

async function readGitTrace(directory) {
  const results = [];
  const setups = new Map();
  for (const file of await traceFiles(directory)) {
    const input = await readFile(file, "utf8");
    const trace = fromLines(input);
    const repository = trace.find(event => event.event === "def_repo")?.worktree;
    const fixture = repository?.match(/(?:^|[/\\])(captain-lfs-ff-[^/\\]+)[/\\]/)?.[1];
    if (fixture) {
      const start = trace.find(event => event.event === "start");
      const finish = trace.find(event => event.event === "exit");
      const setup = setups.get(fixture) ?? {};
      if (start?.argv[1] === "init") setup.started = Date.parse(start.time);
      if (start?.argv[1] === "commit" && start.argv.includes("feat(test): update LFS fixture") && finish?.code === 0) {
        setup.ended = Date.parse(finish.time);
      }
      setups.set(fixture, setup);
    }
    const active = new Set();
    for (const { event, argv, child_id, sid, t_rel } of trace) {
      const key = JSON.stringify([sid, child_id]);
      if (event === "child_start" && argv?.some(arg => /(?:^|[/\\])git-lfs(?:\.exe)?(?: |$)/i.test(arg))) {
        active.add(key);
      } else if (event === "child_exit" && active.delete(key) && Number.isFinite(t_rel)) {
        results.push({ operations: { "git.trace2.git-lfs": { count: 1, ms: t_rel * 1000 } } });
      }
    }
  }
  const fixture = [...setups.values()].filter(setup => Number.isFinite(setup.started) &&
    Number.isFinite(setup.ended) && setup.ended >= setup.started);
  return { lfs: results, operations: { "fixture.setup-git-span": {
    count: fixture.length, ms: fixture.reduce((elapsed, setup) => elapsed + setup.ended - setup.started, 0),
  } } };
}

export async function sealGitTrace(output) {
  const trace = path.join(output, "git-trace2");
  try {
    const summary = await readGitTrace(trace);
    await writeFile(path.join(output, "git-summary.json"), JSON.stringify(summary, null, 2) + "\n", { flag: "wx" });
  } finally {
    for (const file of await traceFiles(trace)) await unlink(file);
    await rmdir(trace).catch(error => {
      if (error.code !== "ENOENT") throw error;
    });
  }
}

export async function readReport(directory) {
  const entries = await readdir(directory);
  const processes = await Promise.all(entries.filter(name => /^process-.*[.]json$/.test(name))
    .map(name => readOptional(path.join(directory, name), JSON.parse)));
  const git = await readOptional(path.join(directory, "git-summary.json"), JSON.parse)
    ?? await readGitTrace(path.join(directory, "git-trace2"));
  return summarize({
    processes, events: await readOptional(path.join(directory, "tests.ndjson"), fromLines),
    metadata: await readOptional(path.join(directory, "run.json"), JSON.parse),
    resources: await readOptional(path.join(directory, "resources.ndjson"), fromLines),
    gitLfs: git.lfs, fixture: git.operations["fixture.setup-git-span"].count > 0 ? [{ operations: git.operations }] : [],
  });
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  console.log(JSON.stringify(await readReport(path.resolve(process.argv[2])), null, 2));
}
