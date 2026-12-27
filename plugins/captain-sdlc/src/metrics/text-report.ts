import type { aggregateMetrics } from "./aggregate.js";
import type { InputDiagnostic } from "./input.js";

type MetricsReport = ReturnType<typeof aggregateMetrics>;
type Task = MetricsReport["tasks"][number];
type TimelineEntry = Task["timeline"][number];
type Rollup = NonNullable<MetricsReport["rollups"][string]>[number];
type Workload = MetricsReport["verification"][number]["workload"];

const formatter = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });

function duration(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return "unavailable";
  if (ms < 1000) return formatter.format(ms) + " ms";
  if (ms < 60_000) return formatter.format(ms / 1000) + " s";
  if (ms < 3_600_000) return formatter.format(ms / 60_000) + " min";
  return formatter.format(ms / 3_600_000) + " h";
}

function display(value: string): string {
  const clean = value.replace(/[\p{Cc}\p{Cf}]/gu, " ");
  return clean.length > 110 ? clean.slice(0, 109) + "..." : clean;
}

function evidenceSuffix(ids: readonly string[]): string {
  const shown = ids.slice(0, 2).map(display);
  if (!shown.length) return "";
  if (ids.length > shown.length) shown.push("+" + (ids.length - shown.length));
  return " | evidence " + shown.join(", ");
}

function countsLabel(counts: { passed: number; failed: number; skipped: number; cancelled: number }): string {
  return `${counts.passed} passed, ${counts.failed} failed, ${counts.skipped} skipped, ${counts.cancelled} cancelled`;
}

function workloadLabel(workload: Workload): string {
  const scope = [workload.project, workload.taskType, workload.estimateBucket, workload.engine,
    workload.lane, workload.buildMode, workload.hardware].filter((value): value is string => value !== null);
  const producer = workload.producer.name + "@" + workload.producer.version;
  return [workload.repository, workload.revision, ...scope, producer].map(display).join(" / ");
}

function beyond(total: number, limit: number, noun: string): string[] {
  return total > limit ? [`  ${total - limit} more ${noun}. See JSON.`] : [];
}

function throughputRow(row: Rollup): string {
  return `  ${display(row.key)} | ${row.population} tasks, ${row.accepted} accepted, ${row.cancelled} cancelled, ${row.unfinished} unfinished | median qualifying lead ${duration(row.leadTime.medianMs)} (${row.leadTime.sampleCount}/${row.accepted} accepted timed)`;
}

function timelinePriority(entry: TimelineEntry): number {
  if (entry.kind === "task") return 0;
  if (entry.kind !== "span") return 4;
  if (entry.counts || entry.activity === "lifecycle" || entry.activity === "rework"
    || entry.activity === "tool-friction" || entry.activity === "waiting" || entry.activity === "human-attention") return 1;
  if (entry.timingRole === "envelope" || entry.activity === "build") return 2;
  return 3;
}

function timelineLine(entry: TimelineEntry): string {
  const identity = [entry.reference.runId, entry.reference.attemptId].map(display).join("/");
  const prefix = `    ${entry.timestamp ?? "time unavailable"} | ${identity}`;
  const authority = entry.evidence.authority ?? "unknown";
  const proof = ` | authority ${authority}, ${entry.confidence}${evidenceSuffix([entry.evidence.id])}`;
  if (entry.kind === "task") return `${prefix} | task record ${entry.outcome}${proof}`;
  if (entry.kind === "usage") return `${prefix} | usage observation ${display(entry.provider)}${proof}`;
  const details = [entry.testCase, entry.phase, entry.suite].filter((value): value is string => value !== undefined);
  const label = details.length ? details.map(display).join(" / ") : display(entry.reason);
  const elapsed = entry.confidence === "unavailable" ? undefined
    : entry.elapsedMs ?? (entry.timestamp && entry.end ? Date.parse(entry.end) - Date.parse(entry.timestamp) : undefined);
  const linkage = entry.dependsOn?.length
    ? " | depends on " + entry.dependsOn.slice(0, 2).map(display).join(", ") + (entry.dependsOn.length > 2 ? " ???" : "") : "";
  const counts = entry.counts ? " | runner cases " + countsLabel(entry.counts) : "";
  const resources = [
    entry.resources?.cpuMs === undefined ? "" : "CPU " + duration(entry.resources.cpuMs),
    entry.resources?.peakRssBytes === undefined ? "" : "peak RSS " + formatter.format(entry.resources.peakRssBytes) + " bytes",
  ].filter(Boolean);
  const resourceSuffix = resources.length ? " | " + resources.join(", ") : "";
  return `${prefix} | ${entry.activity} ${entry.outcome} ${label} | elapsed ${duration(elapsed)}${counts}${resourceSuffix}${linkage}${proof}`;
}

