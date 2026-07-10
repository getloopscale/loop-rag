# Blueprint: Scale validation — empirical HNSW recall/latency curve

**Slug:** `scale-validation-hnsw`
**Milestone:** ROADMAP-v3 M2
**Executed:** 2026-07-10
**`/discover-confidence` verdict:** SHIPPABLE (100)
**References investigated:** our own pgvector HNSW schema + `seedThousandChunks` batched-seed precedent; M0 eval `recallAtK` (reused as the recall metric); pgvector ANN semantics. r2r/llama-index ship no HNSW-scale benchmark harness (grep-thin) — this is a measurement-tooling milestone, not a reference-pattern one (ADR D2).

## Context

ROADMAP-v3 M2: replace the "works at ~1M" hope with an **empirical** pgvector HNSW recall + latency curve.
Baseline verified 2026-07-10: `embeddings_vector_hnsw` is `USING hnsw (vector vector_cosine_ops)` with
pgvector defaults (m=16, ef_construction=64) — `packages/core/src/infrastructure/db/migrations/0000_striped_bloodstorm.sql:93`.
The integration suite already seeds 1000 chunks via a batched multi-VALUES INSERT
(`packages/core/tests/integration/retrievers/vector-retriever.integration.test.ts:565` `seedThousandChunks`)
— the seeding technique to scale up. **Honest constraint:** a true 10M run (~60GB of 1536-dim vectors)
is not feasible in the dev container; M2 delivers the harness + a real run at **feasible scales
(10k/50k/100k)** + a projection to target, with the synthetic caveat stated.

## Objective

Decide HOW to build a reproducible benchmark that, for each scale N, measures HNSW **recall@k vs an
exact-KNN ground truth** + **query latency (p50/p95)** + index build time, curve-fits the trend, projects
to larger N, and emits an `/analysis`-style verdict — reusing M0's `recallAtK` and the batched-seed
precedent (Rule 9), zero new dep.

## Coverage Corner 1 — Integration Tests

**Q4 — deterministic-enough test + real measurement.**
- The measurement runs against **real pgvector** (like the M0 `eval-live` integration test) — it is an
  integration-tier benchmark, gated on `LOOPKNOWLEDGE_PG_URI`, not a unit test.
- The pure PARTS are unit-testable deterministically: the curve-fit / projection math and the recall
  computation (M0 `recallAtK`, already mock-free tested — `packages/core/src/domain/eval/metrics.test.ts`).
- Determinism of the ANN recall itself is inherently probabilistic (HNSW is approximate) — the harness
  reports **mean ± std dev over ≥ 3 runs** (per `analysis-golden-rule.md § PhD rigor`), not a single number.
- Negative: N=0 / empty index → the harness reports "no data", never divides by zero.

## Coverage Corner 2 — Dependencies

**Q5 — zero new dependency.**
- Seeding: the existing `pg` pool + batched multi-VALUES INSERT (`seedThousandChunks` precedent). No new dep.
- Recall metric: **reuse M0 `recallAtK`** (`packages/core/src/domain/eval/metrics.ts`) — ANN top-k ids vs
  exact-KNN top-k ids (Rule 9 — do not reinvent the metric).
- Latency: stdlib `performance.now()` / `process.hrtime`. Curve-fit: a simple least-squares in-house (the
  trend is low-order; a stats lib is over-kill — KISS).

## Coverage Corner 3 — Tools

**Q1 — the ANN vs exact-KNN mechanism in pgvector.**
- **ANN query (uses HNSW):** `ORDER BY vector <=> $query LIMIT k` with `SET hnsw.ef_search = <e>` — the
  index-accelerated path (the production retrieve).
- **Exact-KNN ground truth (bypasses HNSW):** `SET enable_indexscan = off; SET enable_bitmapscan = off;`
  then the same `ORDER BY vector <=> $query LIMIT k` forces a sequential scan = exact nearest neighbors.
  Recall@k = |ANN_ids ∩ exact_ids| / k (via M0 `recallAtK`).
- **Latency:** wrap the ANN query in `performance.now()`; report p50/p95 over many query vectors.
- **Index build time + size:** `\timing` on `REINDEX` / `pg_relation_size('embeddings_vector_hnsw')`.

## Coverage Corner 4 — Techniques

**Q2 — recall measurement + Q3 — feasible-scale + projection.**
1. For each scale N ∈ {10k, 50k, 100k} (feasible in dev; the harness accepts N as a param so an operator
   runs {1M,5M,10M} on prod hardware): seed N synthetic chunks (deterministic pseudo-random unit vectors,
   batched INSERT), build the HNSW index, then for M sampled query vectors compute ANN recall@k (vs exact
   KNN) + latency, ≥ 3 repeats → mean ± std dev.
