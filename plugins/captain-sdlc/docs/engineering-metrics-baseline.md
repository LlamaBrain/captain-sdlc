# CAP-004 engineering throughput baseline

Observations are from retained producer evidence. UTC timestamps are event or observation times as recorded by the named producer. Node TAP times are reported elapsed milliseconds. A case total is cumulative across workers. The data has gaps for CPU and memory use, historical hardware, human attention, provider tokens, and actual expense.

## CAP-002 task timeline

The authenticated task is `CAP-002`, run `codex-338c896c-1245-4d45-8803-1cb67b81e954`, intent `intent-08b23864-2baa-4656-968d-5dd6b078366d`. All 44 run revisions through 43, their transition bindings, the revision 43 watermark, and two pause handoffs were verified with Captain's read-only authority reader. The verified export is `implementation-prove-cap002-1798140096591.json`, SHA-256 `5afcb890f74303b48ca87b1b3c63a13623e9c49ff1433d578402a989dc6fe16`.

| Event | UTC or signed order | Evidence |
| --- | --- | --- |
| Begin | 2026-12-24 06:55:11.288 | Signed run `startedAt` |
| Dirty pause and same-run resume | Revisions 2 and 3 | Signed pause handoff and resumed run. Wall endpoints unavailable. |
| Draft opened | 17:30:06 | GitHub creation timestamp. `cap002-public-draft-receipt.json` binds the published checkpoint verification at revision 18. [PR #22](https://github.com/LlamaBrain/captain-sdlc/pull/22) |
| Later pause, resume and final qualification | Pause at revision 28. Proof complete at revision 43. | Signed build, ticket, feature-smoke and affected-regression each exit 0 at the final candidate. Gate receipt timestamps and elapsed times unavailable. |
| Candidate integrated into `dev` | 19:23:35, observed at 19:23:39.008 | `cap002-pr22-squash-receipt.json` binds tested `3438f80e7a2c2eccba757f7d51242f445ef4f801` to landed `abb019cd8142d7ad37bbf0af4468a205bbfcb30c` with identical tree `c40a49eb4fc872b865422bc7b3bda16266b9381f`. [PR #22](https://github.com/LlamaBrain/captain-sdlc/pull/22) |
| Protected release draft opened | 19:56:14 | Promotion pending at evidence capture. The isolated native package qualification used Captain 0.19.2 on Codex 0.180.0. [PR #24](https://github.com/LlamaBrain/captain-sdlc/pull/24) |

Begin to verified `dev` integration was **12 h 28 min 23.712 s**, inclusive of implementation, pause, rework, checks, and waiting. The `dev` integration endpoint answers this question. Exact native qualification lead time, active wall time, exclusive phase times, dependency-based critical path, and human attention are unavailable for this historical task.

The original task was discovered once in a **666 ms** startup observation. An extended audit of the original authority store took **108.752 s** after the suite, and exceeded its **120 s** client deadline during the suite. These observations describe two different operations and two audit load conditions. Reproduce before assigning the timeout to contention. Evidence is `cap002-closeout.md`, `real-cap002-checkpoint-recovery-1798137454042.json` and `real-cap002-checkpoint-recovery-1798140781210.json`.

## Test execution

| Workload | Candidate or run | Pass / fail / skip | Measured elapsed |
| --- | --- | --- | --- |
| Local Windows full Node suite, CAP-001 repair | `95f4e8e25fe00018a823e57faf86c7818077fb99`, proof revision 17 | 1,222 / 0 / 12 | 49 min 41.432 s |
| Local Windows full Node suite, CAP-002 | `3438f80e7a2c2eccba757f7d51242f445ef4f801`, proof revision 43 | 1,253 / 0 / 12 | 47 min 37.287 s |
| Local Windows focused source overlays, CAP-002 0.19.2 | Focused lifecycle and scoped intent TAPs | 7 / 0 / 0 and 1 / 0 / 0 | 14.827 s and 6.594 s |
| Local Windows focused compiled draft regression, CAP-002 0.19.2 | Isolated installed package | 14 / 0 / 0 | 0.624 s |
| Hosted Ubuntu full Node suite, CAP-002 `dev` | [Job 159660870222](https://github.com/LlamaBrain/captain-sdlc/actions/runs/51652244601/job/159660870222) | 1,245 / 0 / 20 | 10 min 44.928 s |
| Hosted Windows native selection, CAP-002 `dev` | [Job 159660869965](https://github.com/LlamaBrain/captain-sdlc/actions/runs/51652244601/job/159660869965) | 13 required cases passed and separate launcher suite 8 / 0 / 0 | 3 min 31.203 s between runner log group and last native case pass. Launcher TAP 2.861 s. |
| Hosted Ubuntu full Node suite, promotion candidate | [Job 159676674128](https://github.com/LlamaBrain/captain-sdlc/actions/runs/51656983398/job/159676674128) | 1,245 / 0 / 20 | 10 min 20.644 s |

Both local full suites ran Node's TAP runner at concurrency 4. The elapsed value covers runner execution. Build, external smoke, and typecheck durations are separate and unavailable from historical signed scope receipts. The full TAPs contain zero cancelled cases. The two Windows revisions have different case populations. Hosted Ubuntu and Windows have different lane configurations and case eligibility. The two Ubuntu durations show the observed repeat spread at the same candidate across hosted events. Runner hardware and scheduling conditions are unavailable.

The full local reports are `cap001-independent-signed-green-package-test.tap` and `cap002-0192-signed-green-package-test.tap`, SHA-256 `22a9e6ff49d41e67ace2e7e04332cc11b73b8e4f1684ae920cfbd8b0301d6b65` and `2239c457fdfd6c2882355211e9d53af5570cc45c5d8f6cc0f8fc0f206bc76a1c`. The focused files are `cap002-0192-overlay-focused.tap`, `cap002-0192-overlay-intent.tap`, and `installed-draft-regressions-0192-1798137441118.tap`. The CAP-001 repair integrated via [PR #23](https://github.com/LlamaBrain/captain-sdlc/pull/23).

CAP-002's 1,253 passing cases have a **1.861 s median**, **32.234 s p95**, and **74.719 s p99** using nearest ranks. The aggregate passing case duration is **9,208.571 s**. Twelve repeated LFS recovery, fast-forward and retirement scenarios account for **1,034.628 s** or **11.2%** of that cumulative duration. The same case names account for **1,084.592 s** on the CAP-001 repair. The most expensive individual case was distinct external LFS retirement proof (**98.605 s**). Signed fast-forward recovery at the Windows directory checkpoint took **97.151 s**, and paired startup with a shared LFS archive scope took **96.992 s**. Fixture setup, resource contention, and case contribution to suite wall time require additional instrumentation.

## Unity build and replay

One retained exact-revision sample uses Unity 6000.3.10f1, Windows development target `ea-ship-windows64`, and Mono. The build report records Git revision `7b2e6b6af26d40508042e23d0e4ed333a15947ed`. Its executable digest binds the report to the runtime gate. `source-build-development.json` records **157.194 s** for `Build player` at depth zero. Nested observations include **52.490 s** postprocessing, **20.063 s** scripts with **18.796 s** nested compile, and **11.720 s** writing asset files. Additive phase totals require disjoint timing.

The AITH `suites/activity-work-rewards` runtime gate accepted **2/2** required runs with zero JUnit failures, errors, or skips. Gate wall was **33.854 s** from 2026-10-24 18:00:42.628 to 18:01:16.482 UTC. Cases `w-eff27a79` and `c-eff27a79` reported **18.737 s** and **9.282 s** wrapper wall and **5.272 s** and **4.828 s** producer execution. Evidence is `runtime-eff27a79/s/runtime-smoke-gate.json`, SHA-256 `130037c056c404174b8414185024ccbf27419135f803f11a01d4fe8ed26e523d`. An earlier same-revision attempt ended after **81.865 s** with two failed cases and ENOENT. Preparation differed and precludes a matched performance comparison. Human playtest, hardware, and full versus incremental mode are unavailable.

The retained `pre-back-retention.json` associates merge `merge-961c5947-9a73-4d23-87da-28496014f51e` with the tested source and with integrated revision `bfe8229686a7fc3fd58e78009973c33c7af84e26`. The Merge Back receipt records a valid receipt and `captain_green: false`. Physical retirement is independently recorded and the compact evidence still resolves.

## CAP-005.1 opportunities

| Rank | Confirmed evidence and next experiment | Qualification risk and interpretation |
| --- | --- | --- |
| 1 | The same 12 LFS recovery scenarios accumulated 17–18 minutes of case time across each of two full local suites. Measure fixture creation and teardown, Git and LFS child invocations, and signed Prep/Back and recovery phases separately using the existing fixtures. | Medium. Evaluate reuse of immutable fixture inputs and reduction of repeated subprocesses only when the phase totals support it. Keep per-case authority, index and writable checkout state isolated. Critical-path savings unavailable. |
| 2 | The 108.752 s extended audit and concurrent 120 s deadline breach support a paired idle and loaded audit trial on the same bounded inventory. Capture input size, filesystem time, subprocess totals and loader overlap. | Low for measurement, medium for a subsequent cache or scan change. Retry limits, freshness and signed readback require qualification. Actual contention contribution unavailable. |
| 3 | The full Windows suite accumulated 9,208.571 s of case time and ran for 2,857.287 s at concurrency 4. Measure worker start and finish and host pressure to identify scheduling limits and independent work. | Medium to high for any concurrency change. Repeat the same full lane with full coverage and check exposed timeout and isolation behavior. Worker overlap and additional parallelism payoff remain uncertain. |

For each matched trial, retain input and candidate revisions, exact suite and case selectors, required and observed outcomes, runner/runtime versions, machine and storage class, concurrency, cache state, UTC attempt identity, window and monotonic elapsed, cumulative observed durations, and coverage gaps. Alternate unchanged and candidate runs under the same workload and separate first-run from steady-state samples. Preserve the required full native/hosted lane and legitimate build, smoke, recovery and release checks. Rank changes using observed recurrence, uncertainty ranges, and dependency-supported wall impact once measured.

## Prospective Windows phase sample

A focused run of `Windows signed fast-forward resumes after directory` passed at the exact CAP-002 base `abb019cd8142d7ad37bbf0af4468a205bbfcb30c` under a timing-only scratch overlay. The test bodies, assertions and production gates stayed in scope. The overlay recorded phase entry and exit and counted selected calls to the existing Git and authority helpers. The signed CAP-004 red suite was active on the same Ryzen 7 7800X3D Windows host with Node 24.12.0. This is a single exploratory sample under concurrent load. The historical CAP-002 sample for the matching case was 97.151 s. The current test case ran in 96.371 s and its Node runner envelope took 97.283 s.

| Phase or operation | Calls | Observed elapsed |
| --- | ---: | ---: |
| Nested fixture setup | 1 | 2.308 s |
| Merge Prep | 1 | 16.801 s |
| Initial Back with the expected interruption | 1 | 31.925 s |
| Recovered Back | 1 | 45.254 s |
| Fixture teardown | 1 | 14.55 ms |
| Captain workspace Git subprocess calls | 1,216 | 40.460 s cumulative |
| Direct fixture Git / Git LFS invocations | 16 / 1 | 1.994 s / 0.364 s cumulative |
| Selected authority envelope reads | 303 | 173.53 ms cumulative |
| Authority tagging and serialization | 1,235 | 24.04 ms cumulative |

Git timings include startup, waiting, and execution through the measured helper. Phase intervals contain those calls. The Node test process reported 0.641 s of CPU after the sampler loaded and a 180,872 KiB peak resident set. Child processes and unsampled filesystem paths have unknown resource usage. The useful first comparison is Git invocation recurrence and elapsed by unchanged phase on this case and the same 12-case family. The observed fixture setup cost gives the initial fixture-reuse hypothesis a lower priority on this case.

The timing-only replay ran with `node --import tsx --test --test-reporter=tap --test-name-pattern='^Windows signed fast-forward resumes after directory$' profile/tests/git-lfs-fastforward.test.ts` from the profile overlay. Use the retained `prepare-profile.mjs` and `lfs-case-profile.json` to reconstruct its instrumentation and exact source anchor.

## Capture overhead and replay

Five alternating plain/captured runs of the same six `tests/intent.test.ts` routing cases used the same local Windows checkout, Node 24.12.0 and background red suite. Median end-to-end elapsed was **191.56 ms plain** and **670.10 ms captured**. Median paired overhead was **478.02 ms**, with a **464.82–490.99 ms** observed range. The ten start/completion records occupied **6,525 bytes**. Wrapper overhead includes process startup, repository checks and durable output, so use existing producer timing for short cases and optional command capture for phases large enough to benefit.

A controlled causal replay executed a real missing-executable launch and retry, a timed dependency wait with overlapping independent work, a failed fixture verification, a correction, and a successful retest. It recorded **2,037.21 ms** on the observed blocked dependency chain and **888 ms** of waiting overlap with useful work. Task-wide critical-path delay remains unavailable. Evidence is `paired-capture.json` and `causal-observations.metrics.json`.

The compact baseline bundle used **1,254,798 bytes** for 1,338 observations before final qualification. The replay reconciled the signed CAP-002 acceptance with its missing completion timestamp, 1,265 Windows TAP cases, the two exact-build AITH runs, the Unity build and the CAP-004 prospective samples. The engine workload keeps its actual merge run ID with task association pending.


The initial scoped CAP-004 Codex projection covered 131 provider responses from the signed Begin through 21:00:47.497 UTC. It measured 19,160,419 input tokens (including 18,995,732 cached input), 88,650 output tokens (including 27,972 reasoning output), and zero reported cache-write tokens. The per-response counters are additive. The concurrent workers, provider pricing and actual expense remain unmeasured. The selected projection is cap004-codex.metrics.json.

An in-process replay of the compact pre-usage snapshot read and validated 1.25 MB in 31.75 ms, then aggregated and serialized the 2.19 MB machine report in 74.98 ms. The preview process peak was 110,228 KiB versus 83,764 KiB at sampling start. Five alternating in-memory esbuild runs measured the added CLI bundle within the observed run-to-run spread (median difference -0.46 ms, range -21.28 to +12.86 ms). These samples cover the bundling and report phases. The full build and installed-package performance remain separate workload measurements. Evidence is preview-overhead.json.

### Comparison record v1

Use one record per matched workload. The fields below define the record shape. The before and after arrays reference exact individual attempts in retained bundles. Keep a failed, incomplete, cancelled or skipped attempt in its recorded population.

~~~json
{
  "schemaVersion": 1,
  "comparisonId": "cap005-lfs-recovery-phases",
  "workload": {
    "repository": "LlamaBrain/captain-sdlc",
    "suite": "captain-plugin",
    "caseSelector": "Windows signed fast-forward resumes after directory",
    "lane": "windows-local-focused",
    "runner": "node-24.12.0",
    "engine": null,
    "hardwareClass": "Ryzen 7 7800X3D",
    "storageClass": null,
    "cacheState": "record-per-attempt",
    "concurrency": 1
  },
  "before": [
    {
      "revision": "abb019cd8142d7ad37bbf0af4468a205bbfcb30c",
      "runId": "codex-02389411-83ad-4ca1-9744-f6dc3ab0caaf",
      "attemptId": "focused-lfs-profile-preview",
      "evidenceId": "lfs-case-profile.json",
      "measurementBasis": "timing-only-overlay",
      "coverage": { "passed": 1, "failed": 0, "skipped": 0, "cancelled": 0 },
      "caseElapsedMs": 96370.8625
    }
  ],
  "after": [],
  "requiredProof": ["focused-native", "full-native", "hosted", "packaged-smoke"],
  "dependencyImpactMs": null,
  "uncertainty": ["single sample", "concurrent signed suite", "child CPU unavailable"]
}
~~~


See the [CAP-005 investigation note](engineering-metrics-cap005-audit.md) for measured Git recurrence, the local audit timeout, and the next matched workloads.
