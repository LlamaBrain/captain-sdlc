# Hosted Actions discovery

CAP-PERF-DISC reads selected GitHub Actions runs and prepares evidence for CAP-PERF-RECON. Start with the [quota-aware verification principle](quota-aware-verification.md) and use the existing [engineering metrics workflow](engineering-metrics.md) for other measurement sources.

## Collect and replay

Select the operator-authorized repository IDs and canonical GitHub names, one UTC window, and optional known run IDs. The live command uses Captain's existing authenticated GitHub transport and confirms the selected repository identity before reading Actions. Collection has explicit page, request, response and elapsed-time bounds. When a bound or missing grant limits coverage, follow the reported `nextRead` with the same repository authority. Retain snapshots in an operator-owned evidence directory outside the measured checkout.

A query can select up to eight repositories and 93 days. Defaults allow 12 runs per repository, three attempts per run, 64 requests and 30 seconds per collection. Eligible attempts from the prior snapshot have a default reuse window of two minutes. The collector caps serialized job records at 2 MiB and run metadata at 4 MiB. The CLI caps each hosted JSON output at 16 MiB. Read `overhead` for live requests, elapsed time, reused attempts, retained job bytes and replay analysis time.

Use `enrichSeeds: true` with selected seed runs to read up to 32 run-scoped artifact references and up to four immutable workflow definition pins per seed. The existing discovery budget applies to those reads. Artifact references belong to the run as a whole. A workflow blob pin alone cannot establish the revision of the primary workflow that executed.

Example query for an illustrative repository. Replace ID, name and window with authorized values.

```json
{
  "repositories": [{ "id": 123456789, "fullName": "Example/Consumer" }],
  "start": "2026-12-22T00:00:00.000Z",
  "end": "2026-12-23T00:00:00.000Z"
}
```

Run the metrics CLI from the repository root after the normal plugin build, or use `dist/metrics/cli.js` from the installed package. In a PowerShell session, assign `$evidence` to an existing operator-owned directory. Save the query, proof context and request as UTF-8 JSON.

```powershell
$metrics = (Resolve-Path 'plugins/captain-sdlc/dist/metrics/cli.js').Path
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$snapshot = node $metrics hosted-discover --github-query "$evidence/query.json" --snapshot-only
if ($LASTEXITCODE -ne 0) { throw 'Hosted discovery failed' }
Set-Content -LiteralPath "$evidence/hosted-snapshot.json" -Value $snapshot -Encoding UTF8
node $metrics hosted-discover --replay "$evidence/hosted-snapshot.json" --context "$evidence/job-proof.json"
```

For a live report, omit `--snapshot-only` to print the analysis from the same collection. Pass `--previous` with the prior snapshot when collecting again. Captain confirms current run metadata before reusing complete attempts and refreshes attempts when identities, metadata or freshness call for it. Replaying the same snapshot and proof inputs preserves observation and finding identity. Replay accepts trusted job-proof context selected by the operator. Each proof binds the exact repository ID, run, attempt and job to a verification purpose, tested inputs and an evidence reference. Verify its source and linkage before interpreting a candidate. Omit `--context` when that proof is unavailable to retain the timing and coverage observations.

Use the execution and queue totals independently. Summed job execution can overlap. Setup includes recognized setup and checkout steps within execution. Recoverable execution is an estimate for an identified candidate. Billing and quota remain unknown without authorized accounting data. The reported 90% utilization was operator context for this investigation. It carries no accounting denominator. The report's `provenance` and each finding's `observationSource` disclose which timing came directly from GitHub, from a prior snapshot or from a replay. Portable metrics observations keep the same identities and measurements across those reads.

## Compare and hand off

Match workflow and input revisions, base and tested merge candidate, runner and platform, dependencies and artifacts, check identity and proof purpose. Independent and release checks remain required even when local tests or adjacent stages succeed. The report marks missing applicability evidence as incomplete. It preserves failed verification for diagnosis and retains required proof.

`findingGroups` lists candidate causes with their repository names and frequency for coordinated review. Each proposal selects an exact finding within one repository. Optional `optimization` context supplies the declared success floor, minimum meaningful improvement, budget, spend and comparable samples. Keep the outstanding `mandatoryProof` and `signedHandoff` reference in that context. The result recommends whether to stop discretionary iteration or retain and reassess it.

Use an exact candidate finding ID from a report observed within the past 24 hours. Here is an illustrative request for the shared trigger pattern fixture. Set the finding, policy and evidence to the exact values for the selected repository.

