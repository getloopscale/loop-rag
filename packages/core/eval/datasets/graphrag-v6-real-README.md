# graphrag-v6-real — real eval corpus (ROADMAP-v6 M3)

The measurement substrate for the M4 global-sensemaking gate re-run. Two files:

- `graphrag-v6-real-corpus.json` — `{ documents: [{ id, text }] }`, the corpus that M4's gate driver
  ingests (chunks → LLM extraction → communities → reports).
- `graphrag-v6-real.json` — `{ k, corpus, cases }`, the gold-labeled evaluation cases (stratified into
  `global_sensemaking` / `local_fact` / `multi_hop`), gold matched on `document_id`.

## Provenance

**Content.** Factual prose about **real, recurring entities** from the history of 20th-century computing:
Alan Turing, John von Neumann, ENIAC, EDVAC, Bletchley Park, the Manchester Baby, Grace Hopper, Claude
Shannon, IBM, the UNIVAC, Church, Gödel, and related people/machines/places. Every named entity is a
genuine historical figure, machine, organization, or place. The prose is authored factual summary — facts
about real entities are not copyrightable, and the phrasing here is original to this eval.

**License.** Clean. No copyrighted source text was copied; the documents are original factual summaries.
No attribution burden (unlike CC BY-SA sources such as Wikipedia). Safe to commit and redistribute.

**Why entity-rich (the point of M3).** Unlike the degenerate v5 stage-1 corpus (single-sentence thematic
prose with no recurring entities → no communities → the M2 NO-GO), this corpus has **the same entities
recurring across multiple documents** (e.g. Turing in docs 1, 2, 5; von Neumann in 3, 4, 7, 8; ENIAC in
3, 4, 7; Manchester Baby in 5, 7). That cross-document recurrence is what lets Louvain form communities
from the LLM-extracted graph — the property M4's gate needs to measure.

**Representative, NOT rigged (Unbreakable Rule 3).** This is a realistic global-sensemaking use case — a
knowledge base of related documents where corpus-level questions ("what are the overarching themes?")
genuinely require synthesizing across documents, not a single chunk. The corpus was NOT tuned per-gate to
force a GO: it is a natural, coherent domain with organic entity recurrence. **A NO-GO on this corpus
would remain a valid, honest outcome** — it would mean the LLM extractor + community detection cannot
form useful communities even from a realistically entity-rich corpus, which is a real signal worth
reporting (not something to paper over).

## Strata

- `global_sensemaking` (3 cases) — aggregative, corpus-level questions answerable only by synthesizing a
  community of documents. These are what `strategy:'global'` must win on for a GO.
- `local_fact` (2 cases) — single-document lookups; the gate requires no regression here.
- `multi_hop` (2 cases) — questions requiring 2 linked documents; a secondary guard.

## Consumers

- M4's gate driver ingests `graphrag-v6-real-corpus.json` (with `LOOPKNOWLEDGE_GRAPH_EXTRACTION_LLM=1`), then
  runs the `graphrag-v6-real.json` cases through `runGlobalGate` (global vs hybrid+rerank vs
  graph-bounded) and `computeGateVerdict`.
- The M3 `s018` dogfood scenario exercises a subset live over API/SDK/MCP and reports GQSR.
