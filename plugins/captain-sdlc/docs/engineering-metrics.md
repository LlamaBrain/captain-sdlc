# Engineering throughput metrics

Captain metrics project operator-selected engineering evidence into a local, versioned format. The CLI is read-only for imported evidence. Command capture writes at most two compact files per invocation. Metrics are advisory. Captain lifecycle and release authority stay with the existing signed receipts and checks.

See the [operations guide](engineering-metrics-operations.md) for automated checkpoints, cumulative history, and portable custody.

## Commands

Run these from the repository root in PowerShell after the normal plugin build. To use an installed copy, set the entry point to that package's `dist/metrics/cli.js`. Write exports to an operator-owned evidence directory that survives source worktree retirement. The commands run directly against local files.

~~~powershell
npm.cmd --prefix plugins/captain-sdlc run build
$metrics = (Resolve-Path 'plugins/captain-sdlc/dist/metrics/cli.js').Path
node $metrics --help
node $metrics import --format tap --context 'tap-context.json' 'package-test.tap'
node $metrics report --text 'captain.metrics.json' 'tests.metrics.json'
node $metrics merge 'captain.metrics.json' 'tests.metrics.json'
~~~

`import`, `captain`, `merge` and the default `report` emit JSON to stdout. Use shell redirection to a new local file to retain a bundle. Use `report --text` for a bounded display. JSON reports include the complete selected timeline and the denominators behind group summaries. Inputs are capped at 16 MiB total per report or merge, with at most 16 files and 20,000 combined observations. A bundle is `{ "schemaVersion": 1, "observations": [...], "diagnostics": [...] }`. For open and completed capture records, select both files or keep the original open record if capture was interrupted. The merge command reconciles the two states and emits one record.

An import context identifies the actual workload under review. The selected runner output, receipt or scoped provider export must be from this exact attempt. TAP cannot establish that binding on its own. Copy the task, run, attempt and revision from the source authority. Allocate different attempt IDs for different invocations. Keep `evidenceId` stable for the same original evidence, even if the file moves.

~~~json
{
  "reference": {
    "schemaVersion": 1,
    "repository": "LlamaBrain/captain-sdlc",
    "taskId": "CAP-002",
    "runId": "codex-338c896c-1245-4d45-8803-1cb67b81e954",
    "attemptId": "signed-ticket-0192",
    "revision": "3438f80e7a2c2eccba757f7d51242f445ef4f801",
    "milestone": "CAP-002",
    "lane": "windows-local-full"
  },
  "evidenceId": "cap002-0192-signed-green-package-test.tap",
  "producerVersion": "24.12.0",
  "suite": "captain-plugin",
  "exitCode": 0
}
~~~

An authenticated Captain projection reads a single selected intent. Pass the authority root used by the installed runtime for that run. The authority root stays private. A report qualifies task boundaries only from an authenticated projection in the reporting process. Supply one or more --captain-context files with authorityRoot, intentId and repository. The portable bundle can retain the observed boundary as a reference. Use the signed authority context again to reproduce qualified totals.

~~~powershell
node $metrics captain --authority-root 'PATH_TO_AUTHORITY_ROOT' --intent 'intent-08b23864-2baa-4656-968d-5dd6b078366d' --repository 'LlamaBrain/captain-sdlc'
~~~


A private Captain context file has this shape. Pass one file per selected authenticated run. Keep the path local on the reporting machine.

~~~json
{
  "authorityRoot": "PATH_TO_AUTHORITY_ROOT",
  "intentId": "intent-08b23864-2baa-4656-968d-5dd6b078366d",
  "repository": "LlamaBrain/captain-sdlc"
}
~~~

~~~powershell
node $metrics report --text --captain-context 'private-captain-context.json' 'tests.metrics.json'
~~~

Reuse producer timing for individual cases and measure whole commands only when needed.

