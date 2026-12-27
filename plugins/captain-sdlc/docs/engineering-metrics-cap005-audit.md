# CAP-005 Git recurrence and repository audit measurements

## Git subprocesses in recovery checks

The timing-only CAP-004 overlay replayed the Windows case `Windows signed fast-forward resumes after directory` at `abb019cd8142d7ad37bbf0af4468a205bbfcb30c`. It passed in **96.371 s** with a **97.283 s** Node runner envelope. The host was Windows x64 on a Ryzen 7 7800X3D with Node 24.12.0 and a concurrent signed red suite. The same case in the CAP-002 signed full Windows TAP reported **97.151 s** in a different workload. [CAP-004 baseline](engineering-metrics-baseline.md)

| Measured boundary | Count | Elapsed |
| --- | ---: | ---: |
| Captain workspace Git helper | 1,216 | 40.460 s cumulative |
| Fixture setup | 1 | 2.308 s |
| Direct fixture Git and Git LFS | 16 and 1 | 1.994 s and 0.364 s cumulative |
| Prep | 1 | 16.801 s |
| First Back with expected interruption | 1 | 31.925 s |
| Recovered Back | 1 | 45.254 s |
| Selected authority envelope reads | 303 | 173.525 ms cumulative |

The helper aggregates complete subprocess calls from dispatch through exit. Startup, command execution, and wait are combined. The elapsed totals include overlap and nested calls. The aggregate supports prioritizing recurrence in Prep and Back. Command-family counts, the split between those phases, and the proportion on the critical path remain unmeasured. Fixture reuse is a lower-priority hypothesis for this case given its measured setup. The same 12 recovery cases contributed 1,034.628 s of passing case time in CAP-002's full Windows TAP and 1,084.592 s in the CAP-001 repair TAP.

Source evidence is `lfs-case-profile.json`, SHA-256 `fff41c60e72c52ebf94ad1d2d41b9a8b1f2c063269269e56d20a77e61c1244df`, with timing overlay `prepare-profile.mjs`. The original case and full-lane histories are in `cap002-0192-signed-green-package-test.tap` and `cap001-independent-signed-green-package-test.tap`.

## Repository audit latency

The CAP-002 isolated Captain 0.19.2 operator audit completed in **108.752 s** after the Windows suite. It called `captain_repository_audit` with `hosted:true` and `refs/remotes/origin/dev`, and verified the landed PR binding. The CAP-002 closeout records an earlier audit attempt exceeding a **120 s client deadline** during the signed suite. Preserve that attempt as a right-censored timeout. The **666 ms** startup probe exercised the narrower startup observer. The audit's hosted wait, local inventory, authority verification, worktree status, target analysis and response costs have no individual timings in these receipts. The difference supports a contention experiment with a stable workload.

Sources are `real-cap002-checkpoint-recovery-1798140781210.json`, SHA-256 `d04000c3c35f05d7160c78807da3aaa3661096c67e001398d75429a8945c30dc`, `real-cap002-checkpoint-recovery-1798137454042.json`, `qualify-real-cap002-checkpoint-recovery.mjs`, and `cap002-closeout.md`. The hosted binding is the [CAP-002 integration](https://github.com/LlamaBrain/captain-sdlc/pull/22).

### Prospective local-only sample

On 2026-12-24 at 21:35:52.643 UTC, the normal Windows account ran the tracked Captain 0.20.0 build at `e6857b5ad56cd7660cbbf13aa432f44508bef230` through the shipped `reconcileRepository` entry point. It targeted `refs/heads/dev` at `abb019cd8142d7ad37bbf0af4468a205bbfcb30c` in the CAP-004 repository container with three registered worktrees. The operator invocation used `hosted:false`, zero additional inventory roots, and the existing authority store. The store is shared across repositories and the installed audit enumerates local authority inventory before projecting the selected repository.

The audit child exceeded the **45.000 s** bound and the outer harness returned after **45.176 s**. This is a right-censored process observation. Audit CPU, peak RSS, phase breakdown and child counts are unavailable. The surrounding read-only checks observed identical refs and worktree registrations. Two earlier sandbox attempts exited at Git's checkout ownership check in **75–77 ms** of API time. They represent access failures. The normal-account run used the unchanged Git ownership check.

This observation uses a different repository container, target ref type, provider mode, and runtime from the historical hosted CAP-002 audit. Use both observations to select cases for a matched experiment. Local-only audit latency warrants independent investigation, including the scope and repeat cost of authority inventory. The bounded attempt has no causal attribution or audit coverage result.

The compact evidence is `cap004-local-audit-normal.json`, SHA-256 `74c8176a460e432d8f553e532e24b6f18ecb311bee66c77c4c6e7543d11d1d34`, produced by `sample-audit.mjs`. The tracked built reconciler SHA-256 is `f4b2541b8342c32d4a0c869d19c9cf92e9ab73423f21581ad96bbf5ddb9c09a4`. The harness retained timings, runtime versions, and aggregate control fields. Private inventory and command output remained in process memory.

## Matched CAP-005 trials

1. Run the exact Windows recovery case and the existing 12-case recovery cohort with matched code, Node, Git/LFS, machine and storage class, temporary root, test concurrency, and background activity. Record cold and warm groups separately. Alternate baseline and candidate order and collect at least five complete paired observations before reporting the median and observed range. Keep legitimate failures, interruptions and skips in the attempt population. Confirm the same expected assertions and rerun required native and hosted gates for an implementation change.
2. Add opt-in producer counters around existing Git invocation boundaries. Record aggregate counts, elapsed, outcome, and observed intervals by stable operation phase and an allowlisted command family. Keep command arguments, paths, stdin and child output out of the capture. Record both cumulative subprocess time and union wall time. A counted call is a dispatch attempt. An early spawn failure needs its own outcome. Use tracing or explicit dependencies to support critical-path attribution. Compare instrumentation on and off with the same unchanged workload before attributing a delta to the candidate.
3. Run one fixed repository inventory under the same installed audit entry point, operator scope, exact target OID, and checked worktree/ref and signed-record populations. Lock the provider mode to `hosted:false` for the local lane. Compare a quiet condition with a declared background workload while recording wall time, CPU, peak RSS, child counts if instrumented, outcome, coverage gaps, and changed-snapshot flags. Keep a separate hosted lane only where approved. Preserve timeout observations with the actual bound and elapsed until cancellation. Capture pre/post Git inventory, signed inventory, worktree inspection, target diagnosis, and local/hosted reconciliation as separate producer phases. The current audit deliberately rechecks Git and authority snapshots to detect concurrent change. Conserving those checks is part of qualifying an optimization.