```json
{
  "findingId": "PASTE_CANDIDATE_FINDING_ID",
  "scope": { "repository": "Example/Consumer", "files": [".github/workflows/ci.yml"] },
  "estimate": { "expectedRunnerMs": 360000, "basis": "Measured duration of the matched optional job" },
  "candidatePolicy": {
    "ref": "Example/Consumer:.captain-sdlc/codex-policy.json",
    "revision": "1111111111111111111111111111111111111111",
    "requiredChecks": ["Verify (Linux), app 9"],
    "approvalRequirement": "Capture approval in a separate Captain reconciliation task"
  },
  "safeguards": ["Retain the required pull request check and original evidence"],
  "validation": {
    "before": "Replay the same push and pull request inputs and record job identities and durations",
    "after": "Replay the proposed selection and verify the retained check on the same inputs",
    "nextMeasurement": "Compare execution and queue time separately"
  }
}
```

```powershell
$proposal = node $metrics hosted-propose --replay "$evidence/hosted-snapshot.json" --context "$evidence/job-proof.json" --request "$evidence/proposal-request.json"
if ($LASTEXITCODE -ne 0) { throw 'Proposal generation failed' }
Set-Content -LiteralPath "$evidence/proposal.json" -Value $proposal -Encoding UTF8
```

Keep the receipt in the same evidence directory. Use `--previous` with that receipt to resume the same proposal. Pin the policy to its exact revision and verify that pin through the reconciliation task's existing authority. Record an operator decision by adding `disposition` with a `decision` of `accept`, `deny` or `defer` and a `comment` to the request. Refresh stale evidence and explicitly record a decision on the updated evidence. Material scope or policy changes require a new proposal. The local receipt digests bind its data for replay. Captain authorization for corrective work requires a separately approved CAP-PERF-RECON task. [Repository-native task linkage](repository-native-tasks.md)

Before a corrective task changes a trigger or scope, replay the original matched inputs and check the exact required names and app identities. After the approved change, use the same inputs to verify the retained jobs and compare execution and queue time separately. Check that the intended head and base evidence still holds. Use a local fixture for proof of the proposal handoff.

## Historical pilot

These were read-only observations from selected runs. Times below are execution and then queue, expressed as minutes and seconds. The authorized connector supplied historical private-repository observations when the initial shell identity received HTTP 404. The final installed CLI run under the existing operator identity read all four selected repositories. Scope across unobserved runs remains unknown.

