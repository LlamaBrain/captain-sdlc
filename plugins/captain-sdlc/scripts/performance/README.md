# CAP-005.1 local performance evidence

Run these commands from the Captain plugin directory in a worktree pinned to the revision being measured. Use a new output directory outside the worktree and preserve the root path and device class of the working directory and fixture temporary directory between revisions. The tools record local synthetic evidence. Hosted qualification and signed verification use their existing entry points.

The full Windows qualification is `npm.cmd run qualify:windows`. Record its monotonic wall time and retain the complete log and `Temp/automation-scratch/package-test.tap`. Run baseline and candidate independently on the same machine. Node package builds, smoke runs and launcher tests remain part of the full qualification.

For a baseline that predates these scripts, use the absolute script path from
the candidate checkout and keep the working directory in the baseline package.

Complete Windows package tests and release qualification both schedule longer
files first and default to available CPU capacity up to sixteen workers.
`CAPTAIN_TEST_WORKERS` sets an explicit count. Use `CAPTAIN_TEST_ORDER=stock`
only for local scheduling comparisons. Filtered development runs retain Node
CLI selection. Non-Windows package tests default to four workers.

The file weights in `scripts/windows-package-test-order.mjs` use all 187
measured worker durations from the 16-worker Windows run at `82573eb`.
Two tests failed, so those measurements inform scheduling only. The longest
file shifted to `lifecycle.test.ts` at 19:06. Files without a measurement
start at the median. Refresh weights from the next representative report's
`progress.completed` records, which include worker startup and teardown.
Use `snapshotAt` to check the age of a progress update. The estimated tail
is advisory. When any running file reaches its prior duration, the remaining
time is `null` and `overdueFiles` lists the overruns. The 25-minute diagnostic
and 30-minute deadline always use elapsed wall time.

## Isolated test timing

Use the same test selection and worker count when comparing revisions. The reporter records native Node test events, including each case's elapsed time and each worker file's active window.

```powershell
$env:CAPTAIN_PROFILE_PROCESS = '0'
node scripts/performance/profile-run.mjs 'NEW_OUT' --test-concurrency=4 'tests/*.test.ts'
```

The run contains Node TAP, live timing events, elapsed wall time, checkout revision and tracked-difference count, a source-and-test input fingerprint, hardware and tool versions, and 5-second Windows CPU, disk and queue samples. The report includes measured worker occupancy and a static scheduling estimate using each file's measured duration. Compare estimates with observed wall time and resource use. A dominant sequential file sets a floor even when many workers are available. Keep raw TAP, test event data and `run.json` local. Share `report.json` for summary comparisons.

## Subprocess diagnosis

The targeted diagnostic uses the same existing synthetic tests. Process preload records only operation labels, counts, duration and Node resource usage. Detailed probes also capture timed filesystem promises, timeout waits, hashing, HMAC and JSON calls. This diagnostic profile adds overhead. Its wall time is useful for matched runs and should retain the same instrumentation settings.

```powershell
$env:CAPTAIN_PROFILE_PROCESS = '1'
$env:CAPTAIN_PROFILE_DETAIL = '1'
$env:CAPTAIN_PROFILE_TRACE = '1'
node scripts/performance/profile-run.mjs 'NEW_OUT' --test-concurrency=1 '--test-name-pattern=Windows fast-forward creates nested|Windows refuses a changed staged directory ACL|Windows recovery resumes after the second' 'MATCHING_TEST_FILE'
```

Pass each matching test file after a suite split. The three-case diagnostic result is useful only when every named test ran and passed. The original diagnostic overlapped the uninstrumented baseline and is suitable for ranking, invocation counts and investigation. Repeat performance comparisons with the host otherwise idle.

Git Trace2 is separately opt-in and limited to synthetic workloads. It temporarily writes raw records that may contain arguments and paths. Normal exit, timeout and handled interruption keep only filtered summary counts and delete recognized raw trace files. If the host kills the profiler itself, inspect the temporary trace directory before sharing the output. Git LFS child wall is included in the enclosing Git work. The fixture Git setup span begins at baseline Git init and ends at the selected fixture update commit. This span includes preprocessing and fixture I/O between those markers. Fixture teardown measures the recursive removal of the fixture directory. Node subprocess, operating-system, fixture and filesystem wall intervals may overlap. Avoid summing them to compute qualification wall time.

The default measurement deadline is two hours. Set `CAPTAIN_PROFILE_TIMEOUT_MS` for a shorter local diagnostic deadline. A timeout exits with code 124 and the profile marks its disposition. A handled interruption or timeout terminates the owned measurement process tree and stops resource sampling. Trace and timing output may be partial after interruption.

## Worker matrix and CAP-004

Use `node scripts/performance/profile-workers.mjs NEW_MATRIX_OUT` from the plugin directory for the same 25 named synthetic tests at worker counts 1, 4, 8, 12 and 16. An optional worker count list controls order. The tool resolves relocated test declarations from the current tree, checks that each expected case passes exactly once and reports worker and disk contention. It keeps process and Git Trace2 profiling off.

Use `node scripts/performance/profile-metrics.mjs RUN_DIRECTORY` after building the package to import its retained TAP into CAP-004. The local export binds the revision, elapsed window, repository and attempt identifier. Use a fresh run directory per measured invocation. It records measurements outside signed lifecycle authority.

Run the diagnostic tooling's own synthetic tests with `node --test scripts/performance/profile.test.mjs` from the plugin directory when installed in the source tree. Run the normal package qualification independently.
