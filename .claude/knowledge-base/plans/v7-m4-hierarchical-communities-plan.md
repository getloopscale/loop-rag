---
slug: v7-m4-hierarchical-communities
milestone_id: M4
created_at: 2026-07-12
goal: Measure whether a level-generalized global retriever (ranking community reports across ALL Louvain levels, which already exist) lifts the strategy:'global' global_sensemaking recall vs the level-0-only default + the hybrid ceiling (0.72) on the real corpus, recording global_l0/global_all/hybrid + the hierarchy depth honestly.
---

# Plan — ROADMAP-v7 M4: hierarchical (multi-level) community reports

## Goal

Run a live experiment that generates community reports for ALL Louvain levels (not just level 0) + queries
with a level-generalized global retriever, and measures the `strategy:'global'` `global_sensemaking` recall
vs the hybrid ceiling (0.72) — **measured by a live integration run writing an evidence file with the
multi-level global recall + the observed hierarchy depth (number of levels) vs the level-0-only baseline, over
real Postgres + real OpenAI**.

## Context

Implements ROADMAP-v7 M4 (`ROADMAP-v7.md` § M4). Grounded in the blueprint
`.claude/knowledge-base/discoveries/blueprints/v7-m4-hierarchical-communities-blueprint.md`. The Louvain
hierarchy ALREADY exists (`community-detection.ts:11-13,58-60` — levels, coarsest-first, `parentKey`) and is
persisted (`communities-stage.ts:74` `replaceCommunities`), but only level 0 is reported/retrieved
(`global-retriever.ts:69` `c.level = 0`). M4 wires the existing hierarchy through reports + retrieval and
measures the effect against the hybrid ceiling (M2/M3 finding: hybrid dominates). GATED (ADR-M4-2): on an
8-doc corpus the hierarchy is shallow, so a null gain is a valid, honestly-reported outcome — the lever is
M6's per-collection policy + a larger corpus. Reuses `detectCommunities` (levels), the reports stage, the
global retriever, the eval harness. Out-of-scope (ROADMAP-v7): the Louvain clusterer is not replaced.

## Baseline Context

### Files that will be touched

| File | LoC (today) | Last touch | Why it exists / what it does |
|---|---|---|---|
| `packages/core/tests/integration/eval/v7-m4-hierarchical-communities.integration.test.ts` | 0 (NEW) | — | The M4 experiment: seed the real corpus, generate reports for all persisted levels, query with a level-generalized retriever, measure the global recall + record the hierarchy depth vs the level-0-only baseline, write evidence. |
| `.claude/knowledge-base/dogfood/evidence/v7-m4-hierarchical-communities-2026-07-12.md` | 0 (NEW, written by the run) | — | The M4 result: multi-level global recall vs 0.72 (hybrid) + the observed hierarchy depth + `cleared_hybrid` flag. |
| `CHANGELOG.md` | ~existing | 2026-07-12 | `[Unreleased] § Added` M4 entry (Rule 6). |

### Current callers / dependents

- `detectCommunities` (`packages/core/src/domain/graph-store/community-detection.ts:69`) — returns ALL levels (coarsest-first); not modified.
- `replaceCommunities(scope, communities)` (`packages/core/src/domain/pipeline/stages/communities-stage.ts:74`) — persists all levels already; not modified.
- The global retriever's `c.level = 0` filter (`packages/core/src/domain/retrievers/global-retriever.ts:69`) — the level lever the experiment exercises (generalized to all levels via the experiment's query path).
- The community-reports stage (`packages/core/src/domain/pipeline/stages/community-reports-stage.ts`) — the report generator the experiment drives across levels.
- The M2/M3 evidence (hybrid 0.72) — the reference the experiment measures against.

### Domain glossary

- **Louvain level** — `community-detection.ts` numbers levels coarsest-first: level 0 is the final (coarsest) partition; higher levels are finer sub-communities with a `parentKey`. All levels are persisted.
- **Level-generalized retrieval** — searching community-report embeddings across ALL levels (best cosine match at any level), vs today's `c.level = 0`-only.
- **Hierarchy depth** — the number of distinct levels the real corpus's Louvain partition produces (recorded; on 8 docs likely shallow — 1 or 2 levels).
- **Hybrid ceiling** — 0.72, hybrid's global_sensemaking recall (M2) — the number the multi-level global recall must clear to matter.
- **Gated (ADR-M4-2)** — a multi-level global recall that does not clear hybrid is a valid, reported outcome (lever = M6 + a larger corpus).

