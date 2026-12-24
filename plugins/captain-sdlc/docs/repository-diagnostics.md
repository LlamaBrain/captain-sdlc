# Repository diagnostics and recovery

The diagnostics read signed Captain evidence and local Git state. They produce no lease, commit, stash, fetch, retirement, or merge. Keep the full intent ID for operations and use the task label to identify the work.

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

The source MCP server advertises all three diagnostic tools through `tools/list`. Restricted MCP returns a redacted destination report or an explicit audit and lookup access gap. A local operator with OS access to the same authority store can use the CLI. An operator-owned MCP process may be launched with `CAPTAIN_DIAGNOSTIC_SCOPE=operator` and the existing authority directory supplied through `CAPTAIN_PLUGIN_DATA`. Keep that process within the authorized operator boundary. An MCP request's session field selects the comparison session and cannot enable operator access.

The installed `0.12.7` runtime checked for this task has the existing pair, branch-lease and failed-Begin diagnostics. It lacks these three new entry points. Build the source with `npm run build`, use its `dist/server.js` with an isolated authority directory to verify the tools, and refresh MCP discovery after a separately authorized deployment. Until then, use the existing installed diagnostics with their exact selectors. For retained commit A followed by dirty edits B, see [Prepared commit recovery](prepared-commit-recovery.md).