function taskLines(task: Task): string[] {
  const timelineLimit = 6;
  const selected = task.timeline.map((entry, index) => ({ index, entry, priority: timelinePriority(entry) }))
    .sort((a, b) => a.priority - b.priority || a.index - b.index).slice(0, timelineLimit).sort((a, b) => a.index - b.index);
  return [
    `  ${display(task.repository)} ${display(task.taskId ?? "unassociated")} | ${task.outcome} | ${task.attempts} attempts, ${task.retries} retries`,
    `    Lead ${duration(task.leadMs)} | active wall ${duration(task.activeWallMs)} | active process ${duration(task.processMs)} | overlapping activity ${duration(task.overlapMs)}`,
    `    Waiting overlapped by work ${duration(task.waitingOverlapWithWorkMs)} | blocked critical path ${duration(task.blockedCriticalPathMs)} | observed blocked dependency chain ${duration(task.observedBlockedDependencyChainMs)} | explicit human attention ${duration(task.explicitHumanMs)}`,
    `    Coverage ${task.observations} observations, ${task.unknownWallSpans} activity spans without wall intervals, ${task.unknownElapsedSpans} spans without duration`,
    ...Object.entries(task.activities).filter(([, timing]) => timing.observed).map(([activity, timing]) =>
      `    ${activity} | inclusive ${duration(timing.inclusiveMs)}, exclusive ${duration(timing.exclusiveMs)}, process ${duration(timing.processMs)} | ${timing.wallSamples}/${timing.observed} wall, ${timing.elapsedSamples}/${timing.observed} elapsed`),
    "    Selected timeline",
    ...selected.map(({ entry }) => timelineLine(entry)),
    ...beyond(task.timeline.length, timelineLimit, "timeline observations").map(line => "  " + line),
  ];
}

