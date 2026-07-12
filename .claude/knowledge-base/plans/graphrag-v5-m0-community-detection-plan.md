---
slug: graphrag-v5-m0-community-detection
milestone_id: M0
roadmap: ROADMAP-v5.md
created_at: 2026-07-12
goal: Detect hierarchical communities over the entity/edge graph and persist them to graph_communities (no LLM), proven by an integration test.
---

# Plan: GraphRAG v5 M0 — Community detection over the entity/edge graph

> **Version 1.0** — Add a purely-structural community-detection pass that clusters the existing
> `graph_entities`/`graph_edges` graph (per workspace+collection) into hierarchical Louvain
> communities and persists them to a new plain-pgvector `graph_communities` table with member entities
> and intra-community-edge chunk provenance. No LLM (that is M1). This is the cheap, reversible
> foundation the M1 community reports and the M2 `strategy:'global'` retriever build on. Wired into
> ingest behind a `THEORAG_GRAPH_COMMUNITIES` flag (off by default → ingest byte-identical), best-effort.

## Goal

> "Enable the ingest pipeline to cluster a workspace+collection's entity graph into hierarchical
> communities and persist them (with member entities + intra-community-edge chunk provenance) to a new
> `graph_communities` table, measured by `graph-communities.integration.test.ts` asserting that a seeded
> two-cluster graph produces the expected communities, workspace-isolated, deterministically."

## Context

ROADMAP-v5 (GraphRAG global-sensemaking) M0. The bounded graph layer shipped in M19/M20 (entity/edge
store + a 1–2 hop `strategy:'graph'` retriever). M0 adds the FIRST of the three missing global-sensemaking
stages: community detection. It builds nothing user-facing yet — it produces the community structure that
M1 (LLM community reports) summarizes and M2 (`strategy:'global'` map-reduce) queries. Per the v5
evidence-first doctrine (Rules 10/11) this stage is deliberately cheap and reversible: pure structural
clustering, no LLM, behind a default-off flag. Grounded in the M0 discovery blueprint
(`knowledge-base/discoveries/blueprints/graphrag-v5-m0-community-detection-blueprint.md`) which read the
Microsoft GraphRAG method and surveyed the TS clustering ecosystem.

## Baseline Context (deep review of current state)

### Files that will be touched

| File | LoC today | Last commit (sha + date) | Why it exists today | Invariants to preserve |
|---|---|---|---|---|
| `packages/core/src/infrastructure/db/schema.ts` | ~630 | `fe72c43` (2026-07-10) | Drizzle schema (source of truth; drizzle `push`) | Existing `graph_entities`/`graph_edges` tables (`:358-420`) unchanged; new table added after `:420` |
| `packages/core/src/domain/graph-store/graph-store.ts` | 167 | `47a1d41` (2026-07-10) | M19 entity/edge write port (workspace-scoped, `ON CONFLICT` idempotent) | `GraphStore` interface + `createGraphStore` signature stay backward-compatible |
| `packages/core/src/domain/graph-store/index.ts` | ~10 | `47a1d41` (2026-07-10) | Barrel for the graph-store module | Existing exports unchanged; add new community exports |
| `packages/core/src/domain/graph-store/community-store.ts` (NEW) | 0 | — | (file to be created) — persist communities | — |
| `packages/core/src/domain/graph-store/community-detection.ts` (NEW) | 0 | — | (file to be created) — Louvain clustering + provenance rollup | — |
| `packages/core/src/domain/pipeline/stages/communities-stage.ts` (NEW) | 0 | — | (file to be created) — post-extraction best-effort stage | — |
| `packages/core/src/domain/pipeline/index.ts` | ~95 | `564a2f0` (2026-07-10) | Pipeline barrel (re-exports stage factories) | Existing re-exports unchanged; add community stage re-export |
| `packages/api/src/worker.ts` | ~760 | `d0488d8` (2026-07-11) | Worker composition root; wires stages + flags | `THEORAG_GRAPH_EXTRACTION` path unchanged; add sibling `THEORAG_GRAPH_COMMUNITIES` flag |
| `packages/core/tests/integration/_helpers/db.ts` | ~80 | `47a1d41` (2026-07-10) | Integration DB helper (`truncateAll`, pool) | `truncateAll` cascade extended with `graph_communities` (+ membership) |
| `packages/core/src/domain/graph-store/community-store.test.ts` (NEW) | 0 | — | (unit — pure mapping) | — |
| `packages/core/src/domain/graph-store/community-detection.test.ts` (NEW) | 0 | — | (unit — deterministic clustering) | — |
| `packages/core/tests/integration/graph-store/graph-communities.integration.test.ts` (NEW) | 0 | — | (integration — persist + isolate) | — |
| `packages/core/tests/integration/pipeline/communities-stage.integration.test.ts` (NEW) | 0 | — | (integration — stage wiring) | — |
| `CHANGELOG.md` | — | — | Public contract (Rule 6) | Append under `[Unreleased] § Added` |
| `package.json` (`packages/core`) | — | `fe72c43` | Core package manifest | Add `graphology` + `graphology-communities-louvain` + `seedrandom` deps |

