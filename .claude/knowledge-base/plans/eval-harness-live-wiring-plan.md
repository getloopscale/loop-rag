---
slug: eval-harness-live-wiring
created_at: 2026-07-10
goal: Extend the shipped @usetheo/rag/eval harness with precision/hit-rate/NDCG metrics, a real-retriever live config, and a per-run baseline + regression-diff, measured by `pnpm --filter @usetheo/rag test` green including new mock-free metric tests and a baseline-diff unit test that flags a recall drop beyond threshold.
---

# Plan: Eval-harness live wiring — real-retriever config + regression baseline + extended metrics

> **Version 1.0** — The `@usetheo/rag/eval` harness already SHIPPED at M2 (commit `c5eb10c`): pure
> deterministic `recallAtK`/`mrr`/`meanFaithfulness`, a DIP `runEvaluation`, and a `Grader`-backed
> faithfulness axis. What it does NOT yet do — and what its own `eval/run-fixtures.ts` honesty label
> flags as deferred — is (a) run against the REAL retrieve pipeline over a committed labeled corpus,
> (b) persist a per-run baseline and diff the next run against it to catch regressions, and (c) report
> the fuller deterministic metric set (precision / hit-rate / NDCG) the eval-harness blueprint
> synthesized from llama-index. This plan closes exactly that delta — **zero new runtime deps** (metrics
> stay pure; the live config reuses `createVectorRetriever`; the baseline is stdlib JSON) — turning the
> harness from a rigged demonstration into a real, regression-guarded measurement tool.

## Goal

> Extend `@usetheo/rag/eval` with precision@k / hit-rate@k / NDCG@k metrics, a real-retriever live
> config adapter, and a pure per-run baseline+regression-diff module, measured by
> `pnpm --filter @usetheo/rag test` green including new mock-free metric unit tests AND a baseline-diff
> unit test that flags a recall@k drop beyond the configured threshold.

## Context

The RAG maturity gap analysis (`.claude/knowledge-base/competitive/rag-maturity-gap-analysis-2026-07-10.md`)
named evaluation the #1 gap; the follow-up `eval-harness` discovery blueprint
(`.claude/knowledge-base/discoveries/blueprints/eval-harness-blueprint.md`, SHIPPABLE 97.6) then
investigated llama-index + r2r and produced 4 ADRs. **Honesty correction (Unbreakable Rule 3):** the
investigation revealed the harness core already exists (M2, plan
`.claude/knowledge-base/plans/eval-harness-plan.md`, released) — the gap analysis under-credited it. The blueprint's recommendations #1–#3
(deterministic metrics, golden-set shape, judge tier) are therefore largely DONE. This plan implements
the genuinely remaining work: blueprint recommendation **#1 (complete the deterministic metric set)**,
**#4 (persist a per-run baseline — the gap neither reference fills)**, and the live-pipeline wiring the
M2 runner explicitly deferred (`packages/core/eval/run-fixtures.ts:1-18` honesty label). Scope confirmed
with the user 2026-07-10: "wiring + métricas extras".

## Baseline Context (deep review of current state)

### Files that will be touched

