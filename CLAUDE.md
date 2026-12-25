# Working in captain-sdlc

This repository ships the Captain SDLC plugin and maintains the shared SDLC
contracts, design records and roadmap. Use the installed, compatible
[captain-sdlc-enforce skill](plugins/captain-sdlc/skills/captain-sdlc-enforce/SKILL.md)
for enrolled work. Use [pending work](plugins/captain-sdlc/skills/pending-work/SKILL.md)
to check relevant ownership and accepted evidence. Check the runtime, tooling
and hook coverage in the [plugin guide](plugins/captain-sdlc/README.md).
Report unavailable coverage before relying on Captain enforcement.

## Repository contracts

- Use `dev` as the integration lane and use the approved squash PR route for
  `main`. Keep parallel task ownership and exact branch bindings. See
  [ADR-0017](ADR/0017-git-branching-model-squash-to-main.md).
- Use the captured Captain policy for effective commands and proof. The plugin
  has TypeScript checks, package tests and smokes. Documentation links are
  checked by the Docs workflow. The [enforcement contract](enforcement-contract.md)
  describes how these requirements apply.
- Preserve approved scope, frozen criteria and signed evidence. Use the
  [plan lifecycle](plan-lifecycle.md) for plan authoring and human review.
- Number ADRs in `ADR/NNNN-slug.md` with Problem, Solution and Alternatives.
  Link new ADRs from `ADR/index.md`. Use `Roadmap/M<n>_NAME.md` for milestone
  records. Keep milestone identity separate from SemVer.
- Preserve the design set's `Updated:` and `Version:` headers and role-tagged
  fences. Keep `scratch.md` and disposable task scratch local.
- The separately configured [Claude Code hooks](tools/hooks/README.md) apply in
  the environments that load them. Use the plugin's canonical skills and
  captured repository policy for the enrolled workflow.
