import { existsSync, globSync, renameSync, writeFileSync } from "node:fs";
import { open } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { run } from "node:test";
import { tap } from "node:test/reporters";
import { qualificationSnapshot } from "./windows-qualification-budget.mjs";

const pattern = "tests/*.test.ts";
const reportPath = "Temp/automation-scratch/package-test.tap";
// Windows 82573eb29bf34d1380cb20dce32337dcd4b681ab, 16 workers.
// Qualification report SHA-256 90657a90ed238cbc141681d83468048b919be4fc3183193b9c20117106efe15a
// Timing evidence only (two failures). Observed worker duration per file in ms.
// Review fixtures measured separately on Windows use conservative estimates
// for parallel Git, hook and npm startup until the next complete timing sample.
const durationMs = new Map([
  ["focused-node-ticket.test.ts", 58000],
  ["pre-release-plan.test.ts", 190000],
  ["scoped-receipts.test.ts", 78000],
  ["adapter-fluidity.test.ts", 10997],
  ["aith-task-evidence.test.ts", 250],
  ["authority-generation.test.ts", 1164],
  ["authority-read-only.test.ts", 4588],
  ["authorized-commit-recovery.test.ts", 32577],
  ["baseline-repair.test.ts", 40630],
  ["begin-diagnostics-capability.test.ts", 1037],
  ["begin-diagnostics-sdk-fixture.test.ts", 5735],
  ["begin-diagnostics-signed-fixture.test.ts", 11860],
  ["begin-diagnostics.test.ts", 281],
  ["bookkeeping-finalization.test.ts", 190334],
  ["bookkeeping-policy.test.ts", 147123],
  ["bootstrap-policy.test.ts", 28597],
  ["branch-lease-recovery-completed-owner.test.ts", 601569],
  ["branch-lease-recovery-failed-begin.test.ts", 265620],
  ["branch-lease-recovery-idle-failed-merge.test.ts", 346221],
  ["branch-lease-recovery-merge-owner.test.ts", 337597],
  ["branch-lease-recovery-superseded-merge.test.ts", 515742],
  ["branch-lease-recovery.test.ts", 313528],
  ["branch-merge-import.test.ts", 43483],
  ["branch-release.test.ts", 45368],
  ["capability-routing.test.ts", 241],
  ["captain-evidence-projection.test.ts", 368],
  ["changelog.test.ts", 76935],
  ["crash-session-continuity.test.ts", 77251],
  ["dependency-preparation.test.ts", 40891],
  ["documentation-hook.test.ts", 244],
  ["documentation-mcp.test.ts", 10209],
  ["documentation-scope.test.ts", 624734],
  ["draft-publication-binding.test.ts", 49424],
  ["draft-publication.test.ts", 1654],
  ["enforcement-boundary.test.ts", 6139],
  ["engineering-metrics.test.ts", 386],
  ["external-retirement-custody.test.ts", 12637],
  ["external-retirement-red.test.ts", 25475],
  ["external-retirement-startup.test.ts", 236940],
  ["failed-begin-cancellation-capability.test.ts", 1278],
  ["failed-begin-cancellation-race.test.ts", 226728],
  ["failed-begin-cancellation-sdk-fixture.test.ts", 24205],
  ["frozen-plan-edit.test.ts", 5296],
  ["git-lfs-checkout.test.ts", 42227],
  ["git-lfs-fastforward-directory-posix.test.ts", 393],
  ["git-lfs-fastforward-directory-publication.test.ts", 227212],
  ["git-lfs-fastforward-directory-recovery.test.ts", 754330],
  ["git-lfs-fastforward-integrity.test.ts", 274740],
  ["git-lfs-fastforward-metadata.test.ts", 14266],
  ["git-lfs-fastforward-planning.test.ts", 425271],
  ["git-lfs-fastforward-recovery-checkpoints.test.ts", 834271],
  ["git-lfs-fastforward-recovery.test.ts", 711708],
  ["git-lfs-fastforward-retirement-startup.test.ts", 543290],
  ["git-lfs-fastforward-retirement.test.ts", 74155],
  ["git-lfs-fastforward-target-state.test.ts", 588206],
  ["git-lfs-fastforward.test.ts", 318409],
  ["git-lfs-merge-publication.test.ts", 321718],
  ["git-lfs-merge-recovery-inputs.test.ts", 177168],
  ["git-lfs-merge-recovery.test.ts", 251673],
  ["git-lfs-merge.test.ts", 123580],
  ["git-lfs-stage.test.ts", 131617],
  ["git-paths.test.ts", 210],
  ["github-evidence-reader.test.ts", 348],
  ["github-host-transport.test.ts", 645],
  ["github-issue-publication.test.ts", 303],
  ["github-native-project.test.ts", 209],
  ["github-native-task-transport.test.ts", 257],
  ["governed-branch-commit.test.ts", 41109],
  ["guidance-routing.test.ts", 218],
  ["historical-merge.test.ts", 36025],
  ["historical-prep.test.ts", 217414],
  ["hitl-cycle.test.ts", 146873],
  ["hitl-hooks.test.ts", 5188],
  ["hook-controls.test.ts", 10518],
  ["hooks.test.ts", 41264],
  ["hosted-actions-collector.test.ts", 472],
  ["hosted-actions-discovery.test.ts", 948],
  ["hosted-actions-proposal.test.ts", 257],
  ["hosted-continuity.test.ts", 357],
  ["hosted-crash.test.ts", 6669],
  ["hosted-squash.test.ts", 68320],
  ["instruction-consent.test.ts", 37940],
  ["intent-idempotency.test.ts", 6637],
  ["intent.test.ts", 435],
  ["issue-progress-binding.test.ts", 2984],
  ["issue-progress-github.test.ts", 234],
  ["issue-progress.test.ts", 682],
  ["issue-publication-binding.test.ts", 502],
  ["issue-publication.test.ts", 2249],
  ["lfs-commit.test.ts", 12991],
  ["lfs-lifecycle.test.ts", 257407],
  ["lfs-primitives.test.ts", 1430],
  ["lfs-retirement-filter.test.ts", 896],
  ["lfs-security.test.ts", 100453],
  ["lfs-temporary-ownership.test.ts", 1029],
  ["lifecycle.test.ts", 1145957],
  ["low-clean-stop.test.ts", 610],
  ["manifest-stream-race.test.ts", 993],
  ["merge-diagnostics-transport.test.ts", 83621],
  ["merge-diagnostics.test.ts", 73515],
  ["merge-version.test.ts", 147324],
  ["merge-workflow-bookkeeping.test.ts", 629022],
  ["merge-workflow-governed.test.ts", 699009],
  ["merge-workflow-hosted.test.ts", 762649],
  ["merge-workflow-inputs.test.ts", 280336],
  ["merge-workflow-leases.test.ts", 586850],
  ["merge-workflow-ownership.test.ts", 291283],
  ["merge-workflow-retirement.test.ts", 530742],
  ["merge-workflow.test.ts", 604942],
  ["metadata-volume.test.ts", 361],
  ["metrics-captain-adapter.test.ts", 1084],
  ["metrics-capture.test.ts", 12137],
  ["metrics-checkpoint-observer.test.ts", 289],
  ["metrics-history.test.ts", 3425],
  ["metrics-portable.test.ts", 276],
  ["metrics-test-adapters.test.ts", 276],
  ["metrics-text-report.test.ts", 372],
  ["metrics-usage-adapters.test.ts", 651],
  ["native-issue-authorization.test.ts", 444],
  ["native-release-intent.test.ts", 75672],
  ["npm-qualification.test.ts", 105000],
  ["opencode.test.ts", 376],
  ["ordinary-retirement-startup.test.ts", 202659],
  ["ordinary-storage-assessment.test.ts", 21178],
  ["ordinary-storage-compaction.test.ts", 136758],
  ["output-retention.test.ts", 105292],
  ["package-test-runner.test.ts", 270],
  ["pending-work.test.ts", 22186],
  ["policy.test.ts", 282],
  ["prepared-commit-recovery.test.ts", 298962],
  ["project-membership-binding.test.ts", 486],
  ["project-membership-github.test.ts", 300],
  ["project-membership.test.ts", 723],
  ["proof-source-repair.test.ts", 312000],
  ["reconciliation-startup.test.ts", 6353],
  ["recovery-inventory.test.ts", 804],
  ["reference-archive.test.ts", 36808],
  ["release-activation.test.ts", 1378],
  ["repository-audit.test.ts", 83699],
  ["repository-native-lifecycle.test.ts", 27163],
  ["repository-native-lineage-binding.test.ts", 13586],
  ["repository-native-lineage.test.ts", 411],
  ["repository-native-policy.test.ts", 1510],
  ["repository-native-task.test.ts", 276],
  ["retained-storage-lifecycle.test.ts", 359609],
  ["run-consumer-compatibility.test.ts", 101036],
  ["run-validation.test.ts", 236],
  ["scope-freeze.test.ts", 31391],
  ["self-host-policy.test.ts", 29123],
  ["server.test.ts", 97263],
  ["storage-cleanup.test.ts", 460352],
  ["storage-cli.test.ts", 185781],
  ["supervisor-transport.test.ts", 16580],
  ["supervisor.test.ts", 2390],
  ["target-dirt.test.ts", 144426],
  ["task-discovery-size.test.ts", 940],
  ["task-evidence-archive.test.ts", 5816],
  ["task-evidence-binding.test.ts", 3048],
  ["task-evidence-budget.test.ts", 468],
  ["task-evidence-candidate.test.ts", 11001],
  ["task-evidence-capture.test.ts", 375],
  ["task-evidence-context.test.ts", 250],
  ["task-evidence-custody.test.ts", 376],
  ["task-evidence-git-publication.test.ts", 2905],
  ["task-evidence-github-transport.test.ts", 10841],
  ["task-evidence-integration.test.ts", 16651],
  ["task-evidence-recovery.test.ts", 382],
  ["task-evidence-selection.test.ts", 273],
  ["task-evidence.test.ts", 239],
  ["task-resume-discovery.test.ts", 1365],
  ["task-session-transport.test.ts", 17458],
  ["task-ticket-selector.test.ts", 78674],
  ["topic-ref-retirement.test.ts", 14325],
  ["transaction-inputs.test.ts", 2375],
  ["user-authorization.test.ts", 14945],
  ["user-request-hook.test.ts", 355000],
  ["user-request-integration.test.ts", 18435],
  ["user-request-order-integration.test.ts", 5298],
  ["user-request-source-integration.test.ts", 8401],
  ["user-request-source.test.ts", 7481],
  ["user-request.test.ts", 33624],
  ["windows-filesystem.test.ts", 3677],
  ["windows-native-ci.test.ts", 210],
  ["windows-package-test-order.test.ts", 7624],
  ["windows-qualification-budget.test.ts", 460],
  ["windows-qualification-runner.test.ts", 248],
  ["workspace.test.ts", 250248],
  ["worktree-cleanup-safety.test.ts", 162737],
  ["worktree-compaction.test.ts", 92005],
  ["worktree-storage.test.ts", 45251],
]);

const median = [...durationMs.values()].sort((a,b) => a-b)[Math.floor(durationMs.size / 2)];
export const weight = file => durationMs.get(path.basename(file)) ?? median;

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
    const state = { workers, totalFiles: files.length, snapshotAt: now,
      active: Array.from(active, ([file, startedAt]) => ({ file, startedAt, expectedMs: weight(file) })),
      pending: [...pending], pendingWeights: Object.fromEntries(Array.from(pending, file => [file, weight(file)])),
      completed, counts };
    const { estimatedRemainingMs, estimatedCriticalPath, overdueFiles } = qualificationSnapshot(state, now);
    const snapshot = JSON.stringify({ ...state, estimatedRemainingMs, estimatedCriticalPath, overdueFiles });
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
