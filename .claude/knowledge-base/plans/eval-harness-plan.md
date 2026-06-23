---
slug: eval-harness
milestone_id: M2
created_at: 2026-06-23
goal: Ship an offline evaluation harness (recall@k, MRR, faithfulness) that scores the RAG pipeline and compares baseline vs self_check vs corrective on a committed fixture dataset.
---

# Plan: Evaluation harness — recall@k / MRR / faithfulness (M2)

> **Version 1.1** (edge-cases absorbed 2026-06-23: EC-1 `mean([])`→0 not NaN; EC-2 recall@k dedup + k-floor test; EC-3 fixture runner labeled as a rigged demonstration, not a production quality result; EC-4 documented) — Ship `@usetheo/rag/eval`: a pure, deterministic offline evaluation harness that scores retrieval (**recall@k**, **MRR**) against a gold-labeled dataset and answer **faithfulness/groundedness** (reusing the M0 `Grader`), then produces a **comparison report** across named configs (baseline / `self_check` / `corrective`) with per-config latency. The metric math is pure + deterministic (unit-tested); faithfulness is the one LLM-graded axis (stubbed in tests, real in live mode). A committed fixture dataset + a `pnpm --filter @usetheo/rag eval` runner demonstrate the report on deterministic stub configs. **Zero new runtime dependencies** (metrics are pure; faithfulness reuses the existing `Grader`). This is the north-star enabler of `ROADMAP.md`: it turns "self_check/corrective feel better" into measured evidence (Unbreakable Rule 1). No LLM/DB dependency in CI — the live pipeline wiring is the same `Evaluator` fed real retrieve/answer fns.

## Goal

> Enable the team to measure whether `self_check`/`corrective` improve answers so that the roadmap's quality claims are evidence-backed, measured by `pnpm -r test` green with deterministic unit tests asserting recall@k/MRR math + a fixture comparison report where the `corrective` config scores higher recall@k than `baseline`.

## Context

M0 (self_check) + M1 (corrective) shipped (rc.37) as opt-in quality features that add LLM cost. The `crag-self-rag` blueprint (its eval-companion ADR + Q6) established that none of the studied references (r2r, langgraph) measure faithfulness — so adding self-reflection without measurement is paying cost on faith (Unbreakable Rule 1). M2 builds the measurement infrastructure: standard IR metrics (recall@k, MRR — textbook, no prior-art to investigate) + faithfulness via the M0 `Grader.gradeGroundedness` (`packages/core/src/domain/graders/types.ts`). The harness is pure-domain (DIP — retrieve/answer/grader injected), so CI runs it deterministically over a committed fixture; the same `Evaluator` measures the real pipeline when fed real fns (live mode, like the dogfood runner).

## Baseline Context (deep review of current state)

### Files that will be touched

| File | LoC today | Last commit (sha + date) | Why it exists today | Invariants to preserve |
|---|---|---|---|---|
| `packages/core/src/domain/eval/types.ts` (NEW) | 0 | — | (NEW) `EvalCase`, `EvalDataset`, `EvalConfig`, `RetrievalScore`, `EvalReport` | DIP — configs inject retrieve/answer fns |
| `packages/core/src/domain/eval/metrics.ts` (NEW) | 0 | — | (NEW) pure `recallAtK`, `mrr`, `meanFaithfulness` | pure, deterministic, no I/O |
| `packages/core/src/domain/eval/metrics.test.ts` (NEW) | 0 | — | (NEW) RED tests for metric math + edge cases | — |
| `packages/core/src/domain/eval/evaluator.ts` (NEW) | 0 | — | (NEW) `runEvaluation(dataset, configs, deps?)` → `EvalReport` | per-config aggregation; per-case fail-soft; injectable clock |
| `packages/core/src/domain/eval/evaluator.test.ts` (NEW) | 0 | — | (NEW) RED tests for aggregation/comparison/faithfulness/latency | — |
| `packages/core/src/domain/eval/index.ts` (NEW) | 0 | — | (NEW) barrel | exports types + metrics + runEvaluation |
| `packages/core/src/index.ts` | `(current)` | `(current)` | core barrel | (subpath export only) |
| `packages/core/package.json` | `(current)` | `b2026e8` | exports map + scripts | add `./eval` export + `eval` script |
| `packages/core/eval/fixtures/dataset.json` (NEW) | 0 | — | (NEW) committed gold-labeled fixture (questions + gold_chunk_ids + tiny corpus) | small, deterministic |
| `packages/core/eval/run-fixtures.ts` (NEW) | 0 | — | (NEW) offline runner: loads fixture, runs baseline/self_check/corrective stub configs, prints report | deterministic; no LLM/DB |
| `CHANGELOG.md` | `(current)` | `(current)` | public contract | `[Unreleased] § Added` entry |
| `ROADMAP.md` | `(current)` | `3b933b2` | milestone tracker | post-merge: `cycle-release` flips `## M2 — [ ]` → `[x]` (plan carries `milestone_id: M2`) |

