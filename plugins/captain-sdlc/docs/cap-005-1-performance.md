# CAP-005.1 Windows qualification performance

Baseline revision `f2ef1db5afa2b1121d724634c0abb93434a5be75` has tree `b46087b5b7bf92257e766b865e5f34158ea0e185`. The hosted 0.22.1 promotion tested the same tree. Its Windows shard 1 spent about 55 minutes in the test runner. Linux finished full qualification in about seven minutes. [Hosted 0.22.1 qualification](https://github.com/LlamaBrain/captain-sdlc/actions/runs/51743905731)

The local workload is `npm.cmd run qualify:windows` after `npm.cmd ci`. It includes type checking, an ordinary build and the complete package test glob, the native launcher suite, the feature smoke, and the merge smoke. The comparison host uses Windows build 22631, an AMD Ryzen 7 7800X3D with eight physical cores and 16 logical processors, about 68 GB RAM, Node 24.12.0, Git 2.49.0.windows.1, and Git LFS 3.6.1. The worktrees and reports are on `E:`. The synthetic fixture temporary directory is on `C:`. See the [measurement commands](../scripts/performance/README.md).

## Baseline investigation

A prior native Windows ticket run on the exact baseline tree passed 1,511 cases with 12 skips in 48 minutes 13 seconds. Its report SHA-256 is `19d32b41608e7f4f9e72efa95b811693785ba8449813e65bbae3f9e41b68d7e3`.

Full native Windows qualification completed in **55 minutes 40 seconds** with four workers. The ticket took **47 minutes 51 seconds**, with the same 1,511 passes, 12 skips, and zero failures. The launcher and both smoke commands passed. The two TAP reports contained identical test names and dispositions. The full baseline ticket SHA-256 is `463c994c25a3951a1153ed6b1047beacfca04a383365af0fc9a3174a18b8002c`.

The full baseline resource sample contains 616 readings at five-second intervals. It covers 51 minutes 23 seconds from 16:16:06Z through 17:07:30Z, about 92% of the run. Mean and p95 CPU use were 5.24% and 7.21%. The processor queue averaged 1.15 and reached p95 at 6. Mean disk busy time was 2.78% on the fixture drive and 0.27% on the checkout drive. Their p95 busy times were 17.52% and 0.68%, respectively.

| Serial test file | Historical cumulative Windows case time |
| --- | ---: |
| `git-lfs-fastforward.test.ts` | 42 min 15 s |
| `merge-workflow.test.ts` | At least 34 min 26 s |
| `branch-lease-recovery.test.ts` | 21 min 4 s |
| `git-lfs-merge.test.ts` | 8 min 32 s |

The three-case Windows LFS subprocess diagnostic ran for 202.19 seconds with a concurrent qualification. The fixture covered a successful nested-directory publication, rejection of changed staged ACLs, and recovery after the second signed directory move.

| Operation | Calls | Cumulative time |
| --- | ---: | ---: |
| Git `rev-parse` | 894 | 60.58 s |
| PowerShell ACL inspection | 296 | 49.96 s |
| Git `config` | 207 | 13.97 s |
| Git `commit` | 12 | 10.91 s |
| Git `ls-files` | 231 | 10.02 s |
| Git `symbolic-ref` | 77 | 5.43 s |
| Git `cat-file` | 154 | 5.37 s |
| Git `worktree` | 18 | 4.64 s |
| Git LFS CLI | 4 | 4.58 s |
| PowerShell directory move | 4 | 1.12 s |

Git LFS descendants took 20.25 cumulative seconds inside the Git subprocesses. Initial fixture setup took 17.24 cumulative seconds with overlapping Git and I/O time. Fixture removal took 44 ms across four removals. Profiled filesystem reads and `lstat` took 2.79 cumulative seconds. HMAC, hashing and JSON operations totaled about 48 ms. CPU utilization averaged 7.4%. The `C:` disk averaged 5.3% busy and the `E:` disk 1.1% busy. The serialized subprocess waits and large file workers dominate this sample. Cumulative timings include overlapping intervals.

## Changes and tradeoffs

- The Windows build packages `captain-filesystem.exe` alongside the hook launcher. Native ACL reads use the legacy .NET SDDL representation for signed journal comparisons. Windows publication uses `MoveFileW` with no replacement. In ten alternating samples, median ACL latency fell from 162.75 ms to 23.12 ms. Median directory movement fell from 270.40 ms to 25.17 ms. The native qualification ran concurrently with these operation-level samples.
- On Windows, Git returns each group of related metadata paths in a single `rev-parse` process. Each authority and recovery boundary still performs its own reads. Every operation marker is checked and the worktree Git directory remains distinct from the common Git directory. Platforms that allow newlines in path names retain separate path results.
- The package test runner accepts `CAPTAIN_TEST_WORKERS` and defaults to four. File workers cover independent LFS fast-forward, merge-workflow, branch-lease recovery, and divergent LFS merge cases. Historical case times suggest serial ceilings of about eight, six, five, and three minutes for the respective repartitioned suites. These splits preserve all 291 original cases. The original Windows focused catalog keeps its source and case selectors. Writable Git repositories, LFS objects, worktrees, and authority stores remain fixture-local.
- The first candidate `4329dd26050815b1501cd8e640b92e0e6412a732` passed full native qualification in **24 minutes 52 seconds** at twelve workers. Its package tests took **19 minutes 59.6 seconds**, with 1,521 passes, 12 skips, and all baseline case names and dispositions retained. The feature smoke then took 284 seconds. The Windows LFS checkpoint recovery file started about 4½ minutes into the run, and the merge-workflow files started about 10½ minutes into the run. The saved TAP SHA-256 is `bead100c0d9e012a538cf9658bf1b8c41060916e897e0ec73e5cfc64010696a6`.
- The follow-up uses the measured per-file durations from that TAP to start longer Windows test files earlier. `npm run qualify:windows` selects this ordering by default and discovers the full suite. It runs the package tests, native launcher, feature smoke, and merge smoke concurrently after type checking and a single build. The smoke commands keep their internal fixture and evidence ordering. Qualification awaits every result and records its duration and exit status. Smoke console output is retained separately until the package TAP stream has completed.
- An exploratory immutable seed trial saved a median 858 ms per warm ordinary fixture setup. The expected savings on the longest LFS partition were only a few seconds after cold setup. Fresh fixture creation preserves isolation across the managed, lockable, and recovery inputs. Real process handshakes retain their existing waits and timeouts.

## Hosted shard opportunity

Applying the existing Node filename shard assignment to the 1,505 mapped runnable root cases from the historical Windows TAP projects 7,257 and 2,071 cumulative seconds on the original files. The new files project 4,370 and 4,958 seconds. Assigning the longest measured files first to the lighter shard would project roughly 4,664 seconds on each shard. These are cumulative case times. Hosted wall time also depends on worker scheduling, runner contention, stage overhead, and the production runtime savings measured on the candidate. Hosted workflows keep their existing sharding and gates.

## Controlled Linux comparison

The first candidate's hosted Linux runs both passed in 8 minutes 47 seconds and 8 minutes 20 seconds. The hosted baseline passed in 7 minutes 3 seconds. The candidate's first hosted log showed broad increases across unchanged cases, so the two revisions were also tested in independent Git clones on the same Linux container and Windows host. Both clones used four workers, Node 24.22.2, Git 2.47.3, Git LFS 3.6.1, and the .NET 8.0.428 SDK from the hosted job.

The controlled baseline passed all stages in **449.809 seconds** and the first candidate in **359.691 seconds**. Package test time fell from 389.899 to 299.489 seconds. The package reports preserve every baseline case and disposition and add five Linux passes and five Windows-only skips. The Windows-specific ordering follow-up retains the standard Linux CLI. [Microsoft .NET SDK release metadata](https://builds.dotnet.microsoft.com/dotnet/release-metadata/8.0/releases.json)
