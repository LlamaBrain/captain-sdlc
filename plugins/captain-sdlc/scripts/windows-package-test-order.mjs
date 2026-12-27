import { globSync } from "node:fs";
import { open } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { run } from "node:test";
import { tap } from "node:test/reporters";

const pattern = "tests/*.test.ts";
const reportPath = "Temp/automation-scratch/package-test.tap";
// First green native Windows candidate, 12 stock Node test workers.
// Source 4329dd26050815b1501cd8e640b92e0e6412a732
// TAP SHA-256 bead100c0d9e012a538cf9658bf1b8c41060916e897e0ec73e5cfc64010696a6
// Each file weight sums its runnable top-level test durations in milliseconds.
const durationMs = new Map([
  ["adapter-fluidity.test.ts", 11353],
  ["aith-task-evidence.test.ts", 10],
  ["authority-generation.test.ts", 981],
  ["authority-read-only.test.ts", 2878],
  ["authorized-commit-recovery.test.ts", 25114],
  ["baseline-repair.test.ts", 27057],
  ["begin-diagnostics-capability.test.ts", 261],
  ["begin-diagnostics-sdk-fixture.test.ts", 5186],
  ["begin-diagnostics-signed-fixture.test.ts", 8249],
  ["begin-diagnostics.test.ts", 16],
  ["bookkeeping-finalization.test.ts", 151582],
  ["bookkeeping-policy.test.ts", 98288],
  ["branch-lease-recovery-completed-owner.test.ts", 446946],
  ["branch-lease-recovery-failed-begin.test.ts", 237332],
  ["branch-lease-recovery-idle-failed-merge.test.ts", 304737],
  ["branch-lease-recovery-merge-owner.test.ts", 297892],
  ["branch-lease-recovery-superseded-merge.test.ts", 364678],
  ["branch-lease-recovery.test.ts", 263740],
  ["branch-merge-import.test.ts", 31978],
  ["branch-release.test.ts", 30796],
  ["captain-evidence-projection.test.ts", 4],
  ["changelog.test.ts", 49661],
  ["crash-session-continuity.test.ts", 44248],
  ["documentation-hook.test.ts", 2],
  ["documentation-mcp.test.ts", 9602],
  ["documentation-scope.test.ts", 360191],
  ["draft-publication-binding.test.ts", 42459],
  ["draft-publication.test.ts", 1729],
  ["engineering-metrics.test.ts", 85],
  ["external-retirement-custody.test.ts", 16567],
  ["external-retirement-red.test.ts", 23706],
  ["external-retirement-startup.test.ts", 227041],
  ["failed-begin-cancellation-capability.test.ts", 273],
  ["failed-begin-cancellation-race.test.ts", 167240],
  ["failed-begin-cancellation-sdk-fixture.test.ts", 22554],
  ["frozen-plan-edit.test.ts", 2488],
  ["git-lfs-checkout.test.ts", 31743],
  ["git-lfs-fastforward-directory-publication.test.ts", 206205],
  ["git-lfs-fastforward-directory-recovery.test.ts", 528914],
  ["git-lfs-fastforward-integrity.test.ts", 237972],
  ["git-lfs-fastforward-metadata.test.ts", 7834],
  ["git-lfs-fastforward-planning.test.ts", 301808],
  ["git-lfs-fastforward-recovery-checkpoints.test.ts", 608523],
  ["git-lfs-fastforward-recovery.test.ts", 488890],
  ["git-lfs-fastforward-retirement-startup.test.ts", 366012],
  ["git-lfs-fastforward-retirement.test.ts", 49267],
  ["git-lfs-fastforward-target-state.test.ts", 389968],
  ["git-lfs-fastforward.test.ts", 245788],
  ["git-lfs-merge-publication.test.ts", 234152],
  ["git-lfs-merge-recovery-inputs.test.ts", 132024],
  ["git-lfs-merge-recovery.test.ts", 176155],
  ["git-lfs-merge.test.ts", 84460],
  ["git-lfs-stage.test.ts", 58586],
  ["git-paths.test.ts", 2],
  ["github-evidence-reader.test.ts", 4],
  ["github-host-transport.test.ts", 354],
  ["github-issue-publication.test.ts", 5],
  ["github-native-project.test.ts", 7],
  ["github-native-task-transport.test.ts", 4],
  ["governed-branch-commit.test.ts", 21862],
  ["historical-prep.test.ts", 178267],
  ["hitl-cycle.test.ts", 19251],
  ["hitl-hooks.test.ts", 3628],
  ["hooks.test.ts", 17084],
  ["hosted-continuity.test.ts", 5],
  ["hosted-crash.test.ts", 3487],
  ["hosted-squash.test.ts", 33455],
  ["intent-idempotency.test.ts", 2503],
  ["intent.test.ts", 3],
  ["issue-progress-binding.test.ts", 3113],
  ["issue-progress-github.test.ts", 10],
  ["issue-progress.test.ts", 768],
  ["issue-publication-binding.test.ts", 15],
  ["issue-publication.test.ts", 1985],
  ["lfs-commit.test.ts", 10385],
  ["lfs-lifecycle.test.ts", 208190],
  ["lfs-primitives.test.ts", 660],
  ["lfs-retirement-filter.test.ts", 358],
  ["lfs-security.test.ts", 57128],
  ["lfs-temporary-ownership.test.ts", 356],
  ["lifecycle.test.ts", 60934],
  ["low-clean-stop.test.ts", 310],
  ["manifest-stream-race.test.ts", 367],
  ["merge-diagnostics-transport.test.ts", 71175],
  ["merge-diagnostics.test.ts", 45432],
  ["merge-version.test.ts", 92775],
  ["merge-workflow-bookkeeping.test.ts", 432457],
  ["merge-workflow-governed.test.ts", 455107],
  ["merge-workflow-hosted.test.ts", 506859],
  ["merge-workflow-inputs.test.ts", 248067],
  ["merge-workflow-leases.test.ts", 413607],
  ["merge-workflow-ownership.test.ts", 246079],
  ["merge-workflow-retirement.test.ts", 357500],
  ["merge-workflow.test.ts", 420036],
  ["metrics-captain-adapter.test.ts", 721],
  ["metrics-capture.test.ts", 6244],
  ["metrics-checkpoint-observer.test.ts", 8],
  ["metrics-history.test.ts", 1201],
  ["metrics-portable.test.ts", 46],
  ["metrics-test-adapters.test.ts", 53],
  ["metrics-text-report.test.ts", 35],
  ["metrics-usage-adapters.test.ts", 272],
  ["native-issue-authorization.test.ts", 3],
  ["native-release-intent.test.ts", 15653],
  ["opencode.test.ts", 124],
  ["ordinary-retirement-startup.test.ts", 157215],
  ["ordinary-storage-assessment.test.ts", 18972],
  ["ordinary-storage-compaction.test.ts", 127928],
  ["output-retention.test.ts", 61612],
  ["package-test-runner.test.ts", 2],
  ["pending-work.test.ts", 17836],
  ["policy.test.ts", 6],
  ["prepared-commit-recovery.test.ts", 204120],
  ["project-membership-binding.test.ts", 11],
  ["project-membership-github.test.ts", 7],
  ["project-membership.test.ts", 338],
  ["proof-source-repair.test.ts", 62686],
  ["reconciliation-startup.test.ts", 4535],
  ["recovery-inventory.test.ts", 396],
  ["reference-archive.test.ts", 20934],
  ["repository-audit.test.ts", 78641],
  ["repository-native-lifecycle.test.ts", 22805],
  ["repository-native-lineage-binding.test.ts", 6928],
  ["repository-native-lineage.test.ts", 19],
  ["repository-native-policy.test.ts", 735],
  ["repository-native-task.test.ts", 3],
  ["retained-storage-lifecycle.test.ts", 226043],
  ["run-consumer-compatibility.test.ts", 88795],
  ["run-validation.test.ts", 2],
  ["scope-freeze.test.ts", 11664],
  ["self-host-policy.test.ts", 18221],
  ["server.test.ts", 47642],
  ["storage-cleanup.test.ts", 248025],
  ["storage-cli.test.ts", 144424],
  ["target-dirt.test.ts", 115131],
  ["task-discovery-size.test.ts", 3],
  ["task-evidence-archive.test.ts", 2558],
  ["task-evidence-binding.test.ts", 1299],
  ["task-evidence-budget.test.ts", 32],
  ["task-evidence-candidate.test.ts", 5900],
  ["task-evidence-capture.test.ts", 16],
  ["task-evidence-context.test.ts", 11],
  ["task-evidence-custody.test.ts", 205],
  ["task-evidence-git-publication.test.ts", 2222],
  ["task-evidence-github-transport.test.ts", 6317],
  ["task-evidence-integration.test.ts", 13255],
  ["task-evidence-recovery.test.ts", 21],
  ["task-evidence-selection.test.ts", 3],
  ["task-evidence.test.ts", 6],
  ["task-resume-discovery.test.ts", 167],
  ["task-session-transport.test.ts", 12584],
  ["task-ticket-selector.test.ts", 39471],
  ["topic-ref-retirement.test.ts", 11111],
  ["transaction-inputs.test.ts", 1167],
  ["user-authorization.test.ts", 9979],
  ["user-request-hook.test.ts", 42116],
  ["user-request-integration.test.ts", 6832],
  ["user-request-order-integration.test.ts", 4866],
  ["user-request-source-integration.test.ts", 1556],
  ["user-request-source.test.ts", 4927],
  ["user-request.test.ts", 19548],
  ["windows-filesystem.test.ts", 2131],
  ["windows-native-ci.test.ts", 1],
  ["windows-qualification-runner.test.ts", 7],
  ["workspace.test.ts", 105649],
  ["worktree-cleanup-safety.test.ts", 79075],
  ["worktree-compaction.test.ts", 63590],
  ["worktree-storage.test.ts", 29533],
]);

function discoverFiles() {
  return globSync(pattern).sort().sort((a, b) =>
    (durationMs.get(path.basename(b)) ?? 0) - (durationMs.get(path.basename(a)) ?? 0));
}

export async function runWindowsPackageTests(concurrency) {
  const files = discoverFiles();
  if (!files.length) throw new Error(`No tests matched ${pattern}.`);
  const destination = await open(reportPath, "w");
  const abort = new AbortController();
  try {
    let summary;
    const events = run({ files, concurrency, execArgv: ["--import", "tsx"], signal: abort.signal });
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
    if (!summary) throw new Error("The package test runner did not emit a final summary.");
    return summary.success && !summary.counts.failed && !summary.counts.cancelled ? 0 : 1;
  } catch (error) {
    abort.abort(error);
    throw error;
  } finally {
    await destination.close();
  }
}
