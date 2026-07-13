---
slug: v7-m3-recall-quality
milestone_id: M3
created_at: 2026-07-12
goal: Measure whether a richer extraction (expanded entity-type taxonomy + gleaning depth 2) lifts the strategy:'global' global_sensemaking recall above the hybrid ceiling (0.72) on the real corpus, recording the result honestly.
---

# Plan — ROADMAP-v7 M3: recall quality (entity-type taxonomy + gleaning-depth tuning)

## Goal

Run a live experiment that re-seeds the real corpus with `createLlmGraphExtractor({ entityTypes: EXPANDED,
maxGleanings: 2 })` (+ real chunk embeddings) and measures the `strategy:'global'` `global_sensemaking`
recall vs the M2 default-taxonomy global (0.60) and the hybrid ceiling (0.72) — **measured by a live
integration run writing an evidence file with the richer-extraction global recall + a richer-graph metric
(typed-entity count) vs the M2 baseline, over real Postgres + real OpenAI**.

## Context

Implements ROADMAP-v7 M3 (`ROADMAP-v7.md` § M3). Grounded in the blueprint
`.claude/knowledge-base/discoveries/blueprints/v7-m3-recall-quality-blueprint.md`. The M2 finding reframes
M3: hybrid dominates (global_sensemaking 0.72 > global 0.60), so M3's recall-quality work is measured against
the hybrid ceiling. GATED (ADR-M3-3): a null gain (global recall does not clear hybrid) is a valid, honestly
reported outcome — the real lever is M6's per-collection policy. Reuses the extractor's existing
`entityTypes` + `maxGleanings` options (no new port) + the M2 live-run template.

## Baseline Context

### Files that will be touched

| File | LoC (today) | Last touch | Why it exists / what it does |
|---|---|---|---|
| `packages/core/tests/integration/eval/v7-m3-recall-quality.integration.test.ts` | 0 (NEW) | — | The M3 experiment: re-seed with the EXPANDED taxonomy + gleaning=2 + real embeddings, measure the global recall + typed-entity density vs the M2 baseline + the hybrid ceiling, write evidence. |
| `.claude/knowledge-base/dogfood/evidence/v7-m3-recall-quality-2026-07-12.md` | 0 (NEW, written by the run) | — | The M3 result: richer-extraction global recall vs 0.60 (M2 global) + 0.72 (hybrid) + the typed-entity delta. |
| `CHANGELOG.md` | ~existing | 2026-07-12 | `[Unreleased] § Added` M3 entry (Rule 6). |

### Current callers / dependents

- `createLlmGraphExtractor({ entityTypes, maxGleanings })` (`packages/core/src/domain/extraction/llm-graph-extractor.ts:29-57`) — accepts the expanded taxonomy + gleaning depth; not modified.
- `DEFAULT_ENTITY_TYPES` (`llm-entity-extractor.ts:29`) — the 4-type baseline the EXPANDED constant supersets.
- The M2 live-run template (`v7-m2-router-upgrade.integration.test.ts`) — the seed+embed+eval shape M3 mirrors.
- The M2 evidence (global 0.60, hybrid 0.72) — the references M3 measures against.

### Domain glossary

- **Expanded taxonomy** — the 4 MS-GraphRAG default types + computing-domain types (machine, technology, concept, publication) so ENIAC/EDVAC/compiler/stored-program are captured as typed entities.
- **Gleaning depth** — `maxGleanings`: extra re-prompt rounds that recover missed entities/edges (denser graph).
- **Hybrid ceiling** — 0.72, hybrid's global_sensemaking recall (M2) — the number M3's global recall must clear to matter.
- **Gated (ADR-M3-3)** — a global recall that does not clear hybrid is a valid, reported outcome (lever = M6).

### Architecture boundaries affected

One new live integration test + an evidence file. No production-path change (the expanded taxonomy is an
experiment constant; making it per-collection-configurable is M6), no schema change, no port change. Reuses
the extractor options + the eval harness.

## Prior Art & Related Work

- Blueprint (above) + the M2 live-run template + the M2 evidence (the hybrid ceiling) + the v6 extractor
  (entityTypes + gleaning knobs). `graphrag` (MS) entity-type taxonomy + gleaning are the method source.

## ADRs

