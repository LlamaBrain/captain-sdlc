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
// Windows 1dced65180a66915d5e04964806a989aaa01d055, 16 workers.
// Retained failed run, timing only. Report SHA-256 3ccd8ee062e6f2e859611939da29302ef97ff34e54d94230087adf70f4c491e2
const durationMs = new Map([
  ["adapter-fluidity.test.ts", 25115],
  ["aith-task-evidence.test.ts", 407],
  ["authority-generation.test.ts", 1556],
  ["authority-read-only.test.ts", 1385],
  ["authorized-commit-recovery.test.ts", 32853],
  ["baseline-repair.test.ts", 82656],
  ["begin-diagnostics-capability.test.ts", 1121],
  ["begin-diagnostics-sdk-fixture.test.ts", 5277],
  ["begin-diagnostics-signed-fixture.test.ts", 12625],
  ["begin-diagnostics.test.ts", 253],
  ["bookkeeping-finalization.test.ts", 257773],
  ["bookkeeping-policy.test.ts", 178154],
  ["bootstrap-policy.test.ts", 38008],
  ["branch-lease-recovery-completed-owner.test.ts", 625797],
  ["branch-lease-recovery-failed-begin.test.ts", 331910],
  ["branch-lease-recovery-idle-failed-merge.test.ts", 435273],
  ["branch-lease-recovery-merge-owner.test.ts", 381865],
  ["branch-lease-recovery-superseded-merge.test.ts", 511306],
  ["branch-lease-recovery.test.ts", 333915],
  ["branch-merge-import.test.ts", 41322],
  ["branch-release.test.ts", 41730],
  ["capability-routing.test.ts", 277],
  ["captain-evidence-projection.test.ts", 359],
  ["changelog.test.ts", 77101],
  ["crash-session-continuity.test.ts", 70092],
  ["dependency-preparation.test.ts", 46036],
  ["documentation-hook.test.ts", 288],
  ["documentation-mcp.test.ts", 16771],
  ["documentation-scope.test.ts", 631261],
  ["draft-publication-binding.test.ts", 51562],
  ["draft-publication.test.ts", 2907],
  ["enforcement-boundary.test.ts", 12277],
  ["engineering-metrics.test.ts", 343],
  ["external-retirement-custody.test.ts", 24924],
  ["external-retirement-red.test.ts", 29722],
  ["external-retirement-startup.test.ts", 354872],
  ["failed-begin-cancellation-capability.test.ts", 1431],
  ["failed-begin-cancellation-race.test.ts", 291574],
  ["failed-begin-cancellation-sdk-fixture.test.ts", 29484],
  ["focused-node-ticket.test.ts", 23391],
  ["frozen-plan-edit.test.ts", 11498],
  ["git-lfs-checkout.test.ts", 47882],
  ["git-lfs-fastforward-directory-posix.test.ts", 475],
  ["git-lfs-fastforward-directory-publication.test.ts", 336880],
  ["git-lfs-fastforward-directory-recovery.test.ts", 774116],
  ["git-lfs-fastforward-integrity.test.ts", 370324],
  ["git-lfs-fastforward-metadata.test.ts", 25992],
  ["git-lfs-fastforward-planning.test.ts", 480246],
  ["git-lfs-fastforward-recovery-checkpoints.test.ts", 883705],
  ["git-lfs-fastforward-recovery.test.ts", 735141],
  ["git-lfs-fastforward-retirement-startup.test.ts", 561367],
  ["git-lfs-fastforward-retirement.test.ts", 79753],
  ["git-lfs-fastforward-target-state.test.ts", 588679],
  ["git-lfs-fastforward.test.ts", 380721],
  ["git-lfs-merge-publication.test.ts", 371751],
  ["git-lfs-merge-recovery-inputs.test.ts", 227199],
  ["git-lfs-merge-recovery.test.ts", 340333],
  ["git-lfs-merge.test.ts", 123272],
  ["git-lfs-stage.test.ts", 128531],
  ["git-paths.test.ts", 220],
  ["github-evidence-reader.test.ts", 207],
  ["github-host-transport.test.ts", 584],
  ["github-issue-publication.test.ts", 205],
  ["github-native-project.test.ts", 150],
  ["github-native-task-transport.test.ts", 303],
  ["governed-branch-commit.test.ts", 38587],
  ["guidance-routing.test.ts", 237],
  ["historical-merge.test.ts", 61577],
  ["historical-prep.test.ts", 324825],
  ["hitl-cycle.test.ts", 223559],
  ["hitl-hooks.test.ts", 6470],
  ["hook-controls.test.ts", 17865],
  ["hooks.test.ts", 57721],
  ["hosted-actions-collector.test.ts", 304],
  ["hosted-actions-discovery.test.ts", 761],
  ["hosted-actions-proposal.test.ts", 283],
  ["hosted-continuity.test.ts", 413],
  ["hosted-crash.test.ts", 9489],
  ["hosted-squash.test.ts", 55983],
  ["instruction-consent.test.ts", 77216],
  ["instruction-veto.test.ts", 11808],
  ["intent-idempotency.test.ts", 7033],
  ["intent.test.ts", 413],
  ["issue-progress-binding.test.ts", 4174],
  ["issue-progress-github.test.ts", 247],
  ["issue-progress.test.ts", 1471],
  ["issue-publication-binding.test.ts", 407],
  ["issue-publication.test.ts", 3715],
  ["lfs-commit.test.ts", 24869],
  ["lfs-lifecycle.test.ts", 359375],
  ["lfs-primitives.test.ts", 1459],
  ["lfs-retirement-filter.test.ts", 684],
  ["lfs-security.test.ts", 97897],
  ["lfs-temporary-ownership.test.ts", 3502],
  ["lifecycle.test.ts", 1437670],
  ["low-clean-stop.test.ts", 2574],
  ["manifest-stream-race.test.ts", 3394],
  ["merge-diagnostics-transport.test.ts", 101912],
  ["merge-diagnostics.test.ts", 65558],
  ["merge-version.test.ts", 169925],
  ["merge-workflow-bookkeeping.test.ts", 660082],
  ["merge-workflow-governed.test.ts", 778740],
  ["merge-workflow-hosted.test.ts", 824355],
  ["merge-workflow-inputs.test.ts", 383565],
  ["merge-workflow-leases.test.ts", 605037],
  ["merge-workflow-ownership.test.ts", 384662],
  ["merge-workflow-retirement.test.ts", 526417],
  ["merge-workflow.test.ts", 627871],
  ["metadata-volume.test.ts", 472],
  ["metrics-captain-adapter.test.ts", 1683],
  ["metrics-capture.test.ts", 17011],
  ["metrics-checkpoint-observer.test.ts", 248],
  ["metrics-history.test.ts", 5703],
  ["metrics-portable.test.ts", 377],
  ["metrics-test-adapters.test.ts", 309],
  ["metrics-text-report.test.ts", 301],
  ["metrics-usage-adapters.test.ts", 531],
  ["native-issue-authorization.test.ts", 382],
  ["native-release-intent.test.ts", 148252],
  ["npm-qualification.test.ts", 96226],
  ["opencode.test.ts", 489],
  ["ordinary-retirement-startup.test.ts", 286046],
  ["ordinary-storage-assessment.test.ts", 41214],
  ["ordinary-storage-compaction.test.ts", 188296],
  ["output-retention.test.ts", 109405],
  ["package-test-runner.test.ts", 284],
  ["pending-work.test.ts", 33469],
  ["policy.test.ts", 227],
  ["pre-release-plan.test.ts", 159499],
  ["prepared-commit-recovery.test.ts", 375426],
  ["project-membership-binding.test.ts", 367],
  ["project-membership-github.test.ts", 271],
  ["project-membership.test.ts", 821],
  ["proof-source-repair.test.ts", 445903],
  ["reconciliation-startup.test.ts", 10634],
  ["recovery-inventory.test.ts", 3029],
  ["reference-archive.test.ts", 29772],
  ["release-activation.test.ts", 2309],
  ["repository-audit.test.ts", 107160],
  ["repository-native-lifecycle.test.ts", 36002],
  ["repository-native-lineage-binding.test.ts", 25896],
  ["repository-native-lineage.test.ts", 447],
  ["repository-native-policy.test.ts", 1486],
  ["repository-native-task.test.ts", 271],
  ["retained-storage-lifecycle.test.ts", 394587],
  ["run-consumer-compatibility.test.ts", 114159],
  ["run-validation.test.ts", 225],
  ["scope-freeze.test.ts", 62661],
  ["scoped-receipts.test.ts", 23949],
  ["self-host-policy.test.ts", 31766],
  ["server.test.ts", 109147],
  ["signed-windows-proof.test.ts", 749],
  ["storage-cleanup.test.ts", 452515],
  ["storage-cli.test.ts", 237016],
  ["supervisor-transport.test.ts", 43574],
  ["supervisor.test.ts", 3963],
  ["target-dirt.test.ts", 164358],
  ["task-discovery-size.test.ts", 1115],
  ["task-evidence-archive.test.ts", 6685],
  ["task-evidence-binding.test.ts", 3927],
  ["task-evidence-budget.test.ts", 267],
  ["task-evidence-candidate.test.ts", 16311],
  ["task-evidence-capture.test.ts", 277],
  ["task-evidence-context.test.ts", 391],
  ["task-evidence-custody.test.ts", 804],
  ["task-evidence-git-publication.test.ts", 4156],
  ["task-evidence-github-transport.test.ts", 18351],
  ["task-evidence-integration.test.ts", 40145],
  ["task-evidence-recovery.test.ts", 459],
  ["task-evidence-selection.test.ts", 253],
  ["task-evidence.test.ts", 257],
  ["task-resume-discovery.test.ts", 1448],
  ["task-session-transport.test.ts", 38433],
  ["task-ticket-selector.test.ts", 115238],
  ["topic-ref-retirement.test.ts", 36825],
  ["transaction-inputs.test.ts", 2477],
  ["user-authorization.test.ts", 33118],
  ["user-request-hook.test.ts", 225361],
  ["user-request-integration.test.ts", 36981],
  ["user-request-order-integration.test.ts", 9726],
  ["user-request-source-integration.test.ts", 15807],
  ["user-request-source.test.ts", 15164],
  ["user-request.test.ts", 31661],
  ["windows-filesystem.test.ts", 2534],
  ["windows-native-ci.test.ts", 226],
  ["windows-package-test-order.test.ts", 9230],
  ["windows-qualification-budget.test.ts", 578],
  ["windows-qualification-runner.test.ts", 297],
  ["workspace.test.ts", 282198],
  ["worktree-cleanup-safety.test.ts", 180924],
  ["worktree-compaction.test.ts", 106911],
  ["worktree-storage.test.ts", 44475],
]);
export const measuredFiles = Object.freeze([...durationMs.keys()]);