### Current callers / dependents

- **Symbol:** `createGraphStore(pool)` in `packages/core/src/domain/graph-store/graph-store.ts:58`
  - **Callers (production):** `packages/api/src/worker.ts:753`, `packages/api/dogfood/runner.ts:257-261`, `packages/core/src/domain/pipeline/index.ts:91` (re-export)
  - **Callers (tests):** `packages/core/tests/integration/graph-store/graph-store-isolation.integration.test.ts`
  - **External (public API consumed by other repos):** no — internal core domain.
- **Symbol:** `buildDefaultStageExecutor(...)` / stage injection in `packages/api/src/worker.ts:744-755`
  - **Callers (production):** worker composition root; `packages/api/src/worker-stage-executor.ts:59`
  - **Callers (tests):** dogfood runner `packages/api/dogfood/runner.ts:257-261`
  - **External:** no.
- **Symbol:** `truncateAll()` in `packages/core/tests/integration/_helpers/db.ts:34`
  - **Callers (tests):** every `*.integration.test.ts` via `setupCleanDb`.
  - **External:** no.

### Domain glossary

- **community** — a cluster of entities in the graph that are more densely connected to each other than to the rest; produced by Louvain over `graph_edges`.
- **level** — depth in the community hierarchy (0 = coarsest partition). Louvain `.detailed().dendrogram` yields one partition per level.
- **intra-community edge** — a `graph_edges` row whose src AND dst entity both belong to the same community at a given level; the source of a community's chunk provenance.
- **provenance (`source_chunk_ids`)** — the set of chunk ids that produced a community's intra-community edges (union, deduped) — mirrors MS GraphRAG's `text_unit_ids` rollup.
- **scope** — the `(workspace_id, collection_id)` pair every graph row is isolated by (Model-B).

### Architecture boundaries affected

- **domain (inner)** — new `community-detection.ts` (pure clustering logic, no I/O) and `community-store.ts` (persistence port, takes an injected `Queryable`). Per `rules/architecture.md` the domain declares the port; the pool is injected (DIP). Clustering is a pure function over an in-memory graph → testable without a DB.
- **pipeline (application)** — new `communities-stage.ts` orchestrates detection + persistence after `extractStage`. Best-effort (a failure must not abort ingest), mirroring `extract-stage.ts`.
- **interface/composition (outer)** — `worker.ts` wires the flag → injects the stage. No new cross-layer import direction violated: outer→inner only.

## Prior Art & Related Work

- **Internal blueprint:** `knowledge-base/discoveries/blueprints/graphrag-v5-m0-community-detection-blueprint.md` — the M0 deep-research (MS GraphRAG method + TS clustering survey + baseline map). Cited throughout.
- **Internal blueprint:** `knowledge-base/discoveries/blueprints/graphrag-sota-blueprint.md` — the strategic GraphRAG discovery (SHIPPABLE 98.2) that reserved global-sensemaking.
- **Reference (MS GraphRAG):** `knowledge-base/references/graphrag/packages/graphrag/graphrag/operations/cluster_graph.py:89-99` (flat-list → per-level pivot + `hierarchy[cluster]=parent`) and `workflows/create_communities.py:117-155` (intra-community-edge provenance rollup). The method M0 ports to TS/SQL.
- **Reference (LightRAG):** `knowledge-base/references/lightrag/lightrag/operate.py:4352-4442` — the dual-level alternative that computes NO communities; considered and rejected as the spine (ADR-M0-1).
- **External library:** `graphology-communities-louvain@2.0.2` (MIT) — hierarchical Louvain via `.detailed().dendrogram`, seeded `rng` for determinism. https://graphology.github.io/standard-library/communities-louvain.html

## Objective

- [ ] `graph_communities` (+ `graph_community_members`) tables added to `schema.ts`, migration `0019` generated, isolation-tested.
- [ ] A `CommunityStore` port persists communities + membership idempotently, workspace+collection scoped.
- [ ] A pure `detectCommunities(graph, opts)` produces hierarchical Louvain communities deterministically (fixed seed), with intra-community-edge chunk provenance.
- [ ] A best-effort `communitiesStage` runs after extraction behind `THEORAG_GRAPH_COMMUNITIES`, emitting a `graph_communities_detected` count metric.
- [ ] All new deps pass `/deps-audit` (MIT, no CVE); full gate chain green; `/review` = READY_TO_MERGE.

## ADRs

### D1 — Community-summarization spine over LightRAG dual-level

