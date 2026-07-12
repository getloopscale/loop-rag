# ROADMAP-v6 M4 gate — reopened with the LLM extractor over the real corpus

**Verdict:** GO
**Date:** 2026-07-12
**Extractor config (reproducibility):** provider=openai, extractor=llm (createLlmGraphExtractor), maxGleanings=0
**Corpus:** graphrag-v6-real-corpus.json (8 docs); dataset: graphrag-v6-real.json

## global_sensemaking recall_at_k per config
- global:        0.3667
- hybrid_rerank: 0.0000
- graph_bounded: 0.0000

## Gate verdict detail (shared computeGateVerdict — reused from v5 M2)

Structural gate: global-sensemaking retrieval vs the best of {hybrid+rerank, graph-bounded}.
Semantic quality (real summaries × real embeddings) is validated by a separate live run.

global_sensemaking recall: global 0.37 vs best-comparison 0.00
local_fact no-regression: ok
multi_hop check: ok

VERDICT: GO


## Notes
- 'hybrid_rerank' config ran WITHOUT a reranker (rerank not implemented in this codebase).
- strategy:'global' is opt-in + fail-closes to vector; on NO-GO the code is retained, flag off (default).
- Reopens the v5 M2 NO-GO (graphrag-v5-m2-gate-2026-07-12.txt) — that NO-GO's reopen trigger was an LLM extractor OR an entity-rich corpus; M4 applies both.

## GO — strategy:'global' strictly beat the best baseline on global_sensemaking. Proceed to M5
(prove GQSR 0→>0 on the real corpus + document the default-posture recommendation).
