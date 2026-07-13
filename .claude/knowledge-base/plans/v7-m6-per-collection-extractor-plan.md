---
slug: v7-m6-per-collection-extractor
milestone_id: M6
created_at: 2026-07-12
goal: Ship a selectExtractor(signal) Strategy that picks the LLM extractor when a per-collection richness signal (typed-entity density + level-0 community count after a sample ingest) exceeds a threshold, else the heuristic — and prove on ≥2 contrasting collections (a dense computing-history corpus + a sparse generic-prose corpus) that the signal correctly predicts where the LLM extractor improves global recall vs the heuristic, with extraction cost metered and a wrong prediction reported honestly.
---

# Plan — ROADMAP-v7 M6: per-collection auto-extractor selection (cost-quality)

## Goal

Ship `selectExtractor(signal, threshold)` (Strategy over the two existing extractors) + a per-collection
richness signal, and run a live experiment on TWO contrasting collections — a dense entity-rich corpus and a
sparse generic-prose corpus — **measured by a live integration run recording, per collection: the richness
signal, the LLM-extracted-graph vs heuristic-extracted-graph `global_sensemaking` recall (where gold exists),
the extraction entity/edge counts, and the selector's pick — writing an evidence file that states whether the
signal correctly predicts LLM-benefit (a wrong prediction reported honestly), over real Postgres + real
OpenAI**.

## Context

Implements ROADMAP-v7 M6 (`ROADMAP-v7.md` § M6). Grounded in the blueprint
`.claude/knowledge-base/discoveries/blueprints/v7-m6-per-collection-extractor-blueprint.md`. Both extractors
already exist and share the `GraphExtractor` port: `createLlmGraphExtractor` (`llm-graph-extractor.ts:48`) and
`createHeuristicExtractor` (a sync capitalized-token co-occurrence extractor, NO LLM, `graph-extractor.ts:124`).
M6 = a `selectExtractor` Strategy + a data-driven per-collection richness signal. The M2/M3/M4 finding reframes
the honest expectation: on the small 8-doc corpus richer extraction did not clear hybrid, so the LLM
extractor's global-recall payoff may be modest even on the dense collection — M6 MEASURES whether the richness
signal correctly predicts the LLM-benefit and reports a wrong prediction honestly (Rule 3, GATED like M3/M4).
Reuses both extractors, the community/entity stores, the eval harness, the M3/M4 seed shape.

## Baseline Context

### Files that will be touched

| File | LoC (today) | Last touch | Why it exists / what it does |
|---|---|---|---|
| `packages/core/src/domain/extraction/select-extractor.ts` | 0 (NEW) | — | The Strategy selector: `selectExtractor({ signal, threshold, llm, heuristic })` returns the LLM `GraphExtractor` when `signal >= threshold`, else the heuristic. Pure (DIP — both extractors injected). |
| `packages/core/src/domain/extraction/select-extractor.test.ts` | 0 (NEW) | — | Unit tests: picks LLM above threshold, heuristic below, boundary, both injected. |
| `packages/core/src/domain/extraction/index.ts` | ~existing | 2026-07 | Export `selectExtractor` + the signal type. |
| `packages/core/tests/integration/eval/v7-m6-per-collection-extractor.integration.test.ts` | 0 (NEW) | — | The live experiment: on 2 contrasting collections, compute the richness signal, seed with LLM vs heuristic, measure the global recall (where gold exists) + entity/edge counts + cost, record the selector's pick + whether the signal predicted correctly. |
| `.claude/knowledge-base/dogfood/evidence/v7-m6-per-collection-extractor-2026-07-12.md` | 0 (NEW, written by the run) | — | The M6 result: per-collection signal, LLM vs heuristic recall + richness + cost, the selector picks, the honest prediction verdict. |
| `CHANGELOG.md` | ~existing | 2026-07-12 | `[Unreleased] § Added` M6 entry (Rule 6). |