- **Decision:** M0 computes explicit hierarchical communities (MS GraphRAG method), not LightRAG's community-free dual-level keyword retrieval.
- **Rationale:** a community is a durable, inspectable topic-map artifact M1 summarizes and M2 queries; the v5 grill chose this spine. LightRAG's Postgres graph path also requires Apache AGE, which our no-AGE constraint forbids.
- **Alternatives considered:** LightRAG dual-level edge-VDB retrieval (`references/lightrag/lightrag/operate.py:4352-4442`) — cheaper (no clustering) but produces no durable community artifact; rejected as the spine, retained as a possible later retrieval optimization.
- **Consequences:** enables M1/M2; adds a clustering pass + a new table.

### D2 — Louvain via `graphology-communities-louvain` over Leiden

- **Decision:** use `graphology-communities-louvain@2.0.2` (MIT) for hierarchical detection.
- **Rationale:** parsimony rung 4 — mature (95k wk dl), MIT, hierarchical (`.detailed().dendrogram`), seedable. Leiden's connectivity guarantee is a deferrable nice-to-have.
- **Alternatives considered:** `leiden-ts@0.1.0` (unproven v0.1.0, claims unverified) — rejected as primary; hand-rolled Louvain — rejected (correctness+determinism liability, parsimony rung 4 says reuse).
- **Consequences:** adds `graphology` + `graphology-communities-louvain` + `seedrandom`; Louvain may yield internally-disconnected communities (acceptable for topic clustering).

### D3 — Keep all connected components (do NOT adopt MS `use_lcc=True`)

- **Decision:** cluster the full workspace+collection graph; do not discard disconnected subgraphs.
- **Rationale:** MS GraphRAG's `use_lcc=True` default (`references/graphrag/packages/graphrag/graphrag/operations/cluster_graph.py:69-70`) silently drops all but the largest component — data loss unacceptable for a tenant's knowledge base.
- **Alternatives considered:** LCC-only (MS default) — rejected (silent data loss).
- **Consequences:** every entity with ≥1 edge lands in a community; isolated entities (no edges) are excluded (they cannot be clustered — documented, not an error).

### D4 — No LLM in M0

- **Decision:** M0 is purely structural (Louvain over edges). LLM summarization is M1, behind flag + cost meter.
- **Rationale:** v5 evidence-first (Rules 10/11) — keep the foundation cheap and reversible; the expensive stage is gated later.
- **Alternatives considered:** fold summarization into M0 — rejected (couples cheap structure to expensive LLM; blocks the M2 eval gate from isolating the win).
- **Consequences:** M0 has zero LLM cost; `graph_communities` carries no `summary` text yet (M1 adds it).

### D5 — Provenance via intra-community edges

- **Decision:** `graph_communities.source_chunk_ids[]` = union of `graph_edges.source_chunk_ids` for edges whose both endpoints are in the community.
- **Rationale:** faithful to MS GraphRAG (`references/graphrag/packages/graphrag/graphrag/workflows/create_communities.py:117-155`); a natural SQL `array_agg(DISTINCT ...)` join; the provenance M1 reports and M2 answers cite.
- **Alternatives considered:** union of member entities' chunks — rejected (MS uses the edge path; entity path over-includes cross-community chunks).
- **Consequences:** communities with no intra-community edges get empty provenance (documented edge case).

## Drawbacks & Risks

| Drawback / Risk | Severity | Mitigation | Owner |
|---|---|---|---|
| New deps (`graphology`, `graphology-communities-louvain`, `seedrandom`) add ~200KB + a graphology coupling to core | Low | `/deps-audit` (MIT, no CVE); import only in the detection module; tree-shakeable | core |
| `graphology-communities-louvain` last publish ~19mo ago (staleness) | Low | algorithm is stable/feature-complete; pin version; flag in deps-audit as maturity (not CVE) | core |
| Louvain non-determinism if `rng` not seeded → unstable communities across re-runs | Medium | fixed seed via `seedrandom`; unit test asserts identical output on repeated runs over the same graph | core |
| Community pass cost/memory at ≥1M entities | Medium | clustering is over the entity graph (≪ chunks); stage is best-effort + flag-gated; a `#### Concurrency tests`-adjacent scale note; measure community count, do not assume | core |
| Flag left on in a hot path could slow ingest | Low | default OFF (byte-identical ingest when off, mirroring `THEORAG_GRAPH_EXTRACTION`); best-effort so a slow pass never blocks | core |

## Unresolved Questions

