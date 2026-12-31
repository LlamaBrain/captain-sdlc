# Quota-aware verification

Verification is a scarce engineering resource. Preserve required regression coverage, independent review, exact-input proof and protected-branch checks. Prefer focused local verification, reusable applicable evidence and the smallest sufficient required hosted qualification. Launch, duplicate, retry or rerun hosted jobs only for an attributable need or an applicable policy requirement. Treat unnecessary hosted runs as a measurable loss of delivery time, compute and budget. Budget optimization tasks, stop discretionary work at a meaningful success floor or plateau, and obtain explicit authorization before expanding proof or spending additional discretionary hosted resources.

Apply this principle to every Captain-governed task, including documentation. Use the verification requirements captured for the task at Begin. Before an operation that can start hosted jobs, identify the required check, the exact input and the publication or workflow event that starts it. Use the existing approval path for required hosted proof and retain outstanding proof in the signed handoff when work pauses. [Captain enforcement and proof workflow](../skills/captain-sdlc-enforce/SKILL.md) · [Publication guidance](repository-diagnostics.md#draft-publication-and-retry)

Use the [hosted Actions discovery runbook](hosted-actions-discovery.md) to inspect completed runs, compare their applicability and prepare a scoped CAP-PERF-RECON proposal.

## Captain package selection

For new Captain runs that capture `qualificationImpact: 1`, inspect the signed ticket command before Red. The base is the exact Begin commit, or the actual target commit for standard Merge Prep. A missing base or unrelated history blocks selection. Keep the commands in previous signed runs unchanged.

1. Record the intended behavior and regression before invoking the gate. The runner prints its decision and appends it to `Temp/automation-scratch/qualification-impact.ndjson` under the package. Match base, HEAD, changed inputs, consumers, selected files, exclusions and reasons to the task. This log is diagnostic. Only Captain can issue or reuse signed evidence.
2. Check the failing cases at Red and rerun the ticket after the repair. The ticket may add downstream consumers. Green requires the original failed cases to pass, even after a restart or a wider selection. Empty selections, missing files, ambiguous failures and skipped regressions need investigation. Test expression changes can invalidate the original case. For dynamic tests the file digest may also be required.
3. For an isolated package edit, the ticket follows imports and includes known dynamic consumers. Documentation changes validate formatting, local links and supported example syntax. A document referenced as data requires consumer coverage. Deletions, unknown dependencies, unmapped output and uncertain process boundaries widen to the package suite. Applicable launcher changes additionally require the Windows test entry. The ordinary package glob excludes that entry.
4. Development tickets prepare their own build when running tests. Final proof uses its build gate and runs the ticket once alongside the captured smoke and type checks. Pre-release and strict merge require full ticket coverage. The additional pre-release gate runs the merge smokes. Preserve all other required gates and verify fresh inputs when the target moves.

For a local diagnostic only, from the repository root use `npm --prefix plugins/captain-sdlc run test:impact -- <base-commit> --prepare` with the full pinned commit ID. Append `--full` when full coverage is required. Use `npm --prefix plugins/captain-sdlc run test:package -- tests/example.test.ts` with a real explicit path after building for a single-file diagnostic. Omitting paths on that command selects the entire package.

## Consumer adoption

Consumer instructions can link to this page and direct agents to the installed Captain workflow. Keep project-specific verification, platform coverage, review and release requirements in the consumer's own guidance and policy. When the installed Captain workflow is unavailable, identify that gap and follow the repository's authorized fallback. [Consumer instruction example](../../../CLAUDE.example.md)

The shipped enforcement skill and consumer instruction example link here for quota-aware verification guidance.
