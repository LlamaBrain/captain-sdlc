# Recover an interrupted proof producer

Keep the original worktree, commit and Captain authority. First check the signed task status.
If Captain has a terminal receipt for the producer, normal proof resumption can settle
the lease. For an interrupted proof with no terminal receipt, a missing PID alone
cannot establish that all descendants stopped.

An operator can run the following from the verified Captain package in the original
authority on the machine that owned the producer. The only argument is the original
task worktree. The command resolves the intent from its directory and checks the
signed worktree binding.

```text
node scripts/recover-proof-producer.mjs <owned-worktree>
```

- A live or uncertain PID, foreign host, missing signature, changed run or ambiguous
  generation stops recovery. Keep the lease intact and inspect that specific failure.
- `restart_required` records the stopped producer, candidate and current boot in
  `proof-producer-observations`. It leaves the lease held. Preserve the task state and
  save other work. After an operator-approved restart on the same Windows or Linux
  host, repeat the command. A new terminal or daemon is insufficient.
- `interrupted` confirms an independently observed subsequent boot, a signed
  `proof-interruptions` receipt and release of that exact generation. A partial Captain
  package TAP report is archived under `proof-incomplete-output` before release.
  Other command outputs remain in their existing locations. Repeating the command
  can finish an interrupted release without adopting a newer generation.

Resume the original task if paused and call `captain_prove`. The interruption grants
no test credit. Normal source, command, input and artifact checks determine which
successful receipts remain reusable. Retained-storage leases and other operations
have separate ownership rules and are outside this recovery path.