const median = [...durationMs.values()].sort((a,b) => a-b)[Math.floor(durationMs.size / 2)];
export const weight = file => durationMs.get(path.basename(file)) ?? median;

export function orderFiles(files, concurrency) {
  const ordered = [...files].sort().sort((a, b) => weight(b) - weight(a));
  const index = ordered.findIndex(file => path.basename(file) === "failed-begin-cancellation-race.test.ts");
  if (index < 0 || concurrency === 1) return ordered;

  // This file's ninth test does a full Begin/prove/recovery round trip under
  // a 45 s deadline. Start the file alongside the short tail so the heavy Git
  // workers can drain during its preceding cases. Keep the true progress weight.
  const [race] = ordered.splice(index, 1);
  let remaining = concurrency * 30_000, insert = ordered.length;
  while (insert > 0) {
    const cost = weight(ordered[insert - 1]);
    if (cost > 30_000 || cost > remaining) break;
    remaining -= cost;
    insert--;
  }
  ordered.splice(insert, 0, race);
  return ordered;
}

// Windows readers can briefly deny FILE_SHARE_DELETE. Retry the atomic rename
// of the same exclusive staging file, never expose partially written JSON or
// reorder worker events. Bound the wait to 75 ms even under a persistent lock.
function publishSnapshot(staged, progress) {
  for (let delay = 5; ; delay *= 2) {
    try { return renameSync(staged, progress); }
    catch (error) {
      if (process.platform !== "win32" || !["EPERM", "EBUSY", "EACCES"].includes(error.code) || delay > 40)
        throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delay);
    }
  }
}

