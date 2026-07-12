# Blueprint — ROADMAP-v6 M0: LLM graph extractor (walking skeleton)

> Discover deliverable for ROADMAP-v6 M0. Deep research (2 parallel reference-mining agents) over the
> cloned MIT references `graphrag` (Microsoft — canonical method), `lightrag`, `r2r`. Synthesizes the
> MINIMAL migration-free walking skeleton: an `LlmGraphExtractor` behind the existing `GraphExtractor`
> DIP port, single LLM call per chunk (no gleaning — that is M2), emitting typed entities + weighted
> edges into the shipped v5 graph store.

## Goal (M0)

Introduce `LlmGraphExtractor implements GraphExtractor` — one metered LLM call per chunk that extracts
typed entities + described relationships (Microsoft-GraphRAG method, ported MIT) — selectable behind a
flag, heuristic stays default, pipeline structurally untouched.

## The problem this reopens

v5 M2 returned a live NO-GO because the heuristic `graph-extractor.ts` (capitalized-token spans +
windowed co-occurrence, `packages/core/src/domain/extraction/graph-extractor.ts:1-11`) yields a graph
too sparse/noisy over real prose for Louvain to form communities. The LLM extractor is the documented
reopen path.

## Architecture findings (from the current code)

- **The port is synchronous:** `GraphExtractor.extract(text: string): Extraction`
  (`packages/core/src/domain/extraction/graph-extractor.ts:32-34`). The heuristic returns synchronously.
  An LLM extractor is async. **ADR-M0-1** widens the port return to `Extraction | Promise<Extraction>`
  and `extract-stage.ts` awaits it — a one-line change; `await` on a non-promise is a no-op, so the
  heuristic path is unchanged (LSP preserved).
- **The stage already awaits I/O:** `extractStage` is `async` and calls `deps.extractor.extract(chunk.text)`
  synchronously at `packages/core/src/domain/pipeline/stages/extract-stage.ts:55`. Changing that to
  `await deps.extractor.extract(chunk.text)` is the only pipeline edit.
- **`graph_entities.type` EXISTS** (`packages/core/src/infrastructure/db/schema.ts:373`,
  `type: text('type').notNull().default('entity')`) and `GraphEntityInput.type?` exists
  (`graph-store.ts` GraphEntityInput) → **entity type carries with NO migration**.
- **`graph_edges` has NO description column** (`schema.ts:389-411` — only `weight` + `source_chunk_ids`).
  **ADR-M0-2:** M0 parses relationship descriptions from the LLM but maps edges to the existing shape
  (`weight` from the LLM strength); **persisting descriptions is deferred to M2** (needs a migration +
  is a quality concern, not a walking-skeleton one). YAGNI.
- **Mirror pattern:** the v5 M1 community-report module (`packages/core/src/domain/graph-store/community-report.ts:1-10`)
  is the exact template — a PURE module (ported MIT prompt + deterministic parser, no I/O, unit-testable
  without an LLM) plus a stage that calls the LLM. M0 mirrors it: a pure `llm-entity-extractor.ts` +
  an `LlmGraphExtractor` adapter.

## The Microsoft-GraphRAG extraction method (ported, MIT)

Cited from `.claude/knowledge-base/references/graphrag/`:

- **Prompt** (`packages/graphrag/graphrag/prompts/index/extract_graph.py:6-126`): `-Goal-`/`-Steps-`;
  entity tuple `("entity"<|><name><|><type><|><description>)`; relationship tuple
  `("relationship"<|><src><|><dst><|><description><|><strength>)`; `##` record delimiter; `<|COMPLETE|>`
  completion; `{entity_types}` + `{input_text}` placeholders.
- **Delimiters** (`index/operations/extract_graph/graph_extractor.py:31-33`): TUPLE `<|>`, RECORD `##`,
  COMPLETION `<|COMPLETE|>`.
- **Parser** (`graph_extractor.py:124-178`): split on `##` → strip outer parens → split on `<|>` →
  `record_type` = attr[0]; entity if `"entity"` & `len>=4`; relationship if `"relationship"` & `len>=5`;
  weight = `float(attr[-1])` with **fail-soft default 1.0**; `clean_str` strips control chars
  (`index/utils/string.py:11-19`).
- **Default entity types** (`config/defaults.py:42`): `["organization", "person", "geo", "event"]`.
- **Gleaning** (`graph_extractor.py:101-122`, default `max_gleanings=1` at `config/defaults.py:150`) —
  **explicitly OUT of scope for M0** (single pass); it is ROADMAP-v6 M2.

Pragmatic cross-checks (LightRAG/R2R): entity name is title-cased by the LLM per prompt
(`lightrag/lightrag/prompt.py:61,69`); temperature default 1.0 in LightRAG (`constants.py:88`) — **but our
constraint is determinism, so M0 uses temperature 0 + seed**. Cross-chunk LLM-summary merge
(`lightrag/operate.py:2149-2191`) is deferred (M2 quality). Model choice is caller-injected (R2R
`fast_llm`, `graph_service.py:66`).

## ADRs