| File | LoC today | Last commit (sha + date) | Why it exists today | Invariants to preserve |
|---|---|---|---|---|
| `packages/core/src/domain/eval/metrics.ts` | 33 | `c5eb10c` 2026-06-23 | pure IR metrics (`recallAtK`, `mrr`, `mean`, `meanFaithfulness`) | pure, deterministic, no I/O; empty→0 never NaN |
| `packages/core/src/domain/eval/metrics.test.ts` | 42 | `c5eb10c` 2026-06-23 | mock-free RED tests for metric math | asserts formulas + edge cases; no mocks |
| `packages/core/src/domain/eval/types.ts` | 82 | `56e9226` 2026-06-23 | `EvalCase`/`EvalDataset`/`EvalConfig`/`ConfigReport`/`EvalReport`/`EvalDeps` | DIP — retrieve/answer/grader injected; `errored` never imputed as 0 |
| `packages/core/src/domain/eval/evaluator.ts` | ~95 | `56e9226` 2026-06-23 | `runEvaluation` — per-config aggregation, per-case fail-soft, injectable clock | sequential `for..of` await; errored excluded from means (Rule 8) |
| `packages/core/src/domain/eval/evaluator.test.ts` | ~140 | `56e9226` 2026-06-23 | RED tests for aggregation/faithfulness/latency | deterministic stub configs |
| `packages/core/src/domain/eval/index.ts` | 12 | `c5eb10c` 2026-06-23 | barrel for `@usetheo/rag/eval` | exports types + metrics + runEvaluation |
| `packages/core/src/domain/eval/baseline.ts` (NEW) | 0 | — | (NEW) pure `compareToBaseline(current, prior, thresholds)` → regressions | pure, deterministic, no I/O |
| `packages/core/src/domain/eval/baseline.test.ts` (NEW) | 0 | — | (NEW) RED tests for regression detection + threshold edges | mock-free |
| `packages/core/eval/run-live.ts` (NEW) | 0 | — | (NEW) integration-tier runner: real retriever config → report → write+diff baseline | gated on `THEORAG_PG_URI` + embedder; sequential; typed abort on infra failure |
| `packages/core/eval/fixtures/labeled-corpus.json` (NEW) | 0 | — | (NEW) committed labeled corpus (docs to ingest + questions + gold labeled by `document_id`, EC-1) | small, deterministic, human-curated |
| `packages/core/eval/baselines/eval-baseline.json` (NEW) | 0 | — | (NEW) committed per-run baseline (reproducibility evidence) | committed, not ephemeral |
| `packages/core/tests/integration/eval/eval-live.integration.test.ts` (NEW) | 0 | — | (NEW) integration test: live config wiring produces a report against real pgvector | gated on `THEORAG_PG_URI`; asserts wiring, not exact scores |
| `packages/core/package.json` | `(current)` | `(current)` | exports map + scripts | add `eval:live` script only |
| `CHANGELOG.md` | `(current)` | `(current)` | public contract | `[Unreleased] § Added` entry |

### Current callers / dependents

- **Symbol:** `recallAtK`/`mrr`/`mean`/`meanFaithfulness` (`packages/core/src/domain/eval/metrics.ts:7,15,24,30`) — consumed by `evaluator.ts:18,47,48,69-71` and re-exported by `index.ts:2`. Adding new metrics is additive; existing signatures unchanged.
- **Symbol:** `ConfigReport` (`packages/core/src/domain/eval/types.ts:47`) — consumed by `evaluator.ts` (constructs it) + `eval/run-fixtures.ts` (reads it). Adding optional metric fields is backward-compatible for readers.
- **Symbol:** `Retriever.retrieve(params): Promise<ScoredChunk[]>` (`packages/core/src/domain/retrievers/types.ts:24-25`) — the real pipeline port; the live config adapts it to `EvalConfig.retrieve`.
- **Symbol:** `createVectorRetriever({pool, embedder})` (`packages/core/src/domain/retrievers/vector-retriever.ts:81`) — reused verbatim by the live runner (DI, no change).
- **Symbol:** `ScoredChunk` (`packages/core/src/contract/chunk/scored-chunk.ts`) — has `id` + `document_id`; gold labels match on `id` by default (`EvalDeps.matchOn`).
- **External (other repos):** none. `@usetheo/rag/eval` is an internal offline tool — no `/v1` route, no SDK method, no OpenAPI surface. This plan adds NO public API.

### Domain glossary

- **precision@k** — fraction of the top-k retrieved ids that are gold (`|retrieved_topk ∩ gold| / min(k, |retrieved|)`).
- **hit-rate@k** — binary: 1 if any gold id is in the top-k, else 0 (a.k.a. "success@k").
- **NDCG@k** — normalized discounted cumulative gain with binary relevance: `DCG@k / IDCG@k`, `DCG = Σ rel_i/log₂(i+1)`.
- **baseline** — a committed JSON snapshot of a prior `EvalReport` (per config: recall/mrr/precision/hit-rate/ndcg), used as the regression reference.
- **regression** — a metric that dropped from the baseline by more than its configured threshold (e.g. recall@k fell > 0.05 absolute).
- **live config** — an `EvalConfig` whose `retrieve` calls the REAL `createVectorRetriever` against pgvector + a real embedder (vs the M2 rigged stub configs).

### Architecture boundaries affected

- `packages/core/src/domain/eval/` stays pure-domain (DIP): `metrics.ts` + `baseline.ts` are pure (no I/O); `evaluator.ts` unchanged in shape. The live runner (`eval/run-live.ts`) is an **offline script at the composition root** — it wires the concrete pool + embedder + `createVectorRetriever` and injects a `retrieve` fn into the pure evaluator (per `rules/architecture.md § 2` — wiring of concretes happens at the top, not inside the domain). No domain file imports pg/OpenAI.

## Prior Art & Related Work