// TAP and per-file summaries are emitted in presentation order, potentially
// minutes after a worker exits. The outer file dequeue and complete events
// reflect the actual worker lifecycle even when another file is still running.
function packageProgress(files, workers, progress, binding) {
  const pending = new Set(files), active = new Map(), completed = [];
  const counts = { total: 0, passed: 0, failed: 0, skipped: 0, cancelled: 0, todo: 0 };
  let initial = true;
  function publish() {
    const now = Date.now();
    const state = { ...binding, workers, totalFiles: files.length, snapshotAt: now,
      active: Array.from(active, ([file, startedAt]) => ({ file, startedAt, expectedMs: weight(file) })),
      pending: [...pending], pendingWeights: Object.fromEntries(Array.from(pending, file => [file, weight(file)])),
      completed, counts };
    const { estimatedRemainingMs, estimatedCriticalPath, overdueFiles } = qualificationSnapshot(state, now);
    const snapshot = JSON.stringify({ ...state, estimatedRemainingMs, estimatedCriticalPath, overdueFiles });
    const temporary = progress + "." + process.pid + ".tmp";
    writeFileSync(initial ? progress : temporary, snapshot + "\n", { flag: "wx" });
    if (!initial) publishSnapshot(temporary, progress);
    initial = false;
  }
  publish();
  return {
    attach(events, onFailure) {
      // A throw from a node:test listener can strand the worker whose exit is
      // being reported. Return to the test runner before cancelling its peers.
      let failed = false;
      function update() {
        if (failed) return;
        try { publish(); }
        catch (error) { failed = true; onFailure(error); }
      }
      events.on("test:dequeue", ({ file, name, nesting }) => {
        if (nesting === 0 && pending.has(name) && file === path.resolve(name)) {
          pending.delete(name);
          active.set(name, Date.now());
          update();
        }
      });
      events.on("test:complete", ({ file, name, nesting, details }) => {
        if (nesting === 0 && active.has(name) && file === path.resolve(name)) {
          active.delete(name);
          const cancelled = existsSync(progress + ".cancel") ||
            ["cancelledByParent", "testAborted", "testTimeoutFailure"].includes(details.error?.failureType);
          completed.push({ file: name, durationMs: details.duration_ms, passed: details.passed,
            observedAt: Date.now(), ...(cancelled ? { cancelled: true } : {}) });
          update();
        }
      });
      events.on("test:summary", ({ file, counts: result }) => {
        for (const field of Object.keys(counts)) {
          const value = result[field === "total" ? "tests" : field];
          counts[field] = file ? counts[field] + value : value;
        }
        update();
      });
    },
    complete: () => completed.length === files.length,
  };
}

