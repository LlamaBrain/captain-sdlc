# Roadmap
Updated: 2026-04-08
Version: 0.1.1

Created: 2026-04-08

Last Updated: 2026-06-11

## Planning Model
Two orthogonal axes (ADR-0002 — *SemVer is process, milestones are design*):
- **Versions get tags.** SemVer, assigned per commit by claude-release from Conventional Commits. Process, mechanical, continuous — not tracked in this roadmap.
- **Milestones get releases.** Design, effort-gated (ship when the work list hits zero, not on a date). Two kinds:
  - **M** — a numbered *build* milestone (a feature / capability).
  - **MRC** — a *release* milestone: a named release push the project defines. The ladder is a design choice, not a fixed scheme (a tool might run MVP → Alpha → Beta → Release; a game, Early Access → Launch → DLC).
- A milestone ships on top of whatever version the commit stream is at — it's a release push, not a tag, and can span many version bumps. Files follow `{M|MRC}{n}_{NAME}.md`.

## Definition of Done
- [ ] Every concept doc is mapped to an M build milestone or listed in Unmapped Concepts with a reason.
- [ ] Every M has an anchor (Concept / Plan / ADR / Inline thesis).
- [ ] Every M has a position in the prerequisite DAG (or marked parallel).
- [ ] The DAG is acyclic.
- [ ] Every MRC release milestone has a gate (M-cluster) and a criterion.

## CAP-001 worktree lifecycle

CAP-001 is in integration and qualification. The primary Captain checkout uses `dev`. Eight checkouts, thirteen local topic refs, and four hosted topic refs were retired after checking integration, local work, ownership, dependencies, and proof. G04 prepared commits landed through PR #14 at `c62d1fe05eabda455ab32cd49dbcf913cf29c301`. G05 Git LFS has an independent signed qualification scope. Historical sources with active reservations, unresolved scope, or missing exact proof remain protected. [Historical reconciliation](./.captain-sdlc/closeouts/cap-001-phase-a-20261222.md).

PR #15 landed automatic retirement recovery on `dev` at `715708671dbc8bf91345b7f9d4966683e23b9f9e`. The development package recovered from real GitHub squash acceptance and each cleanup interruption. Two simultaneous unrelated starts converged on one signed result. Retained storage compaction adds separate byte accounting and recovery while keeping a dirty worktree resumable. Each open scope needs exact CI and integration before protected promotion, installation and installed-runtime qualification. [CAP-001 worktree retirement](./plugins/captain-sdlc/docs/cap-001-retirement.md).

## 1.0 Thesis
Captain SDLC is a series of independently-versioned tools — like a swiss army knife — that enable creatives to smooth away the processy bits of solo Unity game development that do matter (SemVer maintenance, roadmaps, mechanical QA, contract enforcement) but don't deserve human attention. Each tool bridges idea-space to plan-space via Socratic interview. Tools eat the process; the human eats the design. — anchor: `./README.md`

## MIN PLAY Waypoint
**Substantially reached 2026-05-29.** M5 shipped: claude-release cut **v0.4.0 through its own gate** (`09d77a2`, tag `v0.4.0`) — Step 3.5 read `.captain-sdlc/release-gates.yaml`, ran the dependency audit, and returned proceed before committing. The refusal path, per-gate override (reason in commit message), and per-project config are live; the **trace half** of the criterion (`release.gate.summary`/`override` events) lands with the trace-emit fast-follow. First proof of the idea→plan→mechanical-verify→gated-release chain on a real release.

RC: M5_RELEASE_GATES_MINIMAL. Criterion: claude-release refuses to publish a release when configured ATH smokes fail or the dependency audit reports any blocking CVE, with override recorded in commit message and trace. Proves the idea-to-plan-to-mechanical-verify-to-gated-release chain on the lightest possible payload.

In the orthogonal model this is the first release milestone — the MVP-equivalent push. Further release milestones (the MRC ladder, likely MVP → Alpha → Beta → Release) are added as MRC-prefixed rows in the milestone table below once their scope firms up; per ADR-0002, build (M) and release (MRC) milestones share that one table, distinguished by prefix.

