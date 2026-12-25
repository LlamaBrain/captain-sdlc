# Captain SDLC enforcement contract

The [installed Captain plugin](plugins/captain-sdlc/README.md) owns the common
lifecycle for repositories enrolled through committed `.captain-sdlc/codex-policy.json`.
It captures the proof contract and the commit policy at `commitPolicyPath` when
configured. Separately enrolled Captain Orchestrator and claude-release workflows
use their own integration and release contracts. [ADR-0025](ADR/0025-branch-driven-release-manufacturing.md)
defines branch-driven adoption and supersession.

## Verification and task identity

Use the run's captured commands, profiles, artifacts and human gates. A generic
build or smoke instruction cannot add or remove a captured check. If a profile
requires focused ticket proof, use the captured ticket selection. When it
requires broader build, smoke, regression or release proof, run the applicable
checks. Retain results at the actual revision and reuse them only while their
recorded inputs and policy still apply. Checkpoint verification and final proof
have distinct scopes. The [enforcement skill](plugins/captain-sdlc/skills/captain-sdlc-enforce/SKILL.md#checkpoint-and-publication-cadence)
and [plugin proof guide](plugins/captain-sdlc/README.md#local-verification) describe
these operations.

Preserve task identity and the `Implements:`, `Completes:`, `Needs-QA:` and
`Captain-Run:` relationships where required. Review, compatibility adjudication,
Git merge permission, release verification and publication are separate authorities.
Use the [documentation transition](plugins/captain-sdlc/README.md#documentation-only-work)
for eligible prose. It enters implementation without RED and retains captured
proof. Agent and skill instructions require the supported control-change route.

## Atomic implementation history

Approval requires a clean owned worktree descended from its pinned base. Each implementation commit must satisfy the captured contract; imported history requires existing prepared-merge authority. Preserve the executable runtime's atomic-commit and protected-branch constraints. Approval inspects recorded commits. Staging and commit creation remain separately governed operations. Do not infer permission to rewrite history or bypass a required review.

## Exclusive commit modes

An adopted branch_driven policy requires valid Conventional Commit intent, nonempty compatibility descriptions, unchanged configured version values in implementation history, and durable semantic/task traceability. Workers do not update a common changelog. Release-intent validation combines commit intent and supported-contract evidence; missing evidence is explicit. The Codex plugin requires a captured trusted release-intent proof command in this mode.

At configured candidate and stable boundaries, the adopted release workflow
calculates aggregate impact from an explicit baseline and target, compiles the
selected changelog and synchronizes configured version surfaces. Use the enrolled
release tool at that boundary. A MAJOR candidate requires revision-bound human
compatibility adjudication. NONE, PATCH and MINOR introduce no additional semantic
approval once their checks pass.

Legacy per_commit policies and already signed runs retain their captured version suffix, deterministic version-surface mutation and version-linked changelog requirements until explicitly migrated. This is migration compatibility, not an alternate rule to apply simultaneously to branch_driven work. Bootstrap/supplemental commits obey their own captured policy.

## Protected promotion and squash history

Branch roles and transitions are configurable. Preserve repository protections and squash-only production contracts. Promotion metadata reaches protected branches through an authorized PR. Captain derives durable Captain-Changes transport from Git, checks the actual destination payload/footers, and retains exact release verification. claude-release tags only the final verified release commit following successful integration. Caller-supplied manifest JSON is not permission or verification.

## Containment and enforcement

Captain-owned worktrees remain under the primary repository's
`.captain-sdlc/worktrees` container. The enrolled runtime validates captured
policy, and compatible active hooks guard mutation in the supported client. CI
and host protections apply at their configured boundaries. Verify the installed
client and hook coverage before relying on enforcement. New policy applies to
its authorized scope and preserves old signed evidence.

The Codex plugin pins releaseIntentChecker.path and sha256 from the trusted base, requires the bundled checker outside repository-controlled source, synthesizes its command, and validates its digest before and after proof. The checker must enforce exact revision, compatibility and human-decision requirements. A mutable in-repository checker or an always-successful manifest printer is insufficient. Configured commit.type_impacts extends nonbreaking types. Version surfaces can additionally protect JSON mirrors through json_pointers. The governed commit API uses breaking_description to retain a compatibility description in the signed request and Git message.
