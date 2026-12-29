# Captain agent-neutral protocol

Captain is the authoritative lifecycle and work-memory service. Codex, Claude, OpenCode, and a future dashboard are clients; none owns the workflow state.

## Transport

Clients launch the Captain MCP server and call the published `captain_*` tools. A client adapter is responsible only for obtaining an explicit user-approved implementation intent and forwarding its own opaque `session_id` and `turn_id`; Captain stores those values as identifiers, not as Codex-specific data.

## Lifecycle

1. Start: an adapter issues a one-time implementation intent. The client calls `captain_begin_implementation`.
2. Work: the client records TDD/proof operations through Captain.
3. Pause: call `captain_pause_implementation` with the operational summary, plan/phase, steps, blockers, and context. Captain writes the signed handoff packet and releases session ownership.
4. Redirect: start the blocker as a normal new Captain plan, then call `captain_link_blocker` to bind it to the paused parent.
5. Resume: the next client includes `[Captain resume: intent-…]`; its adapter issues a one-time resume intent and calls `captain_resume_implementation`.
6. Discover: `captain_doctor` returns paused handoffs and unfinished runs for any client or dashboard.

New start intents carry a display title independent of their immutable intent ID.
`captain_intent_lookup` resolves historical tasks by ID, prefix, label, branch,
or checkout when the client has operator access. The read-only tools
`captain_merge_target_diagnose` and `captain_repository_audit` expose destination
blockers and a repository inventory without publishing state. Restricted clients
receive explicit coverage and an operator route. See the
[repository diagnostics runbook](docs/repository-diagnostics.md).

## Two-step branch integration

`captain_merge_begin` aliases `captain_merge_prep`; `captain_merge_finish` aliases
`captain_merge_back`. Each pair shares its input schema and backend operation.
All spellings use the same signed `merge_id` and session binding. Begin stops at
readiness; Finish requires the same integration authority and retains Prep's gates.

`captain_merge_prep` and `captain_merge_back` own a signed integration record in the existing
source worktree, independent of the implementation run's completed proof. Clients pass their
opaque `session_id`, the exact source/target checkout identities, and the local target branch.
Prep pins the target and returns a `merge_id`; subsequent calls reuse that ID. Pending conflicts
and source-side commits are resolved before captured strictness gates can produce `ready`.
Prep always stops with the target unchanged. Back uses matching user integration authorization,
checks readiness freshness, and fast-forwards only the signed prepared source revision. It retains
Prep evidence without running gates again. `captain_merge_status` is read-only discovery for
the same operation. Keep prior signed implementation/plan proof at its actual revision.

Standalone Prep associates its authenticated merge commit with the exact active
implementation as an intermediate commit, only in its running `implement` phase
and live owning session. Paused, proof and HITL phases are not reopened. Legacy
clients use
`captain_reconcile_merge_implementation({ merge_id, session_id, intent_id })`;
the response is `{ merge_id, implementation, captain_green: false }`. Repeated
matching recovery is idempotent. It retains original proof revisions and signed
merge provenance; it does not grant integration authority or alter Git state.
Recovery after an operator-authorized fast-forward requires the target to equal
the signed prepared source exactly. Back records that exact integration separately
and retains Prep gate evidence. Foreign identities and arbitrary advanced targets
remain refused.

## Plan projection

`captain_migrate_plan_state` migrates explicitly selected Markdown plan files to the bounded `captain:work-state` block. Clients must not edit outside that block when projecting lifecycle state.

## Adapter requirements

- Preserve the one-time-intent and exact-resume-token model.
- Never synthesize an intent ID from a chat/session ID.
- Present the handoff's `resumeDirective` verbatim.
- Treat Captain's canonical worktree and signed run state as authoritative.
- Keep client-specific conversation memory outside Captain's signed work ledger.

## Instruction identity and operational checks

A client turn can carry multiple signed instructions. Select the exact source request
and preserve the original session and repository. Reuse authorization only for the
applicable operation, task and target. Apply revocations before dispatch and on
resumption. A client may present an existing signed identity. It cannot create a
human instruction by passing arbitrary prompt text to the public MCP server.

PreToolUse separates client and workspace effects from protected writes. Only the
latter may need a live implementation permit. Independent controls apply to
UserPromptSubmit, PreToolUse and Stop. All three must be observed for full acceptance.

## Feature ticket selection

For Captain feature work, both the original npm test ticket and the prebuilt package ticket require a selector before Red. Pass `ticket_filter` such as `node:policy.test.ts:denies a Git push` to `captain_record_red`. Use a regular file in the package tests directory and one exact top-level test title. Captain binds the file bytes, command and title. Only a matching assertion failure establishes Red. Use `captain_run_check` with scope `ticket` for Green. Keep the selected test unchanged. A missing test, infrastructure error, timeout or unrelated failure cannot count. This selection never narrows final proof.