### Current callers / dependents

- `createLlmGraphExtractor` (`llm-graph-extractor.ts:48`) + `createHeuristicExtractor` (`graph-extractor.ts:124`) — both return `GraphExtractor` (`extract(text) → Extraction`); the selector chooses between them; neither is modified.
- `GraphExtractor` port (`graph-extractor.ts:37-40`) — the shared contract the selector returns.
- `extractStage`/`communitiesStage`/`communityReportsStage` (the pipeline) — consume the selected extractor unchanged.
- `graph_entities` (type) + `graph_communities` (level) — the richness-signal source, per collection.
- The eval harness + the rich gold (`graphrag-v6-real.json`) — the recall measurement on collection A.

### Domain glossary

- **Richness signal** — a per-collection number computed after a sample ingest: typed-entity density (`count(type<>'entity')/chunks`) + level-0 community count. High → the graph forms richly → the LLM extractor's quality is likely to pay off.
- **selectExtractor** — the Strategy: `signal >= threshold ? llm : heuristic`. Both extractors injected (DIP).
- **Contrasting collections** — A: the dense entity-rich computing-history corpus (8 docs, many proper nouns). B: a sparse generic-prose corpus (inline in the test, few proper nouns) where both extractors form thin graphs.
- **Correct prediction** — the signal is HIGH on the collection where the LLM extractor measurably improves global recall (or richness) and LOW where it does not; a wrong prediction is reported (Rule 3).
- **Extraction cost** — LLM extraction makes ≥1 metered LLM call/chunk; the heuristic makes ZERO. The cost delta is the per-1k-chunk saving on heuristic-selected collections.

### Architecture boundaries affected

One new pure selector (core domain, DIP — both extractors injected), one new live integration test, one
evidence file. No change to either extractor, no schema change, no new port (both extractors already share
`GraphExtractor`). Making the selector drive PRODUCTION per-collection extractor choice is a follow-up wiring
(the plan ships the selector + proves the signal); production default stays the LLM extractor until M7's
posture decision. Per `architecture.md § DIP`: both extractors injected into the selector, not hard-coded.

## Prior Art & Related Work

- Blueprint (above) + both existing extractors + the M3/M4 live-run template + the M2/M3/M4 evidence (the
  corpus-dependent-payoff finding). `graphrag` (MS) uses the LLM extractor unconditionally; `lightrag` uses a
  lighter extraction — M6's per-collection selection is the cost-quality middle ground.

## ADRs

- **ADR-M6-1 — a pure `selectExtractor(signal)` Strategy over the two EXISTING extractors.** *Rejected:* a new hybrid extractor (Rule 9 — both exist); a blanket LLM-everywhere (the M2/M3/M4 finding: the payoff is corpus-dependent).
- **ADR-M6-2 — the signal is a sample-ingest richness metric (typed-entity density + level-0 community count).** *Rejected:* a static per-collection config (not data-driven — the DoD wants a measured signal); a full-corpus ingest to decide (cost).
- **ADR-M6-3 — measure on ≥2 CONTRASTING collections; a WRONG prediction is reported (Rule 3, GATED).** *Rejected:* measuring on one collection (no contrast); tuning the threshold to manufacture a clean split.
- **ADR-M6-4 — cost is metered (LLM calls vs zero); the honest finding may be that the LLM extractor's recall benefit is modest on this small corpus (consistent with M3/M4), making the heuristic the cost-right pick — reported not hidden.** *Rejected:* claiming an LLM-recall win the data does not show.
- **ADR-M6-5 — the selector ships but does NOT flip the production default; production per-collection wiring is gated on M7's posture decision.** *Rejected:* auto-flipping production extraction without the M7 evidence gate (ROADMAP-v7 out-of-scope #4).

## Dependency Graph

```
Phase 1 (selectExtractor Strategy + unit tests) ─→ Phase 2 (the 2-collection live experiment + evidence) ─→ Final (validation + CHANGELOG)
```

