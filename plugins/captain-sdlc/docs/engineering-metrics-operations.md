
## Automatic checkpoints and engineering history

Set `CAPTAIN_METRICS_CONFIG` once in the installed Captain MCP service environment. Point it to an operator-owned local JSON file. On Windows, this file can identify the repository by its exact common Git directory. Obtain that directory with `git rev-parse --path-format=absolute --git-common-dir` from the intended repository.

~~~json
{
  "schemaVersion": 1,
  "repositories": [
    {
      "repository": "LlamaBrain/captain-sdlc",
      "commonGitDir": "E:/path/to/repository/.git",
      "historyRoot": "E:/path/to/local-engineering-evidence/captain-sdlc",
      "project": "captain-sdlc",
      "milestone": "CAP-004",
      "lane": "windows-local",
      "ticket": { "producerVersion": "24.12.0", "suite": "captain-plugin" },
      "retainPortable": true
    }
  ]
}
~~~

The opt-in applies to the selected repository in that installed instance. It attributes the trusted command's elapsed time to the exact resolved checkpoint or proof revision. When a configured ticket emits Node TAP, Captain uses that existing output for short case timing and counts. The enclosing command is a reporting envelope, so it contributes no duplicate case/process time. Missing or incomplete producer output leaves a visible local diagnostic and keeps the command measurement. The metrics writer keeps the original command status and signed proof decisions.

A new signed checkpoint or proof gate writes one compact versioned source snapshot. Qualified completion writes a compact task projection under the existing local authority. Set retainPortable explicitly to keep selected observations and task projections as portable pairs. Compact history remains the default. A cached checkpoint remains idempotent. Recording errors appear in Captain's service diagnostics. Persistent history belongs outside the measured checkout, the Git directory, and the private authority root. The local projection and its evidence reference use the existing authority. Keys, raw signed run records, and full gate logs stay at source.

Daily and milestone queries stream the latest compact snapshots. They avoid reopening historical raw TAP or provider files. File and observation limits remain per input or per batch. The history can contain many older checkpoints from independent runs and revisions. Compare the accepted denominator with the reported coverage and any unverified task projections.

~~~powershell
node $metrics history --directory 'E:/path/to/local-engineering-evidence/captain-sdlc' --authority-root 'PATH_TO_PRIVATE_CAPTAIN_AUTHORITY' --text
node $metrics history-add --directory 'E:/path/to/local-engineering-evidence/captain-sdlc' --context 'selected-attempt-metadata.json' 'older.metrics.json'
~~~

The automatic path handles subsequent checkpoints. The second command backfills an operator-selected historical attempt. Its local context supplies `reference`, the producer's stable `sourceId`, a monotonic `generation`, and `evidenceId`. Supply `observedAt` when recorded. A distinct measured invocation needs a different attempt ID. Imported task claims stay unverified until they are authenticated by the existing authority or attested under a selected custody reference.

## Portable evidence and custody

Each portable pair has `manifest.json` and `bundle.json`. The versioned manifest binds the exact bytes and size of the bundle and its selected observations. Entries retain producer and version, repository, task and run linkage, attempt/check identity, measured revision and its role, and optional base, tested and integrated revisions. Custody artifact references carry repository identity, immutable commit, repository-relative path, SHA-256 and byte length. Include a separate integrated revision only when existing integration evidence establishes it.

An authenticated Captain export retains selected observations and the origin receipt digest. A detached CAP-003 custodian attestation can bind the exact immutable manifest, bundle and authenticated projection digests. The portable reader requires independently selected trusted custody pins to count this as authenticated task status. This custody proof reflects the custodian's attestation. The private Captain signed payload is validated at origin using its existing authority.

~~~powershell
node $metrics portable-export --directory 'E:/path/to/selected-report' --captain-context 'private-origin-context.json' 'selected-tests.metrics.json'
node $metrics portable-replay --manifest 'manifest.json' --bundle 'bundle.json'
node $metrics portable-replay --manifest 'manifest.json' --bundle 'bundle.json' --trust 'custody-pins.json' --attestation 'attestation.json'
node $metrics history --directory 'E:/path/to/replayed-history' --custody-context 'replay-context.json' --text
~~~

Use selected observations for export when the input already combines multiple reports. A plain replay validates integrity and reproduces the measurement calculation. Independently resolved custody pins and the detached attestation enable qualified task totals without access to the origin's authority or checkout. A replay context for history supplies `manifestPath`, `bundlePath`, `attestationPath` and `trust`. Repeat it for the selected custody records. Resolve trust references through your authorized configured custodian. The local default leaves association pending.


## Qualification evidence

Five alternating control and recording pairs ran the same one-case signed workflow on Windows with compact history enabled for the recording arm. The paired checkpoint median was −13.18 ms and ranged from −191.55 to +120.47 ms. The paired proof median was −157.96 ms and ranged from −679.76 to +98.42 ms. The recorder retained a median of 8,528 bytes across the checkpoint and proof. These samples ran during native qualification and show a small timing difference within the observed variation. Evidence is `checkpoint-overhead.json`.

A controlled public MCP workflow exercised Captain Begin, signed red, the task commit, exact checkpoint verification and full proof using the existing tool entry points. The first verified checkpoint wrote one current source snapshot with three observations and one verified unfinished task marker. Full proof left five current source snapshots with nine observations and a verified accepted marker. The recording run emitted zero metrics diagnostics. The installed recorder used standard Node TAP case timings from the same trusted command.

The historical scale rehearsal ingested 120 source batches of 1,000 observations each, including four exact replays. It retained 120,000 unique observations in compact summaries spanning 40 tasks and four milestones. The report reproduced 239,760 ms of cumulative measured process time, 840 input tokens, and 360 output tokens. The synthetic Windows run measured 38.61 ms median per 1,000-observation build-and-write and 342.50 ms to read and aggregate the history while the native proof ran on the host. These measurements describe the exercised workload and machine. Evidence is history-scale-proof.json.

Task-wide active wall and overlap stay unknown across unjoined history sources. Gross process totals are cumulative across measured scopes. UTC start and terminal groups describe task cohorts. They retain missing timestamps and coverage instead of reassigning activity across calendar days.

A portable replay of the retained Dirigible Unity and AITH evidence reproduced 39 observations and the 33.854 s required player gate after the source worktree had been retired. An independent fixture custody commit bound the exported manifest and selected Captain projection. The offline replay verified the exact bytes and reproduced accepted status after the pinned detached attestation was supplied. It ran with the origin authority unavailable. The proof fixtures are retained beside the qualification record, with production CAP-003 publication pending explicit custody approval.
