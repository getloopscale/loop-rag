# Review: graphrag-stage2 (ROADMAP M20)

**Date:** 2026-07-10
**Reviewers:** 1 adversarial Explore agent (recursive-CTE SQL safety, gate integrity, hop-budget clamp, n-gram robustness, ranking, DIP/scope, corpus honesty, shared-fixture hazard) + deterministic gate re-validation
**Findings:** 2 (BLOCKER 0, HIGH 0, MEDIUM 0, LOW 1, INFO 1)
**Verdict:** READY_TO_MERGE

## Disagreement protocol (findings verified empirically)

| Finding | Claim | Verdict after verification | Action |
|---|---|---|---|
| L-1 gate assertion (multi_hop mrr) stricter than relationalWin | LOW | Accurate — but **intentional**: pinning the specific entity-linking win makes a regression fail loudly, more rigorous than the general OR-condition | Kept; added a clarifying comment |
| I-1 local_fact regression (1.0→0.5) under-documented in plan risk table | INFO | The loss is **expected/honest** (edge-only traversal; a unary-fact query anchors one entity with no edge → empty) — confirms the graph is an additive strategy | Already explained in the implementation summary; no code change |

## Verified CLEAN (adversarial)

- **Recursive-CTE SQL:** hop bound `WHERE r.hop < $2` guarantees termination (bounded depth even with UNION ALL on a cyclic graph); every value parameterized ($1–$5, no interpolation); workspace/collection scope applied on **every** table reference (seeds, reach-join, edge_chunks, final chunks) — no cross-tenant bleed.
- **Hop-budget clamp:** bulletproof against NaN/Infinity/negative/float → [1,3]; clamped at construction, immutable, applied as `$2`; unit-tested.
- **queryAnchors:** unicode-aware; empty/stopword/punctuation queries short-circuit to `[]` **before** any DB call; huge queries degrade to a large `text[]` param (acceptable).
- **Ranking + mapRow:** score = SUM(edge weight) over fully-reachable edges; deterministic ORDER BY (score DESC, id); top_k LIMIT after scoring; every row validated by `ScoredChunkSchema`, failures wrapped in `RetrieverError`.
- **DIP/scope:** implements the `Retriever` port; pg as `type` only; single SQL round-trip, NO loops/LLM/orchestration; hop budget is the mechanical anti-orchestration guard.
- **Gate honesty:** baseline + gate share ONE `graphrag-corpus.ts` fixture (apples-to-apples); baseline loaded from the **committed** JSON (not recomputed); the corpus is a realistic mix (entity-rich + keyword-only) — the multi_hop win (mrr 0.25→1.00) is earned, not rigged.
- **Shared fixture:** CORPUS is a read-only const; each test seeds independently under `setupCleanDb`; no double-registration / order hazard.

## Cross-validation (plan vs implementation)

| Plan task | Status |
|---|---|
| T1.1 `createGraphRetriever` (recursive-CTE, bounded hop) | ✅ committed + 5 unit + 3 real-PG tests |
| T1.2 GATE (graph vs committed baseline → GO/NO-GO) | ✅ committed + real-PG gate test → **GO** |
| T2.1 evidence guard + full-chain validation | ✅ committed + 2 tests |

Coverage: 5/5 DoD items, 0 diverged. GATE outcome: **GO** (recorded).

## The gate result

```
                    baseline → graph
local_fact:          recall 1.00 → 0.50 | mrr 0.75 → 0.50   (expected — vector wins on local fact)
global_sensemaking:  recall 0.00 → 0.00 | mrr 0.00 → 0.00   (graph can't anchor common-noun queries)
multi_hop:           recall 0.50 → 1.00 | mrr 0.25 → 1.00   (GRAPH WIN — entity-linking)
VERDICT: GO
```

Exactly the SOTA-predicted shape (arXiv:2506.05690): GraphRAG wins on multi-hop/relational, loses on local-fact — a `strategy:'graph'` **complement**, not a replacement.

## Quality gates

- core unit **947 passed** | typecheck **0** (core + api) | lint **0**
- integration (serial, real PG) **18/18**
- `/code-quality` **PASS**, `hard_caps_triggered: []`
- gate record `VERDICT: GO` committed

## Handoff decision

**READY_TO_MERGE** — 0 BLOCKER/HIGH/MEDIUM; the LOW (gate assertion clarity) addressed with a comment; the INFO (local_fact regression) is an expected, documented design consequence. The graph retriever is proven to beat the baseline on the relational stratum on real Postgres without OpenAI — a genuine, evidence-backed GraphRAG win. API `strategy:'graph'` wiring is a legitimate YAGNI deferral now unblocked by GO.