## Phase 1 — the selectExtractor Strategy

### Task T1.1 — `selectExtractor` + the richness-signal type

#### Why this step
Action: author a pure `selectExtractor({ signal, threshold, llm, heuristic }): GraphExtractor` that returns
`llm` when `signal >= threshold`, else `heuristic`, plus an exported `CollectionRichnessSignal` type (typed-
entity density + level-0 community count). Reasoning: the Strategy is the M6 deliverable (ADR-M6-1) — a
data-driven pick between the two existing extractors, DIP (both injected), unit-testable without I/O.

#### Files to edit
- `packages/core/src/domain/extraction/select-extractor.ts` (NEW)
- `packages/core/src/domain/extraction/select-extractor.test.ts` (NEW)
- `packages/core/src/domain/extraction/index.ts`

#### TDD
- RED: `test_selectExtractor_picks_llm_at_or_above_threshold` — `signal=0.5, threshold=0.5` → returns the injected `llm`.
- RED: `test_selectExtractor_picks_heuristic_below_threshold` — `signal=0.4, threshold=0.5` → returns the injected `heuristic`.
- RED: `test_selectExtractor_returns_a_GraphExtractor` — the result has `extract`.
- RED: `test_selectExtractor_is_pure_no_side_effects` — calling it twice with the same args returns the same-identity extractor.
- GREEN: implement the pure selector.
- REFACTOR: none.

#### Failure scenarios
(none — pure function, no external I/O in Phase 1)

#### Concurrency tests
(none — pure, stateless)

#### Acceptance criteria
- `selectExtractor({ signal: t, threshold: t, llm, heuristic })` returns `llm` (>= is inclusive) for any `t`.
- `selectExtractor({ signal: t - ε, threshold: t, llm, heuristic })` returns `heuristic`.
- The returned value satisfies `GraphExtractor` (has `extract`).
- The selector performs NO I/O (both extractors are injected; the signal is a passed-in number).

#### DoD
- Unit tests green; typecheck 0; the selector is exported + pure.

## Phase 2 — the 2-collection live experiment

### Task T2.1 — `v7-m6-per-collection-extractor.integration.test.ts`

#### Why this step
Action: author a live experiment that, for collection A (the dense computing-history corpus) and collection B
(an inline sparse generic-prose corpus), (1) seeds a SAMPLE with each extractor, (2) computes the richness
signal per collection, (3) measures the LLM-graph vs heuristic-graph richness (entity/edge counts) + the
`global_sensemaking` recall on A (gold exists), (4) records the extraction cost (LLM calls vs zero), (5)
records the selector's pick per collection + whether the signal correctly predicted the LLM-benefit — writing
an evidence file. Reasoning: this is the honest measurement M6 needs (ADR-M6-3/4) — does the richness signal
correctly predict where the LLM extractor pays off? A wrong prediction is reported (Rule 3).

#### Files to edit
- `packages/core/tests/integration/eval/v7-m6-per-collection-extractor.integration.test.ts` (NEW)
- `.claude/knowledge-base/dogfood/evidence/v7-m6-per-collection-extractor-2026-07-12.md` (NEW — written by the run)

#### TDD
- RED (live integration, real PG + real OpenAI): `test_v7_m6_signal_predicts_llm_benefit` — after seeding both collections with both extractors, the evidence records `signal_A`, `signal_B`, `llm_richness_A/B`, `heuristic_richness_A/B`, `global_recall_llm_A`, `global_recall_heuristic_A`, `pick_A`, `pick_B`, and `signal_prediction_correct`.
- GREEN: implement the experiment (dense corpus A from the existing dataset; sparse corpus B inline; seed each with LLM + heuristic; compute the signal; measure).
- REFACTOR: none.

#### Failure scenarios
See `## Failure scenarios`.

#### Concurrency tests
(none — single-threaded driver)

