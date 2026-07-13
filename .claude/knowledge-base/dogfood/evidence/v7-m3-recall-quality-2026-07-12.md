---
scenario: v7-m3-recall-quality
date: 2026-07-12
operator: v7-m3-recall-quality-driver
outcome: partial
summary: richer-extraction (expanded 8-type taxonomy + gleanings=1) global_sensemaking recall 0.6000 vs M2 global 0.60 + hybrid ceiling 0.72 — did NOT clear hybrid (gated, lever=M6)
---

# ROADMAP-v7 M3 — recall quality (expanded 8-type taxonomy + gleaning=1), real corpus + real embeddings

<!-- machine-readable: global_recall=0.6000 m2_global=0.60 hybrid_ceiling=0.72 typed_entities=55 gleanings=1 taxonomy_size=8 cleared_hybrid=false -->

Config: entityTypes=[organization, person, geo, event, machine, technology, concept, publication] (expanded from the 4 MS-GraphRAG defaults),
maxGleanings=1. Real chunk embeddings (fair hybrid). Small-N caveat (ADR-M3-4): 8 docs.

## global_sensemaking recall_at_k
- **richer-extraction global (this run): 0.6000**
- M2 default-taxonomy global: 0.60
- hybrid ceiling (M2): 0.72
- hybrid (this run): 0.7167
- richer-extraction typed entities: 55 (M2 default-taxonomy: 38)

## Honest reading (Rule 3, ADR-M3-3)
- The richer extraction global recall (0.6000) did **NOT clear the hybrid ceiling (0.72)**.
  On this small (8-doc) entity-rich corpus, hybrid already covers the corpus, so improving the global
  path's extraction quality does not overtake a strong generalist retriever. This is a valid GATED
  outcome (ADR-M3-3): raw extraction-recall quality is NOT the lever here — the lever is a data-driven
  per-collection policy (M6, which would pick hybrid for this collection). Reopen: measure again on a
  LARGER corpus where community reports beat chunk retrieval for corpus-level questions.
- Cost: gleaning=1 bounded by the extractor's ceiling; the sha-cache makes re-runs cheap.