- Q1 — At what entity-count does in-process Louvain exceed a reasonable time/memory budget? (measured in the integration test's scale note; a hard cap is out of M0 scope — M0 proves correctness, not a scale ceiling.)
- Q2 — Should isolated entities (no edges) form singleton communities? Decision: NO for M0 (they carry no relational signal); revisit if M2 eval shows a gap. (resolved at plan time — documented in D3.)
- Q3 — Does the `.detailed().dendrogram` level ordering match our "level 0 = coarsest" convention? Verified in the community-detection unit test before committing the data model. (resolved by test.)

## Dependency Graph

```
Phase 0 (schema + migration) ──▶ Phase 1 (community store port) ──▶ Phase 3 (stage wiring)
                                          ▲                                │
Phase 2 (detection domain) ───────────────┘                                ▼
   (pure, no DB — parallel with Phase 1)                        Final Phase (integration validation)
```

Phase 0 blocks Phase 1 (store needs the table). Phase 2 (pure clustering) can run in parallel with Phase 1. Phase 3 needs both. Final phase needs all.

---

## Phase 0: Schema + migration

**Objective:** Add `graph_communities` + `graph_community_members` tables mirroring the M19 scoping/idempotency idioms.

### T0.1 — Add community tables to `schema.ts` + generate migration 0019

#### Objective
Define `graph_communities` (id, workspace_id, collection_id, community_key, level, parent_key, size, source_chunk_ids[], nullable embedding) and `graph_community_members` (community ↔ entity), then generate the drizzle migration.

#### Why this step (action + reasoning)
1. **What this step does** — add two `pgTable` definitions after `schema.ts:420` and run `drizzle-kit generate` to emit `0019_*.sql` + snapshot + journal entry.
2. **Why it is necessary now** — every downstream module (store, stage) writes to these tables; the schema is the source of truth (drizzle `push`, per Baseline Context area 7 / blueprint Corner 3). Must exist before the store (Phase 1).

#### Evidence
`schema.ts:358-420` (the `graph_entities`/`graph_edges` block to mirror), `0018_graph_store.sql` (idempotency/index style), the M0 blueprint at `knowledge-base/discoveries/blueprints/graphrag-v5-m0-community-detection-blueprint.md` (drizzle push; next migration 0019).

#### Files to edit
```
packages/core/src/infrastructure/db/schema.ts — add graph_communities + graph_community_members pgTables + row types
packages/core/src/infrastructure/db/migrations/0019_*.sql (NEW, generated) — drizzle-kit generate output
packages/core/tests/integration/_helpers/db.ts — add both tables to truncateAll cascade (before graph_entities)
```

#### Deep file dependency analysis
- `schema.ts` (Baseline row) — add tables; existing exports untouched. Downstream: the store (Phase 1) imports the row types.
- `_helpers/db.ts:34` `truncateAll` — must truncate `graph_community_members, graph_communities` BEFORE `graph_entities` (FK order). Downstream: every integration test.

#### Deep Dives
- **Data structures:** `graph_communities { id text PK, workspace_id text NOT NULL DEFAULT 'default' FK→workspaces cascade, collection_id text NOT NULL, community_key text NOT NULL, level integer NOT NULL, parent_key text NULL, size integer NOT NULL DEFAULT 0, source_chunk_ids text[] NOT NULL DEFAULT ARRAY[]::text[], summary text NULL, embedding vector(1536) NULL, created_at timestamptz DEFAULT now() }`. `graph_community_members { community_id text FK→graph_communities cascade, entity_id text FK→graph_entities cascade, workspace_id, collection_id, PRIMARY KEY(community_id, entity_id) }`.
- **Indexes:** `UNIQUE (workspace_id, collection_id, level, community_key)` = `graph_communities_scope_key`; `INDEX (workspace_id)`; member `INDEX (workspace_id, entity_id)`.
- **Invariants:** workspace_id FK cascade (Model-B); `summary`/`embedding` nullable (M1 fills them — this is why they exist now, so M1 needs no migration).
- **Edge cases:** empty graph → zero rows (no error).

#### TDD
```
RED:     graph-communities schema isolation test (Phase 0 covered by T0.2 integration test — this task is schema-only; verified by the migration applying + the isolation test in T0.2)
GREEN:   add pgTables; run `pnpm --filter @usetheo/rag db:generate`
REFACTOR: None expected
VERIFY:  pnpm --filter @usetheo/rag db:generate && git status (0019 files present)
```

#### Concurrency tests

(none — single-threaded) — schema definition + migration generation is a build-time, single-threaded operation with no shared runtime state.

#### Acceptance Criteria
- [ ] `0019_*.sql` + `meta/0019_snapshot.json` + `_journal.json idx:19` generated.
- [ ] `truncateAll` truncates the two new tables in FK order.
- [ ] Pass: lint/typecheck on `schema.ts` + `db.ts`.
- [ ] Pass: size — `wc -l schema.ts db.ts` reports ≤ 500 lines on each file.

#### DoD
- [ ] `db:generate` clean; migration files committed.
- [ ] `pnpm --filter @usetheo/rag typecheck` green.

### T0.2 — Migration applies + isolation integration test

#### Objective
Prove the new tables apply via `db:push` and are workspace-isolated.

#### Why this step
1. **What this step does** — an integration test that pushes the schema, inserts communities in two workspaces, asserts cross-workspace reads are empty.
2. **Why it is necessary now** — Model-B isolation is an inviolable invariant (`theo-data/CLAUDE.md`); a table without an isolation test is a latent leak.

#### Evidence
`graph-store-isolation.integration.test.ts` (the pattern); the isolation pattern documented in `knowledge-base/discoveries/blueprints/graphrag-v5-m0-community-detection-blueprint.md`.

#### Files to edit
```
packages/core/tests/integration/graph-store/graph-communities.integration.test.ts (NEW) — isolation + idempotency
```

#### Deep Dives
- Uses `describeIntegration` + `setupCleanDb`; `seedWorkspaces()` before scoped writes; asserts `countByWorkspace`-style scoping returns only the caller's rows.

#### TDD
```
RED:     communities_are_isolated_by_workspace() — insert in ws A + ws B, read ws A → only A's communities
RED:     upsert_community_is_idempotent() — same community_key twice → one row, membership merged
GREEN:   (relies on T0.1 schema + T1.1 store)
REFACTOR: None expected
VERIFY:  THEORAG_PG_URI=... pnpm --filter @usetheo/rag test:integration graph-communities
```

#### Concurrency tests

(none — single-threaded) — this task is schema + isolation only; the concurrent-write race for community persistence is covered by T1.1's concurrent test.

#### Acceptance Criteria
- [ ] `graph-communities.integration.test.ts` passes 2/2 against a real pgvector DB via `pnpm --filter @usetheo/rag test:integration graph-communities`.
- [ ] `pnpm --filter @usetheo/rag test:coverage` reports ≥ 90% on `community-store.ts`; `pnpm --filter @usetheo/rag lint` reports 0 warnings.

#### DoD
- [ ] Integration test green; workspace isolation proven.

---

## Phase 1: Community store port

**Objective:** A `CommunityStore` that persists communities + membership idempotently, scoped.

### T1.1 — `community-store.ts` — persist communities + membership

#### Objective
`createCommunityStore(queryable)` with `replaceCommunities(scope, communities)` (idempotent replace per scope) using `unnest` + `ON CONFLICT`, and `countByWorkspace`.

#### Why this step (action + reasoning)
1. **What this step does** — a persistence port mirroring `graph-store.ts` (narrow `Queryable` DI seam, set-based inserts, workspace scoping).
2. **Why it is necessary now** — the detection domain (Phase 2) produces communities; the stage (Phase 3) needs a typed, tested write path. Separated from detection (SRP: clustering vs persistence).

#### Evidence
`graph-store.ts:49-160` (the port to mirror — `unnest`, `ON CONFLICT (workspace_id, collection_id, ...)`), `knowledge-base/discoveries/blueprints/graphrag-v5-m0-community-detection-blueprint.md`.

#### Files to edit
```
packages/core/src/domain/graph-store/community-store.ts (NEW) — CommunityStore port
packages/core/src/domain/graph-store/community-store.test.ts (NEW) — unit (mapping with a fake Queryable)
packages/core/src/domain/graph-store/index.ts — export createCommunityStore + types
```

#### Deep file dependency analysis
- `community-store.ts` (NEW) — takes `Queryable = Pick<Pool|PoolClient,'query'>` (same seam as `graph-store.ts:58`). Downstream: the stage (Phase 3) + integration test (T0.2).
- `index.ts` (Baseline row) — add exports; existing untouched.

#### Deep Dives
- **Signature:** `interface CommunityStore { replaceCommunities(scope: GraphScope, communities: readonly CommunityInput[]): Promise<number>; countByWorkspace(workspaceId: string): Promise<{ communities: number }>; }`. `CommunityInput { communityKey, level, parentKey?, memberEntityIds: string[], sourceChunkIds: string[], size }`.
- **replace semantics:** DELETE communities for scope then set-based INSERT (a "replace" fits batch recompute; simpler + correct vs per-row merge; the M4 DRIFT milestone revisits incremental).
- **Invariants:** all writes carry `scope.workspaceId`/`collectionId`; membership rows reference real entity ids.
- **Edge cases:** empty `communities` → deletes scope rows, inserts none (valid); typed `GraphStoreError` on DB failure (reuse the existing error, or a sibling `CommunityStoreError`).

#### Pseudo-code / Signatures
```pseudocode
replaceCommunities(scope, communities):
  BEGIN
    DELETE FROM graph_communities WHERE workspace_id=$ws AND collection_id=$col
    INSERT INTO graph_communities (id, workspace_id, collection_id, community_key, level, parent_key, size, source_chunk_ids)
      SELECT gen_random_uuid(), $ws, $col, k, lvl, parent, sz, chunks FROM unnest(...)
    INSERT INTO graph_community_members (community_id, entity_id, workspace_id, collection_id)
      SELECT c.id, m.entity_id, $ws, $col FROM ...
  COMMIT
  return communities.length
```

#### TDD
```
RED:     replace_communities_inserts_and_returns_count() — fake Queryable, assert SQL shape + count
RED:     replace_is_scoped_by_workspace_and_collection() — assert DELETE + INSERT carry scope params
RED:     db_failure_raises_typed_error() — broken Queryable → CommunityStoreError (negative case)
GREEN:   implement createCommunityStore
REFACTOR: extract the unnest-insert helper if shared with graph-store
VERIFY:  pnpm --filter @usetheo/rag test community-store
```

#### Concurrency tests

A concurrent test (integration, in `graph-communities.integration.test.ts`) fires two `replaceCommunities` calls in parallel via `Promise.all` on the SAME scope with disjoint community sets, and asserts the final state is exactly one caller's set — last-writer-wins within a single DELETE+INSERT transaction, never a mixed/partial state. Mirrors `graph-store-isolation.integration.test.ts:104-123`.

#### Acceptance Criteria
- [ ] `community-store.test.ts` passes 3/3 via `pnpm --filter @usetheo/rag test community-store`, plus the T0.2 integration idempotency/isolation green.
- [ ] `db_failure_raises_typed_error()` asserts exactly 1 `CommunityStoreError` is thrown on a rejecting Queryable (1 negative-case test green).
- [ ] Pass: coverage 100% on `community-store.ts` (critical path); lint clean; ≤ 500 lines.

#### DoD
- [ ] `CommunityStore` exported; unit + integration green.

---

## Phase 2: Detection domain (pure)

**Objective:** A pure `detectCommunities` producing hierarchical, deterministic communities with provenance.

### T2.1 — `community-detection.ts` — hierarchical Louvain + provenance rollup

#### Objective
`detectCommunities(graph: { entities, edges }, opts: { seed })` → `CommunityInput[]` using `graphology-communities-louvain` `.detailed()`, computing per-level communities, parent links, intra-community-edge chunk provenance, and size (entity count).

#### Why this step (action + reasoning)
1. **What this step does** — build a `graphology.UndirectedGraph` from entities/edges, run seeded Louvain `.detailed()`, pivot the dendrogram into hierarchical communities, and roll up provenance from intra-community edges.
2. **Why it is necessary now** — this is the core IP of M0 (the clustering + provenance the store persists and M1/M2 consume). Pure (no DB) so it is unit-testable and deterministic. Cited method: `cluster_graph.py:89-99` + `create_communities.py:117-155`.

#### Evidence
the MS method (cited): `references/graphrag/.../create_communities.py:117-155` (intra-community-edge provenance); `graphology-communities-louvain` docs.

#### Files to edit
```
packages/core/src/domain/graph-store/community-detection.ts (NEW) — pure clustering
packages/core/src/domain/graph-store/community-detection.test.ts (NEW) — deterministic unit tests
packages/core/src/domain/graph-store/index.ts — export detectCommunities + types
package.json (packages/core) — add graphology, graphology-communities-louvain, seedrandom
```

#### Deep file dependency analysis
- `community-detection.ts` (NEW) — pure function; input is the entity/edge graph (ids from the store), output `CommunityInput[]` fed to the store. Downstream: the stage (Phase 3).

#### Deep Dives
- **Algorithm:** build `UndirectedGraph`; add nodes (entity ids) + edges (weight); run `louvain.detailed(graph, { rng: seedrandom(String(seed)), resolution: 1.0 })`; read `.dendrogram` (array of `{node: community}` per level). For each level: group nodes by community → `memberEntityIds`; `communityKey = level + ':' + communityId`; `parentKey` from the coarser level's assignment of the same nodes (or null at top level). Provenance: for each community, the union of `edges[].sourceChunkIds` where both endpoints ∈ community (intra-community). `size = memberEntityIds.length`.
- **Invariants:** deterministic — same graph + seed → identical output (Q3/Drawback mitigation); every non-isolated entity in exactly one community per level; isolated entities excluded (D3).
- **Edge cases:** empty graph → `[]`; single node, no edges → `[]` (isolated); two disconnected clusters → two top-level communities (proves D3 keeps all components).

#### Pseudo-code / Signatures
```pseudocode
detectCommunities({entities, edges}, {seed}):
  g = new UndirectedGraph()
  for e in entities: g.addNode(e.id)
  for edge in edges: g.mergeEdge(edge.src, edge.dst, {weight: edge.weight})
  dendro = louvain.detailed(g, {rng: seedrandom(seed), resolution: 1.0}).dendrogram
  out = []
  for level, partition in dendro:
    byCommunity = groupBy(partition)               # community -> [entityId]
    for community, members in byCommunity:
      chunks = union(edge.sourceChunkIds for edge in edges if edge.src in members and edge.dst in members)
      out.push({communityKey: `${level}:${community}`, level, parentKey: parentOf(members, level-1),
                memberEntityIds: members, sourceChunkIds: sorted(unique(chunks)), size: members.length})
  return out

# Example
input: entities=[a,b,c,d], edges=[(a,b,ch1),(c,d,ch2)]  (two disconnected pairs)
output: [{key:'0:0', level:0, members:[a,b], sourceChunkIds:[ch1], size:2},
         {key:'0:1', level:0, members:[c,d], sourceChunkIds:[ch2], size:2}]
```

#### TDD
```
RED:     detects_two_communities_for_two_disconnected_clusters() — asserts 2 communities, correct membership
RED:     is_deterministic_across_runs() — same graph+seed twice → deep-equal output (determinism proof)
RED:     rolls_up_intra_community_edge_provenance() — community's sourceChunkIds = union of internal edges only
RED:     empty_graph_returns_empty() and isolated_entity_excluded() (edge cases)
RED:     builds_parent_links_across_levels() — a 2-level dendrogram → parentKey set correctly
GREEN:   implement detectCommunities with graphology-communities-louvain
REFACTOR: extract provenance rollup + parent-link helpers if long
VERIFY:  pnpm --filter @usetheo/rag test community-detection
```

#### Concurrency tests

(none — single-threaded) — `detectCommunities` is a pure function over an in-memory graph with no shared mutable state.

#### Acceptance Criteria
- [ ] `community-detection.test.ts` passes 6/6 via `pnpm --filter @usetheo/rag test community-detection`; `is_deterministic_across_runs()` asserts a deep-equal result on 2 repeat runs.
- [ ] `rolls_up_intra_community_edge_provenance()` asserts a community's `sourceChunkIds` equals the union of its intra-community edges only (1 test green).
- [ ] `pnpm --filter @usetheo/rag test:coverage` reports 100% on `community-detection.ts`; `pnpm --filter @usetheo/rag lint` 0 warnings; `wc -l` ≤ 500; complexity ≤ 10 per function.

#### DoD
- [ ] `detectCommunities` exported; deterministic; unit green.

---

## Phase 3: Ingest wiring (flag + metric)

**Objective:** A best-effort post-extraction stage behind `THEORAG_GRAPH_COMMUNITIES`, emitting a count metric.

### T3.1 — `communities-stage.ts` + worker flag wiring + metric

#### Objective
`communitiesStage(deps, target)` reads the scope's entities/edges, runs `detectCommunities`, persists via `CommunityStore`, and logs/counts `graph_communities_detected`. Wired in `worker.ts` behind `THEORAG_GRAPH_COMMUNITIES` (default off), best-effort.

#### Why this step (action + reasoning)
1. **What this step does** — orchestrate detection + persistence after `extractStage`, gated by a flag, injected at the worker composition root (mirroring `THEORAG_GRAPH_EXTRACTION`).
2. **Why it is necessary now** — this is the wiring triad: a production caller (worker) that runs the new behavior end-to-end + the runtime metric (community count). Without it M0 is dead code. Cited seam: `worker.ts:744-755`, `extract-stage.ts`.

#### Evidence
`packages/api/src/worker.ts:747-755` (the flag+inject pattern), `packages/core/src/domain/pipeline/stages/extract-stage.ts` (best-effort stage shape), `knowledge-base/discoveries/blueprints/graphrag-v5-m0-community-detection-blueprint.md` area 5.

#### Files to edit
```
packages/core/src/domain/pipeline/stages/communities-stage.ts (NEW) — best-effort orchestration
packages/core/src/domain/pipeline/index.ts — re-export communitiesStage
packages/api/src/worker.ts — read THEORAG_GRAPH_COMMUNITIES, inject the stage + store
packages/core/tests/integration/pipeline/communities-stage.integration.test.ts (NEW) — E2E stage
```

#### Deep file dependency analysis
- `communities-stage.ts` (NEW) — needs `{ detect, communityStore, pool }`; reads entities/edges for the scope, calls detect → store. Best-effort: catches + logs, never throws to the pipeline (mirrors `extract-stage.ts`). Downstream: `worker.ts`, pipeline barrel.
- `worker.ts` (Baseline row) — add `const graphCommunities = env['THEORAG_GRAPH_COMMUNITIES'] === 'true'`; when on, inject the stage after extraction. `THEORAG_GRAPH_EXTRACTION` path untouched (a community pass only makes sense when extraction ran → the flag doc notes it requires extraction on).

#### Deep Dives
- **Data flow:** after `extractStage` persists entities/edges, `communitiesStage` reads them back (a `SELECT` per scope), detects, replaces communities.
- **Metric:** `graph_communities_detected` — a counter/log line with the community count, observed non-zero in the integration test (wiring pillar c).
- **Invariants:** off by default → ingest byte-identical; best-effort → a detection failure logs + continues (does not fail ingest).
- **Edge cases:** no entities/edges (extraction off or empty doc) → zero communities, no error.

#### TDD
```
RED:     stage_detects_and_persists_communities_when_flag_on() — seed a 2-cluster graph, run stage, assert graph_communities rows + count metric non-zero
RED:     stage_is_best_effort_on_store_failure() — inject a failing store, assert stage swallows + logs, ingest continues (negative case)
RED:     stage_noop_when_no_edges() — empty graph → zero communities, no error
GREEN:   implement communitiesStage + wire worker flag
REFACTOR: None expected
VERIFY:  THEORAG_PG_URI=... pnpm --filter @usetheo/rag test:integration communities-stage
```

#### Concurrency tests

(none — single-threaded) — the stage runs serially per document in the worker; the concurrent-replace race for community persistence is covered by T1.1's concurrent test.

#### Acceptance Criteria
- [ ] Stage persists communities + emits `graph_communities_detected` non-zero (metric observed in integration workload, not just compiled).
- [ ] `stage_is_best_effort_on_store_failure()` asserts ingest completes (1 test green) when the community store rejects.
- [ ] with `THEORAG_GRAPH_COMMUNITIES` unset, `SELECT count(*) FROM graph_communities` returns 0 after ingest (asserted in `communities-stage.integration.test.ts`).
- [ ] `pnpm --filter @usetheo/rag test:coverage` reports ≥ 90% (100% on `communities-stage.ts`); `pnpm --filter @usetheo/rag lint` 0 warnings; `wc -l` ≤ 500.

#### DoD
- [ ] Stage wired in worker; integration E2E green; metric observed.

---

## Coverage Matrix

| # | Gap / Requirement (ROADMAP-v5 M0 DoD) | Task(s) | Resolution |
|---|---|---|---|
| 1 | `graph_communities` migration (idempotent, workspace-scoped, isolation test) | T0.1, T0.2 | schema.ts tables + 0019 + isolation integration test |
| 2 | `detectCommunities()` hierarchical Leiden/Louvain, deterministic, idempotent re-run | T2.1 | seeded Louvain `.detailed()`, determinism unit test |
| 3 | Community count reported as metric; a non-trivial-size correctness note (M0 proves correctness at scale-representative size, NOT a 1M ceiling — the entity graph is ≪ chunks, so a 1M-chunk ceiling is deferred to a later scale milestone) | T3.1, T2.1 | best-effort flag-gated stage + `graph_communities_detected` metric; `scale_note_clusters_a_larger_graph_and_stays_deterministic` (100-entity / 20-cluster deterministic <2s) in `community-detection.test.ts` |
| 4 | Dep passes `/deps-audit` (CVE + licence) OR minimal in-repo impl with unit tests | T2.1 | `graphology-communities-louvain` (MIT) via deps-audit |
| 5 | Provenance (intra-community-edge chunk rollup) | T2.1, T1.1 | provenance rollup in detection + persisted by store |
| 6 | Model-B isolation on the new tables | T0.2, T1.1 | isolation + concurrency integration tests |

**Coverage: 6/6 functional requirements covered (100%)**

> Note: the ROADMAP-v5 M0 DoD's "full gate chain green; `/review` = READY_TO_MERGE" is the cycle exit condition (enforced by the Final Phase + `/review`), not a functional coverage gap — so it is not a matrix row.

## Global Definition of Done

- [ ] All phases completed.
- [ ] All tests passing — `pnpm --filter @usetheo/rag test` + `test:integration` green.
- [ ] Zero type errors — `pnpm --filter @usetheo/rag typecheck`.
- [ ] Zero lint warnings — `pnpm --filter @usetheo/rag lint`.
- [ ] File-size budget respected (every changed file ≤ 500 lines).
- [ ] CHANGELOG.md updated under `[Unreleased] § Added`.
- [ ] Backward compatibility preserved (existing `GraphStore` + ingest unchanged when flag off).
- [ ] New deps pass `/deps-audit` (MIT, no CVE).
- [ ] **Runtime-metric proof** — `graph_communities_detected` observed non-zero in the communities-stage integration test.
- [ ] **Plan archived** after `/review` = READY_TO_MERGE AND PR merged.

## Failure scenarios (external I/O — Postgres)

| Dependency | Failure mode | How the test reproduces it | Expected behavior |
|---|---|---|---|
| `postgres` (community store write) | DB error during `replaceCommunities` | inject a `Queryable` that rejects (unit) / a broken pool (integration, per `graph-store-isolation.integration.test.ts:92-101`) | typed `CommunityStoreError` raised (unit); at the stage level (T3.1) the error is caught best-effort, logged, ingest continues — no partial community state (DELETE+INSERT is transactional) |
| `postgres` (community store write) | concurrent `replaceCommunities` on same scope | two parallel calls with disjoint sets (T1.1 concurrency test) | last-writer-wins within a transaction; never a mixed/partial state |
| `postgres` (stage read-back) | no entities/edges for scope (extraction off/empty) | seed a doc with no graph | zero communities, no error (best-effort noop) |

## Final Phase: Integration Validation (MANDATORY)

**Objective:** Prove the full M0 chain in a real workload.

### Execution
1. `pnpm --filter @usetheo/rag build && typecheck && lint` — all green.
2. `pnpm --filter @usetheo/rag test` — unit green (detection determinism, store mapping).
3. `THEORAG_PG_URI=postgres://therag:therag@127.0.0.1:5433/therag pnpm --filter @usetheo/rag test:integration` — graph-communities isolation + concurrency + communities-stage E2E green.
4. Observe `graph_communities_detected` non-zero in the stage integration test output (wiring pillar c).
5. `/code-quality` PASS (no dead code / symbol fabrication on the new modules).

### Done when
- All of the above green AND the metric observed AND `/review` = READY_TO_MERGE.