## MToolKit Re-Disposition (2026-05-28)
MToolKit was ratified as a *runtime blade* of the knife (ADR-0010). Crediting the developer's existing back-tech (MToolKit + the `TemplateGameBuildScript` build template) and deferring what's premature for solo dogfooding, the 26 open milestones re-disposition four ways. Principle: **process blades detect MToolKit and lean on it when present, degrade gracefully when absent** — so these dispositions hold for MToolKit projects (Dirigible) and fall back toward Build / not-applicable for small ones (BeforeTheShade).

**Have** — capability is existing back-tech; the milestone reduces to a gate / wrapper / templatize:
- M8 EDITOR_PERF_INSTRUMENTATION — **verified present**: Dirigible `StartupProfiler` + `StartupPerformanceBudgetAsset` (configured budget) + `StartupGrade`, installer-wired and Serilog-emitted, on MToolKit's `IStartupProfiler` hook. Scope nuance: startup-phase + static-budget (not gameplay-frame, not auto-captured baseline).
- M13 CONTRACT_TESTING_MECHANISM_A — pattern proven in Dirigible (`WorkstationCapabilityRoundTripTests`) + MToolKit `SchemaHashWalker`; templatize + gate.
- M14 SAVE_MIGRATION_TESTING — **verified richer than flagged**: a mature golden-corpus harness across 12 domains (golden_*_v*.es3, drift-hash pinning, reproducible `[Explicit]` generators). Posture nuance: Dirigible *refuses* pre-current saves (`RefusedFatal`, no migration bodies) rather than migrating them — so "old saves still load" needs migration bodies (deliberately unwritten pre-1.0), while "old saves refused loudly" is already done. Migrate-vs-refuse is a per-project policy call.
- M21 CICD_HEADLESS_BUILD — `TemplateGameBuildScript` (dev/stage/prod, IL2CPP, Addressables, headless `-executeMethod`) is back-tech; add commit trigger + test-gate.

**Thin** — build a thin layer on an existing MToolKit primitive, not the generic thing:
- M2 TRACE_SCHEMA_FIRST_EMITTER — Slog JSONL emitter exists; add `schema_version` + a typed event envelope.
- M4 PRIVACY_FRAMEWORK_ACTIVATED — consent plumbing exists; classification is doc/policy (defer-leaning; no real player data in dogfooding).
- M7 BASELINE_REGRESSION_ENVELOPE — **verified**: the budget→grade comparison exists (`StartupPerformanceBudgetAsset.ComputeGrade`). The gap is the *envelope* proper — an auto-captured baseline + per-run drift tolerance (vs a static hand-set budget), and coverage beyond startup.
- M10 ARTIFACT_DIFF_RUNTIME — snapshot capture exists; build the diff.
- M11 CONSTITUTION_MECHANICAL — content = "conform to MToolKit"; enforcement collapses to asmdef / DI / no-MonoBehaviour-business-logic checks (ADR-0006).
- M15 LOCALIZATION_KEY_AUDIT — Unity Localization infra exists (7+ locales, TextSync round-trip); the missing/unused-key audit is the actual deliverable and is not yet built.
- M19 MARKETING_SCREENSHOT_HARVESTING — save-screenshot capture exists; wire to QA-smoke trace.
- M23 LIVE_OPS_CRASH_INGESTION — MToolKit error→analytics is pluggable; build the ingest-to-backlog pipe. (Defer-leaning.)

