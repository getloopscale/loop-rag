# v8-scale eval corpus — provenance & license

ROADMAP-v8 M0 committed corpus for the corpus-scale global-sensemaking eval harness
(plan `v8-m0-corpus-scale-eval`, blueprint ADR D2). Everything here is a deterministic,
license-clean slice of material already vendored under
`.claude/knowledge-base/references/` — no external download.

## 2WikiMultihopQA slice (factoid strata: `local_fact` + `multi_hop`)

- **Upstream:** 2WikiMultihopQA (Ho et al., 2020), as vendored by HippoRAG under
  `.claude/knowledge-base/references/hipporag/reproduce/dataset/2wikimultihopqa.json`
  (1000 QA records) and `2wikimultihopqa_corpus.json` (6119 `{title,text}` passages).
- **License:** Apache-2.0 (2WikiMultihopQA upstream). Redistribution of a derived slice
  is permitted under Apache-2.0.
- **Builder:** `build-2wiki-slice.ts` (`buildSlice(seed, targetDocs)`), a deterministic
  seeded sampler (mulberry32 PRNG, inline — no new dependency). READ-ONLY over the
  reference JSON; never mutates it.
- **Build parameters:** `seed = 42`, `targetDocs = 400`.
- **Emitted files:**
  - `2wiki-slice-corpus.json` — `{documents:[{id:"doc-2wiki-NNNN", text:"<title>\n<passage>"}]}`,
    **400 documents** (~266 KB). One stable minted id per unique corpus title (all 6119
    upstream titles are unique).
  - `2wiki-slice.json` — `{k:5, corpus:"2wiki-slice-corpus.json", matchOn:"document_id",
    cases:[{id, stratum, question, gold_chunk_ids}]}`, **159 cases** (63 `multi_hop`,
    96 `local_fact`). Gold ids are document-derived (`matchOn:"document_id"`), mirroring
    the v6 dataset.
- **Stratum mapping:** 2Wiki `type==='compositional'` → `multi_hop`; all other types
  (`comparison`, `bridge_comparison`, `inference`) → `local_fact`.
- **Invariant:** every case's `gold_chunk_ids` resolve to a corpus document id (0
  dangling). Questions whose supporting-fact titles do not all resolve to the sampled
  subset are excluded.

## Operation Dulce (global stratum: `global_sensemaking`)

- **Upstream:** Microsoft GraphRAG sample dataset "Operation Dulce", vendored under
  `.claude/knowledge-base/references/graphrag/docs/data/operation_dulce/Operation Dulce v2 1 1.md`
  (~123 KB narrative).
- **License:** MIT (GraphRAG). The narrative is synthetic (see the dataset's `ABOUT.md`);
  no PII.
- **Builder:** `build-dulce-corpus.ts` (`chunkDulce()`), a deterministic paragraph/heading
  chunker (no LLM, no I/O beyond the read-only source read).
- **Emitted files:**
  - `operation-dulce-corpus.json` — `{documents:[{id:"doc-dulce-NNN", text}]}`, coherent
    chunks split on heading/paragraph boundaries (never mid-paragraph).
  - `global-questions.json` — `{k:5, corpus:"operation-dulce-corpus.json",
    cases:[{id:"gq-NN", stratum:"global_sensemaking", question, gold_chunk_ids:[]}]}`,
    ≥15 hand-authored open-ended aggregation questions (themes / factions /
    central conflict / overarching arcs). **No gold** — global sensemaking has no gold
    passage set (blueprint decision D1); these cases are scored by the gold-free
    `communityReportHitRate` metric.
