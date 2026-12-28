import { existsSync, globSync, renameSync, writeFileSync } from "node:fs";
import { open } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { run } from "node:test";
import { tap } from "node:test/reporters";

const pattern = "tests/*.test.ts";
const reportPath = "Temp/automation-scratch/package-test.tap";
// Windows 0.25.4, three workers, 67cb5cd24902fa9b45f66485a545b50eadae4294.
// TAP SHA-256 dd5b8ae1f77c4e87ea6479d0c001ef754c9122022d4fad507f96487e455d09a9
// Timing only (two failures). Sum of top-level durations per file in ms.
const durationMs = new Map([
  ["adapter-fluidity.test.ts", 7631],
  ["aith-task-evidence.test.ts", 7],
  ["authority-generation.test.ts", 182],
  ["authority-read-only.test.ts", 536],
  ["authorized-commit-recovery.test.ts", 22562],
  ["baseline-repair.test.ts", 11127],
  ["begin-diagnostics-capability.test.ts", 166],
  ["begin-diagnostics-sdk-fixture.test.ts", 2637],
  ["begin-diagnostics-signed-fixture.test.ts", 6249],
  ["begin-diagnostics.test.ts", 13],
  ["bookkeeping-finalization.test.ts", 136044],
  ["bookkeeping-policy.test.ts", 112247],
  ["bootstrap-policy.test.ts", 12510],
  ["branch-lease-recovery-completed-owner.test.ts", 336641],
  ["branch-lease-recovery-failed-begin.test.ts", 213428],
  ["branch-lease-recovery-idle-failed-merge.test.ts", 220936],
  ["branch-lease-recovery-merge-owner.test.ts", 251440],
  ["branch-lease-recovery-superseded-merge.test.ts", 270082],
  ["branch-lease-recovery.test.ts", 217317],
  ["branch-merge-import.test.ts", 35502],
  ["branch-release.test.ts", 27156],
  ["capability-routing.test.ts", 11],
  ["captain-evidence-projection.test.ts", 3],
  ["changelog.test.ts", 50263],
  ["crash-session-continuity.test.ts", 23546],
  ["dependency-preparation.test.ts", 22578],
  ["documentation-hook.test.ts", 1],
  ["documentation-mcp.test.ts", 7485],
  ["documentation-scope.test.ts", 282261],
  ["draft-publication-binding.test.ts", 44855],
  ["draft-publication.test.ts", 241],
  ["engineering-metrics.test.ts", 58],
  ["external-retirement-custody.test.ts", 10857],
  ["external-retirement-red.test.ts", 24963],
  ["external-retirement-startup.test.ts", 199598],
  ["failed-begin-cancellation-capability.test.ts", 154],
  ["failed-begin-cancellation-race.test.ts", 153392],
  ["failed-begin-cancellation-sdk-fixture.test.ts", 18071],
  ["frozen-plan-edit.test.ts", 1204],
  ["git-lfs-checkout.test.ts", 27408],
  ["git-lfs-fastforward-directory-posix.test.ts", 1],
  ["git-lfs-fastforward-directory-publication.test.ts", 177814],
  ["git-lfs-fastforward-directory-recovery.test.ts", 455982],
  ["git-lfs-fastforward-integrity.test.ts", 206113],
  ["git-lfs-fastforward-metadata.test.ts", 4527],
  ["git-lfs-fastforward-planning.test.ts", 261990],
  ["git-lfs-fastforward-recovery-checkpoints.test.ts", 520814],
  ["git-lfs-fastforward-recovery.test.ts", 384181],
  ["git-lfs-fastforward-retirement-startup.test.ts", 293168],
  ["git-lfs-fastforward-retirement.test.ts", 50525],
  ["git-lfs-fastforward-target-state.test.ts", 308942],
  ["git-lfs-fastforward.test.ts", 222598],
  ["git-lfs-merge-publication.test.ts", 235260],
  ["git-lfs-merge-recovery-inputs.test.ts", 129335],
  ["git-lfs-merge-recovery.test.ts", 172074],
  ["git-lfs-merge.test.ts", 81611],
  ["git-lfs-stage.test.ts", 80376],
  ["git-paths.test.ts", 2],
  ["github-evidence-reader.test.ts", 3],
  ["github-host-transport.test.ts", 340],
  ["github-issue-publication.test.ts", 3],
  ["github-native-project.test.ts", 5],
  ["github-native-task-transport.test.ts", 3],
  ["governed-branch-commit.test.ts", 23151],
  ["guidance-routing.test.ts", 2],
  ["historical-merge.test.ts", 26215],
  ["historical-prep.test.ts", 169863],
  ["hitl-cycle.test.ts", 41786],
  ["hitl-hooks.test.ts", 1120],
  ["hooks.test.ts", 17428],
  ["hosted-actions-collector.test.ts", 64],
  ["hosted-actions-discovery.test.ts", 352],
  ["hosted-actions-proposal.test.ts", 11],
  ["hosted-continuity.test.ts", 4],
  ["hosted-crash.test.ts", 2490],
  ["hosted-squash.test.ts", 41972],
  ["intent-idempotency.test.ts", 1714],
  ["intent.test.ts", 3],
  ["issue-progress-binding.test.ts", 1911],
  ["issue-progress-github.test.ts", 10],
  ["issue-progress.test.ts", 144],
  ["issue-publication-binding.test.ts", 8],
  ["issue-publication.test.ts", 305],
  ["lfs-commit.test.ts", 7705],
  ["lfs-lifecycle.test.ts", 205870],
  ["lfs-primitives.test.ts", 232],
  ["lfs-retirement-filter.test.ts", 266],
  ["lfs-security.test.ts", 68533],
  ["lfs-temporary-ownership.test.ts", 164],
  ["lifecycle.test.ts", 309822],
  ["low-clean-stop.test.ts", 214],
  ["manifest-stream-race.test.ts", 270],
  ["merge-diagnostics-transport.test.ts", 68290],
  ["merge-diagnostics.test.ts", 50026],
  ["merge-version.test.ts", 101591],
  ["merge-workflow-bookkeeping.test.ts", 335342],
  ["merge-workflow-governed.test.ts", 346216],
  ["merge-workflow-hosted.test.ts", 438010],
  ["merge-workflow-inputs.test.ts", 229003],
  ["merge-workflow-leases.test.ts", 316255],
  ["merge-workflow-ownership.test.ts", 226884],
  ["merge-workflow-retirement.test.ts", 269130],
  ["merge-workflow.test.ts", 319805],
  ["metadata-volume.test.ts", 0],
  ["metrics-captain-adapter.test.ts", 169],
  ["metrics-capture.test.ts", 5610],
  ["metrics-checkpoint-observer.test.ts", 9],
  ["metrics-history.test.ts", 810],
  ["metrics-portable.test.ts", 38],
  ["metrics-test-adapters.test.ts", 40],
  ["metrics-text-report.test.ts", 24],
  ["metrics-usage-adapters.test.ts", 188],
  ["native-issue-authorization.test.ts", 3],
  ["native-release-intent.test.ts", 19352],
  ["opencode.test.ts", 84],
  ["ordinary-retirement-startup.test.ts", 149402],
  ["ordinary-storage-assessment.test.ts", 16824],
  ["ordinary-storage-compaction.test.ts", 113857],
  ["output-retention.test.ts", 82310],
  ["package-test-runner.test.ts", 1],
  ["pending-work.test.ts", 12030],
  ["policy.test.ts", 8],
  ["prepared-commit-recovery.test.ts", 183154],
  ["project-membership-binding.test.ts", 8],
  ["project-membership-github.test.ts", 6],
  ["project-membership.test.ts", 116],
  ["proof-source-repair.test.ts", 94240],
  ["reconciliation-startup.test.ts", 2955],
  ["recovery-inventory.test.ts", 249],
  ["reference-archive.test.ts", 26887],
  ["release-activation.test.ts", 213],
  ["repository-audit.test.ts", 72471],
  ["repository-native-lifecycle.test.ts", 20989],
  ["repository-native-lineage-binding.test.ts", 4888],
  ["repository-native-lineage.test.ts", 10],
  ["repository-native-policy.test.ts", 537],
  ["repository-native-task.test.ts", 2],
  ["retained-storage-lifecycle.test.ts", 235243],
  ["run-consumer-compatibility.test.ts", 83948],
  ["run-validation.test.ts", 2],
  ["scope-freeze.test.ts", 5139],
  ["self-host-policy.test.ts", 22531],
  ["server.test.ts", 26638],
  ["storage-cleanup.test.ts", 281136],
  ["storage-cli.test.ts", 139864],
  ["supervisor-transport.test.ts", 9346],
  ["supervisor.test.ts", 378],
  ["target-dirt.test.ts", 115877],
  ["task-discovery-size.test.ts", 3],
  ["task-evidence-archive.test.ts", 1878],
  ["task-evidence-binding.test.ts", 996],
  ["task-evidence-budget.test.ts", 21],
  ["task-evidence-candidate.test.ts", 6176],
  ["task-evidence-capture.test.ts", 10],
  ["task-evidence-context.test.ts", 7],
  ["task-evidence-custody.test.ts", 97],
  ["task-evidence-git-publication.test.ts", 2700],
  ["task-evidence-github-transport.test.ts", 5094],
  ["task-evidence-integration.test.ts", 8364],
  ["task-evidence-recovery.test.ts", 14],
  ["task-evidence-selection.test.ts", 3],
  ["task-evidence.test.ts", 5],
  ["task-resume-discovery.test.ts", 115],
  ["task-session-transport.test.ts", 8417],
  ["task-ticket-selector.test.ts", 25463],
  ["topic-ref-retirement.test.ts", 8801],
  ["transaction-inputs.test.ts", 889],
  ["user-authorization.test.ts", 7232],
  ["user-request-hook.test.ts", 59319],
  ["user-request-integration.test.ts", 3797],
  ["user-request-order-integration.test.ts", 2506],
  ["user-request-source-integration.test.ts", 1070],
  ["user-request-source.test.ts", 3151],
  ["user-request.test.ts", 25747],
  ["windows-filesystem.test.ts", 1440],
  ["windows-native-ci.test.ts", 1],
  ["windows-package-test-order.test.ts", 1985],
  ["windows-qualification-runner.test.ts", 6],
  ["workspace.test.ts", 170152],
  ["worktree-cleanup-safety.test.ts", 115124],
  ["worktree-compaction.test.ts", 82067],
  ["worktree-storage.test.ts", 33629],
]);