- **ADR-M0-1 — widen the port to allow async.** `GraphExtractor.extract(text): Extraction | Promise<Extraction>`; `extract-stage.ts` awaits. *Alternatives rejected:* (a) a separate `AsyncGraphExtractor` port — duplicates the seam, forces the stage to branch on which port (violates OCP); (b) make the heuristic async too — churns passing tests for no benefit. Widening the union is the minimal LSP-safe change.
- **ADR-M0-2 — map to the existing graph shape; defer edge-description persistence to M2.** M0 emits typed entities (schema supports `type`) + weighted edges (strength→weight); relationship descriptions are parsed but not persisted (no `graph_edges.description` column). *Alternatives rejected:* migrate `graph_edges` now — that is M2's quality scope; adding it in M0 is speculative (YAGNI), and community DETECTION (Louvain) uses edge structure + weight, not descriptions.
- **ADR-M0-3 — single pass, no gleaning in M0.** Gleaning (the Y/N continue loop) is a quality/density lever = ROADMAP-v6 M2. M0 proves the end-to-end LLM path with one call/chunk. *Alternative rejected:* ship gleaning in M0 — conflates the walking skeleton with the quality milestone and multiplies cost before the cost-control milestone (M1) exists.
- **ADR-M0-4 — off by default, deterministic.** Behind `LOOPKNOWLEDGE_GRAPH_EXTRACTION_LLM` (requires `LOOPKNOWLEDGE_GRAPH_EXTRACTION`); off → ingest byte-identical (heuristic default preserved). Temperature 0 + fixed seed for reproducible extraction. *Alternative rejected:* temperature 1.0 (LightRAG default) — trades determinism for variety; our gate must be reproducible (Rule 3).

## Coverage Corner 1 — Integration Tests

- An integration test over **real Postgres + real OpenAI**: ingest a small entity-rich text with
  `LOOPKNOWLEDGE_GRAPH_EXTRACTION_LLM=1`, assert `graph_entities` rows carry LLM-derived names + a non-default
  `type` (e.g. `person`/`organization`), and `graph_edges` connect them with weight ≥ 1 — proving the
  LLM path lands real typed entities/edges (not heuristic capitalized-token noise).
- A determinism check: two extractions of the same text at temperature 0 produce the same entity set.
- Flag-off test: with the flag unset, ingest is byte-identical to the heuristic path (the existing graph
  extraction integration tests must stay green — LSP).
- Pattern to mirror: the v5 M1 metered-stage integration test (`community-reports-stage` integration).

## Coverage Corner 2 — Dependencies

- **No new runtime dependency** (parsimony rung 4). Reuses: the existing `LlmProvider` port
  (`packages/core/src/domain/llm-providers/`) already used by M1 reports; `node:crypto` for any sha;
  the existing `graph-store` upsert API. The prompt is a string constant; the parser is hand-written
  (a delimited-tuple parser is ~30 lines — cheaper than a dependency, Rule 9/10).
- deps-audit will confirm no CVE surface is added (no new package).

## Coverage Corner 3 — Tools

- Vitest (existing) for the pure-module unit tests (parser + prompt-render determinism) and the
  integration test. Real OpenAI via the injected `LlmProvider` (metered, same as M1). `pnpm --filter
  looprag typecheck|test`, `pnpm --filter looprag-api test:integration` for the boundary.

## Coverage Corner 4 — Techniques

- **Ported delimited-tuple extraction** (MS-GraphRAG method) with a deterministic fail-soft parser
  (skip malformed records, default weight 1.0) — the technique that turns an LLM completion into a typed
  graph. **DIP/adapter**: the LLM extractor is one more implementation of the `GraphExtractor` port, so
  the pipeline is blind to which extractor runs (OCP). **Metering**: emit
  `graph_extraction_llm_entities`/`_edges`/`_tokens` (the M1 metering pattern). **Fail-soft ingest**: a
  malformed/failed LLM response degrades to fewer entities, never a crashed ingest (the extract-stage is
  best-effort by contract, `extract-stage.ts:6-9`).

## What M0 explicitly does NOT do (deferred)

- Gleaning / multi-round density (→ M2).
- Cross-chunk LLM-summary entity merge (→ M2).
- Relationship-description persistence + `graph_edges` migration (→ M2).
- sha extraction cache + cost ceiling (→ M1).
- The real eval corpus + gate re-run (→ M3/M4).

## Citations resolve

Reference (read-only, MIT): `.claude/knowledge-base/references/graphrag/packages/graphrag/graphrag/prompts/index/extract_graph.py`,
`.../index/operations/extract_graph/graph_extractor.py`, `.../config/defaults.py`,
`.claude/knowledge-base/references/lightrag/lightrag/prompt.py`,
`.claude/knowledge-base/references/lightrag/lightrag/constants.py`,
`.claude/knowledge-base/references/r2r/.../graph_service.py`. Ours:
`packages/core/src/domain/extraction/graph-extractor.ts`,
`packages/core/src/domain/pipeline/stages/extract-stage.ts`,
`packages/core/src/domain/graph-store/community-report.ts`,
`packages/core/src/infrastructure/db/schema.ts`.
