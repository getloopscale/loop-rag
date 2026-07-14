---
slug: v8-m1-hypothesis-test
milestone_id: M1
created_at: 2026-07-14
goal: Run the ROADMAP-v8 hypothesis test — router-global vs vector at scale over >=3 runs with a GO/NO-GO verdict
---

# Plan: The hypothesis test — global vs vector at scale (ROADMAP-v8 M1)

> **Version 1.1** (absorbed EC-1: router path uses the LLM classifier, v7-M2 production posture) — Run the experiment v5-v7 deferred: measure ROUTER-auto-selected global vs always-vector
> on the M0 scale corpus, per stratum, mean +/- std dev over >=3 runs, and emit the decisive GO/NO-GO. Builds
> directly on the M0 harness (`run-v8-scale-eval.ts`, `communityReportHitRate`, the committed corpus) + the
> shipped v7 router (`createRouterRetriever`) + the existing verdict/classifier machinery.

## Goal

> "Enable ROADMAP-v8 to decide global-vs-vector at scale so that a >=3-run per-stratum measurement emits a
> reproducible GO/NO-GO verdict, measured by the new test `v8_m1_emits_go_nogo_verdict_over_runs` passing."

## Context

M0 shipped the harness + a single bounded real run (`v0.0.0-rc.76`). M1 turns that into the hypothesis test
the whole v8 rests on (ROADMAP-v8.md M1): does ROUTER-auto-selected `strategy:'global'` beat always-vector on
`global_sensemaking` at scale, with zero `local_fact`/`multi_hop` regression, over >=3 runs (the LLM extractor
has real run-to-run variance — v7-M8 saw 0.32-0.60, so a single run is never the claim, per ROADMAP-v8 hard
constraints). The router already exists (v7 `createRouterRetriever` + `routerPolicy`); M0's `communityReportHitRate`
is the gold-free global metric; the M0 blueprint resolved the per-stratum measurement design. M1 aggregates.

## Baseline Context (deep review of current state)

### Files that will be touched

| File | LoC today | Last commit (sha + date) | Why it exists today | Invariants to preserve |
|---|---|---|---|---|
| `packages/core/eval/run-v8-scale-eval.ts` | ~360 | `bbcd1d0` (2026-07-14) | M0 single-run orchestrator (injected retrieve, per-stratum report) | `runV8ScaleEval` signature + report shape stay backward-compatible |
| `packages/core/src/domain/eval/gate-verdict.ts` | 72 | `e0ff65f` (2026-07-12) | Recall-based GO/NO-GO (`computeGateVerdict`) | existing fn unchanged; M1 adds a sibling for the per-stratum-hit design |
| `packages/core/src/domain/eval/classifier-metrics.ts` | 65 | `57be28e` (2026-07-13) | Per-class P/R/F1 (`classifierMetrics`) — the classifier-accuracy guardrail | unchanged (reused) |
| `packages/core/eval/router-retriever.ts` | ~60 | v7 | `createRouterRetriever` — auto-selects strategy via `routerPolicy` | unchanged (reused for the router path) |
| `packages/core/src/domain/eval/m1-verdict.ts` (NEW) | 0 | — | (NEW) pure per-stratum GO/NO-GO over aggregated >=3-run stats | — |
| `packages/core/src/domain/eval/m1-verdict.test.ts` (NEW) | 0 | — | (NEW) RED tests | — |
| `packages/core/src/domain/eval/aggregate-runs.ts` (NEW) | 0 | — | (NEW) pure mean+/-std aggregation of per-run per-stratum metrics | — |
| `packages/core/src/domain/eval/aggregate-runs.test.ts` (NEW) | 0 | — | (NEW) RED tests | — |
| `packages/core/src/domain/eval/index.ts` | 18 | `57be28e` (2026-07-13) | Barrel | additive re-exports only |
| `packages/core/eval/run-v8-m1-hypothesis.ts` (NEW) | 0 | — | (NEW) the multi-run driver: run harness N times (router-global + vector) -> aggregate -> verdict -> audit | — |
| `packages/core/tests/integration/eval/v8-m1-hypothesis.integration.test.ts` (NEW) | 0 | — | (NEW) integration: N-run driver over injected fakes emits verdict + mean/std | — |
| `packages/core/package.json` | ~exists | — | scripts | additive `eval:v8-m1` script only |
| `CHANGELOG.md` | ~exists | — | Rule 6 | append [Unreleased] |