export async function runWindowsPackageTests(concurrency, progress) {
  const files = orderFiles(globSync(pattern), concurrency);
  if (!files.length) throw new Error(`No tests matched ${pattern}.`);
  if (progress && !path.isAbsolute(progress)) throw new Error("CAPTAIN_TEST_PROGRESS must be absolute");
  const raw = process.env.CAPTAIN_QUALIFICATION_OBSERVATION;
  delete process.env.CAPTAIN_QUALIFICATION_OBSERVATION;
  let binding;
  if (raw) {
    try {
      const { attempt, producer, candidate, owner } = JSON.parse(raw);
      if (attempt === producer && producer === process.env.CAPTAIN_QUALIFICATION_PRODUCER &&
          /^[0-9a-f-]{36}$/.test(producer) && /^[0-9a-f]{40}$/.test(candidate) && /^intent-[0-9a-f-]{36}$/.test(owner))
        binding = { attempt, producer, candidate, owner };
    } catch { /* Malformed telemetry cannot change the worker result. */ }
  }
  const monitor = progress && packageProgress(files, concurrency, progress, binding);
  const cancelled = () => progress && existsSync(progress + ".cancel");
  if (cancelled()) throw new Error("Package qualification cancelled before launch");
  const destination = await open(reportPath, "w");
  const abort = new AbortController();
  let progressError;
  const timer = progress && setInterval(() => { if (cancelled()) abort.abort(); }, 200);
  try {
    let summary;
    const events = run({ files, concurrency, execArgv: ["--import", "tsx"], signal: abort.signal });
    monitor?.attach(events, error => {
      if (progressError) return;
      progressError = error;
      queueMicrotask(() => abort.abort(error));
    });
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
    if (progressError) throw progressError;
    if (abort.signal.aborted || cancelled()) throw new Error("Package qualification cancelled");
    if (!summary || (monitor && !monitor.complete())) throw new Error("Missing package test summary or file results");
    return summary.success && !summary.counts.failed && !summary.counts.cancelled ? 0 : 1;
  } catch (error) {
    abort.abort(error);
    throw progressError ?? error;
  } finally {
    clearInterval(timer);
    await destination.close();
  }
}
