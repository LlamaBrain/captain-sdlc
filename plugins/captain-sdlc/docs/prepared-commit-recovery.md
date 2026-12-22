# Recover a retained prepared commit

Use the same Captain authority store, repository, worktree and task. This
workflow requires the Captain runtime that exposes `commit_recovery` on
`captain_status`, `captain_commit` and `captain_resume_implementation`.
Check the connected tool descriptions and source package when an older installed
runtime still reports a clean-candidate error. Use an upgraded package and
start its MCP transport when installation is authorized.

1. Call `captain_status` with the original implementation's `intent_id`.
   Read `commit_recovery.candidate`, `original_clean_check`, `pending_changes`
   and `next_action`. If the signed operation or checkout binding disagrees
   with Git, use the reported mismatch to investigate that same worktree.
2. For a paused task, obtain its normal resume intent through the client, then
   call `captain_resume_implementation` with `resume_intent_id`. When HEAD
   equals the signed candidate, Captain reconciles it after resuming its owner.
   For an active task, call `captain_commit` once with the exact arguments
   returned by status. The paths, subject, task outcome, final flag and optional
   breaking description belong to the original commit request.
3. When `transaction` is `git_write_accounted`, the signed receipt says Git
   already wrote the reported SHA. A dirty result retains the staged, unstaged
   and untracked deltas and leaves the implementation phase open. The MCP
   commit response sets `isError` so the caller can keep proof and closeout
   pending. A repeated exact request reads the same receipt.
4. Check ownership and scope of the remaining edits. Within the same authorized
   task, call `captain_commit` for the separately selected next commit and run
   its regular checks. Set `final` to true only for the final clean phase that
   should proceed to proof. Preserve unresolved or unrelated changes in place.

A signed non-final, non-merge request can commit its selected paths while
unrelated staged, unstaged or untracked work remains in the checkout. Captain
keeps the implementation open and validates the same signed selection on an
exact retry. If a selected path changes after preparation, restore or account
for that drift before retrying. The terminal commit and proof still require a
clean checkout.

Captain signs the candidate OID, tree and parents before moving the branch ref.
If this evidence is missing or the worktree has unfinished merge metadata
after the ref move, preserve the preparation and inspect the signed operation.
The automatic read-only Git recovery path requires the exact signed candidate
and no pending merge metadata. A permitted advanced recovery also verifies that
the newer revision matches the signed pause snapshot.

## Retained LIN fixture

In the synthetic fixture, A was written and the process stopped before observing
cleanliness. The retained checkout already contained the next scoped edits when
the owner resumed. This MCP invocation uses a normal resume token.

```json
{
  "name": "captain_resume_implementation",
  "arguments": { "resume_intent_id": "resume" }
}
```

The fixture returned these fields in `commit_recovery`.

```json
{
  "transaction": "git_write_accounted",
  "original_clean_check": "unobserved",
  "recovery_clean_check": "failed",
  "closeout_eligible": false
}
```

The fixture then called `captain_commit` with the retained task ID and B's
approved paths.

```json
{
  "name": "captain_commit",
  "arguments": {
    "intent_id": "fixture-task",
    "paths": ["product.txt", "VERSION", "CHANGELOG.md"],
    "subject": "fix(test): phase 1.0.2 (v1.0.2)",
    "final": true
  }
}
```

The result had B as the clean checkout's HEAD, A as B's first parent and two
commit receipts. In the separate fixture with unrelated binary work,
`original_clean_check` was `failed` and recovery kept the index bytes, staged
and unstaged diffs, untracked bytes and stash ref intact. Publication of A to
the fixture's local bare repository had no role in the recovery decision.