const median = [...durationMs.values()].sort((a,b) => a-b)[Math.floor(durationMs.size / 2)];
const weight = file => durationMs.get(path.basename(file)) ?? median;

function discoverFiles() {
  return globSync(pattern).sort().sort((a, b) => weight(b) - weight(a));
}

// TAP and per-file summaries are emitted in presentation order, potentially
// minutes after a worker exits. The outer file dequeue and complete events
// reflect the actual worker lifecycle even when another file is still running.
function packageProgress(files, workers, progress) {
  const pending = new Set(files), active = new Map(), completed = [];
  const counts = { total: 0, passed: 0, failed: 0, skipped: 0, cancelled: 0, todo: 0 };
  let initial = true;
  function publish() {
    const now = Date.now();
    const loads = Array(workers).fill(0);
    let i = 0;
    for (const [file, startedAt] of active)
      loads[i++] = Math.max(0, weight(file) - (now - startedAt));
    for (const file of pending) loads[loads.indexOf(Math.min(...loads))] += weight(file);
    const snapshot = JSON.stringify({ workers, totalFiles: files.length, snapshotAt: now,
      active: Array.from(active, ([file, startedAt]) => ({ file, startedAt, expectedMs: weight(file) })),
      pending: [...pending], pendingWeights: Object.fromEntries(Array.from(pending, file => [file, weight(file)])),
      completed, counts, estimatedRemainingMs: Math.max(...loads) });
    const temporary = progress + "." + process.pid + ".tmp";
    writeFileSync(initial ? progress : temporary, snapshot + "\n", { flag: "wx" });
    if (!initial) renameSync(temporary, progress);
    initial = false;
  }
  publish();
  return {
    attach(events) {
      events.on("test:dequeue", ({ file, name, nesting }) => {
        if (nesting === 0 && pending.has(name) && file === path.resolve(name)) {
          pending.delete(name);
          active.set(name, Date.now());
          publish();
        }
      });
      events.on("test:complete", ({ file, name, nesting, details }) => {
        if (nesting === 0 && active.has(name) && file === path.resolve(name)) {
          active.delete(name);
          completed.push({ file: name, durationMs: details.duration_ms });
          publish();
        }
      });
      events.on("test:summary", ({ file, counts: result }) => {
        for (const field of Object.keys(counts)) {
          const value = result[field === "total" ? "tests" : field];
          counts[field] = file ? counts[field] + value : value;
        }
        publish();
      });
    },
    complete: () => completed.length === files.length,
  };
}

