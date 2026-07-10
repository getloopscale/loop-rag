---
slug: graphrag-stage1
milestone_id: M19
created_at: 2026-07-10
goal: Ship the GraphRAG measurement + storage foundation (stratified eval-harness + pgvector graph store + cheap non-LLM extraction) so the current hybrid+rerank baseline is recorded per query-stratum as the reference M20 must beat.
---

# GraphRAG Stage 1 — eval-harness + pgvector entity/edge store + cheap extraction

## Goal

Ship the GraphRAG measurement + storage foundation so the current hybrid+rerank retriever's per-stratum metrics are recorded as a committed baseline — verified by `pnpm -r test` green including a new real-Postgres graph-isolation test and a stratified eval that emits per-stratum recall@k for the baseline retriever.

## Context

This plan implements **M19** of `ROADMAP.md` — Stage 1 of the GraphRAG staged build. Requirements are resolved at 95% confidence by the DISCOVER blueprint `.claude/knowledge-base/discoveries/blueprints/graphrag-sota-blueprint.md` (`/discover-confidence` SHIPPABLE 98.2), which recommends **GO-STAGED**: build the eval + store + cheap extraction FIRST, gate the graph retriever (M20) behind a proven per-stratum win. The blueprint's ADR D3 makes the eval a non-negotiable deliverable because arXiv:2506.05690 shows GraphRAG frequently loses outside relational query classes — so Stage 1's job is to make the win *measurable* before any traversal engine is built.

Scope boundary (ratified against `ROADMAP.md § Out of scope`, 2026-07-10): this is **bounded retrieval-quality** infrastructure, NOT the multi-hop orchestration reserved for the consuming Agent. Stage 1 builds NO graph retriever — it produces the entity/edge store, the extraction that populates it, and the stratified harness that records the baseline. The graph retriever is M20 (gated).

Prior art consumed: the blueprint's Corner 2/4 (MS graphrag clusters in-process; LightRAG keeps entity/relation vectors in plain pgvector tables — no Neo4j) and its D1 (proposed `graph_entities`/`graph_edges` shape). This plan complies with `rules/architecture.md` (extraction is a pipeline stage behind a DIP port; the store is infrastructure the domain reaches via an interface), `rules/testing.md` (real-Postgres integration for the storage boundary; hermetic units for extraction), `rules/parsimony-ladder.md` (the extractor is dependency-free heuristic NLP — rung 5/6 — not a new heavy dep), and `rules/error-handling.md` (typed errors, fail-fast at the DB boundary).

## Baseline Context

### Files that will be touched

| File | LoC today | git sha | What it is / why touched |
|---|---|---|---|
| `packages/core/src/infrastructure/db/schema.ts` | 558 | 7fcf19f | Drizzle schema; `vector` custom type at L28-38, `chunks` L302-334, `embeddings` L336-356. ADD `graphEntities` + `graphEdges` table defs. |
| `packages/core/src/infrastructure/db/migrations/0018_graph_store.sql` | 0 (NEW) | — | Next migration (highest today: `0017_workable_gwen_stacy.sql`). Creates the two graph tables + indexes. |
| `packages/core/src/domain/graph-store/graph-store.ts` | 0 (NEW) | — | The `GraphStore` port + pgvector upsert impl (ON CONFLICT idempotency, workspace-scoped). |
| `packages/core/src/domain/graph-store/index.ts` | 0 (NEW) | — | Barrel export for the graph-store module. |
| `packages/core/src/domain/extraction/graph-extractor.ts` | 0 (NEW) | — | `GraphExtractor` port + `createHeuristicExtractor` (dependency-free noun-phrase + within-chunk co-occurrence). |
| `packages/core/src/domain/extraction/index.ts` | 0 (NEW) | — | Barrel export for the extraction module. |
| `packages/core/src/domain/pipeline/stages/extract-stage.ts` | 0 (NEW) | — | The extraction stage closure (deps: extractor + graphStore; input: ChunkedDoc + document context). |
| `packages/core/src/domain/pipeline/stages/types.ts` | 74 | 7fcf19f | Stage IO contracts (`ChunkedDoc` L31-34, `StoreResult` L53-57). ADD `ExtractResult`. |
| `packages/core/src/domain/pipeline/ingest.ts` | 146 | 7fcf19f | `ingestImpl` L66-146 hard-codes the 4-stage chain. ADD an optional 5th extract stage after store, gated by a flag. |
| `packages/core/src/domain/pipeline/index.ts` | 93 | 7fcf19f | Pipeline barrel (per-stage re-exports L73-92). ADD extract-stage + graph deps to `PipelineDeps`. |
| `packages/core/src/domain/eval/types.ts` | 83 | 7fcf19f | `EvalCase`/`EvalDataset`/`ConfigReport`. ADD optional `stratum` to `EvalCase`; ADD `by_stratum` to `ConfigReport`. |
| `packages/core/src/domain/eval/evaluator.ts` | 101 | 7fcf19f | `runEvaluation` L1-101. ADD per-stratum metric aggregation (backward-compatible — absent stratum = one `all` bucket). |
| `packages/core/src/domain/eval/index.ts` | 16 | 7fcf19f | Eval barrel. Re-export any new stratum helper. |