### Current callers / dependents

- **Symbol:** `runV8ScaleEval` in `packages/core/eval/run-v8-scale-eval.ts` — callers: `eval:v8-scale` main() + `run-v8-scale-eval.test.ts` + the v8-scale integration test. M1 REUSES it per run (no signature change).
- **Symbol:** `computeGateVerdict` in `gate-verdict.ts` — callers: `run-graphrag-global-gate.ts:52`. M1 does NOT modify it; it adds `m1-verdict.ts` (the per-stratum-hit design differs — recall-based gate does not fit the community-hit global metric).
- **Symbol:** `classifierMetrics` in `classifier-metrics.ts` — reused for the classifier-accuracy guardrail; no change.
- **Symbol:** `createRouterRetriever` in `router-retriever.ts` — reused to build the router path; no change.
- New symbols (`aggregatePerStratum`, `computeM1Verdict`, the driver) have no existing callers — wired by `eval:v8-m1` + tests.

### Domain glossary

- **router-auto-selected** — the strategy is chosen by classifying the query (`createRouterRetriever` + `routerPolicy`), not passed explicitly; the v8 north-star measures THIS path vs always-vector.
- **community-hit** — `communityReportHitRate` (M0): fraction of global cases whose global retrieval returned a `community_id`-tagged chunk. The global metric (recall is unmeasurable for open-ended global).
- **GO/NO-GO** — GO iff router-global global-hit exceeds vector-hit by a pre-declared margin AND factoid recall does not regress vs vector.
- **run-to-run variance** — the LLM graph extractor produces different graphs across ingests; the verdict is over mean +/- std of >=3 runs, never one run.

### Architecture boundaries affected

Per `rules/architecture.md`: `aggregate-runs.ts` + `m1-verdict.ts` are PURE domain (no I/O — stats + verdict over already-collected numbers). The driver `run-v8-m1-hypothesis.ts` is an application script (like `run-live.ts`) composing the impure N runs at the composition root + feeding pure results into the domain aggregator/verdict. Inner-pure / outer-impure preserved.

## Dependencies

**No new runtime or dev dependencies.** M1 reuses the M0 harness + the v7 router + the existing eval module.

| Dependency | Version | Type | Rule-9 justification |
|---|---|---|---|
| `@usetheo/rag` eval module + M0 harness | in-repo | existing | `runV8ScaleEval`, `communityReportHitRate`, `classifierMetrics`, `createRouterRetriever` all ship — reused |
| M0 committed corpus (`eval/datasets/v8-scale/`) | in-repo | existing | the scale corpus M1 measures over |

No `package.json` dependency additions (only an additive `eval:v8-m1` script). `/deps-audit` has no new declared dep to scan; the section is present + complete.

## Prior Art & Related Work

