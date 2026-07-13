---
slug: v7-m1-router-accuracy
milestone_id: M1
created_at: 2026-07-12
goal: Measure and record the heuristic router's per-class classification accuracy on the gold strata plus its auto-selected global_sensemaking recall vs the v6 explicit-global 0.37, in a dated evidence file.
---

# Plan — ROADMAP-v7 M1: router accuracy harness + auto-selected baseline

## Goal

Add a router-accuracy harness that (A) scores the heuristic classifier's per-class precision/recall/F1 on
the `graphrag-v6-real.json` gold strata and (B) measures the ROUTER-auto-selected `global_sensemaking`
recall vs the v6 explicit-global 0.37, recording both baselines + any `local_fact`/`multi_hop` regression —
**measured by a pure unit suite reporting the per-class accuracy and a live integration run writing an
evidence file with the router's per-stratum recall over real Postgres + real OpenAI**.

## Context

Implements ROADMAP-v7 M1 (`ROADMAP-v7.md` § M1). Grounded in the blueprint
`.claude/knowledge-base/discoveries/blueprints/v7-m1-router-accuracy-blueprint.md`. Builds on M0 (the
`QueryClassifier` port + heuristic + the auto-selecting router) — M1 measures how good that heuristic is
(the number M2's classifier upgrade must beat) and whether auto-selection holds the v6 recall without
regressing the other query classes (the floor M2+ must protect). Reuses the shipped eval harness
(`createLiveConfig`, `runEvaluation`, `matchOn: 'document_id'`) + the M4 gate driver as the live template,
without modifying `runGlobalGate` (parsimony).

## Baseline Context

### Files that will be touched

| File | LoC (today) | Last touch | Why it exists / what it does |
|---|---|---|---|
| `packages/core/src/domain/eval/classifier-metrics.ts` | 0 (NEW) | — | Reusable per-class classification metrics (precision/recall/F1 + overall accuracy) from `(gold, predicted)` pairs. No prior art in `eval/metrics.ts` (IR metrics only). |
| `packages/core/src/domain/eval/classifier-metrics.test.ts` | 0 (NEW) | — | Unit tests for the metrics helper (per-class + edge cases). |
| `packages/core/src/domain/eval/index.ts` | ~existing | recent | Re-export `classifierMetrics` (barrel). |
| `packages/core/tests/unit/eval/router-accuracy.test.ts` | 0 (NEW) | — | Part A: run the heuristic classifier over the 7 gold cases, score per-class accuracy, assert it is recorded. Pure (no infra). **Note:** shipped under `tests/unit/eval/` (in the contract-suite include) rather than the originally-planned `tests/eval/` path, so it runs in the default `pnpm test`. |
| `packages/core/eval/router-retriever.ts` | 0 (NEW) | — | `createRouterRetriever(classifier, subRetrievers)` — reads `params.query`, classifies, dispatches (global_sensemaking → global, else default vector). Mirrors M0's policy. |
| `packages/core/tests/integration/eval/v7-m1-router-baseline.integration.test.ts` | 0 (NEW) | — | Part B: seed the real corpus (LLM extractor, mirror M4) → run `runEvaluation` with the router config + explicit-global + vector → write the evidence file with per-stratum recall + regression. |
| `.claude/knowledge-base/dogfood/evidence/v7-m1-router-baseline-2026-07-12.md` | 0 (NEW, written by the run) | — | The dated baseline: classification accuracy + auto-selected recall vs 0.37 + regression. |
| `CHANGELOG.md` | ~existing | 2026-07-12 | `[Unreleased] § Added` M1 entry (Rule 6). |

### Current callers / dependents

- `createLiveConfig` (`packages/core/eval/run-live.ts:36-41`) + `runEvaluation` (`packages/core/src/domain/eval/evaluator.ts:144-155`, auto-computes `by_stratum.recall_at_k` at `:85-124`) — reused as-is; the M1 harness composes its own configs (router + explicit-global + vector).
- `createHeuristicQueryClassifier` (`packages/core/src/domain/query-classifier/heuristic-query-classifier.ts:74-85`) — the M0 classifier, part A's subject + part B's router input.
- `RetrieveParams` (`packages/core/src/contract/retrieval/retrieve-params.ts:19-40`) carries `query` — the router retriever reads it to classify.
- The M4 gate driver (`packages/core/tests/integration/eval/graphrag-v6-m4-gate.integration.test.ts:71-179`) — the live-run template part B mirrors (seed → extract → detect → report → eval). Not modified.
- The M4 audit (`.../audits/graphrag-v6-m4-gate-2026-07-12.md`) — the explicit-global 0.37 reference.

### Domain glossary

- **Classification accuracy** — per-class precision/recall/F1 of the classifier's predicted class vs the gold `stratum` (part A). Distinct from IR recall@k.
- **Auto-selected recall** — the `global_sensemaking` recall_at_k when the ROUTER picks the strategy per query (part B), vs the v6 explicit-global 0.37.
- **Router retriever** — `createRouterRetriever`: classify `params.query` → dispatch (global_sensemaking → global, else vector) — mirrors M0's live policy.
- **Regression floor** — the `local_fact`/`multi_hop` recall under the router must not drop below the default (vector) baseline.

### Architecture boundaries affected

Two new eval helpers in `packages/core` (a pure `classifierMetrics` + a `createRouterRetriever` composing
the classifier + sub-retrievers), a pure accuracy test, and a live integration test that writes an evidence
file. No production-path change, no schema change, no port change, no modification to the shipped
`runGlobalGate`. DIP preserved (the router retriever injects the classifier + sub-retrievers).

## Prior Art & Related Work

- Blueprint (above) + the shipped eval harness (`run-live.ts`, `evaluator.ts`) + the M4 gate driver (the
  live template) + the M0 classifier + the M4 audit (the 0.37 reference). `graphrag`/`lightrag` classifier
  routing signals were consulted in M0; M1 measures the resulting accuracy.

## ADRs

- **ADR-M1-1 — author a reusable `classifierMetrics` in core (no prior art; IR metrics ≠ classifier metrics).**
  *Rejected:* inline one-off math (M2 re-measures → duplication); reusing `recall@k` (wrong metric). Cites Rule 9.
- **ADR-M1-2 — compose the M1 eval from shipped `createLiveConfig` + `runEvaluation`; do NOT modify `runGlobalGate`.**
  *Rejected:* adding a `router` field to the shipped `GateRetrievers` (couples the M4 gate contract to a parallel measurement).
- **ADR-M1-3 — the router retriever mirrors M0's policy (global_sensemaking → global, else default vector).**
  *Rejected:* an aspirational richer policy (the baseline must reflect what M0 actually ships, Rule 3).
- **ADR-M1-4 — record baselines honestly, whatever they are (Rule 3).** *Rejected:* tuning the classifier or
  corpus to inflate accuracy/recall (a low baseline is exactly what M2 must fix).

## Dependency Graph

```
Phase 0 (classifierMetrics helper + part-A accuracy test) ─→ Phase 1 (router retriever + part-B live baseline) ─→ Final (validation)
```

## Phase 0 — classification accuracy (part A, pure)

### Task T0.1 — `classifierMetrics` helper + the router-accuracy test

#### Why this step
Action: author a reusable `classifierMetrics(pairs)` computing per-class precision/recall/F1 + overall
accuracy from `(gold, predicted)` pairs, then a pure test that runs `createHeuristicQueryClassifier` over
the 7 gold cases in `graphrag-v6-real.json` and records the accuracy. Reasoning: the classification accuracy
is the primary M1 baseline (the number M2's classifier upgrade must beat); it is pure (no infra) so it runs
fast + deterministic; no prior helper exists (`eval/metrics.ts` has only IR metrics), so a small reusable
one is authored once (Rule 9) and reused by M2's re-measure.

#### Files to edit
- `packages/core/src/domain/eval/classifier-metrics.ts` (NEW)
- `packages/core/src/domain/eval/classifier-metrics.test.ts` (NEW)
- `packages/core/src/domain/eval/index.ts`
- `packages/core/tests/eval/router-accuracy.test.ts` (NEW)

#### TDD
- RED: `test_classifier_metrics_computes_per_class_precision_recall_f1` — for hand-built `(gold, predicted)` pairs with a known confusion, `classifierMetrics` returns the correct per-class precision/recall/F1 + overall accuracy.
- RED: `test_classifier_metrics_handles_empty_and_all_correct` — empty pairs → accuracy 0 (no divide-by-zero); all-correct → accuracy 1, per-class recall 1.
- RED: `test_heuristic_router_accuracy_on_gold_strata` — running the heuristic over the 7 gold questions, the overall accuracy + per-class recall are computed (a value, whatever it is — asserted present + in [0,1]).
- GREEN: implement the helper + the test.
- REFACTOR: none.

#### Concurrency tests
(none — pure functions, no shared mutable state)

#### Acceptance criteria
- `test_classifier_metrics_computes_per_class_precision_recall_f1` asserts exact precision/recall/F1 for a hand-built confusion (e.g. 2 gs correct, 1 gs→lf miss → gs recall = 2/3).
- `test_classifier_metrics_handles_empty_and_all_correct` asserts `classifierMetrics([]).accuracy === 0` AND an all-correct set has `accuracy === 1`.
- `test_heuristic_router_accuracy_on_gold_strata` asserts `result.accuracy >= 0 && result.accuracy <= 1` AND each of the 3 classes has a computed recall in `[0,1]` (the honest baseline is recorded, not asserted to a target).

#### DoD
- `pnpm --filter @usetheo/rag test` green (the accuracy suite); typecheck exit 0.

## Phase 1 — auto-selected recall (part B, live)

### Task T1.1 — router retriever + the live baseline run

#### Why this step
Action: author `createRouterRetriever(classifier, subRetrievers)` (reads `params.query`, classifies,
dispatches global_sensemaking → global else vector — M0's policy), then a live integration test mirroring
the M4 gate driver: seed the real corpus with the LLM extractor → detect → report → run `runEvaluation`
with the router config + the explicit-global config + the vector config → write an evidence file recording
the router's per-stratum recall vs the explicit-global 0.37 + the local_fact/multi_hop floor. Reasoning:
this is the auto-selected baseline the north-star is measured against — does routing preserve the 0.37 on
global queries (i.e. the heuristic classifies them right) without regressing the other classes? The number
is recorded honestly (Rule 3), whatever it is.

#### Files to edit
- `packages/core/eval/router-retriever.ts` (NEW)
- `packages/core/tests/integration/eval/v7-m1-router-baseline.integration.test.ts` (NEW)
- `.claude/knowledge-base/dogfood/evidence/v7-m1-router-baseline-2026-07-12.md` (NEW — written by the run)

#### TDD
- RED (unit): `test_router_retriever_dispatches_global_for_global_query` — `createRouterRetriever` with a stub classifier returning `global_sensemaking` + capturing sub-retrievers dispatches to the GLOBAL sub-retriever; a `local_fact` classification dispatches to the vector sub-retriever.
- RED (live integration, real PG + real OpenAI): `test_v7_m1_router_baseline_records_recall` — after seeding the real corpus with the LLM extractor, `runEvaluation` with the router + explicit-global + vector configs produces per-stratum recall for each; the evidence file is written containing the router's `global_sensemaking` recall, the explicit-global recall, and the delta.
- GREEN: implement the router retriever + the live harness.
- REFACTOR: extract a `loadV6RealDataset` mirror (or import the M4 one) for the dataset load.

#### Failure scenarios
See `## Failure scenarios`.

#### Concurrency tests
(none — single-threaded driver)

#### Acceptance criteria
- `test_router_retriever_dispatches_global_for_global_query` asserts the global sub-retriever's capture flag is set (and vector's is not) for a `global_sensemaking` classification, and vice-versa for `local_fact`.
- `test_v7_m1_router_baseline_records_recall` asserts `report.configs['router']?.by_stratum?.['global_sensemaking']?.recall_at_k` is a finite number in `[0,1]`, and the evidence file exists and `.includes('router')` AND `.includes('0.3667')` (the explicit-global reference).
- The evidence records: the classification accuracy (from part A), the router's per-stratum recall, the explicit-global recall (0.37), the router−explicit delta on global_sensemaking, and the local_fact/multi_hop recall under the router vs vector (the regression check) — `evaluated`/`errored` per config included (honesty).
- The router retriever uses `createHeuristicQueryClassifier` (M0) — NOT a per-run tuned policy.
- The test is gated on `THEORAG_PG_URI` (`describeIntegration`) AND `OPENAI_API_KEY` (`it.skipIf`).

#### DoD
- The router retriever + harness compile + typecheck; the live run writes the evidence with the router's per-stratum recall + the delta; the unit dispatch test is green.

## Final Phase — Integration Validation

### Task TF.1 — full-suite green + CHANGELOG + baseline recorded

#### Why this step
Action: run the pure accuracy suite + the live baseline run, confirm the evidence file recorded the
baselines, add the CHANGELOG entry, and confirm typecheck/lint/contract-suite green. Reasoning: M1's
deliverable IS the honest recorded baseline (accuracy + auto-selected recall + regression) that M2 will
consume as its target + floor.

#### Files to edit
- `.claude/knowledge-base/dogfood/evidence/v7-m1-router-baseline-2026-07-12.md` (written by T1.1's run)
- `CHANGELOG.md`

#### TDD
- RED: the evidence file does not exist before the run; no CHANGELOG M1 entry.
- GREEN: run the accuracy suite + the live baseline; the evidence records accuracy + router recall + delta + regression; add the CHANGELOG entry citing the measured baselines honestly.
- REFACTOR: none.

#### Failure scenarios
See `## Failure scenarios`.

#### Concurrency tests
(none)

#### Acceptance criteria
- The evidence file exists and records the classification accuracy, the router `global_sensemaking` recall, the explicit-global 0.37, the delta, and the local_fact/multi_hop regression check.
- `pnpm --filter @usetheo/rag typecheck` exit 0; the core contract suite green.
- `CHANGELOG.md [Unreleased] § Added` has an M1 entry citing the measured accuracy + recall baselines honestly (whatever they are).

#### DoD
- `pnpm --filter @usetheo/rag typecheck` exit 0; the accuracy suite green; the live run records the evidence; CHANGELOG updated.

## Coverage Matrix

| # | Gap / Requirement (ROADMAP-v7 M1 DoD) | Task(s) | Resolution |
|---|---|---|---|
| 1 | An eval harness scores per-class classification accuracy on the gold strata | T0.1 | `classifierMetrics` + the router-accuracy test over the 7 gold cases |
| 2 | The harness re-runs the gate/GQSR with the router auto-selecting + records the auto-selected recall + regression in a dated evidence file | T1.1, TF.1 | `createRouterRetriever` + the live `runEvaluation` run → evidence file |
| 3 | Baselines recorded honestly: heuristic-router accuracy X%, auto-selected recall Y (vs 0.37), regression Z | T1.1, TF.1 | the evidence records accuracy + router recall + delta + regression |
| 4 | Wiring triad: live integration test (caller) + the accuracy/recall metrics observed | T0.1, T1.1 | the accuracy test + the live baseline run + the recorded metrics |

**Coverage: 4/4 functional requirements covered (100%)**

## Drawbacks & Risks

| # | Risk | Severity | Mitigation | Owner |
|---|---|---|---|---|
| 1 | The 7-case gold set is small → the accuracy/recall numbers are coarse (wide confidence) | MEDIUM | Report the numbers as a coarse baseline honestly (Rule 3); note the small-N caveat in the evidence; M1's job is the baseline, not a precise estimate; expanding the gold is a later option | T0.1, T1.1 |
| 2 | Local real-OpenAI throttle on the part-B live seed (~2-4 min/doc) | HIGH | Reports run once at the end (M4 discipline); heuristic-free seed is the LLM extractor (same cost as M4 ~15 min); 60-min test timeout; the M1 sha-cache makes re-runs zero-LLM | T1.1 |
| 3 | The router recall is BELOW 0.37 (the heuristic misclassifies a global case) | MEDIUM | A valid, reported baseline (it is exactly what M2 must fix); the evidence records which class the miss was in, so M2 has a target | T1.1 |
| 4 | The router regresses local_fact/multi_hop (misroutes a factual query to global) | MEDIUM | Measured explicitly (router vs vector on those strata); reported honestly; the regression is bounded by the heuristic's precision on non-global queries | T1.1 |

## Unresolved Questions

- The exact accuracy + recall values — genuinely unknown until the run (that is M1's measurement); both are recorded honestly, not asserted to a target. Not a blocker.
- Whether to expand the 7-case gold set for a tighter estimate — deferred; M1 records the coarse baseline with the small-N caveat. Not a blocker.

## Failure scenarios

Part A is pure (no I/O). Part B external I/O = OpenAI (extraction + reports + query embeddings) + Postgres. Per `rules/error-handling.md`:

| Failure mode | How the test reproduces it | Expected behavior |
|---|---|---|
| OpenAI unreachable / key unset | `it.skipIf(!hasOpenAI)` on part B | the live baseline is skipped (not a false pass); the pure accuracy suite still runs |
| Postgres unreachable | `describeIntegration` gates part B on `THEORAG_PG_URI` | the live suite is skipped; `requireDbUrl()` throws fail-fast if invoked |
| The router misclassifies a global case | live run | the router's global recall reads lower than 0.37 honestly → recorded as the M2 target, not hidden |
| A sub-retriever errors on a routed query | the router retriever delegates to the sub-retriever | the eval's per-config `errored` count captures it (the evaluator isolates errors per case); reported in the evidence |
| The classifier throws inside the router retriever | a throwing-stub classifier (unit test) | the router degrades to the default (vector) sub-retriever, never a crashed eval |

## Global DoD

- All phase DoDs met; Coverage Matrix 100%.
- `pnpm --filter @usetheo/rag typecheck` exit 0; the accuracy suite + the router-dispatch unit test green; core contract suite green.
- The live baseline run writes the evidence with the classification accuracy + the router's per-stratum recall vs 0.37 + the regression check (all honest, whatever the values).
- No new runtime dependency (deps-audit clean).
- CHANGELOG `[Unreleased]` updated citing the measured baselines honestly.
