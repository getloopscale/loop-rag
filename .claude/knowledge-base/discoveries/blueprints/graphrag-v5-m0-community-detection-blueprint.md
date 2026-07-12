# Blueprint — ROADMAP-v5 M0: Community detection over the entity/edge graph

> Deep-research supplement to `graphrag-sota-blueprint.md` (SHIPPABLE 98.2), focused on the M0
> implementation specifics. Grounded in READ of the cloned references (Microsoft GraphRAG, LightRAG),
> a live npm/license survey, and a full map of our M19/M20 codebase. Authored 2026-07-12 during the
> DISCOVER phase of the v5 cycle.

## Coverage Corner 1 — Integration tests

- Our graph integration tests live at `packages/core/tests/integration/graph-store/*.integration.test.ts`,
  gated by `describeIntegration` (skips when `LOOPKNOWLEDGE_PG_URI` unset), using `setupCleanDb` +
  `truncateAll()` from `_helpers/db.ts`. `truncateAll` already lists `graph_edges, graph_entities` —
  **M0 MUST add `graph_communities` (+ membership table) to that cascade** (`_helpers/db.ts:34-37`) or
  isolation leaks across tests.
- The eval GATE pattern to copy: `packages/core/tests/integration/eval/graphrag-gate.integration.test.ts`
  (seed corpus → extract graph → run retriever → assert per-stratum win vs committed baseline, writes a
  verdict artifact). The harness already has a `global_sensemaking` stratum (`eval/types.ts:17`).

## Coverage Corner 2 — Dependencies

- **Primary (chosen):** `graphology-communities-louvain@2.0.2` (MIT). Hierarchical via
  `.detailed().dendrogram` (array of partitions = levels), deterministic via a seeded `rng`
  (wire `seedrandom`), `resolution` knob. 95k weekly downloads, MIT transitive deps
  (`graphology-indices`, `graphology-utils`, `mnemonist`, `pandemonium`) + peer `graphology`.
  Staleness caveat: last publish ~19 months — flag in `/deps-audit` as maturity signal, not a CVE.
- **Fallback (only if Leiden connectivity guarantee needed):** `leiden-ts@0.1.0` (MIT, zero-dep,
  UNPROVEN — v0.1.0, 84 wk dl, claims hierarchy+seed unverified). Not primary.
- **Rejected:** `graphology-communities-leiden` (not on npm, 404), `ngraph.louvain` (abandoned 2019),
  hand-rolling Louvain (parsimony rung 4 says reuse the mature dep; hand-roll trades one dep for an
  ongoing correctness+determinism liability).
- Louvain vs Leiden honesty: Louvain can yield internally-disconnected communities (Leiden fixes this).
  For M0 topic clustering over ≤1M entities, Louvain is the pragmatic proven choice; the Leiden
  guarantee is a deferrable nice-to-have.

## Coverage Corner 3 — Tools

- Clustering runs in-process in the Node/TS worker (no Python/GPU service — the v5 constraint).
- Migrations: the project uses **drizzle-kit `push`** (schema-diff from `schema.ts`), NOT a numbered
  migrate runner. `schema.ts` is the source of truth; `drizzle-kit generate` emits `0019_*.sql` +
  `meta/0019_snapshot.json` + a `_journal.json idx:19` entry for the audit record. Next migration = 0019.

## Coverage Corner 4 — Techniques (the MS GraphRAG method, cited)

Reference: `graphrag/packages/graphrag/graphrag/` (recent multi-package refactor, direct
`graspologic_native` calls — less magic to port).

- **Algorithm:** hierarchical Leiden (`graphs/hierarchical_leiden.py:8,17-25`) — `resolution=1.0`,
  `randomness=0.001`, `use_modularity=True`, `max_cluster_size=10`, `seed=0xDEADBEEF`. Recursively
  subdivides any community exceeding `max_cluster_size` → `level` = depth. Community ids globally
  unique across levels; `hierarchy[cluster]=parent` (`operations/cluster_graph.py:89-99`).
- **Input:** undirected edge list (`source,target,weight,text_unit_ids`); edges normalized
  `source=min,target=max` + deduped (`cluster_graph.py:63-67`); nodes = entity titles.
- **Community record** (`data_model/schemas.py:92-104`): `id, community_id, level, parent, children[],
  entity_ids[], relationship_ids[], text_unit_ids[], size, period`.
- **Provenance:** `text_unit_ids` = union of the `text_unit_ids` of the community's **intra-community
  EDGES** (both endpoints in the same community), `sorted(set(...))` (`create_communities.py:117-155`).
  Not the union of member entities' chunks. `relationship_ids` = intra-community edges only. `size` =
  entity count (code) despite a docstring saying text-unit count — **pick entity-count, be consistent**.