- **Internal blueprint:** `knowledge-base/discoveries/blueprints/v8-m0-corpus-scale-eval-blueprint.md` (the per-stratum measurement design M1 aggregates: recall for factoid, community-hit for global).
- **In-repo prior art:** `packages/core/src/domain/eval/gate-verdict.ts` (the v5-M2 GO/NO-GO shape M1's verdict mirrors, adapted to the community-hit global metric); `packages/core/src/domain/eval/classifier-metrics.ts` (v7-M1 classifier P/R/F1 for the guardrail); `packages/core/eval/router-retriever.ts` (v7 router path); `packages/core/src/domain/eval/baseline.ts` (mean/regression helpers).
- **Patterns skills:** (none identified — no `*-patterns` skill applies).

## Objective

- [ ] A pure `aggregatePerStratum` computing mean +/- std dev of per-run per-stratum metrics over >=3 runs
- [ ] A pure `computeM1Verdict` emitting GO/NO-GO from the aggregated router-global-hit vs vector-hit + factoid recall guard
- [ ] The classifier-accuracy guardrail reported via `classifierMetrics` over the router's classifications
- [ ] A repeatable `eval:v8-m1` driver: run the harness N>=3 times (router-global + vector), aggregate, emit the verdict + a dated audit
- [ ] Wiring triad: the driver runs end-to-end (caller), an integration test exercises the N-run aggregation + verdict (boundary), the run count + verdict surface in the audit (runtime evidence)

## ADRs

### D1 — A NEW `m1-verdict.ts` for the per-stratum-hit GO/NO-GO, not reusing `computeGateVerdict`

**Decision:** M1 adds a pure `computeM1Verdict` that decides GO/NO-GO from the aggregated global community-hit
(router-global vs vector) + factoid recall guard. It does NOT reuse `computeGateVerdict` (which compares
`global` vs `hybrid_rerank`/`graph_bounded` on RECALL).

**Rationale:** the M0 blueprint (D1) established that global is measured by community-hit, not recall (recall is
unmeasurable for open-ended global). `computeGateVerdict` is recall-based over different configs, so it does not
fit; a sibling verdict for the community-hit design is the correct, honest shape (Rule 9: reuse the SHAPE, not
force a mismatched fn).

**Alternatives considered:** (a) shoehorn into `computeGateVerdict` by faking recall from hit-rate — REJECTED:
dishonest (recall != hit-rate) + would corrupt the existing gate's callers. (b) no verdict, just the table —
REJECTED: M1 DoD requires the GO/NO-GO.

**Consequences:** enables the honest per-stratum verdict; adds one small pure module (parallels gate-verdict.ts).

### D2 — >=3 runs vary the INGEST (extraction), aggregated as mean +/- std

**Decision:** each of the >=3 runs re-ingests the bounded corpus (fresh LLM extraction -> communities), and the
per-stratum metrics are aggregated mean +/- std across runs (per ROADMAP-v8 statistical-rigor hard constraint).

**Rationale:** the run-to-run variance the roadmap requires proving over lives in the LLM graph extraction
(v7-M8: 0.32-0.60), which happens at ingest; measuring 3 retrievals over ONE ingest would understate the
variance. The M4-brought-forward hardening (LLM timeout + report cap) makes >=3 ingests feasible.

**Alternatives considered:** (a) one ingest, 3 retrieval passes — REJECTED: understates extraction variance
(the dominant source). (b) sha-cache the extraction so runs 2-3 reuse it — REJECTED for the variance runs
(defeats the purpose); the cache DOES help across corpus-size points in M2.

**Consequences:** M1 pays 3x ingest cost; the corpus is bounded (D3) to keep it feasible; the honest std dev
is the deliverable, not a single number.

### D3 — Bounded-but-representative corpus for M1; the size sweep is M2

**Decision:** M1 runs at ONE bounded corpus size (declared, e.g. V8_MAX_DOCS ~40 / V8_MAX_CASES ~15) x >=3
runs. The N/2N/4N size sweep is M2's scale-law.

**Rationale:** rigor (>=3 runs) x scale x LLM-extraction cost is expensive; M1 fixes the size and proves the
verdict + variance AT that size; M2 varies size. A larger-than-v7 (8-doc) corpus already tests whether MORE
docs shifts the balance — the honest first data point.

**Alternatives considered:** (a) full 400+122-doc corpus x3 — REJECTED: infeasible cost/time for M1 (the M0
run was ~191s for 6 docs; full x3 is hours). (b) the v7 8-doc corpus — REJECTED: too small, just reproduces v7.

**Consequences:** M1's verdict is honestly qualified as "at corpus size ~N"; M2 extends the curve. A NO-GO at
this size is a valid first data point, not a failure.

## Drawbacks & Risks

| Drawback / Risk | Severity | Mitigation | Owner |
|---|---|---|---|
| >=3 real ingests with LLM extraction is slow/costly | High | bound the corpus (D3); the M4-hardening (timeout + report cap) prevents hangs; report actual cost/time | eval owner |
| A bounded corpus may still favor vector (v5-v7 finding) -> NO-GO | Medium | a NO-GO at this size is a VALID honest result (ROADMAP-v8 out-of-scope: no rigged corpus); M2's size sweep tests the trend | eval owner |
| LLM variance so high the verdict is ambiguous | Medium | report mean +/- std; if std overlaps the margin, the verdict is honestly "AT_RISK/inconclusive at this size" -> M2 | eval owner |
| Router misclassifies global queries -> router-global underperforms explicit-global | Low | the classifier-accuracy guardrail surfaces it; the verdict reports both router accuracy + the hit-rates | eval owner |

## Unresolved Questions

- Q1 — the exact margin for GO (how much router-global-hit must exceed vector-hit). Resolved at plan time:
  declare a concrete margin in D1's verdict (e.g. router-global-hit > vector-hit by >= 0.10 absolute AND
  factoid recall not below vector by > 0.05). Documented in `m1-verdict.ts`.