### Current callers / dependents

- **Symbol:** `Grader.gradeGroundedness` (`packages/core/src/domain/graders/types.ts:22`, M0) — reused by the Evaluator for faithfulness; no change to the port.
- **Symbol:** `ScoredChunk` (`packages/core/src/contract/chunk/scored-chunk.ts`) — has `id` + `document_id`; gold labels match on chunk `id` (default) per config.
- **Symbol:** `runEvaluation` (NEW) — consumed by the fixture runner (`eval/run-fixtures.ts`) and (future) a live runner feeding the real pipeline's retrieve/answer fns.
- **External (other repos):** none. This is an internal offline tool, NOT an API/SDK surface (no `/v1` route, no SDK method).

### Domain glossary

- **recall@k** — fraction of an eval case's gold chunk ids that appear in the top-k retrieved ids.
- **MRR** — mean reciprocal rank: 1/(rank of the first retrieved gold chunk), averaged over cases (0 if no gold retrieved).
- **faithfulness/groundedness rate** — fraction of answers graded `grounded` by the `Grader` (the M0 ISSUP check).
- **eval config** — a named pipeline variant (`baseline`/`self_check`/`corrective`) providing a `retrieve(question)` and optional `answer(question)` fn; the Evaluator scores each.
- **gold label** — the known-relevant chunk id(s) for a question, committed in the fixture dataset.

### Architecture boundaries affected

- New pure-domain module `packages/core/src/domain/eval/` — depends only on `ScoredChunk` + the `Grader` port. No infra/HTTP/DB import (DIP — retrieve/answer/grader are injected). The fixture runner is an offline script (no pgvector/OpenAI).

## Prior Art & Related Work

- **Internal blueprint** `.claude/knowledge-base/discoveries/blueprints/crag-self-rag-blueprint.md` (SHIPPABLE_WITH_CAVEATS 89) — its eval-companion ADR scoped M2; blueprint § Q6 recorded that the references ship NO eval, so this harness is first-of-its-kind here.
- **Internal precedent:** the M0 `Grader` port (`.claude/knowledge-base/plans/completed/self-rag-self-check-plan.md`) — reused for faithfulness; the dogfood runner (`packages/api/dogfood/runner.ts`) — the offline-runner + injectable-deps pattern this harness mirrors.
- **External literature:** recall@k + MRR are standard IR metrics (Manning, Raghavan & Schütze, *Introduction to Information Retrieval*); RAGAS faithfulness framing (Es et al. 2023, `arXiv:2309.15217`) — we implement the binary-grader variant via our existing `Grader`, not the RAGAS library (Unbreakable Rule 9 — borrow the metric, not a heavy dep).

## Objective

- [ ] Sub-goal 1 — pure `recallAtK` + `mrr` + `meanFaithfulness` metric functions, deterministic + unit-tested
- [ ] Sub-goal 2 — `Evaluator` (`runEvaluation`) scoring named configs over a dataset, per-case fail-soft, capturing latency via an injectable clock
- [ ] Sub-goal 3 — faithfulness via the M0 `Grader` (injected; stub in tests)
- [ ] Sub-goal 4 — a committed fixture dataset + a `pnpm --filter @usetheo/rag eval` runner producing a comparison report where `corrective` out-scores `baseline` on recall@k
- [ ] Sub-goal 5 — zero new runtime deps; `@usetheo/rag/eval` subpath exported