| Repository and evidence | Result |
| --- | --- |
| Captain [0.22.1 promotion, attempt 1](https://github.com/LlamaBrain/captain-sdlc/actions/runs/51743905731) | Head `f57018da1929aced7a5fe922df9189ac9ba5c3af`. Ubuntu job [`159960980209`](https://github.com/LlamaBrain/captain-sdlc/actions/runs/51743905731/job/159960980209) 7:03 / 0:17, Windows shard 1 [`159960980493`](https://github.com/LlamaBrain/captain-sdlc/actions/runs/51743905731/job/159960980493) 63:03 / 0:02, Windows shard 2 [`159960980511`](https://github.com/LlamaBrain/captain-sdlc/actions/runs/51743905731/job/159960980511) 21:59 / 0:03. Retain all three promotion jobs. Total execution 92:05. |
| Captain [same-source `dev` push, attempt 1](https://github.com/LlamaBrain/captain-sdlc/actions/runs/51743818336) | Linux job `159960720559` 13:00 and Windows native `159960720880` 7:22 execution. The [pinned workflow](https://github.com/LlamaBrain/captain-sdlc/blob/f57018da1929aced7a5fe922df9189ac9ba5c3af/.github/workflows/captain-plugin.yml) runs a smaller Windows check on `dev` and the full Windows shards for promotion to `main`. Same-source Linux overlap warrants an applicability check. Preserve both pending exact base, tested merge, dependency, artifact and required-check evidence. |
| Captain [CAP-PERF-TEST #30](https://github.com/LlamaBrain/captain-sdlc/pull/30) | At `facd8e1d14aabd2c98c33932f94c04fd476e530c`, [plugin](https://github.com/LlamaBrain/captain-sdlc/actions/runs/51840408283) Windows job `160269609553` 5:39 / 0:03, Linux job `160269610017` 9:03 / 0:06. [Docs](https://github.com/LlamaBrain/captain-sdlc/actions/runs/51840408336) job `160269610109` 0:06 / 0:14 verified links. Reuse the [CAP-PERF-TEST qualification record](cap-005-1-performance.md) for baseline and controlled comparisons. |
| Dirigible [licensed CI, attempt 1](https://github.com/michael-tiller/dirigible/actions/runs/51120313910/job/157863882987) | Menu integration job `157863882987` passed. Execution 24:50, queue 1:56. Retain the licensed check and aggregate evidence. The next installed-provider check is `GET /repos/michael-tiller/dirigible/actions/runs/51120313910/attempts/1/jobs?per_page=20` under its existing grant. |
| MToolKit [licensed CI](https://github.com/michael-tiller/MToolKit/actions/runs/50938753607/job/157249253371) and [portable Knowledge](https://github.com/michael-tiller/MToolKit/actions/runs/50938753670/job/157249252962) | At `85e1ad953141c64d941f07689c25de3f261818f5`, licensed job `157249253371` 16:25 / 2:09 and portable job `157249252962` 0:34 / 0:02 served different requirements. [Knowledge runs on `dev` PRs](https://github.com/michael-tiller/MToolKit/blob/85e1ad953141c64d941f07689c25de3f261818f5/.github/workflows/knowledge.yml). Evaluate scope only after checking the complete changed-input set and required-check policy. The sample observed 50 of PR #13's 1,105 paths and the classic required-check read returned HTTP 401. |
| KinecadeSandbox [historical push](https://github.com/michael-tiller/KinecadeSandbox/actions/runs/43489308470) and [historical PR](https://github.com/michael-tiller/KinecadeSandbox/actions/runs/43489318557) | At `66b14de90e4934f9185a69498d26fff206e0ee83`, the [portable workflow](https://github.com/michael-tiller/KinecadeSandbox/blob/66b14de90e4934f9185a69498d26fff206e0ee83/.github/workflows/kinecade-portable.yml) accepted both triggers. Both runs failed across Ubuntu and Windows, with 0:03 and 0:04 summed execution. Failed-step lists were empty and exact check applicability remains unknown. The [pinned latest portable definition](https://github.com/michael-tiller/KinecadeSandbox/blob/d39b7c66ec08b065f605eb01ea36fb264b1b53c7/.github/workflows/kinecade-portable.yml) uses manual dispatch. |
| KinecadeSandbox [ATH, attempt 1](https://github.com/michael-tiller/KinecadeSandbox/actions/runs/51089526549/job/157755582401) | Separate successful ATH job `157755582401` measured 0:15 / 0:09. At `d39b7c66ec08b065f605eb01ea36fb264b1b53c7`, [ATH](https://github.com/michael-tiller/KinecadeSandbox/blob/d39b7c66ec08b065f605eb01ea36fb264b1b53c7/.github/workflows/ath-validation.yml) is also manual. The next installed-provider check is `GET /repos/michael-tiller/KinecadeSandbox/actions/workflows?per_page=20` under its existing grant. |

Recoverable minutes remain unknown for these live hypotheses. The first connector batch used eight lookups, 1.318 seconds of elapsed time and 13,449 serialized bytes.

The installed CLI collected 12 runs and 16 observations across the four repositories, with one run page and at most four selected runs per repository. Its initial read took 30 requests and 13.941 seconds. The unchanged bounded read reused 12 attempts and took 18 requests and 7.554 seconds. The two snapshots represented the same jobs and occupied 48,663 and 48,651 bytes. In-process analysis of the initial snapshot took 3.712 milliseconds and produced a 22,055-byte report. These are single paired observations for this selection.

The CLI reported partial coverage for all repositories because the exact primary workflow revision was unavailable. Captain also reached the selected run and page bounds. The report marked the Captain Linux overlap as incomplete and retained two additional failed Dirigible verifications for diagnosis. Billing and recoverable minutes were unknown.

For the Captain Linux pair, inspect the retained checkout steps for jobs `159960720559` and `159960980209` and corroborate the tested revisions with the promotion's signed evidence. For the MToolKit scope hypothesis, the next read-only checks under the existing grant are `GET /repos/michael-tiller/MToolKit/branches/dev/protection/required_status_checks` and subsequent bounded pages of `GET /repos/michael-tiller/MToolKit/pulls/13/files`. Keep applicability unknown while either slice is incomplete.

## Fixture handoff

The deterministic fixtures illustrate the kinds of candidate CAP-PERF-RECON can assess when current repository evidence is incomplete.

| Rank by recoverable execution in the fixture | Evidence and retained proof |
| --- | --- |
| 1. Consumer superseded head, 7 minutes | `Example/Consumer` run `10`, attempt `1`, job `210` continued after its recorded replacement was created. Preserve run `14`, attempt `1`, job `214`, with the required check on the next head. The fixture retains a separate genuine failure. |
| 2. Shared trigger pattern, 6 minutes | The optional `push` job `210` and required `pull_request` job `214` match on purpose, tested revision, base, workflow, configuration, dependencies, artifact and runner. Preserve the required PR check. The same report has 12 minutes total execution and 2 minutes total queue. |

Replay of a scoped proposal fixture records the same finding through pause, defer and deny, and requires a fresh decision when remeasurement changes the evidence. The fixture's acceptance is a handoff decision. The actual before/after result belongs to CAP-PERF-RECON. [Discovery fixtures](../tests/hosted-actions-discovery.test.ts) · [Proposal fixtures](../tests/hosted-actions-proposal.test.ts)

## Follow-on scope

Continue using CAP-PERF-METR for measured local costs. A subsequent discovery increment can consume additional diagnostics for setup, broad-suite scope, worker utilization and remeasurement when authoritative inputs are available. Ownership overlap belongs to CAP-PERF-RECON's matcher. Documentation and instruction drift consume CAP-DOC-FWD or consumer audit evidence where authorized.
