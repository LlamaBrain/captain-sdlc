# Working in a Captain SDLC project

Copy the text in **Consumer root guidance** into the entry file your client
actually loads, such as `AGENTS.md` or `CLAUDE.md`. Supply the repository-specific
references. Use the [installation guide](plugins/captain-sdlc/README.md#installation)
to verify the compatible plugin, skills, tools and hooks in that client. Use the
[OpenCode adapter guide](plugins/captain-sdlc/README.md#opencode-first-class-adapter)
when that adapter is the configured entry point. Use the
[quota-aware verification runbook](plugins/captain-sdlc/docs/quota-aware-verification.md)
when selecting checks or scheduling hosted verification.

## Consumer root guidance

```markdown
# Working in this repository

Follow this repository's domain architecture, product scope and project-specific
review and test requirements. Link the developer guides for implementation recipes
and record any approved local exceptions here.

For enrolled work, invoke the installed captain-sdlc:captain-sdlc-enforce skill.
Check the target and relevant ownership, then use its Begin or Resume route.
Use the run's captured committed Captain policy for commands, proof profiles,
artifacts, branch roles and release and commit settings. Keep any additional
approved repository gates. Resolve conflicts before editing.

Use captain-sdlc:pending-work to investigate relevant retained tasks and
captain-sdlc:changelog for the configured changelog workflow. Invoke
captain-sdlc:merge-prep or captain-sdlc:merge-back for the authorized operation.
Merge Begin aliases Prep and Merge Finish aliases Back. Preserve the exact
task, target authority and saved readiness.

If the installed version, skill, tool or hook is missing or incompatible, report
the gap before relying on Captain enforcement or mutating an enrolled task.
For an unenrolled repository, use its ordinary Git, review and verification
workflow. Use captain-sdlc:worktree-storage for ordinary worktree isolation
when available and applicable. Record evidence under the ordinary workflow.
```

The installed workflow owns authorization, task ownership, proof and recovery.
The consumer's captured policy owns concrete requirements. Consumer agent
guidance owns the domain and additional approved gates. Developer guides explain
how to perform project-specific work. A pre-merge independent review has a
different entry point and purpose from an approved pre-implementation plan
review. Keep the plan gate wherever it applies. Keep repository guidance for
applicable legacy integrations, including any shared
[conventions](captain-sdlc-conventions.md) they depend on.

## Migrate four local merge wrappers

Find the actual callers and compare their approval, readiness, target and proof
behavior to the installed release. Use equivalent skill references for the
shared procedure and keep project-specific instructions where a caller needs them.

| Local wrapper | Canonical installed skill | Check before changing the caller |
| --- | --- | --- |
| Merge Prep | [`captain-sdlc:merge-prep`](plugins/captain-sdlc/skills/merge-prep/SKILL.md) | Prep-only stops at readiness. Keep an already authorized continuation bound to the same target. |
| Merge Back | [`captain-sdlc:merge-back`](plugins/captain-sdlc/skills/merge-back/SKILL.md) | Carry the saved readiness and matching integration authority. |
| Merge Begin | [`captain-sdlc:merge-begin`](plugins/captain-sdlc/skills/merge-begin/SKILL.md) | This alias uses the Prep operation. Preserve the merge ID. |
| Merge Finish | [`captain-sdlc:merge-finish`](plugins/captain-sdlc/skills/merge-finish/SKILL.md) | This alias uses the Back operation. Preserve the merge ID. |

For a consumer such as Dirigible with an existing local fallback, walk the same
caller with the compatible plugin available and unavailable. With the plugin,
resolve both names through the installed skill list and carry the same signed
readiness through Prep and Back. With the plugin unavailable, apply the existing
consumer-approved local path only where its prerequisites and authority allow it.
Use that path's own verified readiness end to end. An enrolled task that needs an
unavailable Captain operation stays blocked. Keep the consumer's verification,
independent plan review and domain rules until its owner verifies equivalent
coverage.