- **Internal blueprint** `.claude/knowledge-base/discoveries/blueprints/eval-harness-blueprint.md` (SHIPPABLE 97.6) — its ADR-1 (deterministic tier first), ADR-4 (persist a per-run baseline — the gap neither llama-index nor r2r fills), and the llama-index metric formulas (`retrieval/metrics.py` HitRate/Precision/NDCG) are the anchor evidence for Phases 1–2.
- **Internal plan (shipped)** `.claude/knowledge-base/plans/eval-harness-plan.md` (M2) — the harness core this plan extends; its `run-fixtures.ts` honesty label is the explicit deferral this plan closes.
- **Reference source** `.claude/knowledge-base/references/llama-index/llama-index-core/llama_index/core/evaluation/retrieval/metrics.py` — `Precision` (`:161`), `HitRate` (`:16`), `NDCG` — the exact formulas ported to TS in Phase 1.
- **Reference source** `.claude/knowledge-base/references/r2r/py/tests/integration/test_retrieval.py` — the live-server retrieval-test pattern mirrored by the Phase 3 integration test (existence + count assertions, not fuzzy).

## Objective

Turn the M2 eval harness into a regression-guarded, real-pipeline measurement tool: complete the
deterministic metric set (precision/hit-rate/NDCG), add a pure baseline+diff module that flags
regressions, and wire the evaluator to the real `createVectorRetriever` over a committed labeled corpus
— all with zero new runtime dependencies and full mock-free unit coverage for the pure tiers.

## ADRs

### D1 — Extend `metrics.ts` in place (additive pure fns) rather than a new module
**Decision:** Add `precisionAtK`, `hitRateAtK`, `ndcgAtK` alongside the existing `recallAtK`/`mrr` in
`metrics.ts`; extend `ConfigReport` with the three new fields.
**Rationale:** they are the same category (pure IR metrics, ~5 lines each), share the retrieved-vs-gold
inputs, and the existing `metrics.test.ts` is the natural home for their mock-free tests (DRY, KISS).
The blueprint (`.claude/knowledge-base/discoveries/blueprints/eval-harness-blueprint.md § Coverage Corner 4`) shows llama-index co-locates all
retrieval metrics in one `metrics.py`.
**Alternatives rejected:** a separate `metrics-extended.ts` (needless split of one concept — DRY
violation); consuming a metrics library (Rule 9 — these are textbook 5-liners; a dep would be heavier
than the code, and the blueprint proved even Ragas-using r2r keeps it cookbook-only).

### D2 — Baseline diff is a PURE domain module; persistence is the runner's job
**Decision:** `baseline.ts` exposes `compareToBaseline(current: EvalReport, prior: EvalReport, thresholds)`
→ a list of typed regressions. It does NO file I/O. The live runner reads/writes the baseline JSON.
**Rationale:** keeps the regression logic unit-testable with zero I/O (per `rules/testing.md` — pure
domain is the unit-test foundation; `rules/architecture.md § 2` — I/O at the composition root). Mirrors
how `evaluator.ts` is pure and `run-fixtures.ts` does the I/O.
**Alternatives rejected:** baseline module reads/writes files itself (couples domain to fs — un-unit-
testable without temp dirs, violates DIP); store baseline in Postgres (YAGNI — a committed JSON is
reproducibility evidence per the blueprint ADR-4 and needs no schema/migration).

### D3 — Live runner is integration-tier, gated on `THEORAG_PG_URI` + embedder (mirror dogfood)
**Decision:** `eval/run-live.ts` builds a real `createVectorRetriever({pool, embedder})`, ingests the
labeled corpus, runs the evaluator, writes the baseline, and diffs. The integration test that proves the
wiring lives under `tests/integration/eval/` and is skipped when `THEORAG_PG_URI` is absent.
**Rationale:** the real retrieve pipeline needs pgvector + a real embedder — exactly the gating
`scripts/dogfood-retrieval.sh` already uses; running it in unit CI would be non-deterministic (Rule 7 —
flaky tests are bugs). The pure tiers (metrics, baseline) carry the deterministic coverage.
**Alternatives rejected:** mock the retriever in the "live" runner (defeats the purpose — the whole point
is real retrieve; the M2 stub runner already covers the mocked shape); run against a throwaway in-memory
vector store (Rule 9 + KISS — we already have pgvector wired; a second store is redundant infra).