- **Determinism:** seed passthrough + `stable_lcc` (name normalization + edge min/max + sorted input,
  `graphs/stable_lcc.py:48-71`). Reproduce edge normalization + sort or clustering is non-deterministic.
- **`use_lcc=True` default DROPS all but the largest connected component** before clustering
  (`cluster_graph.py:69-70`) — silent data loss. **Decision for M0: keep all components** (cluster the
  full graph; do not discard disconnected subgraphs) — data completeness > MS's default.
- **Incremental** (`update/communities.py:47-66`): offset new community ids by
  `old_max_community_id + 1`. SKIP for M0 (batch recompute); relevant only to the gated M4 (DRIFT).

## ADRs (decisions for the M0 plan)

- **ADR-M0-1 — Community-summarization spine over LightRAG dual-level.** LightRAG (READ:
  `lightrag/operate.py:4352-4442`) computes NO communities — it does dual-level keyword retrieval
  (entity-VDB for low-level, relationship-VDB for high-level). Cheaper, but produces **no durable
  community artifact**. We chose (grill-approved) the MS-GraphRAG community-summarization spine because
  a community report is a **durable, inspectable topic-map artifact** the consuming Agent can cite,
  and M1/M2 build on it. Alternative rejected: dual-level edge-VDB — deferred as a possible retrieval
  optimization, not the spine. (LightRAG's Postgres graph path uses Apache AGE, which our no-AGE
  constraint forbids anyway — we can copy the *philosophy*, not the storage.)
- **ADR-M0-2 — Louvain (`graphology-communities-louvain`) over Leiden for M0.** Parsimony rung 4:
  reuse the mature MIT dep. Leiden's connectivity guarantee is deferrable; Louvain hierarchy via
  `.detailed().dendrogram` + seeded rng meets M0's needs. Alternative rejected: `leiden-ts` (unproven
  v0.1.0), hand-rolled Louvain (correctness liability).
- **ADR-M0-3 — Keep all connected components (do not adopt MS `use_lcc=True`).** Dropping disconnected
  subgraphs is silent data loss; we cluster the full workspace+collection graph.
- **ADR-M0-4 — No LLM in M0.** Community detection is purely structural (Louvain over edges). The LLM
  summarization is M1, behind a flag + cost meter. M0 stays cheap and reversible.
- **ADR-M0-5 — Persist provenance via intra-community edges.** `graph_communities.source_chunk_ids[]`
  = union of `graph_edges.source_chunk_ids` for edges whose both endpoints are in the community —
  faithful to MS GraphRAG, and a natural SQL `array_agg(DISTINCT ...)` join.

## Baseline map (from our codebase, sha-cited)

| Area | File | sha | M0 extends |
|---|---|---|---|
| graph store port | `packages/core/src/domain/graph-store/graph-store.ts` | 47a1d41 | add community write path (same unnest + ON CONFLICT idiom, workspace+collection scoped) |
| migration + schema | `.../db/migrations/0018_graph_store.sql`, `.../db/schema.ts:358-420` | fe72c43 | new `graph_communities` (+ membership) pgTable → `drizzle-kit generate` 0019 |
| retriever port + strategy | `.../retrievers/types.ts` 74d859e; `contract/retrieval/strategy.ts` b832326; dispatch `api/.../retriever-selection.ts` | — | NOT M0 (sets up M2 `strategy:'global'`); enum duplicated across 5 files |
| eval harness | `.../eval/evaluator.ts`+`types.ts` 2200187; gate `.../eval/graphrag-gate.integration.test.ts` 0acdbfa | — | `global_sensemaking` stratum exists; copy gate pattern |
| ingest wiring + flag | `.../pipeline/stages/extract-stage.ts` 564a2f0; `api/src/worker.ts:747-755` d0488d8 | — | new post-extraction community stage behind `LOOPKNOWLEDGE_GRAPH_COMMUNITIES` flag, best-effort |
| test conventions | `.../graph-store/graph-store-isolation.integration.test.ts` 47a1d41; `_helpers/db.ts` | — | add `graph_communities` to `truncateAll` cascade |
| migrations | highest 0018; next 0019; drizzle **push** not migrate | — | edit schema.ts → generate 0019 |

## Prior art consumed (do not re-derive)

- `graphrag-sota-blueprint.md` (SHIPPABLE 98.2) — the strategic discovery that ratified GO-STAGED and reserved global-sensemaking.
- References: `references/graphrag/` (MS method), `references/lightrag/` (the cheaper alternative + no-AGE validation).