2. **Curve-fit + projection:** fit recall(N) and p95-latency(N) trends (log-linear least squares); project
   to the target 1M/5M/10M with a confidence caveat + the explicit synthetic-corpus caveat
   (`analysis-golden-rule.md` — declare ambiguity).
3. **Verdict:** does recall stay ≥ a floor (e.g. 0.95) and p95 latency stay ≤ a budget across the measured
   scales, and does the projection hold at target? Output an `/analysis`-style `ON_TRACK` /
   `COURSE_CORRECTION_NEEDED` recommendation (invest in sharding/quantization/ef_search tuning only if the
   curve degrades — YAGNI until then).

## Cross-cutting Comparison

| Dimension | This harness (pgvector HNSW) | r2r / llama-index docs | pgvector docs |
|---|---|---|---|
| Recall vs exact-KNN | ✅ M0 `recallAtK` (ANN ∩ exact / k) | (usage docs, no scale bench) | recommends measuring recall |
| Latency p50/p95 curve | ✅ `performance.now()` over N | ❌ | n/a |
| Feasible-scale + projection | ✅ 10k–100k measured, projected | ❌ | n/a |
| ef_search / m tuning knob | ✅ measured as a variable | mentioned | documented (m, ef_construction, hnsw.ef_search) |

**Takeaway:** M2 is a measurement harness reusing M0's recall metric + the seed precedent — zero new dep.
The verdict GATES M3/M4/M5 (chunking/docling/enrichment) and any sharding/quantization work.

## ADRs

### D1 — Reuse M0 `recallAtK` as the recall metric (Rule 9)
**Decision:** recall@k = `recallAtK(annIds, exactKnnIds, k)` — M0's pure, tested metric.
**Rationale:** the metric already exists + is mock-free tested; reinventing it is a Rule 9 violation.
**Alternatives rejected:** a bespoke recall fn (redundant); a stats lib (over-kill).

### D2 — Measurement tooling, not reference-derived; honest feasible-scale
**Decision:** cite the pgvector ANN/exact-KNN mechanism + the seed precedent, not a `references/` bench
(none exists); run at 10k–100k in-session, project to 1M/5M/10M with the synthetic caveat.
**Rationale:** references ship no HNSW-scale bench (grep-thin); a true 10M run is infeasible in the dev
container. Honesty (Rule 3) — measure what is feasible, project the rest, state the caveat; NEVER
fabricate a 10M number.
**Alternatives rejected:** fabricate a 10M curve (dishonest); block M2 on prod hardware (the harness +
feasible run + projection is the shippable deliverable, operator runs full-scale later).

### D3 — Exact-KNN ground truth via forced sequential scan
**Decision:** ground truth = the same cosine query with `enable_indexscan=off` (seq scan = exact NN).
**Rationale:** the canonical way to get exact NN in pgvector for a recall baseline; no second store needed.
**Alternatives rejected:** a separate exact index (redundant infra); trusting HNSW as its own truth
(circular — can't measure recall against itself).

## Recommendations

1. **Build a `scale-bench` harness** (integration-tier, gated on `LOOPKNOWLEDGE_PG_URI`): param N + k + repeats;
   seed → build index → measure recall (M0 `recallAtK`) + p50/p95 latency + build time + index size.
2. **Run at 10k/50k/100k in-session**; curve-fit + project to 1M/5M/10M with the synthetic caveat.
3. **Emit an `/analysis`-style verdict** + recommendation (invest in sharding/quantization/ef_search only
   if the curve degrades) — this GATES M3/M4/M5.
4. **Pure parts unit-tested** (curve-fit math + recall reuse); the run is integration-tier + reproducible.

## Blocked questions

(none — all questions answered; the 10M-scale infeasibility is honestly bounded, not blocked)

## Sources

- `packages/core/src/infrastructure/db/migrations/0000_striped_bloodstorm.sql:93` — the HNSW index (m=16, ef_construction=64 defaults).
- `packages/core/tests/integration/retrievers/vector-retriever.integration.test.ts:565` — `seedThousandChunks` batched-insert precedent.
- `packages/core/src/domain/eval/metrics.ts` + `metrics.test.ts` — M0 `recallAtK` (reused recall metric).
- `.claude/rules/analysis-golden-rule.md` — the PhD-rigor measurement contract (mean ± std dev, projection with caveat).
- `.claude/knowledge-base/competitive/rag-maturity-gap-analysis-2026-07-10.md` — the scale gap (Manzke #1).