- **ADR-M3-1 — measure vs the hybrid ceiling (0.72), not vector.** *Rejected:* comparing to the M1 vector=0 artifact (dishonest, Rule 3).
- **ADR-M3-2 — expanded taxonomy + gleaning=2 via the existing extractor options (no new port).** *Rejected:* a new extraction mechanism (Rule 9).
- **ADR-M3-3 — GATED: a null gain (global recall ≤ hybrid) is a valid, honestly-reported outcome.** *Rejected:* tuning to manufacture a number; the lever is M6.
- **ADR-M3-4 — the small-corpus limit is documented.** The 8-doc corpus is where hybrid dominates; the global path's advantage needs a larger corpus. *Rejected:* silently ignoring the corpus limit.

## Dependency Graph

```
Phase 0 (the richer-extraction live experiment + evidence) ─→ Final (validation + CHANGELOG)
```

## Phase 0 — the richer-extraction experiment

### Task T0.1 — `v7-m3-recall-quality.integration.test.ts`

#### Why this step
Action: author a live experiment that defines the EXPANDED entity-type taxonomy (the 4 defaults + computing
types), re-seeds the real corpus with `createLlmGraphExtractor({ entityTypes: EXPANDED, maxGleanings: 2 })` +
real chunk embeddings, then measures the `strategy:'global'` `global_sensemaking` recall + the typed-entity
count vs the M2 default-taxonomy baseline (global 0.60) and the hybrid ceiling (0.72), writing an evidence
file. Reasoning: this is the honest measurement M3 needs — does richer extraction lift the global path above
hybrid, or is raw recall not the lever (M2's finding)? A null gain is reported honestly (ADR-M3-3).

#### Files to edit
- `packages/core/tests/integration/eval/v7-m3-recall-quality.integration.test.ts` (NEW)
- `.claude/knowledge-base/dogfood/evidence/v7-m3-recall-quality-2026-07-12.md` (NEW — written by the run)

#### TDD
- RED (live integration, real PG + real OpenAI): `test_v7_m3_richer_extraction_records_global_recall` — after re-seeding with the expanded taxonomy + gleaning=2, the global retriever's `global_sensemaking` recall + the typed-entity count are measured; the evidence records them vs the M2 global 0.60 + hybrid 0.72.
- GREEN: implement the experiment (mirror the M2 seed, swap the extractor config to the expanded taxonomy + gleaning=2).
- REFACTOR: none.

#### Failure scenarios
See `## Failure scenarios`.

#### Concurrency tests
(none — single-threaded driver)

#### Acceptance criteria
- The test asserts `Number.isFinite(report.configs['global'].by_stratum['global_sensemaking'].recall_at_k) === true` AND the value is `>= 0 && <= 1`.
- The test asserts `EXPANDED.every(t => …)` includes all of `DEFAULT_ENTITY_TYPES` AND `EXPANDED.length > DEFAULT_ENTITY_TYPES.length` (a proper superset).
- The test asserts the typed-entity count `SELECT count(*) FROM graph_entities WHERE type <> 'entity'` is `> 0` (the extraction ran).
- The test asserts `readFileSync(EVIDENCE_PATH).includes('0.72')` (the hybrid ceiling) AND `.includes('gleanings=2')` (the recorded config).
- The test asserts the evidence contains the literal `cleared_hybrid=true` OR `cleared_hybrid=false` (the honest verdict flag, computed as `globalRecall > 0.72`).
- The seed inserts a row into `embeddings` per chunk (asserted `SELECT count(*) FROM embeddings > 0`) — real embeddings, the M2 seed fix.
- The test is gated on `THEORAG_PG_URI` (`describeIntegration`) AND `OPENAI_API_KEY` (`it.skipIf(!hasOpenAI)`).

#### DoD
- The experiment compiles + typechecks; runs green live; writes the evidence with the richer-extraction global recall vs the references + the typed-entity metric.

## Final Phase — Integration Validation

### Task TF.1 — validation + CHANGELOG + result recorded

#### Why this step
Action: run the experiment live, confirm the evidence recorded the richer-extraction global recall (+ whether
it cleared the hybrid ceiling), add the CHANGELOG entry citing the measured result honestly, and confirm
typecheck/lint/contract-suite green. Reasoning: M3's deliverable is the honest measured recall (GO if it
clears hybrid, gated NOT-NEEDED if not — ADR-M3-3).

#### Files to edit
- `.claude/knowledge-base/dogfood/evidence/v7-m3-recall-quality-2026-07-12.md` (written by T0.1)
- `CHANGELOG.md`

#### TDD
- RED: the evidence file does not exist; no CHANGELOG M3 entry.
- GREEN: run the experiment; the evidence records the richer-extraction global recall vs 0.60/0.72 + the typed-entity delta; add the honest CHANGELOG entry.
- REFACTOR: none.

#### Failure scenarios
See `## Failure scenarios`.

#### Concurrency tests
(none)

