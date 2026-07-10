---
slug: scale-validation-hnsw
version: 1.0
owner: paulohenriquevn
created_at: 2026-07-10
milestone_id: M2
---

# Discovery Plan — empirical HNSW recall/latency scale curve

## Context

ROADMAP-v3 M2: measure whether pgvector HNSW holds recall/latency at scale (Manzke #1 —
`.claude/knowledge-base/competitive/rag-maturity-gap-analysis-2026-07-10.md`). The HNSW index is
`embeddings_vector_hnsw` (defaults m=16, ef_construction=64;
`packages/core/src/infrastructure/db/migrations/0000_striped_bloodstorm.sql:93`). A batched seed
precedent exists (`packages/core/tests/integration/retrievers/vector-retriever.integration.test.ts:565`).
Honest constraint: a 10M run is infeasible in the dev container — measure feasible scales + project.

## Objective

Decide HOW to build a reproducible benchmark: for each scale N, recall@k vs exact-KNN + p50/p95 latency +
index build time, curve-fit + projection, `/analysis`-style verdict. Reuse M0 `recallAtK` (Rule 9), zero dep.

## In scope
- pgvector ANN (`ORDER BY vector <=> q LIMIT k` + `hnsw.ef_search`) vs exact-KNN (forced seq scan).
- The batched-seed precedent + M0 `recallAtK`.
- Feasible-scale run (10k/50k/100k) + projection to 1M/5M/10M with the synthetic caveat.

## Out of scope
- A true 10M in-session run (infeasible — operator runs full-scale on prod hardware).
- Building sharding/quantization (that is gated on THIS milestone's verdict — YAGNI).
- New dependencies (Rule 9 — reuse pg + M0 metric + stdlib timing).

## ADRs
### D1 — Reuse M0 `recallAtK`; measure feasible scales + project (honest, Rule 3/9)
Reuse the tested recall metric; run 10k–100k, project the rest with the synthetic caveat; never fabricate
a 10M number.
### D2 — Exact-KNN via forced sequential scan as ground truth
`enable_indexscan=off` → exact NN; recall = |ANN ∩ exact| / k.

## Research questions

| Qid | Question | Corner | Method |
|---|---|---|---|
| Q1 | ANN vs exact-KNN mechanism in pgvector (`hnsw.ef_search`; `enable_indexscan=off`) | tools | Read pgvector semantics + our retrieve SQL |
| Q2 | Recall@k measurement (M0 `recallAtK` over ANN vs exact ids) | techniques | Read `packages/core/src/domain/eval/metrics.ts` |
| Q3 | Feasible-scale seeding + curve-fit + projection (synthetic caveat) | techniques | Read `seedThousandChunks` precedent + `analysis-golden-rule.md` rigor |
| Q4 | Deterministic parts (curve-fit math + recall) unit-tested; run integration-tier gated | tests | Read M0 `eval-live` integration precedent |
| Q5 | Zero new dep (pg pool + M0 metric + stdlib timing) | deps | Read package.json + the seed precedent |

## Coverage Matrix
| Corner | Questions | Status |
|---|---|---|
| Integration tests | Q4 | Covered |
| Dependencies | Q5 | Covered |
| Tools | Q1 | Covered |
| Techniques | Q2, Q3 | Covered |

Coverage 4/4 (100%); 5 questions.

## Halt-loop checkpoints
- Q1 ends with the exact SQL for ANN + exact-KNN. Q3 ends with the projection method + the synthetic caveat.
- Every citation is a real repo path or a rule/competitive doc — no fabricated `references/` path (D-honesty).

## Acceptance Criteria
- Q1–Q5 answered with real citations; the ANN/exact mechanism + recall reuse + feasible-scale+projection stated.
- Blueprint has 4 corners + ≥ 1 ADR + a verdict-gating recommendation.

## Global Definition of Done
Blueprint ≥ SHIPPABLE_WITH_CAVEATS at `/discover-confidence`, zero fabricated citations, 4 corners non-empty.
