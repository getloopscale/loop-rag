---
slug: graphrag-llm-extraction-v6
date: 2026-07-12
generated_by: roadmap-init
questions_answered: 7
unresolved_dims: []
status: completed
---

# Roadmap grill: graphrag-llm-extraction-v6 (ROADMAP-v6)

Spine: **LLM-based entity/relationship extraction** to reopen the M2 global-sensemaking gate. Successor
to ROADMAP-v5 (GraphRAG global-sensemaking — RELEASED in v0.0.0-rc.72, M0-M4 all [x]). Grounded in the
v5 M2 NO-GO root cause: the heuristic `graph-extractor.ts` (capitalized-token runs + co-occurrence)
produces a noisy/sparse graph over thematic prose → no communities form → `strategy:'global'` retrieves
nothing → GQSR stuck at opt-in. There is a DIP port `GraphExtractor` (`extract(text): Extraction`) and
NO LLM extractor today, so an `LlmGraphExtractor` slots in behind the port without touching the pipeline
(OCP).

### Q1/7: Root problem

**Question:** What is the root problem this project solves, and for whom does it hurt today?

**User answer (confirmed recommendation):** The heuristic extractor forms no communities over
entity-poor / thematic prose (the M2 NO-GO), so `strategy:'global'` (the GraphRAG headline capability
shipped in v5) can only ever return a vector fallback on real corpora → GQSR is structurally pinned at
opt-in. It hurts any `@usetheo/rag` consumer with a real corpus asking corpus-level global-sensemaking
questions, and it blocks the v5 north-star (GQSR rising) from ever moving above 0 outside a synthetic
entity-rich corpus.

### Q2/7: Primary users

**User answer:** Consumers of `@usetheo/rag` with real (non-synthetic) corpora asking global-sensemaking
questions via `strategy:'global'`; internally, the dogfood harness + the GQSR north-star.

### Q3/7: In scope V1

**User answer (confirmed — full spine):** `LlmGraphExtractor` (typed entities + described relationships,
multi-round gleaning à la Microsoft GraphRAG) behind the existing `GraphExtractor` port; **reopen the M2
global-sensemaking gate** with the new extractor; **prove GQSR climbs 0→>0** on a real corpus where the
heuristic read 0.

### Q4/7: Explicitly out of scope

**User answer:** Rewriting the ingest pipeline; replacing Louvain (M0 stays); DRIFT / incremental
community maintenance (v5 M4 stays NOT-NEEDED-NOW); new providers; multimodal extraction. The change is
confined to a new implementation of one existing port + the gate re-run.

### Q5/7: Hard constraints

**User answer (confirmed cost posture):** This **reverses the anti-per-chunk-LLM stance the entire v5
line preserved** (the ~75% indexing-cost driver). To bound it: opt-in flag (default off → ingest
byte-identical), sha-keyed extraction cache (unchanged chunk → zero LLM, mirror of M1's report cache),
per-run cost/token ceiling fail-closed, metered. Workspace-isolated (Model-B); deterministic where
possible (temperature 0 + seeded); the new extractor must satisfy the existing `GraphExtractor` port
contract exactly (LSP).

### Q6/7: Measurable success criterion (shipped)

**User answer:** The live global-sensemaking gate, re-run with the LLM extractor over a curated real
corpus, emits **GO** — `strategy:'global'` beats the baseline {hybrid+rerank, graph-bounded} on the
`global_sensemaking` stratum — OR a second honest evidence-backed NO-GO (still a valid completion, but
with the LLM extractor's numbers, not the heuristic's).

### Q7/7: North-star metric (winning)

**User answer (confirmed):** **GQSR moves 0 → >0 on a real (non-synthetic) corpus** where the heuristic
extractor produced 0. Satellite guardrail: LLM-extraction cost per 1k chunks stays under an agreed
ceiling (flat-or-falling as the cache warms).

## Additional confirmed decisions

- **Eval corpus:** curate a small real entity-rich corpus (real technical/report docs with recurring
  entities) + gold global-sensemaking questions — proves the value under realistic conditions, not the
  synthetic s017 prose the v5 gate already passed heuristically.
- **SOTA references:** already cloned under `knowledge-base/references/` — `graphrag` (MS-GraphRAG, the
  canonical LLM entity+relationship extraction + gleaning prompt), `lightrag` (dual-level, lighter
  extraction), `hipporag` (PPR over an LLM-built graph), `r2r` (production RAG). No new clones needed
  (parsimony rung 4).