### Architecture boundaries affected

One new live integration test + an evidence file. The experiment drives report generation across all levels
and a level-generalized query path WITHIN the test (mirrors how M3 drove the extractor config from the test),
so the production `global-retriever.ts` filter is NOT changed in this milestone — making it a per-collection
production default is M6. No schema change (levels already persisted), no port change. Reuses the reports
stage + the eval harness.

## Prior Art & Related Work

- Blueprint (above) + the M3 live-run template (seed + embed + eval) + the M2/M3 evidence (the hybrid
  ceiling). `graphrag` (MS) hierarchical Leiden community reports are the method source; theo-rag uses the
  existing seeded-Louvain hierarchy (out-of-scope to replace the clusterer).

## ADRs

- **ADR-M4-1 — retrieve across ALL Louvain levels (reports already exist at every level; the sole lever is the retriever's `c.level = 0` filter).** Verified on the real seed: `listCommunitiesForReport` has no level filter, so all 3 levels (L0=7, L1=8, L2=15) already have summary+embedding populated. M4 generalizes only the retriever filter (ADR-M4-4: driven from the test). *Rejected:* changing the clusterer (out-of-scope, ROADMAP-v7); regenerating reports (already multi-level — Rule 9); a new hierarchical algorithm.
- **ADR-M4-2 — GATED: a multi-level global recall that does not clear hybrid (0.72) is a valid, honestly-reported outcome.** *Rejected:* tuning to manufacture a number; the lever is M6 + a larger corpus (Rule 3).
- **ADR-M4-3 — record the actual hierarchy depth (the shallow-hierarchy caveat on 8 docs).** *Rejected:* claiming a multi-level benefit the corpus cannot support (Rule 3).
- **ADR-M4-4 — drive the level-generalized query from the test, not the production retriever.** The production `c.level = 0` default flips only with per-collection evidence (M6 + ROADMAP-v7 out-of-scope #4). *Rejected:* a default-flip without measured per-collection evidence.

## Dependency Graph

```
Phase 0 (the multi-level reports live experiment + evidence) ─→ Final (validation + CHANGELOG)
```

## Phase 0 — the multi-level community-reports experiment

### Task T0.1 — `v7-m4-hierarchical-communities.integration.test.ts`

#### Why this step
Action: author a self-contained live experiment that seeds the real corpus (LLM extractor + real chunk
embeddings; the report stage already generates+embeds reports for ALL levels), then runs THREE eval configs in
one run — `global_l0` (the production level-0-only retriever), `global_all` (an in-test level-generalized
retriever = the same SQL minus `c.level = 0`, per ADR-M4-4), and `hybrid` — measuring `global_sensemaking`
recall for each + recording the observed hierarchy depth, writing an evidence file. Reasoning: this is the
honest measurement M4 needs — does ranking finer-grained (all-level) community reports lift the global path,
or does it degrade vs the coarsest-only default? A cheap preview over the M3 seed already indicates
`global_all` (0.3833) < `global_l0` (0.6833) < hybrid (0.7167) — multi-level HURTS; the official self-contained
re-seed run records it reproducibly. A null/negative result is reported honestly (ADR-M4-2/3).

#### Files to edit
- `packages/core/tests/integration/eval/v7-m4-hierarchical-communities.integration.test.ts` (NEW)
- `.claude/knowledge-base/dogfood/evidence/v7-m4-hierarchical-communities-2026-07-12.md` (NEW — written by the run)

- RED (live integration, real PG + real OpenAI): `test_v7_m4_multilevel_retrieval_records_global_recall` — after seeding, the three configs (`global_l0`, `global_all`, `hybrid`) `global_sensemaking` recall + the hierarchy depth are measured; the evidence records `global_l0`, `global_all`, `hybrid`, `levels`, and the `all_levels_helped`/`cleared_hybrid` flags.
- GREEN: implement the experiment (mirror the M3 seed; add the in-test all-levels global retriever = the global-retriever SQL minus `c.level = 0`; run the 3-config eval).
- REFACTOR: none.

#### Failure scenarios
See `## Failure scenarios`.

#### Concurrency tests
(none — single-threaded driver)

#### Acceptance criteria
- The test asserts `Number.isFinite(globalAllRecall) === true` AND `Number.isFinite(globalL0Recall) === true`, each `>= 0 && <= 1`.
- The test asserts the observed hierarchy depth `SELECT count(DISTINCT level) FROM graph_communities` is `>= 2` (a genuine multi-level hierarchy — the real corpus produces 3) AND records it as `levels=<n>` in the evidence.
- The test asserts the all-levels retriever considers more candidates than level-0 — `SELECT count(*) FROM graph_communities WHERE embedding IS NOT NULL` (all levels) `>` `... AND level = 0` (level-0 only) — proving the level generalization is real.
- The test asserts `SELECT count(*) FROM embeddings > 0` (real chunk embeddings, the M2 seed fix) AND every level has summary+embedding (`count(summary) = count(*)` per level).
- The test asserts the evidence contains `all_levels_helped=true` OR `all_levels_helped=false` (computed as `globalAllRecall > globalL0Recall`) AND `cleared_hybrid=true`/`false` (computed as `max(globalAllRecall, globalL0Recall) > 0.72`).
- The test asserts `readFileSync(EVIDENCE_PATH).includes('levels=')` AND `.includes('global_all=')` AND `.includes('global_l0=')`.
- The test is gated on `THEORAG_PG_URI` (`describeIntegration`) AND `OPENAI_API_KEY` (`it.skipIf(!hasOpenAI)`).

#### DoD
- The experiment compiles + typechecks; runs green live; writes the evidence with the multi-level global recall vs the hybrid ceiling + the observed hierarchy depth.

## Final Phase — Integration Validation

### Task TF.1 — validation + CHANGELOG + result recorded

#### Why this step
Action: run the experiment live, confirm the evidence recorded the multi-level global recall (+ whether it
cleared the hybrid ceiling + the hierarchy depth), add the CHANGELOG entry citing the measured result
honestly, and confirm typecheck/lint/contract-suite green. Reasoning: M4's deliverable is the honest measured
recall (GO if it clears hybrid, gated NOT-NEEDED with the shallow-hierarchy caveat if not — ADR-M4-2/3).

#### Files to edit
- `.claude/knowledge-base/dogfood/evidence/v7-m4-hierarchical-communities-2026-07-12.md` (written by T0.1)
- `CHANGELOG.md`

#### TDD
- RED: the evidence file does not exist; no CHANGELOG M4 entry.
- GREEN: run the experiment; the evidence records the multi-level global recall vs 0.72 + the hierarchy depth; add the honest CHANGELOG entry.
- REFACTOR: none.

#### Failure scenarios
See `## Failure scenarios`.

#### Concurrency tests
(none)

#### Acceptance criteria
- The evidence file asserts-present the machine-readable line `global_l0=<x> global_all=<y> hybrid=<z> hybrid_ceiling=0.72 levels=<n> all_levels_helped=<bool> cleared_hybrid=<bool>`.
- `pnpm --filter @usetheo/rag typecheck` exits `0`; the core contract suite reports `0` failures.
- `CHANGELOG.md [Unreleased] § Added` contains a line matching `ROADMAP-v7 M4` that states the measured `global_l0` / `global_all` recalls, the hierarchy depth, and whether multi-level helped / cleared 0.72 (honest, gain OR negative).

#### DoD
- Typecheck exit 0; the experiment runs live + records the evidence; CHANGELOG updated.

## Coverage Matrix

| # | Gap / Requirement (ROADMAP-v7 M4 DoD) | Task(s) | Resolution |
|---|---|---|---|
| 1 | Community reports exist at multiple Louvain levels (verified — the report stage is already multi-level) | T0.1 | the experiment asserts every level has summary+embedding (3 levels: L0=7,L1=8,L2=15) |
| 2 | The global retriever can retrieve the best-matching level (not only level 0) | T0.1 | the in-test level-generalized retriever (omits `c.level = 0`) is the `global_all` config; asserted more candidates than level-0 |
| 3 | The gate re-run records global_sensemaking recall vs the hybrid ceiling — OR a valid NO-GO documenting why multi-level did not move the number | T0.1, TF.1 | the experiment records `global_l0` vs `global_all` vs `hybrid`; ADR-M4-2 gates a negative result (preview: multi-level HURTS) |
| 4 | Wiring triad: caller + a live gate integration test recording the recall + the hierarchy-depth metric observed | T0.1 | the live experiment (caller) + the recorded `global_l0`/`global_all` recalls + the `levels=<n>` metric |

**Coverage: 4/4 functional requirements covered (100%)**

## Drawbacks & Risks

| # | Risk | Severity | Mitigation | Owner |
|---|---|---|---|---|
| 1 | Multi-level retrieval DEGRADES global recall vs the level-0 default (preview: 0.3833 < 0.6833) | MEDIUM | A valid gated NO-GO (ADR-M4-2) reported honestly — the finding VINDICATES the production `c.level = 0` default; the lever for corpus-level gains is M6 + a larger corpus | T0.1, TF.1 |
| 2 | The finding is corpus-specific (8 docs) — a larger corpus might favor multi-level | MEDIUM | Documented explicitly (ADR-M4-3); the depth (3 levels) + both recalls are recorded; reopen on a larger corpus | T0.1 |
| 3 | Local real-OpenAI throttle on the seed + multi-level report generation | HIGH | Reports once at end; 60-min timeout; the sha-cache makes report re-use cheap; report generation is bounded by the token ceiling | T0.1 |
| 4 | Generating reports for finer levels breaches the report token ceiling | LOW | The reports stage halts fail-closed at the ceiling (already-written reports intact); the config is recorded | T0.1 |

## Unresolved Questions

- The exact multi-level global recall + the observed hierarchy depth — genuinely unknown until the run (that is M4's measurement); recorded honestly, not asserted to a target. Not a blocker.
- Whether the level-generalized retriever should become a production/per-collection default — deferred to M6 (data-driven per-collection; ROADMAP-v7 out-of-scope #4); M4 only measures the experiment. Not a blocker.

## Failure scenarios

External I/O = OpenAI (extraction + reports + embeddings + query embeddings) + Postgres. Per `rules/error-handling.md`:

| Failure mode | How the test reproduces it | Expected behavior |
|---|---|---|
| OpenAI unreachable / key unset | `it.skipIf(!hasOpenAI)` | the experiment is skipped (not a false pass) |
| Postgres unreachable | `describeIntegration` | the suite is skipped; `requireDbUrl()` throws fail-fast if invoked |
| Multi-level retrieval degrades global recall (preview: 0.3833 < 0.6833) | live run | `global_all < global_l0` recorded honestly → a valid gated NO-GO vindicating the level-0 default (ADR-M4-2), not hidden |
| The hierarchy degenerates to one level (depth = 1) | live run over 8 docs | multi-level would equal level-0-only; recorded as `levels=1` (the real corpus produces 3, verified) with the honest caveat (ADR-M4-3) |
| Real-OpenAI throttle times out the seed + reports | live run over 8 docs + per-level reports | the 60-min timeout accommodates it; the sha-cache makes re-runs cheap; if exceeded, the reduced run is recorded honestly |

## Global DoD

- All phase DoDs met; Coverage Matrix 100%.
- `pnpm --filter @usetheo/rag typecheck` exit 0; the core contract suite green; lint clean.
- The experiment runs live + writes the evidence with the multi-level global recall vs the hybrid ceiling 0.72 + the observed hierarchy depth.
- The verdict is honest (GO if multi-level clears hybrid; gated NOT-NEEDED with the M6 lever + shallow-hierarchy caveat if not — ADR-M4-2/3).
- No new runtime dependency (deps-audit clean).
- CHANGELOG `[Unreleased]` updated citing the measured result honestly.
