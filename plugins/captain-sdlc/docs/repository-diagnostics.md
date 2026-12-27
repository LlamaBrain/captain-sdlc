# Repository diagnostics and recovery

## Troubleshooting the Codex plugin browser

On Codex 0.180.0, `/plugins` can flicker and close, disconnect the client, or
leave a conversation read-only even when text prompts worked. A large remote
catalog can exceed the shared server's message limit. See
[Codex issue #69145](https://github.com/openai/codex/issues/69145).

Keep the current window open. In a new terminal at the repository root, run

```powershell
codex --no-daemon --disable remote_plugin
```

Open `/plugins` in that session. The flags avoid the shared server and omit the
remote catalog for this launch. Some installed integrations may disappear from
the list. This does not uninstall them or change the shared configuration. A
normal launch restores the usual catalog. Do not clear caches or disable Captain
to diagnose this Codex transport issue.

## Recovering a pending Begin

Use `continue` in the original session. Captain checks the signed reservation
and lease before suggesting a retry. For sessions from before 0.24.4 that have
no session index or active lease, an explicit continuation can also discover
an older reservation. If ownership is ambiguous, use `captain_begin_diagnose`
before retrying. A retry instruction grants no edit permission.

`captain_doctor` lists unfinished runs and up to 25 handoffs at a time. Pass
`next_handoff_offset` back as `handoff_offset` to continue. For one original
request, use `captain_user_request_status` with the selected project's root
and intent ID. Full request histories remain in the signed handoffs.

## Reconcile a repository from a fresh session

Run `reconcile` from the installed plugin before deciding whether to start an implementation. It needs an exact, authorized Git worktree root and the local identity that can read the Captain authority store. `audit` is an alias. Use the full comparison ref when it is known. The audit uses the registered Git common directory to include linked worktrees.

Use the absolute diagnostics script path from the installed Captain plugin that supplies the current hook. Codex caches the plugin at `<Codex home>/plugins/cache/<marketplace>/captain-sdlc/<version>`. The installed `pending-work` skill also identifies the plugin root. In a governed Codex session, use one literal command with forward slashes on Windows. Replace both example paths with the installed script and your worktree root.

```powershell
node "C:/example/installed/captain-sdlc/scripts/repository-diagnostics.mjs" reconcile --checkout "D:/work/example" --target-ref refs/heads/dev
node "C:/example/installed/captain-sdlc/scripts/repository-diagnostics.mjs" reconcile --checkout "D:/work/example" --target-ref refs/remotes/origin/dev --hosted
```

The hook permits `reconcile`, `audit`, `diagnose-target` and `lookup-intent` with the installed script, literal arguments and the current repository's Git common directory. Run the command on its own. Scope a recovery scan to an existing directory within the current checkout from this session. For other exact recovery roots use the authorized operator shell or operator MCP process. Filesystem and Git ownership checks still apply.

An authorized operator can call `captain_repository_audit` before Begin. In a local profile controlled by the operator, register the installed server under `captain-sdlc` and provide the existing authority directory. Replace the example paths with your installed runtime and store.

```toml
[mcp_servers.captain-sdlc]
command = "node"
args = ["C:/example/installed/captain-sdlc/dist/server.js"]

[mcp_servers.captain-sdlc.env]
CAPTAIN_DIAGNOSTIC_SCOPE = "operator"
CAPTAIN_PLUGIN_DATA = "C:/example/captain-authority"
```

Supply `checkout`, optionally `target_ref`, and add `hosted: true` or `inventory_roots` only for authorized sources. The default restricted MCP connection reports `operator_access_required`. Use the installed CLI under the authorized local identity when that happens. A `session_id` selects a comparison session. Operator access comes from the transport.

Read `inventory_coverage` for each source.

| State | Interpretation |
| --- | --- |
| `complete` | The source was checked. An empty list is a verified empty inventory for that source. |
| `partial` | Only observations within the stated limits are available. Check `coverage_gaps`, `changed_during_inspection` and the hosted state before using the results. |
| `unavailable` | Captain could not inspect the source or the source was omitted. Its unknown records and totals are `null`. |

`local_git` records branches and registered worktrees. `task_continuity` includes signed pending and historical work. With missing authority, Git observations remain visible and ownership stays unresolved. Read `unmatched_git` as provisional under incomplete coverage. Remote-tracking refs are cached comparison pins. `--hosted` reads the configured GitHub origin through the authenticated provider and includes observed open, closed and merged PRs. Captain retains any cached observation with its age and coverage when the provider cannot complete a refresh. Use the exact repository and task selectors for `captain_project_task_evidence` or the pinned published reference for `captain_read_task_evidence`.

Inventory findings never authorize Begin, publication, lifecycle changes or retirement. Use the applicable approval and signed lifecycle workflow for any subsequent action.

The Begin and Resume response includes a bounded `reconciliation` summary before a new checkout is allocated or the retained task resumes. `awaiting_begin` identifies a signed request without a worktree. `legacy_branches` lists unassigned local branches whose tips are outside the observed primary ref, including branches between checkouts. Expand the summary with the operator audit to see exact source, target, local and published revisions, integration and acceptance, and signed retirement obligations.

A short request such as “let’s work on water performance” can use the existing signed Begin workflow without a plan marker or external ticket. The prompt hook supplies the exact source event for the task adapter. A larger work order can carry the original text and an optional `plan_reference` label and SHA-256. Use `plan_paths` for approved plan files already committed in the repository. Typed `external_task_ref` values are optional local references.

For example, a signed task can have local head A and published head B while the tested head is C. The audit keeps those revisions separate and reports the next publication or verification step. A task with a signed integrated commit and unfinished device QA remains visible after its checkout retires through its task, integration and acceptance evidence.

To continue a known task, call `captain_intent_lookup` with the exact ID or scoped label. For a compatible signed handoff, make the resume request through your client or call `captain_issue_intent` with `action: "resume"` and the existing `resume_of` selector. Apply the returned one-time token using `captain_resume_implementation`. Review ambiguous ownership through the full audit before requesting a takeover.

Optional `CAPTAIN_RECONCILIATION_HOSTED=1` lets the local runtime check the signed draft's repository, PR and current heads during Begin and Resume. A changed or closed draft is reported as blocked. If a refresh fails, the summary retains any blocker from the last observed hosted state and labels the observation stale. Startup has a bounded wait so unrelated work can proceed with incomplete hosted evidence. `--inventory-root` accepts exact authorized directories on any volume and checks direct children for Git markers and supported archive manifests. A root at the drive boundary, an inaccessible root, a missing proof file or an unbound displaced Git marker yields an explicit gap. Inventory preserves all of the observed source data. Use the separate CAP-001 workflow to retire a verified source or recover an existing retirement obligation.

## Draft publication and retry

Use the existing review and push route in shared repositories. `captain_publish_draft` supports `preview: true` for the exact repository, run, source head, expected remote head, target head and explicitly publishable draft text. For a manually created PR, include its exact `existing_pull_number` to bind it after confirmation. The tool verifies the repository origin, signed task ownership and exact observed PR. A protected or shared workflow keeps its existing publication, review and merge gates.

Solo repositories can commit `.captain-sdlc/publication-policy.json` before Begin. The signed base pins the policy, and Captain compares it with the current local integration target before a write. Local-only mode preserves local work. A missing configuration uses manual mode.

```json
{
  "schema_version": 1,
  "mode": "solo",
  "repository": { "id": 123456789, "fullName": "example/project" },
  "target_ref": "refs/heads/dev"
}
```

Before a prolonged check, pause or handoff, use the existing scoped `captain_commit` workflow to retain meaningful progress. Use `final: false` for a checkpoint that leaves the task in implementation. Verify the exact clean commit with `captain_verify_checkpoint`, passing its full `expected_head` and a captured `ticket`, `feature-smoke` or `affected-regression` scope. Captain records local verification separately from full proof. A failed local check retains the result and leaves the source unpublished. When an immediate stop or an earlier phase precludes an authorized commit, Pause retains the worktree and reports the unpublished state and next action.

For first publication, preview `captain_publish_draft` and review its exact `approval_digest` and public text. Capture `Approve draft publication <digest>` through the repository-bound Codex prompt hook. Retry with the same arguments and `preview: false`. In configured solo mode that action also binds the reviewed publication selection for prompt automatic publication of the first substantive, locally verified checkpoint. Restore an uncertain publication by reconciling its exact signed attempt. Captain checks authenticated host state before advancing and keeps the attempt visible when the effect cannot be verified. When the published or target head changes, inspect the audit evidence and select the current exact revision before proposing another write.

Draft body creation uses only the reviewed public fields. Checkpoints append Captain comments, preserving human edits to the body and discussion. An explicit local-only disposition leaves the task discoverable without publication. On Resume, Captain returns the retained task, branch, local checkpoint and publication status. Reconcile an interrupted attempt before creating or advancing anything. A deliberately closed PR stays closed. Readiness and integration use the signed draft number and remain subject to full proof, protected review, Merge Prep and Merge Back.

The diagnostics read signed Captain evidence and local Git state. They produce no lease, commit, stash, fetch, retirement, or merge. Keep the full intent ID for operations and use the task label to identify the work.

## Recover failed proof on the same candidate

Use the qualified runtime's public MCP tool list to confirm that
captain_prove supports recovery. Resolve the exact intent and current owner.
If the task is paused, resume that intent through its signed handoff. Give
captain_prove the retained intent ID. Captain checks the active lease, the
clean final commit and tree, the captured proof policy, and the recorded
transition from a failed proof gate. A source change follows the ordinary
commit and proof workflow.

A signed checkpoint can satisfy a matching full-proof scope when the command,
source inputs and required artifact still match. Captain keeps the original
failure and successful retries in the run, records the receipts it reuses,
and executes the outstanding gates in the captured order. A filtered retry
covers only its recorded command. A newer failed result for the same inputs
leaves that gate outstanding. The resulting full proof still follows any
captured human review before completion.

Older checkpoint receipts may bind the command, commit, tree and source
manifest while omitting predecessor artifact digests. A captured npm ticket
that runs its own build before its tests can remain applicable to the same
source. Rerun scopes whose required producer outputs or input artifact digests
are missing or changed. Use the same signed task with a qualified compatible
runtime and the authorized authority store. Coordinate installation and activation
with the operator who owns the runtime.
Let earlier calls for this task finish before using the qualified runtime as
the sole writer for its recovery.

If a call is interrupted, inspect captain_status before retrying. Completed
gate receipts survive interruption. A live or unverified worktree producer
lease blocks concurrent proof until its owner and output operation are
reconciled.

## CV1 destination preflight

Call `captain_merge_target_diagnose` once before attempting Prep for a queue that shares a destination. Supply `target_worktree`, the full `target_ref` (`refs/heads/mt/feat/material-design` for CV1), the current `session_id` when available, and the waiting local refs as `source_refs`. Each source must resolve in the same Git repository as the destination. The report pins the target HEAD and lists the branch lease, target dirt and any unfinished Git operation as independent blockers. Recheck the report when it says evidence changed during inspection.

The older `captain_merge_diagnose` finds signed operations for one caller's exact pair. An empty `operations` array can accompany a held lease. Use the destination report to distinguish a verified foreign operation, a held lease with missing or contradictory owner records, permission failure, an unavailable authority store, and an authenticated absent lease.

An authorized operator can run the same diagnostic from a local shell. Use the same Captain authority directory as the affected service. The command accepts the checkout and ref alone. Include your existing Captain session ID to compare ownership or obtain session-bound diagnostic selectors.

```powershell
node plugins/captain-sdlc/scripts/repository-diagnostics.mjs diagnose-target --checkout $targetCheckout --target-ref refs/heads/mt/feat/material-design --session-id $sessionId
```

1. Read the holder, lease generation, worktree, operation phase and last available signed action. A verified owner continues its own operation or hands it off. A completed run uses the existing terminal proof cleanup when the recorded owner permits it. An interrupted merge uses `captain_merge_status` and its supported recovery selectors only after owner-stop verification.
2. For a proven terminal pre-workspace reservation, use `captain_failed_begin_lease_diagnose` with the returned repository and branch bindings. The owner uses `captain_cancel_failed_begin` when its own stopped-owner evidence permits cancellation. An operator uses `captain_repossess_failed_begin` only with a verified selection and explicit repossession authority. For an eligible orphan legacy reservation, use `captain_branch_lease_diagnose` and conditionally `captain_repossess_branch_lease`. The mutation verifies the selected holder, generation, HEAD and later progress again. Preserve the receipt. Old or opaque ownership alone leaves the lease held.
3. Review the notebook independently. The report gives staged status, working SHA-256, index OID, policy eligibility, note IDs and the available provenance. A note's `mcp` transport label identifies neither the writer nor its checkout authority. If the two changes can be attributed to the authorized task, review their contents and call `captain_finalize_bookkeeping` with the target `worktree`, your `session_id`, the exact `paths`, the authorized `task_id`, a bookkeeping subject, `disposition: "commit"` and `expected_snapshot` from `dirt.notebook_disposition.expected_snapshot`. Use a stable `finalization_id` for retries. The operation rechecks identity and hashes before accepting the request. The captured commit policy and its pinned release checker still apply. Unverifiable ownership requires an explicit disposition for the displayed paths and hashes. A changed hash or other dirt leaves the checkout blocked.
4. After any authorized bookkeeping, rerun destination diagnosis, confirm the new HEAD and cleanliness, then recheck the first source. In a Prep-only workflow, run ordinary `captain_merge_prep` against that current target and stop at readiness.

For the historical CV1 case, these are diagnostic steps for the operator managing the existing integration. The available fixture facts establish neither an abandoned lease nor ownership of the open notebook edits.

### Disposable CV1 examples

The two-caller regression initially returned `operations: []` from pair diagnosis. The destination report returned `state: held`, `owner_match: other`, `ownership_evidence: missing_record`, and two blockers, `branch_lease` and `target_dirt`, with all four waiting refs. In a second scenario the operator report linked the lease to **Merge preparation**, source branch `task`, phase `verifying`. Restricted MCP returned `verified_restricted` and the local diagnostic command.

The public transport test captured these fields from the second scenario.

```json
{
  "before": { "operations": [] },
  "after": {
    "state": "held",
    "phase": "verifying",
    "task": "Merge preparation",
    "owner_branch": "task",
    "owner_match": "other",
    "affected_sources": ["refs/heads/queue-a", "refs/heads/queue-b", "refs/heads/queue-c", "refs/heads/queue-d"]
  },
  "restricted": {
    "evidence": "verified_restricted",
    "command": "node plugins/captain-sdlc/scripts/repository-diagnostics.mjs diagnose-target --checkout <target-worktree> --target-ref <full-ref>"
  }
}
```

In a separately authorized fixture, exact-generation repossession left notebook dirt visible. Scoped bookkeeping preserved the open note, advanced the target HEAD, and cleared the remaining blocker. Prep reached signed readiness with the refreshed target HEAD, index and notebook bytes unchanged throughout Prep.

### Captain Notes write attribution

Captain SDLC reads tracked notebook files and committed bookkeeping policy. Captain Notes owns the writer. Its write contract should accept verified Captain task identity and the canonical worktree binding, verify the current signed ownership against the Git common directory, checkout Git directory and ref, and recheck identity before publishing. The write receipt should bind the writer principal, timestamp, note IDs and prior/new hashes for both notebook files. Do not silently fall back to the primary checkout. Standalone notes can be explicitly unattributed. Existing unverifiable writes remain eligible for a scoped operator review.

## Intent names and lookup

`captain_issue_intent` accepts `task_title` and `milestone`. Choose a short public title suitable for a Git ref. The signed intent stores its label before a worktree exists. A verified task ID supplies a fallback label. New generated branches use `captain/<task-slug>-<disambiguator>` and retain their signed worktree mapping across retries. Explicit branch bindings and existing legacy branches retain their refs. The title and short ID are display fields.

Use `captain_intent_lookup` or the local CLI to resolve a full ID, unique prefix, title, branch or worktree. Duplicate labels and prefixes return candidates. Existing signed intent, run, merge and lease records supply historical context without migrating them.

```powershell
node plugins/captain-sdlc/scripts/repository-diagnostics.mjs lookup-intent --checkout $checkout --query 'LIN Water Crest'
```

In the public transport fixture, a signed **Navigation fixture** reservation returned `phase: "reservation"` and `owner_branch: null`. A separate lookup of `captain/intent-deadbeef-legacy` returned the verified task label **LEGACY-1** and retained its original branch.

## Outstanding intent audit

Call `captain_repository_audit` with `checkout` and, when the recorded destination is ambiguous, `target_ref`. Pass a full local ref. The audit uses local cached upstreams and pins the target OID. It reports counts by verdict, the safe-retirement candidates, at-risk work, shared blockers, per-intent findings, and unmatched Git work. Consult `coverage_gaps` and `changed_during_inspection` before relying on a verdict. An empty or restricted authority view carries a coverage result. Any later authorized retirement or lease release requires fresh evidence.

The inventory covers Captain's local authority and Git. Editor claims held only by an external service require that service's evidence. Unavailable worktrees, index flags, filters and submodules can limit what the audit verifies. Preserve unresolved work until the missing evidence is available.

```powershell
node plugins/captain-sdlc/scripts/repository-diagnostics.mjs audit --checkout $checkout --target-ref refs/heads/mt/feat/material-design
```

The mixed disposable fixture produced seven rows.

| Verdict | Count | Fixture evidence |
| --- | ---: | --- |
| Safe to retire | 1 | Clean, integrated task with verified terminal evidence |
| Preserve work first | 2 | Untracked `unsaved.prefab` and a squash with `remaining.txt` |
| Recover first | 1 | Signed prepared commit |
| Keep active | 1 | Current protected task |
| Unknown | 2 | Missing checkout and a registered intent with no terminal receipt |

The report also found a detached unpublished commit, one unattached stash, and a destination lease with no readable owner that blocked four merge operations. A separate verified empty-reservation fixture becomes eligible for retirement after its exact generation is revoked. Its replacement lease remains held.

## Transport and activation

Check `tools/list`, the connected MCP version and the hook source after upgrading Captain. Restricted MCP returns a redacted destination report or an explicit audit and lookup access gap. For retained commit A followed by dirty edits B, see [Prepared commit recovery](prepared-commit-recovery.md).