#### Acceptance criteria
- The evidence file asserts-present the machine-readable line `global_recall=<x> m2_global=0.60 hybrid_ceiling=0.72 typed_entities=<n> cleared_hybrid=<bool>`.
- `pnpm --filter @usetheo/rag typecheck` exits `0`; the core contract suite reports `0` failures.
- `CHANGELOG.md [Unreleased] § Added` contains a line matching `ROADMAP-v7 M3` that states the measured `global_recall` value and whether it cleared 0.72 (honest, gain OR null).

#### DoD
- Typecheck exit 0; the experiment runs live + records the evidence; CHANGELOG updated.

## Coverage Matrix

| # | Gap / Requirement (ROADMAP-v7 M3 DoD) | Task(s) | Resolution |
|---|---|---|---|
| 1 | An expanded entity-type taxonomy + tuned gleaning produce a measurably richer graph (typed-entity coverage up) | T0.1 | the experiment re-seeds with EXPANDED + gleaning=2; records the typed-entity count |
| 2 | The gate re-run records global_sensemaking recall > 0.37 with the improved extraction — OR a valid NO-GO documenting why the extra quality did not move the number | T0.1, TF.1 | the experiment records the richer-extraction global recall vs the hybrid ceiling (0.72); ADR-M3-3 gates a null gain |
| 3 | Cost stays under the v6 ceiling; metered | T0.1 | the extractor's sha-cache + gleaning bound; the run records the config (gleaning=2) |
| 4 | Wiring triad: caller + a live gate integration test recording the recall delta + the metric observed | T0.1 | the live experiment (caller) + the recorded global recall + typed-entity metric |

**Coverage: 4/4 functional requirements covered (100%)**

## Drawbacks & Risks

| # | Risk | Severity | Mitigation | Owner |
|---|---|---|---|---|
| 1 | The richer extraction does NOT lift the global recall above hybrid (0.72) | MEDIUM | A valid gated outcome (ADR-M3-3) reported honestly; the lever is M6's per-collection policy; the audit states the small-corpus limit | T0.1, TF.1 |
| 2 | Local real-OpenAI throttle on the re-seed (gleaning=2 doubles extraction calls) | HIGH | Reports once at end; 60-min timeout; the M1 sha-cache makes re-runs cheap; gleaning=2 is bounded | T0.1 |
| 3 | The 8-doc corpus is too small to show the global path's advantage | MEDIUM | Documented explicitly (ADR-M3-4); M3 measures what it can; a larger corpus is a future lever | T0.1 |
| 4 | Gleaning=2 breaches the cost ceiling | LOW | The extractor's ceiling is fail-closed; the config is recorded | T0.1 |

## Unresolved Questions

- The exact richer-extraction global recall — genuinely unknown until the run (that is M3's measurement); recorded honestly, not asserted to a target. Not a blocker.
- Whether the expanded taxonomy should become a production/per-collection default — deferred to M6 (data-driven per-collection); M3 only measures the experiment. Not a blocker.

## Failure scenarios

External I/O = OpenAI (extraction + reports + embeddings + query embeddings) + Postgres. Per `rules/error-handling.md`:

| Failure mode | How the test reproduces it | Expected behavior |
|---|---|---|
| OpenAI unreachable / key unset | `it.skipIf(!hasOpenAI)` | the experiment is skipped (not a false pass) |
| Postgres unreachable | `describeIntegration` | the suite is skipped; `requireDbUrl()` throws fail-fast if invoked |
| The richer extraction does not lift global recall | live run | the global recall reads ≤ hybrid honestly → a valid gated NO-GO (ADR-M3-3), recorded not hidden |
| A gleaning round fails on a chunk | best-effort extractor (degrades to accumulated rounds) | that chunk's graph is sparser; the run completes; recorded |
| Real-OpenAI throttle times out the re-seed | live run over 8 docs × (1+gleaning) calls | the 60-min timeout accommodates it; if exceeded, retry with gleaning=1 + record the reduced config honestly |

## Global DoD

- All phase DoDs met; Coverage Matrix 100%.
- `pnpm --filter @usetheo/rag typecheck` exit 0; the core contract suite green; lint clean.
- The experiment runs live + writes the evidence with the richer-extraction global recall vs the M2 global 0.60 + hybrid 0.72 + the typed-entity metric.
- The verdict is honest (GO if global clears hybrid; gated NOT-NEEDED with the M6 lever + small-corpus limit if not — ADR-M3-3).
- No new runtime dependency (deps-audit clean).
- CHANGELOG `[Unreleased]` updated citing the measured result honestly.