The AITH importer consumes the structured `runtime-smoke-gate.json` with the installed AITH version in `producerVersion`. Preserve its source build binding and retained evidence hash. The Unity importer consumes the schema 1 build evidence used by the Dirigible verification entry point. It uses the structured build result and projects the bounded names and durations of steps. Native BuildReport timing columns, cook and package stages from other producers need a qualified adapter or explicit version 1 observations.

For authorized usage, set producerVersion to 0.180.0 for Codex or 1.2.0 for Parallel Burn. The optional startedAt and endedAt fields bound the selected observation window. The Parallel Burn producer library exports an iterateTranscript projection for authorized selected files.

The `codex` accepts Codex 0.180.0 per-response rollout records selected by `sessionId` and `rootTurnId`. `parallel-burn` accepts its schema 1.0 per-message projection for the selected `sessionId`. Pass only the authorized local source and avoid bundling it with the report. Alternate token producers for the same provider scope can overlap. Select one additive stream. Present input, cached input, cache writes, output and reasoning output as separate columns. Cached and reasoning fields can be subsets. Expense and equivalent prices remain unknown in version 1.

Use `capture` around an existing command when a scoped phase has no producer timing. The context contains the exact clean revision, an invocation-specific `id`, `evidenceId`, `activity`, `reason` and optional tool, retry, dependsOn and timingRole fields. Set timingRole to envelope for a command that wraps a separately imported test or build producer. Start from the measured checkout and pass the output directory explicitly. The CLI checks the checkout before and after capture, reports recorder errors on stderr and propagates the child exit status. A launch failure can be captured as tooling friction. Associate explicit retries and dependencies only when the underlying evidence supports them.

~~~powershell
node $metrics capture --context 'build-capture-context.json' --output 'PATH_TO_EVIDENCE_DIRECTORY' -- node.exe --version
~~~

Use a native executable on Windows. Use `node.exe` with the installed `npm-cli.js` when measuring npm. Child output goes to the caller's terminal. Only the timestamps, elapsed milliseconds, disposition and selected labels go into the capture files. Use an ignored location or a directory outside the checkout for the context and output.

## Source and field matrix

