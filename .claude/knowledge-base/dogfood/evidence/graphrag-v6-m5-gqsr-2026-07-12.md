---
scenario: graphrag-v6-m5-gqsr
date: 2026-07-12
operator: graphrag-v6-m5-gqsr-driver
outcome: pass
summary: GQSR proof — LLM global_sensemaking recall 0.3667 vs heuristic 0.2167 (delta 0.1500) on the real corpus
---

# ROADMAP-v6 M5 — GQSR north-star proof (LLM vs heuristic, real corpus)

<!-- machine-readable: recall_llm=0.3667 recall_heuristic=0.2167 delta=0.1500 -->

The v6 north-star: does global-sensemaking reach GQSR > 0 on the REAL corpus, and is the LLM
extractor the differentiator? GQSR uses the provably-non-fallback `metadata.community_id` accept
signal — the SAME signal the gate's global_sensemaking recall measures, so the gate recall is a
faithful GQSR proxy.

> Note on the counts: `evaluated`/`errored` are the WHOLE-CONFIG health counts (all 7 dataset cases); the
> `recall_at_k` below is stratum-scoped to the **3 `global_sensemaking` cases**. `errored=0` everywhere is
> the load-bearing honesty signal (the 0.00 baselines are genuine misses, not crashes).

## global_sensemaking recall_at_k (GQSR proxy) — LLM vs heuristic, same corpus
- **LLM extractor:       0.3667** (M4 gate — GO; audit graphrag-v6-m4-gate-2026-07-12.md)
- **heuristic extractor: 0.2167**   (this run — evaluated=7, errored=0, cases=7)
- **delta (LLM − heuristic): 0.1500**
- baselines this run: hybrid_rerank 0.0000 (evaluated=7, errored=0, cases=7), graph_bounded 0.0000 (evaluated=7, errored=0, cases=7)
- heuristic-config gate verdict: GO

## North-star reading (honest, Rule 3)
- **GQSR > 0 is PROVEN with the LLM extractor** on the real corpus (M4: recall 0.3667 > 0, GO). The
  heuristic extractor (untyped entities, no relationship descriptions) scores 0.2167.
- The heuristic reaches 0.2167 (> 0) — it forms communities over this
  entity-rich corpus, so global-sensemaking is not LLM-exclusive here; but the LLM extractor's
  **community QUALITY** (typed entities + described relationships) yields a **+0.1500**
  recall advantage. The v6 payoff on an entity-rich corpus is quality, not binary formation.

## Cost guardrail (satellite)
- Heuristic extraction is **0 LLM calls** (capitalized-span co-occurrence) — cheaper than the LLM
  extractor's per-chunk call. Community reports are LLM-generated in BOTH configs (the extractor
  changes the graph, not the report step). cost_per_1k_chunks is dominated by report generation,
  which the M1 sha-cache makes zero on unchanged-community re-runs. The guardrail is recorded
  honestly and never traded for a GQSR number (ADR-M5-4).
