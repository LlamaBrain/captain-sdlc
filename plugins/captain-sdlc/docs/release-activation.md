# Captain release activation

Keep the following evidence with the release closeout. Report the highest stage
actually verified and retain each receipt at its own revision.

| Stage | Evidence |
| --- | --- |
| Source integrated | Exact source revision reachable from protected `dev` |
| Protected production promotion complete | Existing release PR approval and required checks, plus the exact promoted `main` revision |
| Isolated installed-package qualification complete | Full qualification for the exact candidate and the package receipt from a disposable profile |
| Designated active-profile installation complete | Exact selected package path, version and content digests in the explicitly named profile |
| Connected runtime verified | Fresh Codex thread and turn, connected Captain MCP process, CLI identity, and completed Codex hook runs from that installation |
| Operational release acceptance complete | All five earlier stages recorded for this release and `operationally-accepted` from the activation command |

Use the existing release PR, approval and protection workflow for production
promotion. Release promotion can use a squash commit, so retain the integrated
`dev` revision alongside the promoted package's source revision. A qualified
pre-promotion candidate can be used for compatible signed work before that PR
lands. Its connected verification is separate from operational acceptance.

## Qualify the package

Build and qualify the exact release revision from a clean Windows checkout.
Retain the applicable signed verification and independent review evidence.

```powershell
$env:CAPTAIN_QUALIFICATION_RECEIPT = $exactQualificationEvidence
npm.cmd run qualify:windows
Remove-Item Env:CAPTAIN_QUALIFICATION_RECEIPT
```

Set the evidence destination to a new absolute path outside the checkout.
Use a clean marketplace staging directory with the repository's
`.agents/plugins/marketplace.json`. Copy exactly these entries from the qualified
plugin directory into the staged `plugins/captain-sdlc` directory.

```text
.codex-plugin .mcp.json bin dist docs hooks opencode scripts skills templates
package.json README.md PROTOCOL.md
```

Use the staged distribution for qualification and deployment. Keep dependencies,
build scratch and credentials outside it.

Use an empty disposable `CODEX_HOME` separate from the designated profile.
Register the staged marketplace and
install `captain-sdlc@personal` with Codex's standard plugin commands. Retain the
`installedPath` from `codex plugin add captain-sdlc@personal --json`. Run the
installed smoke and hook checks for the local qualification. Bind the exact
installed contents to the staged package and existing qualification evidence.

```powershell
$isolatedCli = Join-Path $disposableInstalledPath 'scripts/release-activation.mjs'
node $activation qualify --source $stagedPlugin --profile $disposableProfile --codex $codex `
  --workspace $probeWorkspace --cli $isolatedCli --evidence $exactQualificationEvidence `
  --output $qualificationReceipt
```

Use absolute paths. Set `$activation` to
`plugins/captain-sdlc/scripts/release-activation.mjs` in the verified release
checkout or staged package. The receipt records the SHA-256 of the evidence
file and the complete package. Retain the evidence file itself and its original
signed provenance. Review it for the exact candidate and full qualification
before issuing the package receipt. Choose a new output path for each attempt; the
command preserves existing receipts.

## Inspect and install the designated profile

Identify the profile from the Codex client or app-server's `codexHome`, or from
the explicit `CODEX_HOME` used to launch the intended client. Its default
location is the operator's `.codex` directory. Confirm the absolute path before
authorizing installation. Use the native Codex executable path as `$codex`.

```powershell
node $activation inspect --profile $profile --codex $codex --qualification $qualificationReceipt
```

Before the first upgrade from a release that predates this workflow, stage an
exact copy of the currently selected package outside the active profile. Retain
its original source revision and previous qualification evidence, then record a
rollback-only receipt before Codex removes that package from its cache.

```powershell
node $activation prepare-rollback --profile $profile --codex $codex `
  --source $retainedPriorPlugin --source-head $priorCommit --evidence $priorEvidence `
  --output $rollbackReceipt
```

For installation, the designated profile's registered `personal` marketplace
must resolve to the staged qualified package. Maintain the release package in
the existing registry's source. Register a marketplace through Codex when the
operator has authorized that registration. Keep the staged marketplace source
immutable throughout each Codex install.

Codex removes the prior version's cache when it changes versions. Have owners
pause or finish their Captain work, then close or disconnect the affected Codex
clients before confirming `--profile-quiescent` for an installation or rollback.
Preserve the signed handoff for retained work.

