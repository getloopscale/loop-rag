# Blueprint — ROADMAP-v5 M1: Community report generation (LLM summary per community, metered)

> Deep-research supplement for M1. Grounded in READ of Microsoft GraphRAG's summarize path and a
> full map of our LLM/embedder/metering/wiring surface. Authored 2026-07-12 (DISCOVER of v5 M1).
> M0 shipped `graph_communities` (members + intra-community-edge provenance) with nullable
> `summary` + `embedding vector(1536)` columns; M1 fills them.

## Coverage Corner 1 — Integration tests

- LLM-dependent code is tested with a deterministic fake `LlmProvider` (`createStubLlmProvider`
  in `packages/core/src/domain/llm-providers/stub-llm-provider.ts`, or an inline
  `fakeLlm(text)` per `graders/llm-grader.test.ts:26-34`) — NEVER real OpenAI in unit/integration.
- Embedder tests use `createStubEmbedder({dimensions:1536})`.
- Community store writes tested against real pg (mirror `community-store.test.ts`).

## Coverage Corner 2 — Dependencies

- **No new external dep.** M1 reuses the injected `LlmProvider` + `Embedder` ports + `node:crypto`
  (already imported in `community-store.ts:13`). The report prompt is ported from MS GraphRAG's
  `COMMUNITY_REPORT_PROMPT` (MIT-licensed) — copied text, not a dependency.

## Coverage Corner 3 — Tools

- Metering: reuse the DIP-decorator shape from `packages/api/dogfood/metering.ts`
  (`meteringLlmProvider(real)` accumulates `LlmResponse.usage`) + `pricing.ts costUsd(tokensIn,
  tokensOut, model)`. **A per-index cost CEILING does not exist and must be built** (only a
  `TokenBucket` rate-limiter + an after-the-fact dogfood ledger exist).
- `graph_communities.embedding` is a fixed `vector(1536)` (no per-column dim) — the report
  embedding MUST be 1536-wide (openai/cohere-1536/stub all satisfy).

## Coverage Corner 4 — Techniques (MS GraphRAG report generation, cited)

Reference: `references/graphrag/packages/graphrag/graphrag/`.

- **Per-community context** (`operations/summarize_communities/graph_context/context_builder.py:63-193`):
  member entity details (title, description, degree) + intra-community edges (both endpoints in the
  community) — exactly our M0 members + provenance. Serialized CSV-style, sorted by degree desc,
  greedily truncated to a token budget (`sort_context.py:83,116-120`), default `max_input_length=8000`
  (`config/defaults.py:81`).
- **Output** = structured JSON (`community_reports_extractor.py:25-41`): `title`, `summary`,
  `findings: [{summary, explanation}]` (5-10), `rating` (0-10 importance), `rating_explanation`.
  `full_content` markdown rebuilt from those. Output cap `max_length=2000` (`config/defaults.py:80`).
- **Hierarchical order** = leaf-first (`utils.py:11-17` `sorted(levels, reverse=True)`); parent levels
  substitute already-generated child reports ONLY when raw member context overflows the budget
  (`context_builder.py:196-266` + `build_mixed_context.py:15-74`) — roll-up is an OVERFLOW strategy,
  not the default (raw entity/edge context preferred when it fits).
- **Prompt** = `prompts/index/community_report.py:5-153` (MIT): analyst role + report structure + JSON
  schema + grounding-citation rules + one-shot example + `{input_text}` + `{max_report_length}`.
- **Embedding** = the FULL report text (`full_content`) is embedded, not the bare summary
  (`generate_text_embeddings.py:64-67`) — better global-search recall.
- **Cost gaps in MS (a metered product must add):** NO min-community-size floor + NO per-run cost
  ceiling — one LLM call per community per level, unconditionally.

## ADRs (decisions for the M1 plan)