## ADRs

### D1 — Pure-domain, DIP harness (configs inject retrieve/answer/grader); CI runs fixtures, not the real pipeline

**Decision:** `runEvaluation(dataset, configs, deps?)` takes configs that each provide `retrieve(question): Promise<ScoredChunk[]>` and optional `answer(question): Promise<{ answer; chunks }>`; faithfulness uses an injected `Grader`. CI runs it over a committed fixture with deterministic stub configs. The SAME `Evaluator` measures the real pipeline in live mode (real fns) — out of M2's CI scope.

**Rationale:** DIP (`architecture.md § 2`) + determinism. A real-pipeline eval needs pgvector + OpenAI + a labeled corpus → flaky + slow in CI; the dogfood live-run already owns the "real infra" lane. The reusable measurement INFRASTRUCTURE is the deliverable; the metric math must be deterministically proven.

**Alternatives considered:** eval against the real pipeline in CI (rejected — flaky LLM/DB dependency; non-deterministic faithfulness); adopt the RAGAS library (rejected — heavy Python dep; Rule 9 — implement the metric, not the framework).

**Consequences:** CI proves metric correctness + report shape deterministically; the live measurement is a thin wiring step (same Evaluator, real fns) documented for a follow-up.

### D2 — Faithfulness reuses the M0 `Grader`; retrieval metrics are pure math

**Decision:** faithfulness = fraction of cases whose answer `Grader.gradeGroundedness(answer, chunks)` returns true. recall@k + MRR are pure functions over (retrieved ids, gold ids).

**Rationale:** reuses the M0 keystone (no second groundedness implementation; DRY); recall@k/MRR are textbook + deterministic. Zero new deps.