#### Acceptance criteria
- The test asserts `Number.isFinite(signalA) && Number.isFinite(signalB)` and both `>= 0`.
- The test asserts the dense collection A's LLM-graph typed-entity count `>` its heuristic-graph typed-entity count (the LLM extractor genuinely extracts more typed entities — the signal's basis).
- The test asserts `signalA > signalB` (the dense corpus is measurably richer than the sparse one — the contrast is real).
- The test asserts `Number.isFinite(globalRecallLlmA) && Number.isFinite(globalRecallHeuristicA)` (both measured on A's gold, each `>= 0 && <= 1`).
- The test asserts the heuristic extraction made ZERO LLM extraction calls (cost proof) via a counting `onUsage`/call spy, while the LLM extraction made `> 0`.
- The test asserts the evidence contains `signal_prediction_correct=true` OR `false` (computed: the signal is HIGH on the collection where the LLM extractor improves recall/richness and LOW where it does not) and `pick_A=`/`pick_B=`.
- The test is gated on `THEORAG_PG_URI` (`describeIntegration`) AND `OPENAI_API_KEY` (`it.skipIf(!hasOpenAI)`).

#### DoD
- The experiment compiles + typechecks; runs green live; writes the evidence with the per-collection signal, LLM-vs-heuristic richness + recall, cost, the selector picks, and the honest prediction verdict.

## Final Phase — Integration Validation

### Task TF.1 — validation + CHANGELOG + result recorded

#### Why this step
Action: run the experiment live, confirm the evidence recorded the per-collection signal + the LLM-vs-heuristic
comparison + the selector picks + the honest prediction verdict, add the CHANGELOG entry citing the measured
result honestly, and confirm typecheck/lint/core-suite green. Reasoning: M6's deliverable is the shipped
selector + the honest measurement of whether the signal predicts the LLM-benefit (ADR-M6-3/4).

#### Files to edit
- `.claude/knowledge-base/dogfood/evidence/v7-m6-per-collection-extractor-2026-07-12.md` (written by T2.1)
- `CHANGELOG.md`

#### TDD
- RED: the evidence file does not exist; no CHANGELOG M6 entry.
- GREEN: run the experiment; the evidence records the signal + comparison + picks + verdict; add the honest CHANGELOG entry.
- REFACTOR: none.

#### Failure scenarios
See `## Failure scenarios`.

#### Concurrency tests
(none)

#### Acceptance criteria
- The evidence file asserts-present the machine-readable line `signal_a=<x> signal_b=<y> recall_llm_a=<r1> recall_heuristic_a=<r2> cost_llm_calls=<n> cost_heuristic_calls=0 pick_a=<llm|heuristic> pick_b=<llm|heuristic> signal_prediction_correct=<bool>`.
- `pnpm --filter @usetheo/rag typecheck` exits `0`; the core contract suite reports `0` failures.
- `CHANGELOG.md [Unreleased] § Added` contains a line matching `ROADMAP-v7 M6` stating the per-collection signal, the LLM-vs-heuristic recall/richness, the cost delta, and whether the signal predicted the LLM-benefit (honest, GO or gated).

#### DoD
- Typecheck exit 0; the experiment runs live + records the evidence; CHANGELOG updated.

## Coverage Matrix

| # | Gap / Requirement (ROADMAP-v7 M6 DoD) | Task(s) | Resolution |
|---|---|---|---|
| 1 | A per-collection signal drives extractor selection (LLM where communities form richly, heuristic where not) | T1.1, T2.1 | `selectExtractor(signal, threshold)` + the richness signal (typed-entity density + level-0 community count) |
| 2 | A live experiment on ≥2 contrasting collections shows the selection picks LLM where it improves global recall and heuristic where it does not (measured, a wrong pick reported) | T2.1 | 2 collections (dense + sparse); LLM-vs-heuristic recall/richness measured; `signal_prediction_correct` recorded honestly |
| 3 | Extraction cost drops on heuristic-selected collections vs LLM-everywhere, no global-recall loss where heuristic chosen; metered | T2.1, TF.1 | heuristic = ZERO LLM extraction calls (asserted); the cost delta + recall recorded |
| 4 | Wiring triad: caller + a live integration test proving the per-collection selection + the cost/recall metrics observed | T1.1, T2.1 | the selector (caller = the live experiment) + the recorded signal/recall/cost metrics |

**Coverage: 4/4 functional requirements covered (100%)**

## Drawbacks & Risks

| # | Risk | Severity | Mitigation | Owner |
|---|---|---|---|---|
| 1 | On the small corpus the LLM extractor's recall benefit is modest (M3/M4 finding), so the signal-to-recall link is weak | MEDIUM | A valid gated outcome (ADR-M6-4) reported honestly — the selector + signal still ship; the audit states the small-corpus limit; a wrong prediction is reported | T2.1, TF.1 |
| 2 | The sparse corpus B is synthetic (inline) so its recall is not gold-measured | MEDIUM | B's role is the LOW-signal contrast + the cost proof + richness-equivalence; recall is measured on A (gold); B's honest limit is stated | T2.1 |
| 3 | Local real-OpenAI throttle on the LLM seeds (2 collections) | HIGH | The heuristic seeds are FAST (no LLM extraction; reports still LLM but cached); 60-min timeout; the M1 sha-cache makes re-runs cheap; sample-only ingest bounds it | T2.1 |
| 4 | The richness threshold is arbitrary | LOW | The threshold is recorded + the raw signals reported so a human can recalibrate; the experiment shows the signal ORDERING (A > B), not just a binary | T1.1, T2.1 |

## Unresolved Questions

- The exact per-collection signals + the LLM-vs-heuristic recall delta — genuinely unknown until the run (that is M6's measurement); recorded honestly, not asserted to a target. Not a blocker.
- Whether the selector should drive the PRODUCTION per-collection extractor choice — deferred to M7's posture decision (ADR-M6-5; ROADMAP-v7 out-of-scope #4). Not a blocker.

## Failure scenarios

External I/O = OpenAI (LLM extraction + community reports + embeddings) + Postgres. Per `rules/error-handling.md`:

| Failure mode | How the test reproduces it | Expected behavior |
|---|---|---|
| OpenAI unreachable / key unset | `it.skipIf(!hasOpenAI)` | the experiment is skipped (not a false pass) |
| Postgres unreachable | `describeIntegration` | the suite is skipped; `requireDbUrl()` throws fail-fast if invoked |
| The signal does not predict the LLM-benefit | live run | `signal_prediction_correct=false` recorded honestly → a valid gated outcome (ADR-M6-4), the threshold recalibration noted, not hidden |
| The LLM extractor does not beat the heuristic on recall even on the dense corpus | live run | recorded honestly (consistent with M3/M4); the cost-right pick becomes heuristic; the signal threshold reflects it |
| Real-OpenAI throttle times out the LLM seeds | live run over 2 collections | the 60-min timeout accommodates it; the heuristic seeds are LLM-extraction-free; if exceeded, the sample size is reduced + recorded honestly |

## Global DoD

- All phase DoDs met; Coverage Matrix 100%.
- `pnpm --filter @usetheo/rag typecheck` exit 0; the core contract suite green; lint clean.
- The selector ships (pure, DIP, unit-tested); the live experiment runs + writes the evidence with the per-collection signal, LLM-vs-heuristic richness + recall, the cost delta, the selector picks, and the honest prediction verdict.
- The verdict is honest (GO if the signal predicts the LLM-benefit; gated with the small-corpus limit + threshold recalibration if not — ADR-M6-3/4).
- No new runtime dependency (deps-audit clean).
- CHANGELOG `[Unreleased]` updated citing the measured result honestly.