- Q2 — whether the bounded corpus size (D3) forms enough communities for a non-trivial global signal. Surfaced
  for `/edge-case-plan`; if too few communities form, the global-hit is low for BOTH router and vector (a valid
  observation feeding M2's size sweep).

## Dependency Graph

```
Phase 1 (pure aggregation + verdict) ──▶ Phase 2 (multi-run driver + audit) ──▶ Phase 3 (integration validation)
```

Phase 1 (pure domain: aggregate-runs + m1-verdict) blocks Phase 2 (the driver consumes them).

---

## Phase 1: Pure aggregation + per-stratum verdict

**Objective:** the pure domain pieces — mean+/-std aggregation + the GO/NO-GO verdict.

### T1.1 — `aggregatePerStratum` (pure mean +/- std over runs)

#### Objective
A pure function that, given per-run per-stratum metrics, returns mean + std dev per stratum per metric.

#### Why this step (action + reasoning)
1. **What this step does** — adds `aggregatePerStratum(runs)` returning `{ [stratum]: { [metric]: {mean, std} } }`.
2. **Why now** — the >=3-run mean+/-std is the ROADMAP-v8 statistical-rigor requirement (D2); it must be pure +
   deterministic so the driver (impure) feeds it collected numbers and the stat logic stays unit-testable.

#### Evidence
Existing `mean` helper in `packages/core/src/domain/eval/metrics.ts`; `baseline.ts` regression stats. The
per-stratum shape mirrors `StratumMetrics` (`types.ts:29`).

#### Files to edit
```
packages/core/src/domain/eval/aggregate-runs.ts (NEW) — the pure aggregator
packages/core/src/domain/eval/aggregate-runs.test.ts (NEW) — RED tests
packages/core/src/domain/eval/index.ts — additive re-export
```

#### Deep file dependency analysis
- Pure leaf; imports only `mean` from `metrics.ts`. Consumed by Phase 2's driver + `m1-verdict.ts`.

#### Deep Dives
- **Signature:** `aggregatePerStratum(runs: readonly PerStratumMetrics[]): AggregatedStrata` where a run is
  `{ [stratum]: { [metric]: number } }` and the result carries `{mean, std}` per metric.
- **Algorithm:** population std dev = sqrt(mean((x-mean)^2)); single run -> std 0; empty -> {}.
- **Invariant:** mean/std computed only over runs that reported the metric; no NaN (empty -> 0/absent).
- **Edge cases:** 1 run (std 0), a metric present in some runs only (aggregate over present), empty runs list.

#### Pseudo-code / Signatures
```pseudocode
function aggregatePerStratum(runs): AggregatedStrata
  for each stratum, for each metric:
     xs = runs.map(r => r[stratum]?[metric]).filter(isNumber)
     mean = avg(xs); std = sqrt(avg(xs.map(x => (x-mean)^2)))
     out[stratum][metric] = { mean, std }
  return out
# Example: 3 runs global_hit [0.4,0.6,0.5] -> {mean:0.5, std:0.081...}
```

#### Tasks
1. Write the aggregator (pure).
2. Re-export from the barrel.

#### TDD
```
RED:  test_aggregate_mean_and_std_over_three_runs() — [0.4,0.6,0.5] -> mean 0.5, std ~0.0816
RED:  test_single_run_has_zero_std() — one run -> std 0
RED:  test_missing_metric_in_some_runs_aggregates_over_present() — partial presence handled, no NaN
GREEN:  Implement aggregate-runs.ts minimal
REFACTOR: extract std helper if >20 lines; else None
VERIFY: pnpm --filter @usetheo/rag test -- aggregate-runs
```

#### Concurrency tests

(none — single-threaded)

#### Acceptance Criteria
- [ ] mean + population std correct over >=3 runs (test green)
- [ ] single-run std 0; partial-presence no NaN
- [ ] Pass: lint / size (<=500 LoC) / coverage 100% on `aggregate-runs.ts` (critical path)

#### DoD
- [ ] `pnpm --filter @usetheo/rag test -- aggregate-runs` green
- [ ] Zero type errors / lint warnings

### T1.2 — `computeM1Verdict` (per-stratum GO/NO-GO)

#### Objective
A pure function that emits GO/NO-GO from the aggregated router-global community-hit vs vector-hit + the factoid
recall guard, with a human-readable audit body.

#### Why this step (action + reasoning)
1. **What this step does** — adds `computeM1Verdict(aggregated, margin)` -> `{ verdict:'GO'|'NO-GO', globalHitRouter, globalHitVector, localFactOk, multiHopOk, body }`.
2. **Why now** — the GO/NO-GO is the M1 DoD; it must be pure so the verdict is reproducible from the committed
   aggregated numbers (D1). Mirrors `gate-verdict.ts`'s shape but on the community-hit metric.

#### Evidence
`gate-verdict.ts:34-54` — the GO rule shape (`globalGS > bestGS && localFactOk && multiHopOk`) M1 adapts to
community-hit + a declared margin.

#### Files to edit
```
packages/core/src/domain/eval/m1-verdict.ts (NEW) — the pure verdict
packages/core/src/domain/eval/m1-verdict.test.ts (NEW) — RED tests
packages/core/src/domain/eval/index.ts — additive re-export
```

#### Deep file dependency analysis
- Pure leaf; consumes the `AggregatedStrata` from T1.1. Consumed by Phase 2's driver + audit.

#### Deep Dives
- **Signature:** `computeM1Verdict(agg: AggregatedStrata, opts?: { hitMargin?: number; recallTolerance?: number }): M1Verdict`.
- **GO rule:** `global_sensemaking.global_hit_rate_router.mean - global_sensemaking.vector_hit_rate.mean >= hitMargin` (default 0.10) AND factoid recall (local_fact, multi_hop) router not below vector by more than `recallTolerance` (default 0.05).
- **Invariant:** the verdict is a pure function of the aggregated means (std reported in the body, not gating).
- **Edge cases:** missing strata -> the guard for that stratum passes vacuously (documented); zero margin config.

#### Pseudo-code / Signatures
```pseudocode
function computeM1Verdict(agg, {hitMargin=0.10, recallTolerance=0.05}): M1Verdict
  gR = agg.global_sensemaking.global_hit_rate_router.mean ?? 0
  gV = agg.global_sensemaking.vector_hit_rate.mean ?? 0
  lfOk = (agg.local_fact.recall_router.mean ?? 0) >= (agg.local_fact.recall_vector.mean ?? 0) - recallTolerance
  mhOk = (agg.multi_hop.recall_router.mean ?? 0) >= (agg.multi_hop.recall_vector.mean ?? 0) - recallTolerance
  verdict = (gR - gV >= hitMargin) && lfOk && mhOk ? 'GO' : 'NO-GO'
  return { verdict, globalHitRouter:gR, globalHitVector:gV, localFactOk:lfOk, multiHopOk:mhOk, body:render(agg) }
# Example: gR 0.7, gV 0.2, lf/mh ok -> GO
```

#### Tasks
1. Write the verdict (pure) + a render of the mean+/-std table.
2. Re-export from the barrel.

#### TDD
```
RED:  test_go_when_router_global_beats_vector_by_margin_no_factoid_regression()
RED:  test_nogo_when_router_global_below_margin() — gR-gV < margin -> NO-GO
RED:  test_nogo_when_factoid_regresses() — local_fact router << vector -> NO-GO even if global wins
RED:  test_body_includes_mean_and_std_per_stratum()
GREEN:  Implement m1-verdict.ts minimal
REFACTOR: extract the table renderer if >20 lines; else None
VERIFY: pnpm --filter @usetheo/rag test -- m1-verdict
```

#### Concurrency tests

(none — single-threaded)

#### Acceptance Criteria
- [ ] GO/NO-GO correct on all 3 branches (global-margin, factoid-regression, both-ok)
- [ ] body renders mean +/- std per stratum
- [ ] Pass: lint / size / coverage 100% on `m1-verdict.ts` (critical path)

#### DoD
- [ ] `pnpm --filter @usetheo/rag test -- m1-verdict` green
- [ ] Zero type errors / lint warnings

---

## Phase 2: Multi-run driver + audit

**Objective:** run the harness N>=3 times (router-global + vector), aggregate, emit the verdict + a dated audit.

### T2.1 — `run-v8-m1-hypothesis.ts` driver + `eval:v8-m1` script

#### Objective
An application driver that, over >=3 runs, ingests the bounded corpus + measures router-global-hit + vector-hit
(global) and router/vector recall (factoid), aggregates (T1.1), computes the verdict (T1.2) + classifier accuracy,
and writes a dated audit. Repeatable from `eval:v8-m1`.

#### Why this step (action + reasoning)
1. **What this step does** — composes the impure N runs (reusing `runV8ScaleEval` per run with a router-backed
   `retrieve` for the router path + a vector `retrieve` for the vector path), feeds the collected per-run metrics
   into the pure aggregator + verdict, and emits the audit.
2. **Why now** — this is the M1 deliverable (the GO/NO-GO over >=3 runs); it wires the pure Phase-1 pieces to the
   real harness (wiring triad caller). Without it, the aggregator/verdict are unwired leaves.

#### Evidence
`run-v8-scale-eval.ts` main() (the per-run harness + real retriever composition); `router-retriever.ts`
(`createRouterRetriever` for the router path); `classifier-metrics.ts` (`classifierMetrics` guardrail).

#### Files to edit
```
packages/core/eval/run-v8-m1-hypothesis.ts (NEW) — the multi-run driver
packages/core/tests/integration/eval/v8-m1-hypothesis.integration.test.ts (NEW) — N-run driver over injected fakes
packages/core/package.json — add script "eval:v8-m1"
CHANGELOG.md — [Unreleased] entry
```

#### Deep file dependency analysis
- Reuses `runV8ScaleEval` per run (no change), `aggregatePerStratum`/`computeM1Verdict` (T1.1/T1.2),
  `createRouterRetriever` + `classifierMetrics`. Application-layer (impure) — allowed to compose real infra.
- The integration test injects fake retrieve + a fake N-run harness so it is deterministic (no OpenAI).

#### Deep Dives
- **Signature:** `runV8M1(deps: { runOnce: (i) => Promise<PerStratumMetrics>; runs: number; classifications?: ... }): Promise<{ aggregated, verdict, classifier }>` — `runOnce` INJECTED (EC-1 pattern) so the aggregation + verdict are unit-testable without real runs.
- **Invariant:** router path uses the router-selected strategy for global cases; vector path is always vector; the verdict is computed by `computeM1Verdict` (not hand-tallied).
- **Edge cases:** a run that errors (ingest failure) is excluded from the aggregate (honest, mirrors `ConfigReport`); <3 successful runs -> the audit flags "insufficient runs" (does not fabricate a verdict).

#### Pseudo-code / Signatures
```pseudocode
async function runV8M1(deps): { aggregated, verdict, classifier }
  perRun = []
  for i in 0..deps.runs-1:
     try perRun.push(await deps.runOnce(i)) catch: log+skip
  aggregated = aggregatePerStratum(perRun)
  verdict = computeM1Verdict(aggregated)
  classifier = deps.classifications ? classifierMetrics(deps.classifications) : undefined
  return { aggregated, verdict, classifier, runs: perRun.length }
```

#### Tasks
1. Write the driver (injected `runOnce` seam); the real `main()` wires N real harness runs (router + vector) + the router classifications. **EC-1: the router path uses `createLlmQueryClassifier` (the v7-M2 production posture — 0.8571 accuracy, the classifier the production router auto-selects with), NOT the heuristic; its per-class accuracy is reported via `classifierMetrics` as the guardrail. The classifier runs under the M4-hardening LLM timeout.**
2. Compute aggregate + verdict + classifier accuracy; write a dated audit under `knowledge-base/audits/`.
3. Add the `eval:v8-m1` script; update CHANGELOG.

#### TDD
```
RED:  v8_m1_emits_go_nogo_verdict_over_runs() — [integration] with an injected fake runOnce returning 3 runs, asserts the result has aggregated mean/std per stratum + a GO/NO-GO verdict + (optional) classifier metrics
RED:  v8_m1_excludes_errored_runs_from_aggregate() — a runOnce that throws is skipped; verdict computed over the rest; <3 -> flagged
GREEN:  Implement run-v8-m1-hypothesis.ts minimal (runOnce injected)
REFACTOR: extract audit-render helper if >500 LoC risk; else None
VERIFY: pnpm --filter @usetheo/rag test:integration -- v8-m1-hypothesis
```

#### Concurrency tests

(none — single-threaded) — runs are sequential awaits; the driver introduces no new shared-state concurrency primitive (each run reuses the M0 harness, already exercised).

#### Acceptance Criteria
- [ ] `v8_m1_emits_go_nogo_verdict_over_runs` (integration) green with injected fakes (deterministic, no OpenAI)
- [ ] errored runs excluded; <3 successful runs flagged (not fabricated)
- [ ] `eval:v8-m1` runs end-to-end (the once-run real >=3-run evidence recorded in an audit)
- [ ] The run count + verdict surface in the audit (runtime evidence)
- [ ] Pass: lint / size (<=500 LoC) / coverage >=90% on changed files

#### DoD
- [ ] `pnpm --filter @usetheo/rag test:integration -- v8-m1-hypothesis` green
- [ ] Zero type errors / lint warnings
- [ ] CHANGELOG updated

---

## Coverage Matrix

| # | Gap / Requirement (M1 DoD) | Task(s) | Resolution |
|---|---|---|---|
| 1 | Per-stratum table mean+/-std over >=3 runs, router-global vs vector | T1.1 + T2.1 | `aggregatePerStratum` over N real runs (router + vector) |
| 2 | GO/NO-GO verdict | T1.2 + T2.1 | `computeM1Verdict` (community-hit margin + factoid guard) |
| 3 | Classifier-accuracy guardrail | T2.1 | `classifierMetrics` over the router's classifications, in the audit |
| 4 | Dated audit + methodology + reproduction command | T2.1 | audit under `knowledge-base/audits/` with the table + `eval:v8-m1` command |
| 5 | Wiring triad (verdict by harness, cites artifact, reproducible) | T2.1 | driver caller + integration test + run-count/verdict in the audit |

**Coverage: 5/5 gaps covered (100%)**

## Global Definition of Done

- [ ] All phases completed
- [ ] All tests passing — `pnpm --filter @usetheo/rag test` + `test:integration` green
- [ ] Zero type errors — `pnpm --filter @usetheo/rag typecheck`
- [ ] Zero lint warnings — `pnpm --filter @usetheo/rag lint`
- [ ] File-size budget respected (<=500 LoC per file)
- [ ] CHANGELOG.md updated under `[Unreleased]` (Rule 6)
- [ ] Backward compatibility preserved (no change to `runV8ScaleEval` / `computeGateVerdict` / `classifierMetrics` signatures)
- [ ] Plan-specific: a real >=3-run `eval:v8-m1` produced a GO/NO-GO verdict with mean+/-std per stratum, recorded in a dated audit (the honest verdict — GO or NO-GO — at the declared corpus size)
- [ ] Runtime-metric proof — the run count + verdict are observed in the audit from a real run
- [ ] Plan archived after `/review` READY_TO_MERGE + PR merged

## Failure scenarios (when I/O external)

The T2.1 driver's real `main()` touches external I/O (Postgres ingest, OpenAI extraction, retrieval) via the
reused M0 harness. Scenarios:

| Dependency | Failure mode | How the test reproduces it | Expected behavior |
|---|---|---|---|
| OpenAI (extraction) | a run hangs/times out | the M4-hardening (LLM per-request timeout) already caps it; the driver treats a failed run as excluded | the errored run is skipped, aggregate over the rest, <3 -> flagged (integration test with a throwing `runOnce`) |
| Postgres (ingest) | a run's ingest fails | injected `runOnce` throws in the integration test | run excluded honestly; no fabricated metric |
| Aggregate over <3 runs | fewer than 3 successful | integration test with 2 successful + 1 throwing | audit flags "insufficient runs for a rigorous verdict" — does not emit a confident GO/NO-GO |

## Final Phase: Integration Validation (MANDATORY)

**Objective:** validate the N-run aggregation + verdict end-to-end.

### Execution
```
pnpm --filter @usetheo/rag test               # unit (aggregate-runs + m1-verdict)
pnpm --filter @usetheo/rag test:integration   # v8-m1-hypothesis (injected fakes)
pnpm --filter @usetheo/rag typecheck
pnpm --filter @usetheo/rag lint
```

### Acceptance Criteria
- [ ] All suites green (unit + integration)
- [ ] Coverage >=90% on changed files (100% on the pure `aggregate-runs.ts` + `m1-verdict.ts`)
- [ ] Zero type errors / lint warnings
- [ ] Runtime-metric proof — a real `eval:v8-m1` run recorded a verdict + run count in a dated audit
- [ ] Failure scenarios green — errored-run exclusion + insufficient-runs flagging exercised

### If Validation Fails
1. Separate plan-caused from pre-existing.
2. Fix plan-caused.
3. Re-run the chain.
4. Log pre-existing in the PR description.