### Current callers / dependents

- `ingestImpl` (`packages/core/src/domain/pipeline/ingest.ts:66`) is the sole orchestrator of the stage chain; its caller is the api worker stage-executor (`packages/api/src/worker-stage-executor.ts`) and the core pipeline tests. Adding a gated 5th stage does not change existing callers (flag defaults off).
- `runEvaluation` (`packages/core/src/domain/eval/evaluator.ts:1`) is called by `runLiveEvaluation` (`packages/core/eval/run-live.ts:1`) and the eval integration test (`packages/core/tests/integration/eval/eval-live.integration.test.ts`). Adding an optional `stratum` field + `by_stratum` report is additive — existing callers keep working (stratum-less cases bucket under `all`).
- `insertChunksAndEmbeddings` (`packages/core/src/domain/pipeline/_internal/insert-chunks-embeddings.ts:26`) is the ON CONFLICT idempotency reference the graph upsert copies; it is not modified.
- No production code references a graph/entity symbol today (confirmed: zero `graph_entities`/`GraphStore`/`GraphExtractor` in the tree) — every new export in this plan is net-new and wired by this plan.

### Domain glossary

- **Entity** — a heuristically-extracted noun-phrase (or capitalized multi-word span) that names a thing in a chunk; identity is `(workspace_id, collection_id, normalized_name)`.
- **Edge** — an undirected co-occurrence relationship between two entities that appear in the same chunk; carries `source_chunk_ids[]` and a `weight` (co-occurrence count).
- **Cheap / heuristic extraction** — entity/edge extraction that uses NO per-chunk LLM call (the blueprint's ~75%-of-cost driver); it uses tokenization + noun-phrase heuristics + within-chunk co-occurrence. Deterministic and fast.
- **Stratum** — a query class label on an eval case: `local_fact` | `global_sensemaking` | `multi_hop`. The metric is reported per-stratum so a graph win on relational strata is not masked by a local-fact tie.
- **Baseline** — the current hybrid+rerank retriever's per-stratum metrics on the stratified set, recorded as a committed JSON reference M20 must beat.

### Architecture boundaries affected

- **Domain → infrastructure (DIP):** the extraction stage depends on a `GraphStore` interface (domain), implemented by a pgvector adapter (infrastructure) — per `rules/architecture.md § 2`. The extractor depends on nothing external (pure function over text).
- **Pipeline stage boundary:** the new `extract-stage` follows the existing stage contract in `packages/core/src/domain/pipeline/stages/types.ts` (pure async `(deps, input) => Promise<output>`). No stage registry exists — the stage is added explicitly to `ingestImpl` (documented anti-pattern of the codebase: linear hard-coded chain; we honor it, not fight it — YAGNI).
- **Package:** all code lands in `@usetheo/rag` (`packages/core`); no new API surface in Stage 1 (the graph tables are populated by ingest and read by M20's retriever — no `/v1/graph/*` endpoint yet — YAGNI).

## Prior Art & Related Work

- **Internal blueprint:** `.claude/knowledge-base/discoveries/blueprints/graphrag-sota-blueprint.md` (SHIPPABLE 98.2) — its four decisions cover the pgvector `graph_entities`/`graph_edges` shape, deferred/cheap extraction, the prove-before-build eval, and DIP fit. This plan realizes the store, the heuristic extractor, and the eval half; the DIP-fit graph retriever is M20, not here.
- **Reference implementations** (studied in the blueprint): `.claude/knowledge-base/references/lightrag/lightrag/kg/postgres_impl.py` (entity/relation vectors in plain pgvector — the no-Neo4j anchor); `.claude/knowledge-base/references/graphrag/docs/index/methods.md` (per-chunk LLM extraction is ~75% of indexing cost — the reason Stage 1 uses a cheap extractor).
- **In-repo pattern reuse:** the M2 eval harness (`packages/core/src/domain/eval/evaluator.ts`) is extended, not replaced; the M11 ON CONFLICT idempotency (`insert-chunks-embeddings.ts`) is the upsert template; the real-PG test convention (`packages/core/tests/integration/_helpers/db.ts` `setupCleanDb` + `env.ts` `describeIntegration`) is the isolation-test template.

## ADRs

### D1 — Graph store as plain pgvector tables (no Neo4j, no Apache AGE)

**Decision:** `graph_entities` (id, workspace_id, collection_id, name, normalized_name, type, embedding `vector`, mention_count, created_at) + `graph_edges` (id, workspace_id, collection_id, src_entity_id, dst_entity_id, weight, source_chunk_ids `text[]`, created_at), in the existing Postgres, via a new migration `0018_graph_store.sql`. Upsert with ON CONFLICT.

**Rationale:** the blueprint proves (Corner 2) that graph *build* needs no Neo4j — LightRAG keeps entity/relation vectors in plain pgvector tables (`.claude/knowledge-base/references/lightrag/lightrag/kg/postgres_impl.py`). Keeping the graph in the same Postgres preserves single-store operations, workspace isolation, and the M11 idempotency pattern. Reuses the existing `vector` custom type (`schema.ts:28`).

**Alternatives considered:** (a) Neo4j — rejected: a second stateful system for a Stage-1 experiment violates YAGNI + the no-Neo4j finding. (b) Apache AGE extension — rejected for Stage 1: AGE is only needed for deep cypher traversal, which is M20's concern and may prove unnecessary (recursive CTE suffices, blueprint D1); adding it now is premature. (c) JSONB blob on `documents` — rejected: not queryable/joinable for the M20 traversal, no vector index on entities.

**Consequences:** M20's retriever traverses these tables with a recursive CTE; if a deep-traversal query class later proves AGE necessary, that is a separate migration. The graph tables grow per corpus — bounded by workspace+collection scoping and a per-document entity cap (D3).

### D2 — Dependency-free heuristic extractor (no per-chunk LLM, no new NLP dep)

**Decision:** `createHeuristicExtractor` extracts entities as normalized noun-phrase / capitalized multi-word spans via tokenization + a stopword + shape heuristic, and edges as within-chunk co-occurrence (weight = co-occurrence count). NO LLM call. NO new runtime dependency — reuses the tokenizer already present for chunking (tiktoken is already a dep) or plain Unicode-aware regex.

**Rationale:** parsimony ladder rung 5/6 (`rules/parsimony-ladder.md`) + the blueprint's D2 — per-chunk LLM extraction is ~75% of GraphRAG indexing cost (`.claude/knowledge-base/references/graphrag/docs/index/methods.md`). Stage 1's purpose is to measure whether even a cheap graph beats the baseline; a deterministic extractor is the honest MVP and keeps the eval reproducible. If the cheap graph shows signal, a richer extractor is an M20 lever; if it doesn't, that is a valid NO-GO — spending LLM dollars first would bias the decision.

**Alternatives considered:** (a) LLM extraction (MS GraphRAG shape) — rejected for Stage 1: expensive, non-deterministic, biases the prove-before-build gate. (b) spaCy / a NER model dependency — rejected: a heavy dep (models, native builds) for an experiment; violates "don't add a dep for the experiment". (c) no extraction, hand-seed a graph — rejected: would not exercise the ingest wiring the store needs.

**Consequences:** extraction precision is bounded (heuristic noun-phrases are noisier than NER); the eval's per-stratum gate absorbs this honestly (a too-noisy graph simply fails to beat baseline). Extraction is deterministic → tests are hermetic.

### D3 — Stratified eval + recorded baseline is the deliverable (extend M2, don't replace)

**Decision:** extend `EvalCase` with an optional `stratum` field and `ConfigReport` with a `by_stratum` breakdown (backward-compatible: stratum-less cases bucket under `all`). Ship a stratified query set (local_fact / global_sensemaking / multi_hop) and record the current hybrid+rerank retriever's per-stratum metrics as a committed baseline JSON under `packages/core/eval/baselines/graphrag-stage1-baseline.json`. Cap extracted entities per document (default 64) to bound storage.

**Rationale:** the blueprint's D3 — the eval is the load-bearing artifact that gates M20. Extending the M2 harness (DRY) rather than building a parallel one keeps one metric definition. Per-stratum reporting is the whole point: a graph win on `global_sensemaking`/`multi_hop` must be visible even when `local_fact` is a tie (the arXiv:2506.05690 risk).

**Alternatives considered:** (a) a brand-new eval framework — rejected (DRY; the M2 evaluator already computes recall@k/mrr/ndcg). (b) a single blended metric — rejected: hides the per-stratum signal the decision depends on.

**Consequences:** M20 re-runs this exact harness with the graph retriever and compares against the committed baseline; the go/no-go is a diff, not a vibe.

## Dependencies

No new runtime dependency is added (ADR D2; enforced by T2.1 DoD via `git diff package.json`). The plan reuses dependencies already declared in `packages/core/package.json`:

| Dependency | Version (installed) | Why reused | Rule 9 |
|---|---|---|---|
| `pg` | already declared | the Postgres driver for the graph-store upsert + real-PG tests | reuse — no new dep |
| `pgvector` | already declared | encodes the entity `vector(1536)` column (same as `embeddings.vector`) | reuse — no new dep |
| `tiktoken` | already declared | tokenization the heuristic extractor may reuse (else plain Unicode regex) | reuse — no new dep |
| `drizzle-orm` | already declared | schema declaration for the two new tables | reuse — no new dep |

CVE posture: no new dependency ⇒ no new CVE surface. Existing dependency CVEs are out of scope for this plan (tracked by the repo-wide `/deps-audit`).

## Dependency Graph

```
Phase 1 (storage: schema + migration + GraphStore upsert + isolation test)
   ↓  (extraction stage needs the store to persist into)
Phase 2 (extraction: GraphExtractor + extract-stage wired into ingest behind a flag)
   ↓  (baseline eval is independent of extraction, but sequenced after so the harness change lands on a stable tree)
Phase 3 (eval: stratified query sets + per-stratum reporting + recorded baseline)
   ↓
Phase 4 (integration validation: full chain green, isolation + idempotency + baseline recorded)
```

Phase 1 blocks Phase 2 (extraction persists into the store). Phase 3 is independent of 1/2 in logic but sequenced last to keep each phase's diff cohesive. Phase 4 gates handoff.

## Phase 1 — Storage foundation

### T1.1 — `graph_entities` + `graph_edges` schema + migration 0018

#### Why this step
**Action:** add two Drizzle table definitions to `schema.ts` and a hand-written `0018_graph_store.sql` migration creating both tables + indexes (workspace-scoped FKs, a vector column on entities, a `text[]` source_chunk_ids on edges, unique index on `(workspace_id, collection_id, normalized_name)` for entities and `(workspace_id, collection_id, src_entity_id, dst_entity_id)` for edges).
**Reasoning:** the store is the foundation everything else persists into (ADR D1); the unique indexes are what make the ON CONFLICT idempotency of T1.2 possible, mirroring the `(document_id, index)` pattern at `insert-chunks-embeddings.ts:74-95`.

#### Files to edit
- `packages/core/src/infrastructure/db/schema.ts` — add `graphEntities`, `graphEdges` (reuse `vector` type at L28).
- `packages/core/src/infrastructure/db/migrations/0018_graph_store.sql` (NEW).

#### TDD
- RED: a schema test `graph_entities_and_edges_tables_are_declared` asserts the two exports exist with the expected columns (drizzle introspection) and that the entity embedding column type renders `vector(1536)`. Given the schema module, When the table configs are read, Then `graphEntities` has `embedding` and `graphEdges` has `sourceChunkIds`.
- GREEN: add the two table defs + the migration SQL.
- REFACTOR: dedupe the workspace_id column helper if one exists.

#### Concurrency tests
`(none — single-threaded)` — schema declaration is pure; concurrent-insert idempotency is proven in T1.2.

#### Acceptance criteria
- `graphEntities` and `graphEdges` are exported from `schema.ts` with columns: entities `(id, workspace_id, collection_id, name, normalized_name, type, embedding, mention_count, created_at)`; edges `(id, workspace_id, collection_id, src_entity_id, dst_entity_id, weight, source_chunk_ids, created_at)`.
- `0018_graph_store.sql` creates both tables with the two unique indexes and an index on `graph_edges(workspace_id, src_entity_id)`; `pnpm --filter @usetheo/rag build` compiles.
- The entity embedding column is `vector(1536)` (same custom type as `embeddings.vector`).

#### DoD
- `pnpm --filter @usetheo/rag test src/infrastructure/db` green; `typecheck` 0 errors; migration file present and numbered 0018.

### T1.2 — `GraphStore` port + pgvector upsert (ON CONFLICT idempotency) + real-PG isolation test

#### Why this step
**Action:** define the `GraphStore` interface (`upsertEntities`, `upsertEdges`, `countByWorkspace`) in `graph-store.ts` and a pgvector adapter that upserts with `ON CONFLICT (workspace_id, collection_id, normalized_name) DO UPDATE SET mention_count = graph_entities.mention_count + EXCLUDED.mention_count` for entities and `ON CONFLICT (...) DO UPDATE SET weight = graph_edges.weight + EXCLUDED.weight, source_chunk_ids = ...` for edges; add a real-Postgres integration test that ingests entities into two workspaces and asserts cross-tenant isolation + re-run idempotency.
**Reasoning:** re-ingesting a changed doc must UPDATE not DUPLICATE (M11 sha-dedup fit, blueprint Corner 3); the ON CONFLICT accumulation mirrors `insert-chunks-embeddings.ts:74-113`. Isolation is Model-B tenancy — the same 2nd-layer `workspace_id` predicate as `workspace-isolation.integration.test.ts`.

#### Files to edit
- `packages/core/src/domain/graph-store/graph-store.ts` (NEW), `packages/core/src/domain/graph-store/index.ts` (NEW).
- `packages/core/tests/integration/graph-store/graph-store-isolation.integration.test.ts` (NEW).

#### TDD
- RED: `upsert_entities_is_idempotent_and_accumulates_mention_count` — Given two upserts of the same normalized entity in one workspace, When counted, Then one row exists with `mention_count = 2`. And `entities_are_isolated_by_workspace` — Given the same entity name in workspace A and B, When counting per workspace, Then each sees exactly its own row. Uses `setupCleanDb` + `describeIntegration` (real PG).
- GREEN: implement the adapter with parameterized ON CONFLICT SQL.
- REFACTOR: extract a shared workspace-resolution helper if it mirrors the store-stage one.

#### Concurrency tests
This is a **parallel test** (a concurrent-write race under `Promise.all`) — two concurrent upserts of the same entity run in parallel. `upsert_same_entity_under_parallel_writes_does_not_duplicate` — Given two concurrent `upsertEntities` calls for the same `(workspace, collection, normalized_name)` awaited in parallel, When counted, Then exactly one row exists and `mention_count` accumulated (ON CONFLICT serializes at the unique index — the race is resolved by the DB, not the app). This proves the unique-index guard holds under a concurrent write race.

#### Acceptance criteria
- `GraphStore.upsertEntities` / `upsertEdges` are idempotent by the unique keys; a second identical call adds no rows and accumulates `mention_count`/`weight`.
- Cross-tenant isolation holds: `countByWorkspace(A)` never counts workspace B rows.
- All new SQL is parameterized (no string interpolation of values); a PG driver error surfaces as a typed `GraphStoreError` (per `rules/error-handling.md`).

#### DoD
- `THEORAG_PG_URI=… pnpm --filter @usetheo/rag test:integration graph-store` shows the isolation + idempotency + concurrency tests passing; unit `typecheck`/`lint` 0.

## Phase 2 — Cheap extraction wired into ingest

### T2.1 — `GraphExtractor` port + `createHeuristicExtractor` (dependency-free)

#### Why this step
**Action:** define `GraphExtractor` (`extract(text, chunkId) => { entities, edges }`) and a heuristic impl: normalize text, extract candidate entities (capitalized multi-word spans + noun-phrase-shaped tokens, minus stopwords), and emit within-chunk co-occurrence edges (each unordered entity pair in a chunk, weight 1).
**Reasoning:** ADR D2 — no LLM, no new dep. The extractor is a pure function → hermetic tests; determinism keeps the eval reproducible.

#### Files to edit
- `packages/core/src/domain/extraction/graph-extractor.ts` (NEW), `packages/core/src/domain/extraction/index.ts` (NEW).
- `packages/core/src/domain/extraction/graph-extractor.test.ts` (NEW).

#### TDD
- RED: `extracts_capitalized_multiword_entities` — Given `"Acme Corp acquired Beta Inc in Berlin"`, When extracted, Then entities include normalized `acme corp`, `beta inc`, `berlin`. `emits_cooccurrence_edges_within_chunk` — Then an edge `acme corp — beta inc` exists with weight 1. `dedupes_repeated_entity_in_chunk` — Given a name twice in one chunk, Then one entity with mention_count 2, no self-edge. `empty_or_stopword_only_text_yields_no_entities` — negative case: Given `"the and of"`, Then `entities` is empty (no crash).
- GREEN: implement the heuristic.
- REFACTOR: pull the stopword set + normalization into small pure helpers.

#### Concurrency tests
`(none — single-threaded)` — the extractor is a pure synchronous function over one chunk's text.

#### Acceptance criteria
- Given a chunk of prose, `extract` returns a deterministic `{ entities, edges }` where entities are normalized (lowercased, trimmed, whitespace-collapsed) and edges are unordered pairs with weight = co-occurrence count within the chunk.
- Stopword-only / empty text returns `{ entities: [], edges: [] }` (no throw).
- Entity count per chunk is capped at the configured `maxEntitiesPerChunk` (default 64) — the largest-valid-input edge.
- No new entry in `package.json` dependencies (verified by diff).

#### DoD
- `pnpm --filter @usetheo/rag test extraction` green; `typecheck`/`lint` 0; `git diff package.json` shows no new dependency.

### T2.2 — `extract-stage` + wire into `ingestImpl` behind a flag

#### Why this step
**Action:** add `ExtractResult` to stage `types.ts`, create `extract-stage.ts` (deps: `{ extractor, graphStore }`; input: the stored chunks with their persisted `chunk_id`s + document workspace/collection; output: `{ entity_count, edge_count }`), and call it in `ingestImpl` AFTER `storeStage` (so chunk ids exist) ONLY when `deps.graphExtraction === true` (flag defaults off). Extraction failure must NOT abort ingest (log + typed warning; the chunks are already stored).
**Reasoning:** the stage needs persisted `chunk_id`s for `source_chunk_ids`, so it runs after store (baseline map: no stage registry; edit `ingestImpl` directly — honoring the codebase's linear-chain convention, YAGNI). Flag-gated so existing ingest paths are unchanged (wiring pillar a: the flag-on path is exercised by an integration test).

#### Files to edit
- `packages/core/src/domain/pipeline/stages/types.ts` — add `ExtractResult`.
- `packages/core/src/domain/pipeline/stages/extract-stage.ts` (NEW).
- `packages/core/src/domain/pipeline/ingest.ts` — call extract-stage after store when flag on.
- `packages/core/src/domain/pipeline/index.ts` — export the stage + add `extractor?`/`graphStore?`/`graphExtraction?` to `PipelineDeps`.
- `packages/core/tests/integration/pipeline/extract-stage.integration.test.ts` (NEW).

#### TDD
- RED (integration, real PG): `ingest_with_graph_extraction_populates_graph_tables` — Given a document ingested with `graphExtraction: true`, When the graph tables are counted for the workspace, Then `entity_count > 0` and `edge_count >= 0` and every edge `source_chunk_ids` references a real chunk id. `ingest_without_flag_leaves_graph_tables_empty` — flag off → zero graph rows. `extraction_failure_does_not_abort_ingest` — Given an extractor stub that throws, When ingesting, Then chunks are still stored and the ingest result is not `aborted` (negative case; typed warning surfaced).
- GREEN: implement the stage + the gated call.
- REFACTOR: keep `ingestImpl` readable — one guarded block, no nested conditionals.

#### Concurrency tests
`(none — single-threaded)` — a single ingest job runs its stages sequentially; concurrent *different* ingests are covered by T1.2's concurrent-upsert idempotency test (the shared mutable state is the graph tables, guarded there).

#### Acceptance criteria
- With `graphExtraction: true`, ingesting a document populates `graph_entities`/`graph_edges` for that workspace/collection; every `source_chunk_ids` entry is a real `chunks.id`.
- With the flag absent/false, no graph rows are written and the ingest result is byte-identical to today (backward-compat — verified by the existing pipeline tests staying green).
- An extractor/store failure during extraction logs a typed warning and leaves the ingest `aborted` flag false (chunks already committed) — the stage is best-effort, never a data-loss path.

#### DoD
- `THEORAG_PG_URI=… pnpm --filter @usetheo/rag test:integration pipeline` green; existing pipeline unit + integration tests unchanged and green; `typecheck`/`lint` 0; CHANGELOG `[Unreleased] § Added` updated.

## Phase 3 — Stratified eval + recorded baseline

### T3.1 — Stratified `EvalCase.stratum` + `ConfigReport.by_stratum`

#### Why this step
**Action:** add optional `stratum: 'local_fact' | 'global_sensemaking' | 'multi_hop'` to `EvalCase` (`eval/types.ts`) and a `by_stratum: Record<stratum, MetricBlock>` to `ConfigReport`; make `runEvaluation` bucket cases by stratum and compute the existing metrics per bucket (absent stratum → single `all` bucket, fully backward-compatible).
**Reasoning:** ADR D3 — per-stratum reporting is what makes an M20 relational-query win visible; extending the M2 evaluator (DRY) keeps one metric definition (`eval/metrics.ts`).

#### Files to edit
- `packages/core/src/domain/eval/types.ts` — add `stratum` + `by_stratum`.
- `packages/core/src/domain/eval/evaluator.ts` — per-stratum aggregation.
- `packages/core/src/domain/eval/index.ts` — export any new type.
- `packages/core/src/domain/eval/evaluator.test.ts` (extend).

#### TDD
- RED (unit): `evaluator_reports_metrics_per_stratum` — Given a dataset with cases tagged `local_fact` and `multi_hop`, When evaluated, Then `report.by_stratum.local_fact.recall_at_k` and `.multi_hop.recall_at_k` are each computed over only their cases. `stratumless_dataset_buckets_under_all` — Given cases with no stratum, Then `by_stratum.all` equals the flat metrics (backward-compat).
- GREEN: implement bucketing reusing `metrics.ts` functions.
- REFACTOR: one bucketing pass; no duplicated metric math.

#### Concurrency tests
`(none — single-threaded)` — evaluation is a pure reduction over an in-memory dataset (clock injected per existing `EvalDeps.now`).

#### Acceptance criteria
- `runEvaluation` returns `by_stratum` with the full metric block (recall_at_k, mrr, precision_at_k, hit_rate_at_k, ndcg_at_k, faithfulness) per present stratum.
- A dataset with no `stratum` produces `by_stratum.all` equal to the top-level metrics (no behavior change for existing callers — the eval integration test stays green unmodified).

#### DoD
- `pnpm --filter @usetheo/rag test eval` green including the two new cases; `typecheck`/`lint` 0.

### T3.2 — Stratified query set + recorded hybrid+rerank baseline

#### Why this step
**Action:** author a stratified query-set fixture (`packages/core/eval/datasets/graphrag-stage1.json` — cases tagged by stratum with gold `document_id`s) and a runnable that executes the current hybrid retriever over a seeded corpus and writes `packages/core/eval/baselines/graphrag-stage1-baseline.json` via the existing `writeBaseline` path; a real-PG integration test asserts the baseline is produced with per-stratum numbers.
**Reasoning:** ADR D3 — the recorded baseline is the reference M20 must beat; reusing `run-live.ts writeBaseline` (DRY) keeps one I/O path.

#### Files to edit
- `packages/core/eval/datasets/graphrag-stage1.json` (NEW).
- `packages/core/eval/run-graphrag-baseline.ts` (NEW) — seeds/uses a corpus, runs hybrid retriever, writes baseline JSON.
- `packages/core/eval/baselines/graphrag-stage1-baseline.json` (NEW, generated + committed).
- `packages/core/tests/integration/eval/graphrag-baseline.integration.test.ts` (NEW).

#### TDD
- RED (integration, real PG): `records_per_stratum_baseline_for_hybrid_retriever` — Given the seeded corpus + the stratified dataset, When the baseline runner executes, Then `graphrag-stage1-baseline.json` exists with a `by_stratum` block for each of the three strata and each `recall_at_k` is a number in [0,1]. `baseline_dataset_has_all_three_strata` — a fixture-shape test asserting the dataset covers `local_fact`, `global_sensemaking`, `multi_hop` with ≥ 1 case each.
- GREEN: implement the runner over the existing `runLiveEvaluation`/`writeBaseline`.
- REFACTOR: keep the seed helper shared with the eval integration test.

#### Concurrency tests
`(none — single-threaded)` — the baseline runner is a sequential seed-then-evaluate script.

#### Acceptance criteria
- `packages/core/eval/baselines/graphrag-stage1-baseline.json` is committed and contains a `by_stratum` block with numeric `recall_at_k`/`mrr`/`ndcg_at_k` for `local_fact`, `global_sensemaking`, and `multi_hop`.
- The stratified dataset has ≥ 1 case per stratum with a resolvable gold `document_id`.
- The runner uses the existing `writeBaseline` I/O (no new baseline-file format).

#### DoD
- `THEORAG_PG_URI=… pnpm --filter @usetheo/rag test:integration eval` green; the baseline JSON is present in the diff; CHANGELOG updated.

## Phase 4 — Integration validation

### T4.1 — Full-chain green + evidence bundle

#### Why this step
**Action:** run the whole gate chain and assemble the evidence: `pnpm -r test` (unit) + `THEORAG_PG_URI=… pnpm -r test:integration` (real PG) + `typecheck` + `lint` + `/code-quality`, and confirm the three DoD artifacts exist (graph tables via migration, extraction populating them, recorded per-stratum baseline).
**Reasoning:** the "eat your own cooking" gate — Stage 1 is not done until the store, the extraction, and the baseline all work together on a real Postgres, proving the wiring triad end-to-end.

#### Files to edit
- `packages/core/tests/stage1-evidence.test.ts` (NEW) — an evidence guard test.

#### TDD
- RED: `test_graphrag_stage1_evidence_bundle_is_complete` — Given the repo tree, When the evidence guard runs, Then it asserts (a) `packages/core/src/infrastructure/db/migrations/0018_graph_store.sql` exists, (b) `packages/core/eval/baselines/graphrag-stage1-baseline.json` parses and its `by_stratum` has keys `local_fact`, `global_sensemaking`, `multi_hop`, and (c) `package.json` declares no dependency absent before this plan (diff-free marker). Given/When/Then assertion over the filesystem — fails first because the artifacts do not exist yet.
- GREEN: the artifacts produced by T1.1/T3.2 make the guard pass; fix any cross-cutting failure surfaced by the full suite run.

#### Concurrency tests
`(none — single-threaded)` — validation runs the suites; concurrency invariants are proven in T1.2.

#### Failure scenarios
Covered in `## Failure scenarios` below (this phase exercises the DB-boundary failure paths end-to-end).

#### Acceptance criteria
- `pnpm -r test` and `THEORAG_PG_URI=… pnpm -r test:integration` both green (0 failures) — including the new graph-store isolation, extract-stage, and baseline integration tests.
- `typecheck` 0, `lint` 0 errors, `/code-quality` ∈ {PASS, PASS_WITH_CAVEATS} with `hard_caps_triggered: []`.
- CHANGELOG `[Unreleased]` has the M19 entries; `git diff package.json` shows no new runtime dependency.

#### DoD
- All gates green; implementation summary written at `.claude/knowledge-base/implementations/graphrag-stage1-implementation.md` with the wiring-triad checklist per task.

## Coverage Matrix

| Goal claim / M19 DoD item | Task(s) |
|---|---|
| Stratified eval-harness (local-fact / global-sensemaking / multi-hop) + metric vs baseline | T3.1, T3.2 |
| `graph_entities` + `graph_edges` pgvector tables, workspace-scoped, no Neo4j/AGE, migration + real-PG isolation | T1.1, T1.2 |
| Cheap non-LLM extraction wired into ingest behind a flag; idempotent merge-by-name | T2.1, T2.2 |
| Baseline recorded (current hybrid+rerank per-stratum numbers) | T3.2 |
| Gates green (test/typecheck/lint/code-quality) + CHANGELOG + no new dep | T4.1 |

**Coverage: 5/5 DoD items mapped (100%).**

## Drawbacks & Risks

| Risk | Severity | Mitigation | Owner |
|---|---|---|---|
| Heuristic extraction is noisy (bad entities/edges) → the Stage-1 graph is low quality. | HIGH | Accepted by design — the per-stratum eval (T3.2) measures whether even a cheap graph has signal; a noisy graph simply fails to beat baseline → a valid NO-GO, not a bug. Entity cap (64/doc) bounds noise volume. | plan owner |
| Graph tables grow unbounded on large corpora. | MEDIUM | Workspace+collection scoping + per-document entity cap; edges deduped by unique index (weight accumulates, no row explosion). Storage growth is observed in T1.2's counts. | plan owner |
| Extraction stage slows ingest. | MEDIUM | Extractor is pure/deterministic and cheap (no I/O, no LLM); it runs after store so it never blocks the chunk-commit path; failure is best-effort (T2.2) — never aborts ingest. | plan owner |
| Adding a 5th stage to the hard-coded `ingestImpl` chain increases that function's complexity. | LOW | Single guarded block gated by a flag; existing 4-stage path unchanged (backward-compat proven by unchanged tests). No stage registry introduced (YAGNI). | plan owner |

## Unresolved Questions

(none — every decision is resolved at plan time)

## Failure scenarios

External I/O touched: the Postgres driver (`pg`) via the graph-store adapter and the ingest/eval integration paths.

- **Postgres unreachable at upsert.** Failure mode: the pool rejects the connection. Test reproduces it by pointing the adapter at a closed pool (unit) / asserting a typed `GraphStoreError` is thrown (not a raw driver error). Expected: fail-fast typed error; ingest's extraction stage catches it as a best-effort warning (T2.2) and does NOT abort the already-committed chunks.
- **Concurrent document delete during extraction (FK race).** Failure mode: a chunk referenced by `source_chunk_ids` is deleted mid-extraction. Test reproduces by deleting the document before edge insert. Expected: the FK / ON CONFLICT path skips the orphaned edge (or the workspace-scoped delete cascades), no partial-write corruption — mirrors the EC-3 abort-sentinel pattern at `pg-errors.ts`.
- **Duplicate concurrent entity upsert.** Failure mode: two parallel ingests upsert the same entity. Test: the T1.2 concurrency test awaits two `Promise.all` upserts. Expected: the unique index serializes; exactly one row, `mention_count` accumulated — no duplicate-key crash surfaced to the caller (ON CONFLICT absorbs it).

## Global Definition of Done

- [ ] All tasks T1.1–T4.1 committed with atomic commits referencing the task id.
- [ ] `pnpm -r test` green; `THEORAG_PG_URI=… pnpm -r test:integration` green (graph-store isolation + extract-stage + baseline).
- [ ] `typecheck` 0; `lint` 0 errors; `/code-quality` ∈ {PASS, PASS_WITH_CAVEATS}, `hard_caps_triggered: []`.
- [ ] Migration `0018_graph_store.sql` present; graph tables workspace-scoped; upserts idempotent + concurrency-safe.
- [ ] Extraction wired behind a flag; flag-off path byte-identical to today; no new runtime dependency (`git diff package.json`).
- [ ] Stratified dataset (3 strata) + recorded `graphrag-stage1-baseline.json` committed with per-stratum numbers.
- [ ] CHANGELOG `[Unreleased]` updated; implementation summary written; `/review` = READY_TO_MERGE.