**Alternatives considered:** an LLM-based recall judge (rejected — recall is exactly computable from gold labels; an LLM adds cost + nondeterminism for no gain); a new faithfulness grader (rejected — M0's `gradeGroundedness` IS it).

**Consequences:** retrieval metrics are exact; faithfulness inherits the Grader's LLM-graded nondeterminism (documented as the one non-deterministic axis; stubbed in tests).

### D3 — Per-case fail-soft; one errored case never aborts the whole eval

**Decision:** if a config's `retrieve`/`answer`/grader throws for a case, that case is recorded as `errored` (excluded from the metric averages, surfaced in the report) — the eval continues to the next case.

**Rationale:** an eval over N cases must not lose N-1 results because case 7's LLM call timed out (Unbreakable Rule 8 — fail-soft for a measurement tool). Surfacing errored cases keeps the report honest.

**Alternatives considered:** abort on first error (rejected — wastes a long eval run); silently skip (rejected — hides failures; the report must show the errored count).

**Consequences:** a partial eval still yields metrics over the successful cases + an explicit errored count.

## Drawbacks & Risks

| Drawback / Risk | Severity | Mitigation | Owner |
|---|---|---|---|
| Faithfulness is LLM-graded → non-deterministic in live mode | Medium | Documented as the one non-deterministic axis; deterministic in tests via stub grader; retrieval metrics are exact | maintainer |
| The committed fixture is tiny → not statistically representative | Medium | Fixture proves the harness + metric math, not production quality; live mode against a real labeled corpus is the follow-up; documented | maintainer |
| Live eval (real pipeline) deferred → M2 ships measurement infra, not a production quality number yet | Medium | The reusable `Evaluator` is the deliverable; live wiring is a thin documented follow-up (same API, real fns); roadmap north-star reachable once a real corpus is labeled | maintainer |
| Gold-label matching on chunk `id` assumes stable ids across runs | Low | Fixture ids are fixed; live mode can match on `document_id` via a config option | maintainer |

## Unresolved Questions

- Q1 — Match gold labels on chunk `id` or `document_id`? **Resolved at plan time:** default chunk `id` (most precise); the Evaluator accepts a `matchOn: 'id' | 'document_id'` option (default `id`) so a live corpus with regenerated chunk ids can match on doc. YAGNI beyond these two.
- Q2 — Should the harness ingest the fixture corpus itself? **Resolved:** no — M2's deterministic mode injects a stub `retrieve` that returns fixture chunks directly (no ingestion/DB). Live mode uses the real retriever. Keeps CI infra-free.

## Dependencies

This plan adds **zero new runtime dependencies**. Metrics are pure TypeScript; faithfulness reuses the existing `Grader`. No RAGAS, no eval framework.

| Package | Version | Scope | Rule 9 justification |
|---|---|---|---|
| (none new) | — | — | recall@k/MRR implemented directly (textbook math); faithfulness reuses the M0 `Grader`. Adopting a heavy eval framework (RAGAS) for two metrics + a grader we already own is the anti-pattern. |

## Dependency Graph

```
Phase 1 (metrics + types) ──▶ Phase 2 (Evaluator) ──▶ Phase 3 (fixture dataset + runner + script)
                                                              │
                                                              ▼
                                                       Phase 4 (Integration validation)
```

Phase 1 blocks Phase 2 (Evaluator uses the metrics). Phase 3 needs Phase 2. Phase 4 last.

---

## Phase 1: Metrics + types

**Objective:** the pure metric functions + the eval type surface.

### T1.1 — Pure metrics: `recallAtK`, `mrr`, `meanFaithfulness` + types

#### Objective
Implement pure `recallAtK(retrievedIds, goldIds, k)`, `mrr(retrievedIds, goldIds)`, `meanFaithfulness(judgements)` and the eval types (`EvalCase`, `EvalDataset`, `EvalConfig`, `RetrievalScore`, `ConfigReport`, `EvalReport`).

#### Why this step (action + reasoning)
1. **What this step does** — the deterministic math the Evaluator aggregates.
2. **Why it is necessary now** — the Evaluator (Phase 2) composes these; pure functions are the testable core (blueprint eval-companion ADR; standard IR metrics).

#### Evidence
`ScoredChunk` has `id` + `document_id` (`packages/core/src/contract/chunk/scored-chunk.ts:11,17`); `Grader.gradeGroundedness` (`graders/types.ts:22`); IR metric definitions (Manning et al.).

#### Files to edit
```
packages/core/src/domain/eval/types.ts — NEW: eval type surface
packages/core/src/domain/eval/metrics.ts — NEW: recallAtK, mrr, meanFaithfulness
packages/core/src/domain/eval/metrics.test.ts — RED tests first
```

#### Deep file dependency analysis
- `metrics.ts` pure (no imports beyond local types). `types.ts` imports `ScoredChunk` + `Grader` types. Downstream: `evaluator.ts` (Phase 2).

#### Deep Dives
- `recallAtK(retrieved, gold, k)`: `topK = retrieved.slice(0, k)`; `hit = gold.filter(g => topK.includes(g))`; return `gold.length === 0 ? 0 : hit.length / gold.length`. Range [0,1].
- `mrr(retrieved, gold)`: find the 1-based rank of the FIRST retrieved id that is in gold; return `1/rank` or 0 if none.
- `meanFaithfulness(judgements: boolean[])`: `judgements.length === 0 ? 0 : trueCount / length`.
- Invariant: pure, deterministic, no mutation of inputs. Edge cases: empty gold (recall 0), empty retrieved (recall 0, mrr 0), k larger than retrieved (use all), duplicate ids.

#### Pseudo-code / Signatures
```pseudocode
recallAtK(retrieved: string[], gold: string[], k: number): number
  if gold.length === 0: return 0
  top = new Set(retrieved.slice(0, k))
  return gold.filter(g => top.has(g)).length / gold.length
mrr(retrieved, gold): number
  goldSet = new Set(gold)
  for i, id in retrieved: if goldSet.has(id): return 1/(i+1)
  return 0
# Example
recallAtK(['a','b','c'], ['c','z'], 3) → 0.5 ; mrr(['a','b','c'], ['c']) → 1/3
```

#### Tasks
1. Define eval types in `types.ts`.
2. Implement `recallAtK`, `mrr`, `meanFaithfulness` in `metrics.ts`.

#### TDD
```
RED:     test_recall_at_k_basic() — recallAtK(['a','b','c'],['c','z'],3) === 0.5
RED:     test_recall_at_k_empty_gold_is_zero() — gold [] → 0
RED:     test_recall_at_k_respects_k() — gold beyond top-k not counted
RED:     test_recall_at_k_dedupes_and_k_floor() — (EC-2) duplicate retrieved ids counted once via Set; k=0 → 0
RED:     test_mrr_first_relevant_rank() — mrr(['a','b','c'],['c']) === 1/3
RED:     test_mrr_no_gold_retrieved_is_zero() — none in gold → 0
RED:     test_mean_faithfulness() — [true,true,false,false] → 0.5; [] → 0
GREEN:   Implement metrics
REFACTOR: None expected
VERIFY:  pnpm --filter @usetheo/rag test
```

#### Concurrency tests
(none — single-threaded)

#### Acceptance Criteria
- [ ] recall@k/MRR/faithfulness math correct incl. empty/k-boundary/no-hit edge cases — verified by `pnpm --filter @usetheo/rag test -- metrics` green
- [ ] Pass: coverage — `pnpm --filter @usetheo/rag test -- --coverage` ≥ 90% on `eval/metrics.ts` (100% branches)
- [ ] Pass: lint — `pnpm --filter @usetheo/rag lint` zero warnings on changed files
- [ ] Pass: typecheck — `pnpm --filter @usetheo/rag typecheck` zero errors
- [ ] Pass: size — `wc -l packages/core/src/domain/eval/metrics.ts packages/core/src/domain/eval/types.ts` each ≤ 500 lines

#### DoD
- [ ] `pnpm --filter @usetheo/rag test` green; typecheck + lint clean; files ≤ 500 lines

---

## Phase 2: Evaluator

**Objective:** the `runEvaluation` orchestrator producing the comparison report.

### T2.1 — `runEvaluation(dataset, configs, deps?)` → `EvalReport`

#### Objective
For each config × case: call `config.retrieve(question)` → recall@k/MRR vs gold (matchOn id|document_id); if `config.answer` + a grader → `gradeGroundedness` → faithfulness; capture per-config latency via an injectable `now()`; per-case fail-soft (errored cases excluded from averages, counted). Return an `EvalReport` (per-config aggregate metrics + errored counts).

#### Why this step (action + reasoning)
1. **What this step does** — the harness that turns configs + dataset into a comparison report.
2. **Why it is necessary now** — it is the reusable measurement infrastructure (D1); the fixture runner (Phase 3) + a future live runner both call it.

#### Evidence
Phase 1 metrics; `Grader.gradeGroundedness` (`graders/types.ts:22`); `ScoredChunk.id`/`document_id`.

#### Files to edit
```
packages/core/src/domain/eval/evaluator.ts — NEW: runEvaluation
packages/core/src/domain/eval/evaluator.test.ts — RED tests first
packages/core/src/domain/eval/index.ts — NEW: barrel
packages/core/src/index.ts — export ./eval surface (via package.json subpath)
packages/core/package.json — add ./eval export
```

#### Deep file dependency analysis
- `evaluator.ts` imports `metrics.ts` + types + `Grader` (deps). `index.ts` barrels. `package.json` gains `./eval`. Downstream: `eval/run-fixtures.ts` (Phase 3).

#### Deep Dives
- `runEvaluation(dataset, configs, deps = {})`: `now = deps.now ?? Date.now`; `k = dataset.k ?? 5`; for each config: per case → `t0=now()`; try `retrieved = await config.retrieve(case.question)`; `ids = retrieved.map(c => matchOn==='document_id'? c.document_id : c.id)`; push recall@k + mrr; if `config.answer && deps.grader`: `{answer, chunks} = await config.answer(...)`; `grounded = await deps.grader.gradeGroundedness(answer, chunks)`; push judgement; catch → errored++. `latency_ms += now()-t0`. Aggregate: `mean(recall)`, `mean(mrr)`, `meanFaithfulness(judgements)`, `errored`, `cases`, `latency_ms`.
- Invariant: errored cases excluded from means but counted; deterministic given deterministic configs + injected `now`. Edge cases: config with no `answer` fn (faithfulness omitted), grader absent (faithfulness omitted), all cases errored (means 0, errored=N).

#### Pseudo-code / Signatures
```pseudocode
async runEvaluation(dataset, configs, deps={}): EvalReport
  for config in configs:
    recalls=[]; mrrs=[]; judged=[]; errored=0; latency=0
    for case in dataset.cases:
      t0=now()
      try:
        ids = idsOf(await config.retrieve(case.question), matchOn)
        recalls.push(recallAtK(ids, case.gold_chunk_ids, k)); mrrs.push(mrr(ids, case.gold_chunk_ids))
        if config.answer && deps.grader:
          {answer,chunks}=await config.answer(case.question)
          judged.push(await deps.grader.gradeGroundedness(answer, chunks))
      catch: errored++
      latency += now()-t0
    # EC-1: mean of an empty array MUST be 0 (not NaN) — all-errored / empty dataset.
    # mean = (a) => a.length === 0 ? 0 : sum(a)/a.length
    report[config.name] = { recall_at_k: mean(recalls), mrr: mean(mrrs),
                            faithfulness: judged.length? meanFaithfulness(judged): null,
                            cases: dataset.cases.length, errored, latency_ms: latency }
  return { k, configs: report }
# Example: baseline retrieve misses gold → recall 0; corrective retrieve hits → recall 1 → report shows corrective > baseline
```

#### Tasks
1. Implement `runEvaluation` (per-config × per-case, fail-soft, latency via injected now).
2. Barrel + `./eval` export.

#### TDD
```
RED:     test_eval_scores_recall_and_mrr_per_config() — two configs, asserts per-config recall@k/mrr from stub retrieve
RED:     test_eval_corrective_outscores_baseline() — baseline retrieve misses gold, corrective hits → corrective.recall_at_k > baseline.recall_at_k
RED:     test_eval_faithfulness_via_grader() — config.answer + stub grader → faithfulness rate computed; no grader → faithfulness null
RED:     test_eval_per_case_failsoft() — one case's retrieve throws → errored=1, metrics computed over the rest, no throw
RED:     test_eval_all_errored_metrics_are_zero_not_nan() — (EC-1) every case throws → recall_at_k/mrr === 0 (NOT NaN), errored === N
RED:     test_eval_latency_captured_via_injected_clock() — injected now() ticking → latency_ms deterministic
GREEN:   Implement runEvaluation
REFACTOR: extract mean() helper if reused
VERIFY:  pnpm --filter @usetheo/rag test
```

#### Concurrency tests
(none — single-threaded). The evaluator awaits configs/cases sequentially (no shared mutable state across cases beyond per-config accumulators); `now()` is injectable for deterministic latency; M2 does not run cases in parallel.

#### Acceptance Criteria
- [ ] per-config recall@k/MRR/faithfulness correct; corrective > baseline on the fixture; per-case fail-soft (errored counted, not thrown); latency deterministic under injected clock — verified by `pnpm --filter @usetheo/rag test -- evaluator` green
- [ ] Pass: coverage ≥ 90% on `evaluator.ts` (branches 100%)
- [ ] Pass: lint — `pnpm --filter @usetheo/rag lint` zero warnings
- [ ] Pass: typecheck — `pnpm --filter @usetheo/rag typecheck` zero errors
- [ ] Pass: size — `wc -l packages/core/src/domain/eval/evaluator.ts` ≤ 500 lines

#### DoD
- [ ] `pnpm --filter @usetheo/rag test` green; typecheck + lint clean; file ≤ 500 lines

---

## Phase 3: Fixture dataset + runner + script

**Objective:** a committed fixture + a runnable deterministic comparison report.

### T3.1 — Fixture dataset + offline runner + `pnpm eval` script + CHANGELOG

#### Objective
Commit a small gold-labeled `dataset.json`; write `eval/run-fixtures.ts` that loads it, runs `baseline`/`self_check`/`corrective` deterministic stub configs through `runEvaluation`, and prints a comparison report; add a `pnpm --filter @usetheo/rag eval` script; CHANGELOG entry.

#### Why this step (action + reasoning)
1. **What this step does** — proves the harness end-to-end deterministically + gives the team a one-command report.
2. **Why it is necessary now** — M2 DoD requires a reproducible comparison report + a `pnpm` script; the fixture is the deterministic proof (Goal metric).

#### Evidence
ROADMAP M2 DoD (report comparing baseline vs self_check vs corrective; pnpm script); the dogfood runner offline-script pattern (`packages/api/dogfood/runner.ts`).

#### Files to edit
```
packages/core/eval/fixtures/dataset.json — NEW: questions + gold_chunk_ids + tiny corpus
packages/core/eval/run-fixtures.ts — NEW: load + runEvaluation(baseline/self_check/corrective stubs) + print report
packages/core/package.json — add "eval" script (node --import tsx eval/run-fixtures.ts)
packages/core/eval/run-fixtures.test.ts — NEW: smoke test (report has 3 configs, corrective recall ≥ baseline)
CHANGELOG.md — [Unreleased] § Added entry
```

#### Deep file dependency analysis
- `run-fixtures.ts` imports `runEvaluation` + reads `dataset.json`. The stub configs encode the demonstrated effect (baseline retrieve returns off-topic ids for the hard cases; corrective returns the gold ids — simulating the rewrite improving retrieval). `package.json` gains the script. The smoke test asserts the report shape + the corrective≥baseline property.

#### Deep Dives
- `dataset.json`: `{ k: 3, cases: [{ id, question, gold_chunk_ids: [...] }, ...] }` (~5 cases) + a `corpus` map (chunk id → text) the stub configs draw from.
- Stub configs: `baseline.retrieve` returns top chunks by a naive overlap (misses the hard cases); `corrective.retrieve` returns the gold chunks (simulating a successful rewrite); `self_check` mirrors baseline retrieve + an `answer` fn graded by a stub grader. Deterministic.
- **EC-3 honesty:** the runner output header + the smoke-test comment MUST state "demonstration over rigged fixtures — proves the harness detects/reports a recall difference + the metric math, NOT that the real corrective pipeline improves real answers (that is the deferred live mode)". The configs are intentionally rigged; the assertion `corrective ≥ baseline` holds by construction (Unbreakable Rule 3 — do not present it as a production quality result).
- Invariant: the runner prints a table + exits 0; the smoke test asserts `corrective.recall_at_k >= baseline.recall_at_k`. Edge: keep it tiny + deterministic.

#### Tasks
1. Author `dataset.json` (5 cases + corpus + gold).
2. Write `run-fixtures.ts` (configs + runEvaluation + printed report).
3. Add the `eval` pnpm script.
4. Smoke test + CHANGELOG.

#### TDD
```
RED:     test_fixture_eval_has_three_configs() — runEvaluation over the fixture returns baseline/self_check/corrective
RED:     test_fixture_corrective_recall_ge_baseline() — corrective.recall_at_k >= baseline.recall_at_k (the demonstrated win)
RED:     test_fixture_report_is_deterministic() — two runs produce identical metrics (injected clock)
GREEN:   Author fixture + runner
REFACTOR: None expected
VERIFY:  pnpm --filter @usetheo/rag test
```

#### Concurrency tests
(none — single-threaded)

#### Acceptance Criteria
- [ ] `pnpm --filter @usetheo/rag eval` prints a 3-config comparison report and exits 0
- [ ] fixture comparison shows `corrective.recall_at_k >= baseline.recall_at_k`
- [ ] report deterministic across runs — verified by `pnpm --filter @usetheo/rag test -- run-fixtures` green (injected clock)
- [ ] Pass: lint — `pnpm --filter @usetheo/rag lint` zero warnings
- [ ] Pass: typecheck — `pnpm --filter @usetheo/rag typecheck` zero errors
- [ ] Pass: size — every changed file ≤ 500 lines

#### DoD
- [ ] `pnpm --filter @usetheo/rag test` green; typecheck + lint clean; CHANGELOG updated

---

## Coverage Matrix

| # | Gap / Requirement | Task(s) | Resolution |
|---|---|---|---|
| 1 | Pure recall@k/MRR/faithfulness metrics (Sub-goal 1) | T1.1 | `eval/metrics.ts` |
| 2 | `Evaluator` scoring configs over a dataset (Sub-goal 2) | T2.1 | `runEvaluation` |
| 3 | Faithfulness via M0 Grader (Sub-goal 3) | T2.1 | injected `Grader.gradeGroundedness` |
| 4 | Per-case fail-soft + latency (D3) | T2.1 | errored count + injected clock |
| 5 | Fixture dataset + runner + `pnpm eval` (Sub-goal 4) | T3.1 | `dataset.json` + `run-fixtures.ts` + script |
| 6 | corrective > baseline on fixture (Goal metric) | T3.1 | fixture comparison + smoke test |
| 7 | Zero new deps + `./eval` export (Sub-goal 5) | T1.1, T2.1 | pure math + Grader reuse + subpath |
| 8 | CHANGELOG (Unbreakable Rule 6) | T3.1 | `[Unreleased] § Added` |

**Coverage: 8/8 gaps covered (100%)**

## Global Definition of Done

- [ ] All phases completed
- [ ] All tests passing — `pnpm -r test` green
- [ ] Zero type errors — `pnpm -r typecheck`
- [ ] Zero lint warnings — `pnpm -r lint`
- [ ] File-size budget respected (every changed file ≤ 500 lines)
- [ ] CHANGELOG.md updated under `[Unreleased]` (Unbreakable Rule 6)
- [ ] Backward compatibility preserved — purely additive (new subpath; no existing API changed)
- [ ] Plan-specific: zero new runtime deps; retrieval metrics deterministic; faithfulness via M0 Grader; `pnpm eval` report shows corrective ≥ baseline
- [ ] **Runtime-metric proof** — the Goal metric (fixture comparison report with corrective ≥ baseline recall@k) observed green in `pnpm -r test`
- [ ] **Plan archived** — after `/review` READY_TO_MERGE AND PR merged, move to `knowledge-base/plans/completed/`

## Failure scenarios (when I/O external)

The Evaluator calls injected `retrieve`/`answer`/grader fns that, in LIVE mode, perform DB/LLM I/O (in CI fixture mode they are pure stubs). Scenarios:

| Dependency | Failure mode | How the test reproduces it | Expected behavior |
|---|---|---|---|
| `config.retrieve` (live: DB/embedder) | throws for one case | stub retrieve rejecting on a specific question | that case → `errored`; metrics computed over the rest; eval does not abort (ADR D3) |
| `config.answer` / grader (live: LLM) | throws for one case | stub grader/answer rejecting | that case excluded from faithfulness; counted as errored; no crash |
| dataset | empty cases | dataset with `cases: []` | report returns 0 metrics + 0 cases (no divide-by-zero) |

## Final Phase: Integration Validation (MANDATORY)

> Runs after all phases. The plan is NOT done until this chain passes.

### Execution

```
pnpm -r test                                   # unit tests (metrics + evaluator + fixture smoke + failure scenarios)
pnpm --filter @usetheo/rag test -- --coverage  # coverage ≥ 90% on changed files
pnpm -r typecheck                              # zero type errors
pnpm -r lint                                   # zero lint warnings
pnpm --filter @usetheo/rag eval                # the deterministic comparison report runs + exits 0
```

### Acceptance Criteria

- [ ] All test suites green
- [ ] Coverage ≥ 90% on changed files (metric branches + evaluator fail-soft 100%)
- [ ] Zero type errors; zero lint warnings
- [ ] Runtime-metric proof — `pnpm eval` prints the 3-config report; corrective.recall_at_k ≥ baseline
- [ ] Failure scenarios green — every row of `## Failure scenarios` exercised (per-case fail-soft + empty dataset)

### If Validation Fails

1. Identify plan-caused failures vs pre-existing.
2. Fix all plan-caused failures before declaring complete.
3. Re-run the chain.
4. Pre-existing issues logged in the PR description, not blocking.