**Build** — genuine greenfield Captain SDLC seam work (the differentiated value): M3 CODE_READING_TIER_1 · M5 RELEASE_GATES_MINIMAL (the seam; MIN PLAY) · M6 DEPENDENCY_AUDIT · M9 DETERMINISTIC_REPLAY (MToolKit's command-driven arch aids it) · M12 DESIGN_CODE_DRIFT_MINIMAL · M16 BETWEEN_RELEASE_ARTIFACT_DIFF · M18 MARKETING_PATCH_NOTES_TEMPLATING · M20 MARKETING_CHANGELOG_PLAYER_FACING · M22 CICD_DISTRIBUTION_DEPLOYMENT · M27 DEFINITION_OF_DONE_END_TO_END.

**Defer** — premature for solo HITL at current scale: M17 UNITY_PACKAGE_UPGRADE_SAFETY · M24 LIVE_OPS_REVIEW_INGESTION · M25 LIVE_OPS_PERF_SAMPLES_TO_BASELINE · M26 CROSS_CHANNEL_DEDUP_CLASS_A.

Net: ~8–9 active novel milestones once back-tech is credited and the live-ops tail is deferred — concentrated in the cross-tool seams.

## Release Candidates
| Milestone | Name | Status | Anchor | Marketing |
|---|---|---|---|---|
| M1 | CONVENTIONS_ESTABLISHED | Shipped | captain-sdlc-conventions.md | — |
| M2 | TRACE_SCHEMA_FIRST_EMITTER | Shipped | trace-schema.md | — |
| M3 | CODE_READING_TIER_1 | Stub | code-reading-capability.md | — |
| M4 | PRIVACY_FRAMEWORK_ACTIVATED | Stub | privacy-framework.md | — |
| M5 | RELEASE_GATES_MINIMAL | Shipped | seam-release-gates.md | — |
| M6 | DEPENDENCY_AUDIT | Stub | candidates.md | — |
| M7 | BASELINE_REGRESSION_ENVELOPE | Stub | candidates.md | — |
| M8 | EDITOR_PERF_INSTRUMENTATION | Stub | candidates.md | — |
| M9 | DETERMINISTIC_REPLAY | Stub | candidates.md | — |
| M10 | ARTIFACT_DIFF_RUNTIME | Stub | candidates.md | — |
| M11 | CONSTITUTION_MECHANICAL | Stub | seam-constitution-enforcement.md | — |
| M12 | DESIGN_CODE_DRIFT_MINIMAL | Stub | seam-design-code-drift.md | — |
| M13 | CONTRACT_TESTING_MECHANISM_A | Stub | seam-contract-testing.md | — |
| M14 | SAVE_MIGRATION_TESTING | Stub | candidates.md | — |
| M15 | LOCALIZATION_KEY_AUDIT | Stub | candidates.md | — |
| M16 | BETWEEN_RELEASE_ARTIFACT_DIFF | Stub | candidates.md | — |
| M17 | UNITY_PACKAGE_UPGRADE_SAFETY | Stub | candidates.md | — |
| M18 | MARKETING_PATCH_NOTES_TEMPLATING | Stub | candidates.md | — |
| M19 | MARKETING_SCREENSHOT_HARVESTING | Stub | candidates.md | — |
| M20 | MARKETING_CHANGELOG_PLAYER_FACING | Stub | candidates.md | — |
| M21 | CICD_HEADLESS_BUILD | Stub | candidates.md | — |
| M22 | CICD_DISTRIBUTION_DEPLOYMENT | Stub | candidates.md | — |
| M23 | LIVE_OPS_CRASH_INGESTION | Stub | seam-live-ops-ingestion.md | — |
| M24 | LIVE_OPS_REVIEW_INGESTION | Stub | seam-live-ops-ingestion.md | — |
| M25 | LIVE_OPS_PERF_SAMPLES_TO_BASELINE | Stub | seam-live-ops-ingestion.md | — |
| M26 | CROSS_CHANNEL_DEDUP_CLASS_A | Stub | cross-channel-dedup.md | — |
| M27 | DEFINITION_OF_DONE_END_TO_END | Stub | Inline | — |
| M28 | FLAY_QUEUE | Stub | flay-task-harness.md | — |
| M29 | CAPTAIN_CORE_RUNTIME | Shipped | captain-orchestration-layer.md | — |
| M30 | CAPTAIN_ORCHESTRATOR_CLI | Shipped | captain-orchestration-layer.md | — |
| M31 | CAPTAIN_TOOL_ADAPTERS | Shipped | captain-orchestration-layer.md | — |
| M32 | CAPTAIN_REVIEW_SURFACE | Shipped | captain-orchestration-layer.md | — |
| M33 | CAPTAIN_DAEMON_HEARTBEAT | Shipped | captain-orchestration-layer.md | — |
| M34 | CAPTAIN_ROUTE_SELECTED_WORKERS | Shipped | captain-orchestration-layer.md | — |
| M35 | CAPTAIN_COMMAND_WORKER_ADAPTERS | Shipped | captain-orchestration-layer.md | — |
| M36 | CAPTAIN_TDD_LOOP | Shipped | captain-orchestration-layer.md | — |
| M37 | CAPTAIN_ESCALATION_POLICY | Shipped | captain-orchestration-layer.md | — |
| M38 | CAPTAIN_DAEMON_HARDENING | Shipped | captain-orchestration-layer.md | — |
| M39 | CAPTAIN_REVIEW_AND_PR_GATE | Shipped | captain-orchestration-layer.md | — |

## Prerequisite Chain
- M1_CONVENTIONS_ESTABLISHED → M2_TRACE_SCHEMA_FIRST_EMITTER (Trace storage needs the .captain-sdlc/ layout and schema_version policy.)
- M1_CONVENTIONS_ESTABLISHED → M3_CODE_READING_TIER_1 (Code-reading capability follows the conventions doc's tool-extension pattern.)
- M1_CONVENTIONS_ESTABLISHED → M4_PRIVACY_FRAMEWORK_ACTIVATED (Side-store and config files inherit .captain-sdlc/ conventions.)
- M1_CONVENTIONS_ESTABLISHED → M6_DEPENDENCY_AUDIT (Audit output format follows shared conventions.)
- M1_CONVENTIONS_ESTABLISHED → M15_LOCALIZATION_KEY_AUDIT (Audit follows convention pattern.)
- M2_TRACE_SCHEMA_FIRST_EMITTER → M5_RELEASE_GATES_MINIMAL (Release gates read trace events to determine inputs.)
- M2_TRACE_SCHEMA_FIRST_EMITTER → M7_BASELINE_REGRESSION_ENVELOPE (Envelope uses trace events for run identity and baseline lookup.)
- M2_TRACE_SCHEMA_FIRST_EMITTER → M9_DETERMINISTIC_REPLAY (Replay captures emit trace events for chain-walking.)
- M2_TRACE_SCHEMA_FIRST_EMITTER → M13_CONTRACT_TESTING_MECHANISM_A (First contract to validate is the trace envelope itself.)
- M2_TRACE_SCHEMA_FIRST_EMITTER → M16_BETWEEN_RELEASE_ARTIFACT_DIFF (Between-release diff is anchored by trace events at release time.)
- M2_TRACE_SCHEMA_FIRST_EMITTER → M19_MARKETING_SCREENSHOT_HARVESTING (Harvester selects screenshots by walking smoke trace events.)
- M3_CODE_READING_TIER_1 → M11_CONSTITUTION_MECHANICAL (Mechanical-tier invariants use the grep+asmdef code-reading layer.)
- M3_CODE_READING_TIER_1 → M12_DESIGN_CODE_DRIFT_MINIMAL (Drift checker uses the same code-reading layer.)
- M4_PRIVACY_FRAMEWORK_ACTIVATED → M23_LIVE_OPS_CRASH_INGESTION (Crash payloads inherit classification + side-store split.)
- M4_PRIVACY_FRAMEWORK_ACTIVATED → M24_LIVE_OPS_REVIEW_INGESTION (Review payloads carry personal/sensitive classes.)
- M4_PRIVACY_FRAMEWORK_ACTIVATED → M25_LIVE_OPS_PERF_SAMPLES_TO_BASELINE (Perf samples include pseudonymous hardware fingerprints.)
- M5_RELEASE_GATES_MINIMAL → M14_SAVE_MIGRATION_TESTING (Save migration gate is a release gate extension.)
- M5_RELEASE_GATES_MINIMAL → M21_CICD_HEADLESS_BUILD (CICD only builds release-gated commits.)
- M6_DEPENDENCY_AUDIT → M17_UNITY_PACKAGE_UPGRADE_SAFETY (Unity package upgrade is a Unity-specific subset of dependency audit.)
- M7_BASELINE_REGRESSION_ENVELOPE → M8_EDITOR_PERF_INSTRUMENTATION (Editor perf is the first concrete instance of regression envelope.)
- M7_BASELINE_REGRESSION_ENVELOPE → M25_LIVE_OPS_PERF_SAMPLES_TO_BASELINE (In-the-wild samples feed the regression envelope established in M7.)
- M9_DETERMINISTIC_REPLAY → M10_ARTIFACT_DIFF_RUNTIME (Runtime artifact diff shares the checkpoint capture mechanism with replay.)
- M16_BETWEEN_RELEASE_ARTIFACT_DIFF → M18_MARKETING_PATCH_NOTES_TEMPLATING (Patch notes are templated from between-release diffs (composited per-release changelogs).)
- M16_BETWEEN_RELEASE_ARTIFACT_DIFF → M20_MARKETING_CHANGELOG_PLAYER_FACING (Player-facing changelog turns artifact diffs into narrative.)
- M18_MARKETING_PATCH_NOTES_TEMPLATING → M20_MARKETING_CHANGELOG_PLAYER_FACING (Player-facing changelog is a templated transform of patch notes.)
- M21_CICD_HEADLESS_BUILD → M22_CICD_DISTRIBUTION_DEPLOYMENT (Distribution deploys built artifacts.)
- M23_LIVE_OPS_CRASH_INGESTION → M26_CROSS_CHANNEL_DEDUP_CLASS_A (Stack-signature dedup needs at least the crash channel emitting events.)
- M5_RELEASE_GATES_MINIMAL → M27_DEFINITION_OF_DONE_END_TO_END (DoD aggregates the minimum viable end-to-end pipeline.)
- M11_CONSTITUTION_MECHANICAL → M27_DEFINITION_OF_DONE_END_TO_END (DoD requires constitution enforcement shipped.)
- M12_DESIGN_CODE_DRIFT_MINIMAL → M27_DEFINITION_OF_DONE_END_TO_END (DoD requires design-code drift shipped.)
- M13_CONTRACT_TESTING_MECHANISM_A → M27_DEFINITION_OF_DONE_END_TO_END (DoD requires contract testing shipped.)
- M22_CICD_DISTRIBUTION_DEPLOYMENT → M27_DEFINITION_OF_DONE_END_TO_END (DoD requires CICD deployment shipped.)
- M26_CROSS_CHANNEL_DEDUP_CLASS_A → M27_DEFINITION_OF_DONE_END_TO_END (DoD includes baseline Live Ops dedup.)
- M1_CONVENTIONS_ESTABLISHED → M28_FLAY_QUEUE (Queue extends the flay-state.json convention registered under .captain-sdlc/; assignment-is-human boundary (ADR-0012) holds — the human batches the keys, the loop only conducts. Gated informally on live-fire trust in single-task flay first.)
- M1_CONVENTIONS_ESTABLISHED → M29_CAPTAIN_CORE_RUNTIME (Core operationalizes existing .captain-sdlc/, schema_version, task identity, trace, and verdict conventions.)
- M2_TRACE_SCHEMA_FIRST_EMITTER → M29_CAPTAIN_CORE_RUNTIME (Run records and evidence packets align with trace rather than inventing a second observability channel.)
- M27_DEFINITION_OF_DONE_END_TO_END → M29_CAPTAIN_CORE_RUNTIME (Core's terminal states and evidence packets are shaped around the end-to-end definition.)
- M29_CAPTAIN_CORE_RUNTIME → M30_CAPTAIN_ORCHESTRATOR_CLI (The deterministic runner consumes Core records, config, routing policy, terminal states, and evidence packets.)
- M29_CAPTAIN_CORE_RUNTIME → M31_CAPTAIN_TOOL_ADAPTERS (Adapters normalize tool outputs into Core records.)
- M31_CAPTAIN_TOOL_ADAPTERS → M30_CAPTAIN_ORCHESTRATOR_CLI (The CLI calls workers through adapters, not direct tool-specific code.)
- M30_CAPTAIN_ORCHESTRATOR_CLI → M32_CAPTAIN_REVIEW_SURFACE (Review packages are generated from completed CLI/orchestrator run records.)
- M31_CAPTAIN_TOOL_ADAPTERS → M32_CAPTAIN_REVIEW_SURFACE (Review reports include normalized adapter evidence.)
- M30_CAPTAIN_ORCHESTRATOR_CLI → M33_CAPTAIN_DAEMON_HEARTBEAT (The daemon only schedules and supervises already-working orchestrator runs.)
- M32_CAPTAIN_REVIEW_SURFACE → M33_CAPTAIN_DAEMON_HEARTBEAT (Automated driving must still stop at the manual review/approval gate.)
- M30_CAPTAIN_ORCHESTRATOR_CLI → M34_CAPTAIN_ROUTE_SELECTED_WORKERS (The runner must select workers from route policy instead of using one injected worker.)
- M31_CAPTAIN_TOOL_ADAPTERS → M34_CAPTAIN_ROUTE_SELECTED_WORKERS (Route-selected execution consumes adapter contracts.)
- M34_CAPTAIN_ROUTE_SELECTED_WORKERS → M35_CAPTAIN_COMMAND_WORKER_ADAPTERS (Command adapters plug into the route-selected worker registry.)
- M35_CAPTAIN_COMMAND_WORKER_ADAPTERS → M36_CAPTAIN_TDD_LOOP (The TDD loop needs executable local/frontier worker boundaries.)
- M30_CAPTAIN_ORCHESTRATOR_CLI → M36_CAPTAIN_TDD_LOOP (The loop extends the deterministic one-shot runner; it does not replace it.)
- M36_CAPTAIN_TDD_LOOP → M37_CAPTAIN_ESCALATION_POLICY (Escalation is based on recorded attempts, failures, complexity, and budgets.)
- M34_CAPTAIN_ROUTE_SELECTED_WORKERS → M37_CAPTAIN_ESCALATION_POLICY (Escalation requires policy-addressable local and frontier routes.)
- M33_CAPTAIN_DAEMON_HEARTBEAT → M38_CAPTAIN_DAEMON_HARDENING (Hardening extends the first resident heartbeat/serve cut.)
- M37_CAPTAIN_ESCALATION_POLICY → M39_CAPTAIN_REVIEW_AND_PR_GATE (Review packages must explain local/frontier escalation and terminal state.)
- M32_CAPTAIN_REVIEW_SURFACE → M39_CAPTAIN_REVIEW_AND_PR_GATE (The PR gate is the concrete review surface for autonomous runs.)
- M38_CAPTAIN_DAEMON_HARDENING → M39_CAPTAIN_REVIEW_AND_PR_GATE (Fire-and-forget runs must stop cleanly at review/approval.)

## Marketing Waypoints
Parallel track, keyed to MRC release milestones (not their own versions). None configured yet.

## Unmapped Concepts
- `README.md` — Orientation; introduces the pipeline and positioning, not a feature.
- `vision.md` — Orientation; full picture across all milestones.
- `candidates.md` — Living backlog catalog referenced by many milestones.
- `glossary.md` — Living shared-terms reference.
- `expose.md` — Living gaps-and-ambiguities ledger.
- `open-questions.md` — Living cross-doc open-questions rollup.
- `privacy-policy-aspirational.md` — Aspirational companion to privacy-framework (M4); activates per trigger.

## Cross-References

- [Captain SDLC — Seam 7: Task Identity & Commit Linking](./seam-task-identity.md)
- [Captain SDLC — Flay: Task Execution Harness](./flay-task-harness.md)
- [Captain SDLC - Orchestration Layer](./captain-orchestration-layer.md)

## Resolved Decisions

- No resolved decisions captured yet.

## Open Questions

- None.

## Version History

- 0.1.1 (2026-04-08): Metadata, linkage, or narrow doc maintenance update.
- 0.1.0 (2026-04-08): Metadata, linkage, or narrow doc maintenance update.

## CIR implementation increments (2026-10-28)

Collision check: M40 was already allocated; M41-M44 were unused. These are implementation increments, not evidence of release.

| Milestone | Name | Status | Anchor |
|---|---|---|---|
| M41 | CIR_FUNCTIONAL_PREMERGE_GATE | In progress | captain-independent-review.md |
| M42 | CIR_ADVERSARIAL_MECHANICAL_REVIEW | In progress | captain-independent-review.md |
| M43 | CIR_CONTEXT_IMPACT_ANALYSIS | Planned | captain-independent-review.md |
| M44 | CIR_REVIEW_QUALITY_EVALUATION | Planned | captain-independent-review.md |

Dependency chain: M39 -> M41 -> M42 -> M43 -> M44. M3/M11/M12 remain unshipped; bounded CIR git/source context does not close their shared code-reading, constitution or drift criteria.