| Source and producer | Identity and time basis | Result and usage | Retained fields and gaps |
| --- | --- | --- | --- |
| Captain [trace schema](../../../trace-schema.md), [ADR 0013](../../../ADR/0013-tools-own-trace-record-correctness.md) and SDK | Producer event IDs and correlation IDs. UTC wall timestamps and producer-specific elapsed values where supplied | Trace is for correlation. Qualification uses authenticated run/checkpoint receipts | Retain the selected stable references from supported projections. Avoid copying raw trace payloads. |
| Captain authenticated lifecycle | Signed intent, stable task and run IDs, revision ledger and exact checked Git revision. UTC Begin and pause/review timestamps if present | Qualified task acceptance requires exact committed complete/green proof. Checkpoint result describes its own revision and scope | No raw commands, request text or lease credentials. Earlier receipts often omit elapsed time and a completion timestamp. |
| Node TAP and hosted runner | Exact revision, run and attempt from selected evidence. TAP case and suite durations in ms, with timestamps only if separately known | Runner pass, fail, skip, cancellation or partial output. Successful runner evidence is separate from task acceptance | Scoped suite/case labels, outcomes, counts and timings. Diagnostics, stdout and stderr remain with the producer. Per-case wall placement, setup, process startup and CPU are unknown unless separately timed. |
| AITH 0.10.5 structured gate | Exact build revision and copy ID, per-workflow run/correlation IDs, case and execution intervals in UTC ms | Required/optional workflow status and process/result consistency as carried by the gate. Legacy trace completion is correlation | Structured outcomes and retained parent reference. Human QA, display/device acceptance and missing process phases remain unknown. |
| Unity application build evidence v1 | Exact revision, profile, per-attempt artifact hash, hierarchical BuildReport step elapsed ms | Producer build result and success flag | Names from a bounded timing vocabulary, build phase, elapsed and producer result. Raw logs, asset paths and game content stay at source. |
| Parallel Burn 1.2.0, commit `2fe00770eb60d5cc21945c3bb5b893b6388bd0ac` | Per-message producer ID, selected session and UTC timestamp | Derived Claude message token counts. Deployed projection can coerce missing values to zero | Export only positive attributable counters. Context windows can include idle time and are excluded from active and human time. [Producer projection](https://github.com/LlamaBrain/parallel-burn/blob/2fe00770eb60d5cc21945c3bb5b893b6388bd0ac/src/core/transcript.ts) |
| Codex CLI 0.180.0 | Selected session and causal root turn, provider response ID, UTC rollout envelope timestamp | Additive per-response counters when present. Cumulative context snapshots and completed-turn summaries have different scopes | Export only response usage and identified model fields. Interrupted or unsupported provider calls can lack usage. [Record schema](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/protocol/src/protocol.rs#L2477-L2511) |
| Scoped capture or explicit operator observation | Exact Git SHA and attempt ID, UTC wall time and monotonic elapsed where available | Child disposition or explicitly measured operator intervention | Open spans and missing endpoints are preserved. Operator review needs explicit timing evidence. Session idle and elapsed tooling time are insufficient. |

## Observation and aggregation contract

`reference.schemaVersion` identifies the small portable task/run/attempt/revision/artifact reference shared with future evidence association. Repository, run, attempt and Git revision are mandatory. Workloads with only a known run identity remain outside task denominators. A task boundary requires a known task ID. The optional revision role distinguishes a base, tested revision, or artifact revision. Artifact, project, milestone, task type, engine, estimate, hardware, lane and full/incremental state have explicit absent values. The local export reports `association: "pending"`. CAP-003 can retain a selected report reference after its evidence contract is available and publication is explicitly approved.

The schema lives in [contract.ts](../src/metrics/contract.ts). Each observation carries a source version, stable ID, evidence ID, confidence and optional wall clock. `span` records distinguish a timed activity from a reporting envelope, such as a suite. `flowId` identifies independent workers within a producer attempt. Parent and short dependency IDs resolve in the same producer and attempt. Explicit dependency references identify another producer in that exact attempt. Set `wallClock: "uncertain"` where clocks cannot be compared. Producer clocks that disagree with measured elapsed stay out of wall arithmetic. Open or interrupted spans retain any observed elapsed and leave unobserved endpoints absent. Measured elapsed may be zero. Estimated and unavailable observations remain available in the timeline and outside measured totals.

IDs are deduplicated by scoped producer identity. Conflicting facts for the same identity are diagnosed and excluded. For provider usage, one producer response can bind to only one task attempt in the selected input. Independently recomputable observations retain evidence IDs and may include source hashes. For portability, retain the compact bundle and its source references outside the checkout before retirement.

- Lead time uses approved Begin to a timestamped, exact accepted completion. If completion is verified and its timestamp is missing, the task counts as accepted and has unknown lead time. The day cohort is the UTC day of approved Begin.
- Active wall time is the union of qualifying intervals with comparable endpoints. Process time sums measured spans, removing child allocation already covered by a parent within the same flow. Suite envelopes contribute runner elapsed and counts in verification reports. They contribute no process or active wall time.
- Inclusive category time is its interval union. Exclusive category time counts only that category after accounting for nested phases. Overlap measures intervals with concurrent active spans. Waiting overlap with useful work and explicitly observed human intervention have separate fields.
- The blocked-chain field reports observed blocked time on validated dependency edges with known order. A global critical path remains unknown without graph completeness through acceptance.
- Verification summaries group by exact revision, workload, suite, case, phase and timing role. Pareto share is within the selected workload stratum and is based on measured cumulative burden. Confidence, recurrence, retries and evidence help interpret the ranking. Tail percentiles are shown at 20 samples for p95 and 100 for p99, using nearest rank.
- Measurements support the assessment of qualification cost. Preserve verification coverage, outcomes and the existing release gates when using the [baseline](engineering-metrics-baseline.md) for a matched comparison.