export function formatMetricsReport(report: MetricsReport & { inputDiagnostics?: InputDiagnostic[] }): string {
  const taskLimit = 5;
  const rollupLimit = 5;
  const detailLimit = 8;
  const outcomes = { accepted: 0, cancelled: 0, unfinished: 0 };
  const confidence = { exact: 0, derived: 0, estimated: 0, unavailable: 0 };
  for (const task of report.tasks) {
    outcomes[task.outcome]++;
    for (const entry of task.timeline) confidence[entry.confidence]++;
  }
  const lines = [
    "Engineering throughput",
    `${report.tasks.length} tasks, ${outcomes.accepted} accepted, ${outcomes.cancelled} cancelled, ${outcomes.unfinished} unfinished`,
    `${report.observationCount} observations, ${report.duplicates} ${report.duplicates === 1 ? "duplicate" : "duplicates"}, ${report.conflictedIdentities} conflicting identities`,
    `Confidence ${confidence.exact} exact, ${confidence.derived} derived, ${confidence.estimated} estimated, ${confidence.unavailable} unavailable | evidence association ${report.association}`,
  ];
  if (report.unverifiedTaskBoundaries) lines.push(report.unverifiedTaskBoundaries + " imported task boundaries lacked live receipt verification");
  if (report.unassociated.length) lines.push(report.unassociated.length + " workloads with no verified task association");
  if (report.inputDiagnostics?.length) {
    lines.push("Input diagnostics", ...report.inputDiagnostics.slice(0, detailLimit).map(value => "  " + value.code + " (" + value.count + ")"),
      ...beyond(report.inputDiagnostics.length, detailLimit, "input diagnostics"));
  }
  if (report.diagnostics.length) {
    lines.push("Data quality", ...report.diagnostics.slice(0, detailLimit).map(row =>
      `  ${display(row.code)} (${row.count})${evidenceSuffix(row.evidence)}`),
    ...beyond(report.diagnostics.length, detailLimit, "diagnostic categories"));
  }
  const rollupDimensions = {
    repository: "Repository throughput", approvedStartDayUtc: "Approved-start day (UTC)", milestone: "Milestone throughput",
  };
  for (const [key, title] of Object.entries(rollupDimensions)) {
    const rows = report.rollups[key] ?? [];
    if (!rows.length) continue;
    lines.push("", title, ...rows.slice(0, rollupLimit).map(throughputRow), ...beyond(rows.length, rollupLimit, "groups"));
  }

  lines.push("", "Task timing and acceptance");
  if (!report.tasks.length) lines.push("  No task observations.");
  for (const task of report.tasks.slice(0, taskLimit)) lines.push(...taskLines(task));
  lines.push(...beyond(report.tasks.length, taskLimit, "tasks"));

  lines.push("", "Ranked measured bottlenecks");
  if (!report.bottlenecks.length) lines.push("  No bottleneck observations.");
  for (const row of report.bottlenecks.slice(0, detailLimit)) {
    const share = row.cumulativeShareOfMeasuredBurden == null
      ? "unavailable" : formatter.format(100 * row.cumulativeShareOfMeasuredBurden) + "%";
    lines.push(
      `  ${row.activity} ${display(row.reason)} | ${row.recurrence} occurrences, ${row.retries} retries | measured process burden ${duration(row.timing.totalMs)} (${row.timing.sampleCount}/${row.recurrence} timed) | cumulative workload share ${share} | critical-path delay ${duration(row.criticalPathMs)}`,
      `    ${workloadLabel(row.workload)} | confidence ${row.confidence.join(", ")}${evidenceSuffix(row.evidence)}`,
    );
  }
  lines.push(...beyond(report.bottlenecks.length, detailLimit, "bottleneck groups"));

  lines.push("", "Build and verification timing");
  if (!report.verification.length) lines.push("  No build or verification observations.");
  for (const row of report.verification.slice(0, detailLimit)) {
    const label = [row.suite, row.testCase, row.phase].filter((value): value is string => value !== null).map(display).join(" / ");
    const { timing } = row;
    const tails = [timing.p95Ms === null ? "" : "p95 " + duration(timing.p95Ms),
      timing.p99Ms === null ? "" : "p99 " + duration(timing.p99Ms)].filter(Boolean);
    const summary = Object.entries(row.outcomes).map(([outcome, count]) => `${count} ${outcome}`).join(", ");
    lines.push(
      `  ${row.activity} ${label || row.timingRole} (${row.timingRole}) | ${timing.sampleCount}/${row.population} timed | ${["total " + duration(timing.totalMs), "median " + duration(timing.medianMs), "max " + duration(timing.maxMs), ...tails].join(", ")}`,
      `    ${workloadLabel(row.workload)} | ${summary}, ${row.retries} retries${evidenceSuffix(row.evidence)}`,
    );
  }
  lines.push(...beyond(report.verification.length, detailLimit, "verification groups"));

  lines.push("", "Provider token usage");
  if (!report.usage.length) lines.push("  Usage unavailable.");
  for (const row of report.usage.slice(0, detailLimit)) {
    const tokens = Object.entries(row.tokens).map(([field, sample]) => {
      const count = sample.tokens === null ? "unavailable" : formatter.format(sample.tokens) + " tokens";
      return `${field} ${count} (${sample.observed}/${row.observations} observed)${sample.overflow ? " [aggregate exceeds safe integer]" : ""}`;
    });
    lines.push(`  ${display(row.provider)} / ${display(row.model ?? "model unavailable")}${evidenceSuffix(row.evidence)}`,
      "    " + tokens.join(" | "));
  }
  lines.push(...beyond(report.usage.length, detailLimit, "provider groups"));
  lines.push("  Equivalent cost unavailable. Actual expense unavailable.");
  return lines.join("\n") + "\n";
}