### D4 — No milestone_id (ad-hoc / ROADMAP-v3 candidate)
**Decision:** the plan carries no `milestone_id`; `cycle-release` will skip the ROADMAP checkbox flip
with a WARN.
**Rationale:** ROADMAP-v3 is not yet declared (the gap analysis proposed it but the user has not cut it).
Per `rules/cycle-roadmap.md`, ad-hoc work releases normally and skips the flip — honest traceability
rather than a fabricated milestone.
**Alternatives rejected:** invent `milestone_id: M0` against a non-existent ROADMAP-v3 (would fail the
release flip's literal-header match and misrepresent roadmap state).

## Drawbacks & Risks

| # | Risk | Severity | Mitigation | Owner |
|---|---|---|---|---|
| R1 | The committed labeled corpus is small/hand-curated → metrics are illustrative, not statistically robust (blueprint & Manzke both warn a golden set needs 200+ Qs). | MEDIUM | Label the corpus honestly as a seed (Rule 3); the harness is designed to grow the corpus without code change; a larger set is a follow-up, not a blocker. | plan author |
| R2 | Live runner depends on a real embedder (cost + non-determinism) → baseline scores drift run-to-run even with no code change. | MEDIUM | Baseline diff uses an absolute-delta THRESHOLD (not exact equality) so embedder jitter under the threshold is not a false regression; thresholds are configurable per metric. | plan author |
| R3 | Extending `ConfigReport` could break the M2 `run-fixtures.ts` reader if fields are required. | LOW | New fields are added to the constructed report (writer) and are optional-safe for readers; `run-fixtures.ts` reads only the fields it prints. Covered by `evaluator.test.ts` update. | plan author |
| R4 | pgvector unreachable during the live run → the runner could emit a misleading all-zero report. | LOW | Fail-fast: the runner aborts with a typed error + clear message on connection failure (mirror `dogfood-retrieval.sh` `pgvector_uri_missing`); it never writes a zeroed baseline. | plan author |

## Unresolved Questions

- Baseline default thresholds per metric (e.g. recall@k Δ 0.05) — start conservative; tune once real
  run-to-run variance is observed. Not a blocker (configurable; defaults documented).
- Whether to gate CI on the live regression diff (hard gate) or keep it WARN-only like `dogfood-run` —
  deferred to a follow-up; this plan ships the diff as a reported signal, not a CI blocker (KISS).

## Dependency Graph

```
Phase 1 (extended metrics — pure)         ─┐
                                           ├─→ Phase 3 (live wiring + runner) ─→ Phase 4 (integration validation)
Phase 2 (baseline diff — pure) ───────────┘
```

- Phase 1 and Phase 2 are independent (both pure, no shared file except `index.ts` barrel) → parallelizable.
- Phase 3 consumes both (the runner reports the extended metrics and calls the baseline diff).
- Phase 4 validates the whole chain.

## Dependencies

No new runtime or dev dependencies. Reused, already-declared:

| Dependency | Version (current) | Rung (parsimony-ladder) | Why reused, not added |
|---|---|---|---|
| `tsx` (dev) | as-declared in root | Rung 4 (already installed) | the `eval` script already runs `node --import tsx`; `eval:live` reuses it |
| `pg` (Pool) | as-declared | Rung 4 | the live runner reuses the same pool the API uses (`createVectorRetriever`) |
| existing embedder provider | as-declared | Rung 4 | reuse the production embedder seam; no new client |
| stdlib `node:fs` / `JSON` | stdlib | Rung 2 | baseline read/write is `readFileSync`/`JSON.stringify` — no lib |

`/deps-audit` scope: zero new declared dependencies → no CVE surface added by this plan.

## Phase 1: Extended deterministic metrics (precision / hit-rate / NDCG)

### T1.1 — Add `precisionAtK`, `hitRateAtK`, `ndcgAtK` to `metrics.ts`

#### Objective
Complete the deterministic retrieval-metric set with three pure functions matching the llama-index
formulas, keeping the empty→0 (never-NaN) invariant.

#### Why this step (action + reasoning — ReAct discipline)
1. **Action** — add three pure exported functions to `metrics.ts` and re-export them from `index.ts`.
2. **Why necessary now** — the blueprint (ADR-1, Coverage Corner 4) named precision/hit-rate/NDCG as the
   rest of the deterministic tier; the user chose "métricas extras". They belong in THIS task (not later)
   because they share the retrieved-vs-gold inputs already established by `recallAtK`/`mrr` (D1), so
   co-locating is DRY and lets one mock-free test file cover all five.

#### Evidence
- `packages/core/src/domain/eval/metrics.ts:7-33` — existing pure style to match.
- `.claude/knowledge-base/references/llama-index/.../retrieval/metrics.py:16,161` — HitRate/Precision formulas; NDCG class — the ported math.

#### Files to edit
- `packages/core/src/domain/eval/metrics.ts` — add the three functions.
- `packages/core/src/domain/eval/metrics.test.ts` — RED tests first.
- `packages/core/src/domain/eval/index.ts` — export the three.

#### Deep file dependency analysis
- `metrics.ts` today exports 4 pure fns consumed by `evaluator.ts` + `index.ts` (Baseline Context § Current callers). Adding fns is purely additive; no caller breaks.
- `index.ts:2` re-exports metrics — add the three names.

#### Deep Dives
- Invariants: pure, deterministic, no I/O; empty gold / empty retrieved → 0 (never NaN), matching `recallAtK`/`mean`.

#### Pseudo-code / Signatures
```ts
export function precisionAtK(retrieved: readonly string[], gold: readonly string[], k: number): number;
export function hitRateAtK(retrieved: readonly string[], gold: readonly string[], k: number): number;
export function ndcgAtK(retrieved: readonly string[], gold: readonly string[], k: number): number;
```

#### TDD
RED tests in `metrics.test.ts` (mock-free) BEFORE implementation. Representative shapes:
`RED: test_precision_at_k_counts_gold_in_topk` asserts `expect(result).toBe(2/3)`;
`RED: test_hit_rate_at_k_is_binary` asserts `expect(result).toBe(1)`;
`RED: test_ndcg_at_k_perfect_ranking_is_one` asserts `expect(result).toBe(1)`.
- `test_precision_at_k_counts_gold_in_topk` — retrieved `[a,b,c]`, gold `[a,c]`, k=3 → `2/3`.
- `test_precision_at_k_empty_gold_is_zero` — gold `[]` → `0` (not NaN).
- `test_hit_rate_at_k_is_binary` — any gold in top-k → `1`; none → `0`.
- `test_hit_rate_at_k_respects_k_cutoff` — gold only at rank 4 with k=3 → `0`.
- `test_ndcg_at_k_perfect_ranking_is_one` — gold first → `1.0`.
- `test_ndcg_at_k_discounts_lower_ranks` — gold at rank 2 → `1/log2(3) / IDCG` (assert < 1 and the exact value).
- `test_ndcg_at_k_empty_gold_is_zero` — gold `[]` → `0`.
- `test_precision_at_k_empty_retrieved_is_zero` (EC-3) — retrieved `[]` → `0`, not NaN.
- `test_ndcg_at_k_gold_larger_than_k` (EC-3) — `|gold| > k` → IDCG over `min(k,|gold|)`; score ≤ 1, never divide-by-zero.

#### Concurrency tests
(none — single-threaded) — pure functions, no async, no shared state.

#### Acceptance Criteria
- `pnpm --filter @usetheo/rag test` exits 0 with the 7 new `metrics.test.ts` cases passing (`grep -c "precisionAtK\|hitRateAtK\|ndcgAtK" packages/core/src/domain/eval/index.ts` returns ≥ 3).
- Zero mock imports in `metrics.test.ts` (`grep -c "vi.mock\|Mock" packages/core/src/domain/eval/metrics.test.ts` returns 0).
- `pnpm --filter @usetheo/rag lint` exits 0 and `wc -l packages/core/src/domain/eval/metrics.ts` reports < 100.

#### DoD
- `pnpm --filter @usetheo/rag test` green (contract config picks up `src/**/*.test.ts`).
- `pnpm --filter @usetheo/rag typecheck` clean.

## Phase 2: Regression baseline + diff (pure)

### T2.1 — `baseline.ts` — `compareToBaseline(current, prior, thresholds)` → regressions

#### Objective
A pure module that compares a current `EvalReport` to a prior one per config+metric and returns typed
regressions where a metric dropped beyond its threshold.

#### Why this step (action + reasoning — ReAct discipline)
1. **Action** — add `baseline.ts` (pure) + `baseline.test.ts`; export from `index.ts`.
2. **Why necessary now** — blueprint ADR-4: the per-run baseline is the gap neither llama-index nor r2r
   fills, and it is what converts the harness from "one number today" into a regression guard. It must
   precede Phase 3 because the live runner calls it. Keeping it pure (D2) is what makes it unit-testable
   without a live pipeline.

#### Evidence
- `.claude/knowledge-base/discoveries/blueprints/eval-harness-blueprint.md § D4 / Recommendations #4` — persist a per-run baseline; extend the dogfood evidence pattern.
- `packages/core/src/domain/eval/types.ts:47-72` — `ConfigReport`/`EvalReport` shape the diff operates on.

#### Files to edit
- `packages/core/src/domain/eval/baseline.ts` (NEW).
- `packages/core/src/domain/eval/baseline.test.ts` (NEW).
- `packages/core/src/domain/eval/index.ts` — export `compareToBaseline` + its result type.

#### Deep file dependency analysis
- Depends only on `types.ts` (`EvalReport`/`ConfigReport`) — no new coupling. Consumed by the Phase 3 runner + its own test.

#### Deep Dives
- Invariants: pure, deterministic, no I/O. A metric ABSENT in the prior baseline (new config/metric) is
  reported as `new`, never as a regression. `higher-is-better` for all five metrics (a drop = regression).

#### Pseudo-code / Signatures
```ts
export interface MetricThresholds { recall_at_k?: number; mrr?: number; precision_at_k?: number; hit_rate_at_k?: number; ndcg_at_k?: number; }
export interface Regression { config: string; metric: string; baseline: number; current: number; delta: number; threshold: number; }
export function compareToBaseline(current: EvalReport, prior: EvalReport, thresholds: MetricThresholds): readonly Regression[];
```

#### TDD
RED tests in `baseline.test.ts` (mock-free) BEFORE implementation. Representative shape:
`RED: test_flags_recall_drop_beyond_threshold` asserts `expect(regressions).toEqual([oneRegression])` with `delta -0.10`.
- `test_flags_recall_drop_beyond_threshold` — baseline recall 0.9, current 0.80, threshold 0.05 → 1 regression with delta -0.10.
- `test_no_regression_within_threshold` — drop 0.03 with threshold 0.05 → empty.
- `test_improvement_is_never_a_regression` — current > baseline → empty.
- `test_new_config_or_metric_not_absent_in_baseline_is_not_regression` — config missing in prior → no regression (reported `new`, not a drop).
- `test_multiple_metrics_and_configs_independent` — a drop in `precision_at_k` on config A and none elsewhere → exactly 1 regression scoped to A.

#### Concurrency tests
(none — single-threaded) — pure function, no async.

#### Acceptance Criteria
- `pnpm --filter @usetheo/rag test` exits 0 with the 5 new `baseline.test.ts` cases passing.
- `compareToBaseline` is pure: `grep -cE "readFileSync|writeFileSync|Date.now|fs" packages/core/src/domain/eval/baseline.ts` returns 0.
- `grep -c "compareToBaseline" packages/core/src/domain/eval/index.ts` returns ≥ 1 (exported).

#### DoD
- `pnpm --filter @usetheo/rag test` green; `typecheck` clean; `lint` clean.

## Phase 3: Live-retriever wiring + runner + baseline persistence

### T3.1 — `eval/run-live.ts` real config + committed corpus + write/diff baseline; integration test

#### Objective
Wire the evaluator to the REAL `createVectorRetriever` over a committed labeled corpus, report the
extended metrics, write the baseline JSON, and diff against the prior baseline — with an integration
test proving the wiring against real pgvector.

#### Why this step (action + reasoning — ReAct discipline)
1. **Action** — add `eval/run-live.ts` (composition-root script), `eval/fixtures/labeled-corpus.json`,
   `eval/baselines/eval-baseline.json`, an `eval:live` package script, and
   `tests/integration/eval/eval-live.integration.test.ts`.
2. **Why necessary now** — this is the deferred piece the M2 runner honesty label named
   (`run-fixtures.ts:1-18`): "the live pipeline wiring is the same Evaluator fed real retrieve fns". It
   must come after Phases 1–2 because the runner reports the new metrics and calls the baseline diff. The
   wiring is the triad: **caller** (the runner), **integration test** (the boundary the unit stubs
   mocked), **runtime metric** (the persisted baseline JSON is the observable).

#### Evidence
- `packages/core/src/domain/retrievers/vector-retriever.ts:81` — `createVectorRetriever({pool, embedder})` reused verbatim.
- `packages/core/src/domain/eval/types.ts:28-36` — `EvalConfig.retrieve: (question) => Promise<ScoredChunk[]>` is the adapter target.
- `packages/core/tests/integration/retrievers/vector-retriever.integration.test.ts` — precedent for wiring a real pool+embedder in an integration test.
- `scripts/dogfood-retrieval.sh:1-30` — the `THEORAG_PG_URI`/OpenAI gating pattern to mirror.

#### Files to edit
- `packages/core/eval/run-live.ts` (NEW).
- `packages/core/eval/fixtures/labeled-corpus.json` (NEW).
- `packages/core/eval/baselines/eval-baseline.json` (NEW, committed).
- `packages/core/tests/integration/eval/eval-live.integration.test.ts` (NEW — picked up by `vitest.integration.config.ts` include `tests/integration/**/*.test.ts`).
- `packages/core/package.json` — add `"eval:live": "node --import tsx eval/run-live.ts"`.

#### Deep file dependency analysis
- `run-live.ts` imports `runEvaluation` + `compareToBaseline` from the domain (pure) and `createVectorRetriever` + the embedder provider (infra) — wiring at the composition root (Baseline Context § Architecture boundaries). No domain file gains an infra import.
- The integration test constructs a real pool from `THEORAG_PG_URI`, ingests the corpus, builds the live config, runs `runEvaluation`, asserts a well-formed report (wiring), then tears down.

#### Deep Dives
- Invariants: runner is sequential (no embedder-rate-limit races); aborts fail-fast with a typed error on pgvector connection failure (R4) and NEVER writes a zeroed baseline; per-case retrieve failures remain fail-soft in the evaluator (`errored`, not imputed 0 — `types.ts:38-46`).
- EC-1: the live corpus labels gold by `document_id` (chunk ids are generated at ingest, so unknowable in a committed corpus); the live config runs with `matchOn: 'document_id'` (`types.ts:73`).
- EC-2: `readBaseline` returns `null` ONLY on file-not-found (first run); a present-but-corrupt baseline throws a typed error (never silently skips the regression guard — Rule 8).

#### Pseudo-code / Signatures
```ts
// eval/run-live.ts (composition root)
const pool = new Pool({ connectionString: requireEnv('THEORAG_PG_URI') });
const retriever = createVectorRetriever({ pool, embedder });
const live: EvalConfig = { name: 'vector_live', retrieve: (q) => retriever.retrieve({ query: q, strategy: 'vector', top_k: k }) };
// EC-1: gold labels are document_ids (chunk ids are generated at ingest, unknowable in the corpus).
const report = await runEvaluation(dataset, [live], { matchOn: 'document_id' });
// EC-2: absent baseline → null (skip diff on first run); CORRUPT baseline → throw typed (never silent).
const prior = readBaseline('eval/baselines/eval-baseline.json'); // null iff file-not-found; throws on parse error
const regressions = prior ? compareToBaseline(report, prior, THRESHOLDS) : [];
writeBaseline('eval/baselines/eval-baseline.json', report);
printReport(report, regressions);   // regressions are surfaced, not (yet) a hard gate (Unresolved Q)
```

#### TDD
RED integration test in `tests/integration/eval/eval-live.integration.test.ts` (gated on `THEORAG_PG_URI`; `describe.skipIf(!process.env.THEORAG_PG_URI)`). Representative assertions:
`expect(report.configs.vector_live.evaluated).toBeGreaterThanOrEqual(1)`;
`expect(report.configs.vector_live.recall_at_k).toBeGreaterThan(0)`;
`expect(() => readBaseline(corruptPath)).toThrow()`.
- `test_live_config_wiring_produces_wellformed_report` — after ingesting the corpus, `runEvaluation` with the real-retriever config (`matchOn: 'document_id'`) returns a report whose `vector_live` config has `evaluated >= 1` and the five metric fields present and in `[0,1]`.
- `test_live_config_finds_planted_gold_document` (EC-1) — a corpus case whose gold is the ingested doc's `document_id` and whose question is near-verbatim that doc's text (EC-4 robustness) → `recall_at_k > 0` (a LOW floor, not an exact score) — proves the wiring actually retrieves, not just returns empty.

Plus a NEGATIVE unit test for the baseline reader (co-located, `src/**` or the runner's own test):
- `test_read_baseline_absent_returns_null` — file-not-found → `null` (first-run path).
- `test_read_baseline_corrupt_throws_typed` (EC-2) — present-but-unparseable JSON → throws a typed error naming the path; NEVER returns null (no silent skip of the regression guard).

#### Concurrency tests
(none — single-threaded) — sequential await; the runner intentionally does NOT `Promise.all` over cases to avoid embedder rate-limit non-determinism — declared invariant).

#### Failure scenarios (see `## Failure scenarios`)
Covered: pgvector unreachable (typed abort, no zeroed baseline), embedder 429/timeout (per-case `errored`, excluded from means).

#### Acceptance Criteria
- `eval:live` script runs end-to-end against a live pgvector, writes `eval/baselines/eval-baseline.json`, and prints the report + any regressions.
- The integration test passes when `THEORAG_PG_URI` is set and is cleanly SKIPPED (not failed) when absent (mirror dogfood gating).
- On a pgvector connection failure the runner exits with a typed error + clear message and writes NO baseline (R4).
- Gold matched by `document_id` (EC-1); a corrupt baseline throws typed, absent baseline returns null (EC-2).
- No domain file imports pg/OpenAI (boundary preserved).

#### DoD
- `pnpm --filter @usetheo/rag test:integration` green (with `THEORAG_PG_URI` + `OPENAI_API_KEY` set) for the new eval integration test.
- `pnpm --filter @usetheo/rag typecheck` + `lint` clean.
- `CHANGELOG.md` `[Unreleased] § Added` updated.

## Coverage Matrix

| Requirement (from Goal / user scope / blueprint) | Task(s) | Status |
|---|---|---|
| Extended deterministic metrics: precision@k | T1.1 | Mapped |
| Extended deterministic metrics: hit-rate@k | T1.1 | Mapped |
| Extended deterministic metrics: NDCG@k | T1.1 | Mapped |
| Metrics exported + reported in `ConfigReport` | T1.1 (+ evaluator update within T1.1 DoD) | Mapped |
| Per-run baseline + regression diff (blueprint ADR-4) | T2.1 | Mapped |
| Baseline diff pure + unit-tested | T2.1 | Mapped |
| Wire evaluator to REAL retrieve pipeline | T3.1 | Mapped |
| Committed labeled corpus | T3.1 | Mapped |
| Persist baseline JSON (reproducibility) | T3.1 | Mapped |
| Integration test proving wiring | T3.1 | Mapped |
| Zero new runtime deps | D1/D2/D3 + Dependencies section | Mapped |
| `pnpm --filter @usetheo/rag test` green (Goal metric) | Phase 4 | Mapped |

**Coverage: 12/12 requirements mapped (100%).**

## Global Definition of Done

- [ ] All tasks' DoD satisfied.
- [ ] `pnpm --filter @usetheo/rag test` green (new mock-free metric tests + baseline-diff test).
- [ ] `pnpm --filter @usetheo/rag test:integration` green with `THEORAG_PG_URI`+`OPENAI_API_KEY` (eval-live wiring), cleanly SKIPPED without them.
- [ ] `pnpm --filter @usetheo/rag typecheck` + `lint` clean.
- [ ] Zero new dependencies in `package.json` (metrics pure, baseline stdlib, runner reuses `createVectorRetriever`).
- [ ] No domain file imports pg/OpenAI (boundary preserved).
- [ ] `CHANGELOG.md` `[Unreleased] § Added` updated.
- [ ] Each changed file ≤ 500 LoC (`metrics.ts` < 100; `baseline.ts` < 120; `run-live.ts` < 150).

## Failure scenarios (when I/O external)

| Dependency | Failure mode | How the test reproduces it | Expected behavior |
|---|---|---|---|
| pgvector (`pg` driver) | connection refused / `THEORAG_PG_URI` unset | integration test is `skipIf(!THEORAG_PG_URI)`; runner run with an unreachable URI (manual/CI) | runner aborts fail-fast with a typed error + clear message; writes NO baseline (R4); test SKIPS (not fails) when the URI is absent |
| Embedder (OpenAI HTTP, BYOK) | 429 / timeout on a case's `retrieve` | evaluator's existing per-case try/catch (`evaluator.ts` fail-soft) | that case counted in `errored` with a diagnostic in `error_samples`, EXCLUDED from the means (never imputed as 0 — `types.ts:38-46`); the run still produces a report for the succeeded cases |

## Final Phase: Integration Validation (MANDATORY)

### Execution
1. `pnpm --filter @usetheo/rag test` — unit/contract tier (metrics + baseline, mock-free).
2. `pnpm --filter @usetheo/rag typecheck` and `pnpm --filter @usetheo/rag lint`.
3. With `THEORAG_PG_URI` + `OPENAI_API_KEY` exported: `pnpm --filter @usetheo/rag test:integration` (eval-live wiring) AND `pnpm --filter @usetheo/rag eval:live` (end-to-end runner writes the baseline + prints the diff).
4. Failure-scenarios chaos pass: run `eval:live` once with a deliberately bad `THEORAG_PG_URI` → assert typed abort + no baseline written.

### Acceptance Criteria
- [ ] All unit + integration tests green (integration SKIPPED cleanly without the env).
- [ ] `eval:live` produces a committed-shape baseline JSON and surfaces regressions vs the prior baseline.
- [ ] Failure scenarios green — both rows of `## Failure scenarios` exercised and the expected behavior observed.
- [ ] Zero new dependencies; no domain→infra import.

### If Validation Fails
Return to the failing task's TDD; do NOT edit the plan mid-implementation (per `rules/cycle-implement.md`).
