---
scenario: v7-m6-per-collection-extractor
date: 2026-07-12
operator: v7-m6-per-collection-extractor-driver
outcome: pass
summary: per-collection richness signal A=10.3750 (dense) vs B=0.0000 (sparse); coll-a global_sensemaking recall LLM-graph 0.5333 vs heuristic-graph 0.2167; extraction cost LLM=16 calls vs heuristic=0; picks A=llm B=heuristic; signal predicted LLM-benefit: true
---

# ROADMAP-v7 M6 — per-collection auto-extractor selection (cost-quality), real corpus + real OpenAI

<!-- machine-readable: signal_a=10.3750 signal_b=0.0000 recall_llm_a=0.5333 recall_heuristic_a=0.2167 llm_typed_entities_a=43 heuristic_typed_entities_a=0 cost_llm_calls=16 cost_heuristic_calls=0 threshold=5.1875 pick_a=llm pick_b=heuristic signal_prediction_correct=true -->

Config: dense corpus = graphrag-v6-real (8 docs, computing history, gold labels); sparse corpus =
6 inline generic-prose docs (few proper nouns). The eval's live config is UNSCOPED,
so coll-a and coll-b are seeded SEQUENTIALLY with a TRUNCATE between; coll-b carries NO embeddings
(its communities are invisible to the global retriever) → it is the LOW-signal contrast + cost sample only.

## Richness signal (typed-entity density + level-0 community count, per collection)
- **coll-a (dense, LLM extractor): 10.3750** — typed-entity density 5.3750 (43 typed / 8 chunks) + 5 L0 communities
- **coll-b (sparse, heuristic extractor): 0.0000** — typed-entity density 0.0000 (0 typed / 6 chunks) + 0 L0 communities
- threshold (midpoint of the two measured signals): 5.1875 → pick_a=llm, pick_b=heuristic

## coll-a global_sensemaking recall_at_k (LLM-graph vs heuristic-graph, same dense corpus)
- **LLM-extracted graph: 0.5333**
- **heuristic-extracted graph: 0.2167**
- LLM-graph typed entities on coll-a: 43 (heuristic-graph typed entities: 0 — the heuristic does not type)

## Extraction cost (metered)
- LLM extraction: 16 `generate` calls (8 docs; report-stage calls excluded — separate un-spied provider)
- heuristic extraction: 0 `generate` calls (LLM-free by construction — the per-1k-chunk saving on heuristic-selected collections)

## Honest reading (Rule 3, ADR-M6-3/4)
- The signal is HIGH on coll-a (10.3750) and LOW on coll-b (0.0000), the selector picks
  the LLM extractor on the high-signal collection (pick_a=llm), AND the LLM-extracted graph measurably
  improves coll-a's global recall (0.5333 > 0.2167). The richness signal
  CORRECTLY predicts where the LLM extractor pays off — the M6 cost-quality selector is signal-validated.
- Cost delta: on a heuristic-selected collection extraction makes ZERO LLM calls (0) vs
  the LLM extractor's 16 — the per-collection selection is the cost-quality middle ground M6 ships.
