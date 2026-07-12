# Blueprint — ROADMAP-v6 M3: real eval corpus + gold global-sensemaking questions

> Discover deliverable for ROADMAP-v6 M3. The reference is INTERNAL: the v5 eval harness
> (`EvalDataset`/`EvalCase`/`EvalStratum`, `runEvaluation`) + the v5 M3 GQSR dogfood scenario s017.
> M3 builds the MEASUREMENT SUBSTRATE M4's gate needs — a real, entity-rich corpus (not the v5
> stage-1 single-sentence synthetic prose that gave the NO-GO) + gold global-sensemaking questions +
> an s018 dogfood scenario. No external references needed.

## Goal (M3)

Curate a real, entity-rich, license-clean corpus + gold global-sensemaking questions in the eval
harness `global_sensemaking` stratum, plus an `s018` dogfood scenario, so M4's gate measures the LLM
extractor against a realistic (non-degenerate) corpus.

## The problem with the v5 corpus (why M3 exists)

`packages/core/eval/datasets/graphrag-stage1.json` is DEGENERATE for global-sensemaking: each "document"
is a single thematic SENTENCE ("the capital of atlantis is poseidonia") with the question = the sentence
and gold = its own id. No recurring entities across documents → the heuristic (and even an LLM) forms no
communities → `strategy:'global'` retrieves nothing → the M2 NO-GO. M4's gate needs a corpus where real
entities RECUR across documents so communities can form.

## The corpus decision (honest, license-clean, NOT rigged)

- **Content: factual prose about REAL, recurring entities** in a coherent domain (e.g. 20th-century
  computing pioneers: Turing, von Neumann, ENIAC, Bletchley Park, the Manchester Baby, EDVAC, …). The
  entities are genuine and verifiable; the same people/machines/places RECUR across multiple documents
  (the property the v5 corpus lacked).
- **License: clean.** Factual statements about real historical entities are not copyrightable; the
  phrasing is authored for this eval (ours). Documented provenance in the dataset + a README.
- **Representative, NOT rigged (Rule 3).** The corpus is a realistic global-sensemaking use case
  (a knowledge base of related documents), not cherry-picked to force a GO. The gate will honestly
  measure whether the LLM extractor forms communities from genuine recurring entities. A NO-GO here
  would still be a valid, honest outcome (it would mean the extractor + community detection can't
  handle even a realistically entity-rich corpus — a real signal).
- **Small:** ~6-10 short documents (a handful of paragraphs each), enough for recurring entities +
  community structure, cheap to ingest under real OpenAI.

## Architecture findings

- **The eval dataset shape** (`packages/core/src/domain/eval/types.ts:12-46`): `EvalDataset { k, cases:
  EvalCase[] }`; `EvalCase { id, question, gold_chunk_ids, stratum? }`. Gold matches on chunk `id`
  (default) or `document_id` (`EvalDeps.matchOn`, `types.ts:102`). For a global-sensemaking corpus the
  gold is the DOCUMENT(s) whose community should answer the aggregative question — so `matchOn:
  'document_id'` is the natural key (a global answer returns community-report chunks mapped to
  representative documents, per the v5 global-retriever).
- **The dogfood s017 pattern** (`packages/api/dogfood/scenarios/s017-global-sensemaking/scenario.ts`):
  seeds a corpus, asks an aggregative question via `strategy:'global'` across HTTP/SDK/MCP, and reports
  GQSR with the **provably-non-fallback** accept signal (a `strategy:'global'` retrieval returns a
  `metadata.community_id`-tagged report, not a vector fallback). M3's `s018` mirrors it but over the
  REAL corpus + with `LOOPKNOWLEDGE_GRAPH_EXTRACTION_LLM=1` (the M0 extractor) so communities can form.
- **M3 is data + wiring, not new engine code.** The corpus is a committed JSON/text dataset; the eval
  dataset is a new `graphrag-v6-real.json`; s018 is a new dogfood scenario. No new domain module.

## ADRs

- **ADR-M3-1 — author a real-entity factual corpus (not fetch a copyrighted source, not reuse the v5
  synthetic).** *Rejected:* Wikipedia excerpts (CC BY-SA copyleft — the license gate flags it; attribution
  burden); Project Gutenberg fetch (heavier + prose style not report-shaped); reuse graphrag-stage1.json
  (degenerate — the whole point of M3 is a non-degenerate corpus). Factual prose about real recurring
  entities is license-clean, reproducible, and representative.
- **ADR-M3-2 — gold matches on `document_id`.** A global-sensemaking answer is document/community-level,
  not chunk-level; the v5 global-retriever maps community reports to representative documents. *Rejected:*
  chunk-id gold (a global answer isn't about a specific chunk).
- **ADR-M3-3 — s018 reuses the v5 M3 provably-non-fallback GQSR accept signal.** *Rejected:* a weaker
  "communities exist" signal (the v5 M3 review HIGH — never repeat it).

## Coverage Corner 1 — Integration Tests

- The `s018` dogfood scenario over the real corpus + LLM extractor: ingest the corpus with
  `LOOPKNOWLEDGE_GRAPH_EXTRACTION_LLM=1`, ask a gold global-sensemaking question via `strategy:'global'` across
  API/SDK/MCP, assert the retrieval returns a `community_id`-tagged report (provably-non-fallback) and
  report GQSR. Real PG + real OpenAI.
- The eval dataset loads + parses (a unit test that `graphrag-v6-real.json` has ≥1 `global_sensemaking`
  case with non-empty gold).

## Coverage Corner 2 — Dependencies

- **No new runtime dependency.** The corpus is committed data; the eval harness + dogfood runner already
  exist. deps-audit clean.

## Coverage Corner 3 — Tools

- Vitest (dataset-shape unit test; the s018 dogfood scenario). The dogfood runner (`runner.ts`
  glob-discovers `s*/scenario.ts`). The eval harness `runEvaluation` (consumed by M4's gate).

## Coverage Corner 4 — Techniques

- **Realistic-corpus curation** (real recurring entities → community structure). **Provably-non-fallback
  GQSR** (reuse the v5 M3 `community_id` accept signal). **document_id gold matching** (global answers are
  document/community-level). **Honest provenance** (documented so the gate verdict is reproducible + not
  rigged — Rule 3).

## What M3 explicitly does NOT do (deferred)

- Running the gate (→ M4 — M3 only builds the substrate).
- Proving GQSR > 0 (→ M5 — depends on M4 being GO).
- Changing the extractor / community detection (M0-M2 / v5 M0 unchanged).

## Citations resolve

Ours: `packages/core/src/domain/eval/types.ts` (EvalDataset/EvalCase/EvalStratum),
`packages/core/eval/datasets/graphrag-stage1.json` (the degenerate v5 corpus to improve on),
`packages/api/dogfood/scenarios/s017-global-sensemaking/scenario.ts` (the s018 template),
`packages/core/src/domain/retrievers/global-retriever.ts` (the community_id accept signal).