```powershell
node $activation install --profile $profile --codex $codex --qualification $qualificationReceipt --profile-quiescent
```

The activation command verifies packaged bytes, uses Codex's existing installer,
and reads the selected version back from the designated profile. Set
`$installedPath` to `installed.root` from the receipt. Matching installations
return without reinstalling. A version or content mismatch, disabled plugin,
redirected cache or ambiguous registration requires diagnosis.

The install command uses a profile-local lock. If interrupted, confirm that its
recorded process and the Codex installer have stopped before removing the
reported lock file. Retry with the same receipt and staged package.

For rollback, stage the previously qualified package in the registered
marketplace and run the same command with `rollback` in place of `install`, its
prior receipt, and `--profile-quiescent`. Use a rollback-only receipt only for its
original profile. After a legacy rollback, open a fresh connection and check its
MCP initialization version using that release's verification procedure. A
rollback-only receipt leaves connected verification and operational acceptance
pending. Preserve unrelated profiles, configuration, credentials and Captain
authority directories.

## Inspect individual hooks and recover a malfunctioning gate

First compare the installed CLI identity and the connected `captain_runtime_identity`
response. Use the exact selected package path, version and authority. These checks
and inspection of local hook controls do not require an implementation task.

```powershell
$control = Join-Path $installedPath 'scripts/hook-control.mjs'
node $control status
node $control status PreToolUse
```

The `hooks` map reports the Captain controls for `UserPromptSubmit`, `PreToolUse`
and `Stop`. The aggregate `enabled` flag requires all three. A named query also
reports `selected.enabled`. Check Codex `/hooks` separately for registration,
trust and dispatch. Both layers must allow an event for it to be verified.

During operator-authorized maintenance, coordinate the affected sessions first.
An operator can suspend just the mutation gate from a trusted terminal in the
designated profile with `node $control off PreToolUse`. This preserves signed prompt
capture and the completion check. Keep repository changes on the governed Captain
path while the gate is suspended. Use `node $control on PreToolUse` only when
authorized to restore it. The same controls accept the other two event names.
Omitting the event on a change targets **all three**. Legacy global settings apply
to every event until changed. Avoid toggling the whole profile to repair one event.
If the control file itself is damaged, hooks remain active. An explicit global
`on` can restore valid settings. Preserve the damaged file for diagnosis first.
After a rollback, inspect controls again. Older releases understand only global settings.

## Verify a fresh connection and close out

An installed match requires a fresh connection. Preserve active threads and let
their owners pause or finish work when necessary. Codex can keep the previous
MCP process or registration inventory in memory. Open a fresh connection after
installation. Review any Codex hook trust prompt in the designated profile.
A changed or untrusted hook requires an operator decision.

```powershell
$designatedCli = Join-Path $installedPath 'scripts/release-activation.mjs'
node $activation verify --profile $profile --codex $codex --workspace $probeWorkspace `
  --cli $designatedCli --qualification $qualificationReceipt --release-repo $releaseCheckout `
  --source-integration $integratedDevRevision --production-pr $productionPR --output $activationReceipt
```

Use a trusted disposable workspace for the read-only verification turn. The
command starts a fresh Codex app-server for that profile, opens a new thread,
checks the actual plugin registration and calls `captain_runtime_identity`
through the connected MCP server. It also runs the installed CLI identity
command and observes a fresh read-only turn with completed `UserPromptSubmit`,
`PreToolUse` and `Stop` hooks. Retain the thread, turn and hook run IDs.
If verification is incomplete, inspect the specific state in the receipt and
retry after correcting the registration, path, profile, version or trust issue.
Check an older open session through its connected MCP tool or initialization
metadata when diagnosing a stale process.

| Receipt state | What the evidence establishes |
| --- | --- |
| `reconnect-required` | The package is installed. A matching fresh connection remains unconfirmed. |
| `mixed-runtime` | The CLI and connected MCP evidence disagree. Check the selected path and authority. |
| `hook-verification-required` | CLI and MCP match. No required hook has a verified run in this check. |
| `connected-partial` | CLI and MCP match and some hooks ran successfully. Inspect `hookStatus` and `connection.hookRuns` before relying on a particular hook. |
| `connected-verified` | All three hooks ran on this connection. Release acceptance remains pending. |
| `operationally-accepted` | The installation, connection and required release evidence all passed. |