- **ADR-M1-1 — Port the MS `COMMUNITY_REPORT_PROMPT` (MIT) + its JSON schema.** Faithful, proven;
  we simplify by dropping claims/covariates (we have none) and the text-unit variant. Alternative:
  hand-write a prompt — rejected (MS's is battle-tested + traceable via grounding citations).
- **ADR-M1-2 — Add a per-run cost meter + hard ceiling (fail-closed).** MS has none; a metered
  product cannot ship unbounded LLM spend on ingest. Reuse the `metering.ts` decorator shape +
  a `costUsd` table; a configurable `LOOPKNOWLEDGE_GRAPH_REPORTS_USD_CAP` halts/skips generation when
  exceeded, surfaced honestly. Alternative: rate-limit only (`TokenBucket`) — rejected (rate ≠ spend).
- **ADR-M1-3 — Report cache keyed by `report_sha` to survive M0's community wipe + avoid re-paying.**
  M0's `replaceCommunities` DELETE+INSERTs communities each ingest (new uuids), so summaries written
  onto those rows are destroyed next pass AND every community re-pays LLM cost. Add a
  `graph_community_reports(workspace_id, collection_id, report_sha, summary, embedding, ...)` table
  keyed on a sha256 of the community's stable content (sorted `member_entity_ids` + `source_chunk_ids`,
  mirroring the documents R4.1.3 D4 sha-dedup at `schema.ts:191-243`). M1 computes the sha, reuses a
  cached report on hit (no LLM call), else generates + caches; then writes `summary`+`embedding` onto
  the fresh `graph_communities` row from the cache. Alternative: change M0 to upsert-preserve
  communities — rejected (retroactively complicates M0's shipped batch-replace contract; a cache table
  is cleaner and additive).
- **ADR-M1-4 — Relax the "worker never invokes an LLM" asymmetry (ADR D7).** M1 is the first LLM
  caller on the ingest/worker path. Import `selectLlmProvider` into the worker + inject it into the
  community stage (embedder already worker-side via `selectEmbedder`). Behind a new
  `LOOPKNOWLEDGE_GRAPH_COMMUNITY_REPORTS` flag (gated on `graphCommunities===true`), best-effort. Alternative:
  keep reports out of the worker (a separate CLI/job) — deferred; ingest-time is where the data is.
- **ADR-M1-5 — Simplify roll-up: raw-context-only if communities fit the budget; defer mixed-context
  substitution.** If our M0 communities are small enough that raw member+edge context fits ~8000
  tokens, summarize each independently (skip `build_mixed_context`). Document the assumption; add the
  overflow roll-up only if a real community overflows. Alternative: port full mixed-context now —
  rejected (YAGNI until a community actually overflows).

## Baseline map (our surface, sha-cited)

| Area | File | sha | M1 extends |
|---|---|---|---|
| community tables | `schema.ts` graph_communities.summary/.embedding (nullable) | 13497d2 | fill via UPDATE; new `graph_community_reports` cache table (migration 0020) |
| community store | `community-store.ts` `CommunityStore.{replaceCommunities,countByWorkspace}` | 13497d2 | add `updateCommunityReport` + members read + cache read/write |
| LLM port | `domain/llm-providers/types.ts` `LlmProvider.generate(Message[],opts):LlmResponse{usage}` | 5eedc4e | call for report text; meter `usage` |
| LLM selection | `api/.../llm-provider-selection.ts` `selectLlmProvider` (createApp-only, ADR D7) | ef71e67 | import into worker (ADR-M1-4) |
| embedder | `domain/embedders/types.ts` `Embedder.embed(string):number[]`; `selectEmbedder` worker-side | ef71e67 | embed report → 1536-vec |
| metering | `dogfood/metering.ts` + `pricing.ts costUsd()` | e7d281b | reuse decorator shape; BUILD ceiling |
| wiring | `worker.ts:751,759`; `worker-stage-executor.ts:271-284`; `communities-stage.ts` | 13497d2 | new flag + inject LLM+embedder; report pass after detection, best-effort |
| sha dedup precedent | `schema.ts:191-243` documents.sha256_hash (R4.1.3 D4) | — | key report cache on report_sha |
| LLM test fakes | `stub-llm-provider.ts`; `llm-grader.test.ts:26-34` | ebef8cb | deterministic fakes in tests |

## Minimal honest M1 (scope)

1. `graph_community_reports` cache table (migration 0020) + `report_sha` derivation.
2. `updateCommunityReport` + members/cache read on `CommunityStore`.
3. Report context builder (members + provenance → budgeted CSV) + ported prompt + `LlmProvider.generate`
   → structured JSON validated → `summary`/`full_content`.
4. Embed report text → `embedding`.
5. Cost meter + hard ceiling (fail-closed) — the metered-product gap MS lacks.
6. Report stage after M0 detection, behind `LOOPKNOWLEDGE_GRAPH_COMMUNITY_REPORTS`, best-effort, metric
   `graph_community_reports_generated` + `graph_community_reports_reused` + cost.
7. Deterministic tests (fake LLM + stub embedder + real pg for the cache).

Deferred (honest): mixed-context roll-up (ADR-M1-5), min-size floor (optional), consuming the
`rating`/grounding citations (M2 uses them).