export async function runWindowsPackageTests(concurrency, progress) {
  const files = discoverFiles();
  if (!files.length) throw new Error(`No tests matched ${pattern}.`);
  if (progress && !path.isAbsolute(progress)) throw new Error("CAPTAIN_TEST_PROGRESS must be absolute");
  const monitor = progress && packageProgress(files, concurrency, progress);
  const cancelled = () => progress && existsSync(progress + ".cancel");
  if (cancelled()) throw new Error("Package qualification cancelled before launch");
  const destination = await open(reportPath, "w");
  const abort = new AbortController();
  const timer = progress && setInterval(() => { if (cancelled()) abort.abort(); }, 200);
  try {
    let summary;
    const events = run({ files, concurrency, execArgv: ["--import", "tsx"], signal: abort.signal });
    monitor?.attach(events);
    events.on("test:summary", result => {
      if (!result.file) summary = result;
    });
    const output = Readable.from(tap(events));
    const failOutput = error => output.destroy(error);
    process.stdout.once("error", failOutput);
    try {
      const save = pipeline(output, destination.createWriteStream());
      output.pipe(process.stdout, { end: false });
      await save;
    } finally {
      process.stdout.removeListener("error", failOutput);
    }
    if (abort.signal.aborted || cancelled()) throw new Error("Package qualification cancelled");
    if (!summary || (monitor && !monitor.complete())) throw new Error("Missing package test summary or file results");
    return summary.success && !summary.counts.failed && !summary.counts.cancelled ? 0 : 1;
  } catch (error) {
    abort.abort(error);
    throw error;
  } finally {
    clearInterval(timer);
    await destination.close();
  }
}