In `hookStatus`, `disabled` means Codex dispatch is off and `suspended` means
the local Captain control is off. A completed no-op invocation of a suspended
hook earns no verification credit. If the controls changed during verification,
check them again before a fresh attempt. An ambiguous, missing, untrusted or
wrong-source registration needs operator review. Neither a partial connection
nor an installation receipt qualifies an isolated release.

Acceptance requires the current protected `main` revision, the merged promotion
PR with the approvals required by the active ruleset, the existing required
checks and Captain qualification jobs, and the
successful existing Captain qualification workflow at the promoted revision. The
command checks these using your authenticated GitHub CLI. The integrated source
revision must be reachable from protected `dev`. The promoted plugin contents
must match the integrated and qualified product, allowing release changelog
bookkeeping. Fetch the referenced revisions into the release checkout. Retain the
PR and independent verification records with the receipt. Exit code 2 means
operational acceptance remains pending, including when the connection is verified. Open a fresh operator
session under the same designated profile and check its connected identity before
resuming retained work.

To compare an open session with the installed package, save that session's
`captain_runtime_identity` response and pass it to `inspect --connected-identity`.
Use `include_local_paths: true` in a local client when diagnosing path or authority
mismatches and retain the returned paths locally.
For an older connection, record its live MCP initialization version in a JSON
object with a `version` field. The comparison reports a stale or mixed version
and leaves fresh verification pending.

## Continue compatible signed work

For authorized pre-promotion recovery, use the verified isolated installed
package's public stdio MCP server with the original authority directory, passed
explicitly as `CAPTAIN_PLUGIN_DATA`. Start `node dist/server.js` with the isolated
installation as its working directory in the MCP adapter. Confirm the server's initialization version
and exact tool schema against the qualification. If using Codex hooks as well,
verify the hooks resolve the same authority. A disposable profile's default data
directory is separate from the existing task.

Call `captain_runtime_task_compatibility` on a runtime that provides it with the
original intent and repository. The read-only check verifies the signed
revision chain and reports the existing identity, captured policy digest and
schema. A schema or chain refusal requires a runtime that supports the retained
format or an explicitly governed migration. Continue through the ordinary
signed resume and current ownership checks. Ticket-specific recovery and
decisions about evidence reuse remain with the signed lifecycle operation. Keep
the existing task, worktree, frozen commands, receipts and leases.

## One signed Windows qualification

For an isolated Captain feature task already in proof, stage the exact built package in the disposable profile that owns the task. Set CODEX_HOME to that profile and CAPTAIN_QUALIFICATION_RECEIPT to an unused absolute output file outside the checkout. Leave other plugin data overrides unset. From the owned package directory use `npm.cmd run qualify:windows -- --signed-intent <intent-id>`. This invokes the installed server. It never adopts a task from another profile.

The controller runs the existing signed commands once. Build establishes the artifact for the package ticket. The signed ticket runs all test files unfiltered. The launcher and merge smoke start after build, with separate logs. Feature smoke follows the full package ticket and precedes typecheck. Its six disposable fixtures use at most four workers and separate output directories. The runner checks each receipt against the server digest and combines all six into the signed smoke artifact only after all workers exit successfully. Keep the individual failure evidence if a worker fails. A focused smoke pass alone cannot qualify the release. The controller reads back the signed completed state, verifies producer, head, tree, command hashes, timings and coverage, then checks the package bytes again. Keep the report, signed proof log, standalone logs and activation receipt together.

The 25-minute diagnostic and 30-minute deadline include signed closeout. On an independent gate failure use the authenticated failed report and `--retry` with a new output file. Leave interrupted signed operations for Captain's normal recovery. The controller never restarts them. Historical and pre-release contracts cannot be converted into feature evidence. Use standalone qualification when the exact feature contract is unavailable.

Windows builds select Roslyn from the local .NET SDK and keep the .NET Framework 4 runtime references. Use the same SDK for staging and proof. Both executables must reproduce byte for byte. A changed compiler or executable invalidates the package comparison. Never substitute a partial package digest.

## Pre-release proof

For new runs the committed policy executes build, the prebuilt package suite,
feature smoke, typecheck and merge smoke once each. Standalone `npm test`
still builds first. The two merge probes write to
`Temp/automation-scratch/merge/.captain-proof` so a retry preserves the
feature smoke receipt. Reuse earlier proof only when the signed inputs and
artifact hashes still match. Preserve the commands of existing signed runs.
