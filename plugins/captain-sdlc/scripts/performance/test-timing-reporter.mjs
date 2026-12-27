import path from "node:path";

const interesting = new Set(["test:enqueue", "test:dequeue", "test:complete", "test:summary"]);

export default async function* timings(source) {
  for await (const { type, data } of source) {
    if (!interesting.has(type)) continue;
    yield JSON.stringify({
      type, at: performance.now(), epochMs: performance.timeOrigin + performance.now(),
      file: data.file && path.relative(process.cwd(), data.file),
      name: type === "test:summary" || path.isAbsolute(data.name ?? "") ? undefined : data.name,
      nesting: data.nesting, line: data.line, column: data.column,
      ms: data.details?.duration_ms ?? data.duration_ms, passed: data.details?.passed ?? data.success,
      skip: Boolean(data.skip), todo: Boolean(data.todo),
      cancelled: data.details?.error?.failureType === "cancelledByParent",
      counts: data.counts,
    }) + "\n";
  }
}
