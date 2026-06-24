---
slug: cache-layer
milestone_id: M9
created_at: 2026-06-24
goal: Add a multi-layer, multi-tenant caching layer (embedding + exact answer/retrieval + opt-in semantic) behind an injectable Cache port with epoch-based invalidation and fail-open — proven by green `pnpm -r test` incl. fail-open, invalidation-on-mutation, multi-tenant isolation, TTL, and semantic-cache faithfulness-gate tests.
---

# Plan: Caching layer (embedding / answer / semantic) for RaaS — M9

> **v1.1** (2026-06-24) — absorbs `/edge-case-plan`: EC-1 (worker-completion epoch bump is authoritative — T3.3), EC-2 (re-validate PG-cache hits, parse-fail → miss — T4.2/T6.1), EC-3 (canonicalize filter key order before hashing — T4.1) as MUST-FIX; EC-4 (clamp `saved_latency_ms` ≥ 0 — T4.2), EC-5 (model-in-key — T2.1), EC-6 (semantic namespace includes epoch — T5.1) as SHOULD-TEST; EC-7 (no in-flight dedup) documented in Drawbacks.
>
> **v1.0** (2026-06-24) — from blueprint `.claude/knowledge-base/discoveries/blueprints/cache-layer-blueprint.md` (SHIPPABLE_WITH_CAVEATS 89).

## Goal

Add a correctness-safe, multi-tenant caching layer that cuts RaaS cost + latency: an injectable `Cache` port (in-memory + Postgres-backed, selectable via `LOOPKNOWLEDGE_CACHE`) with **fail-open**; an **embedding cache** (content-hash keyed, transparent embedder decorator); an **exact answer + retrieval cache** keyed on `(workspace, collection, cache_epoch, normalized query, params)` and **invalidated by a collection epoch bumped on every mutation**; an **opt-in semantic cache** (OFF by default) gated by an M2 faithfulness-no-regression test; and M5 `cache_hit`/`saved_latency_ms` signals — proven by a green `pnpm -r test` including fail-open, invalidation-on-mutation, multi-tenant-isolation, TTL (injected clock), and semantic-cache faithfulness-gate tests.

## Context

ROADMAP.md § M9 promotes caching to a milestone for RaaS unit economics. The DISCOVER cycle produced `.claude/knowledge-base/discoveries/blueprints/cache-layer-blueprint.md` (SHIPPABLE_WITH_CAVEATS 89), which resolved: the `Cache` port surface (`get/set/delete` + `ns` namespace, fail-open invariant), the embedding-cache key (`sha256(model+content)`) wrapping the embedder, the exact answer-cache key tuple incl. a collection `cache_epoch`, the epoch-bump invalidation (a looprag-original design — no peer does epoch; they file-hash-delete or TTL) + its exact in-repo mutation sites, the OFF-by-default semantic cache + its M2 faithfulness gate (also novel — no peer caches answers by similarity), per-tenant key isolation, and the M5 hit/miss + savings signals. Postgres is the shared backend (zero new dep — `pg`/pg-boss already present); Redis is a documented future backend.

Decisions resolved upstream (blueprint ADRs D1–D4, re-expressed as this plan's ADRs):
- **cache-port** — 3-method async `Cache` port + `ns`, fail-open as an invariant (→ D1).
- **epoch-invalidation** — collection `cache_epoch` in the answer key, bumped on every mutation (→ D2).
- **semantic-off-by-default** — semantic cache OFF until M2 proves no faithfulness regression (→ D3).
- **pg-primary** — in-memory default + Postgres shared (zero new dep); Redis deferred (→ D4).

## Baseline Context

### Files that will be touched

| File | LoC today | Role |
|---|---|---|
| `packages/core/src/domain/caches/types.ts` (NEW) | 0 | `Cache` port + `CacheError` + clock type |
| `packages/core/src/domain/caches/types.test.ts` (NEW) | 0 | Port contract type tests |
| `packages/core/src/domain/caches/memory-cache.ts` (NEW) | 0 | In-memory impl (Map + TTL via injected clock + LRU bound) |
| `packages/core/src/domain/caches/memory-cache.test.ts` (NEW) | 0 | TTL/LRU/fail-open unit tests |
| `packages/core/src/domain/caches/noop-cache.ts` (NEW) | 0 | No-op cache for `LOOPKNOWLEDGE_CACHE=off` |
| `packages/core/src/domain/caches/noop-cache.test.ts` (NEW) | 0 | No-op always-miss test |
| `packages/core/src/domain/caches/caching-embedder.ts` (NEW) | 0 | `Embedder` decorator caching `embed`/`embedBatch` by `sha256(model+content)` |
| `packages/core/src/domain/caches/caching-embedder.test.ts` (NEW) | 0 | Hit/miss + provider/model passthrough tests |
| `packages/core/src/domain/caches/answer-cache.ts` (NEW) | 0 | Pure key-builder + lookup/store helpers for answer + retrieval caches (sha256 canonical tuple, conservative normalization) |
| `packages/core/src/domain/caches/answer-cache.test.ts` (NEW) | 0 | Key determinism + normalization + epoch-in-key + tenant-prefix tests |
| `packages/core/src/domain/caches/semantic-cache.ts` (NEW) | 0 | Opt-in similarity lookup (cosine ≥ threshold) over a namespace; OFF unless enabled |
| `packages/core/src/domain/caches/semantic-cache.test.ts` (NEW) | 0 | Threshold hit/miss + off-by-default tests |
| `packages/core/src/domain/caches/index.ts` (NEW) | 0 | Barrel for `looprag/caches` |
| `packages/core/package.json` | ~60 | Add the `./caches` export subpath |
| `packages/core/src/infrastructure/db/schema.ts` | ~300 | Add `cache_epoch integer not null default 0` to `collections` (line 111) |
| `packages/core/src/infrastructure/db/migrations/0008_*.sql` (NEW) | 0 | Drizzle migration adding `cache_epoch` |
| `packages/api/src/server/store/cache-store-pg.ts` (NEW) | 0 | Postgres-backed `Cache` impl (`cache_entries` table) |
| `packages/api/src/server/store/cache-store-pg.test.ts` (NEW) | 0 | PG impl unit tests (mock pool) |
| `packages/api/src/server/providers/cache-selection.ts` (NEW) | 0 | `resolveCache({explicit?, pool?, env?})` mirroring `analytics-selection.ts:30` |
| `packages/api/src/server/providers/cache-selection.test.ts` (NEW) | 0 | Selection rule tests (off/memory/postgres/explicit) |
| `packages/api/src/server/store/analytics-sink.ts` | ~95 | Add `cache_hit`/`saved_latency_ms` to `QueryEvent` (line 16) |
| `packages/api/src/server/handlers/answers.ts` | ~200 | Answer-cache lookup/store around `pipeline.answer` (line 136) + emit `cache_hit` (line 149) |
| `packages/api/src/server/handlers/retrievals.ts` | ~200 | Retrieval-cache lookup/store around `pipeline.query` + emit `cache_hit` (line 189) |
| `packages/api/src/server/handlers/documents.ts` | ~700 | Bump collection `cache_epoch` on ingest (line 250) + delete (line 568) + re-ingest (line 687) |
| `packages/api/src/server/handlers/collections.ts` | ~200 | Bump epoch on collection update/delete |
| `packages/api/src/server/store/collections-store.ts` + `collections-store-pg.ts` | exists | Add `bumpCacheEpoch(workspaceId, collectionId)` + expose `cache_epoch` on get |
| `packages/api/src/server/app.ts` | ~490 | Resolve cache; wrap embedder with `createCachingEmbedder`; thread cache into handlers (buildPipelineDeps line 275, createApp line 455) |
| `packages/core/tests/integration/caches/*` (NEW) | 0 | Invalidation-on-mutation, multi-tenant isolation, fail-open, semantic-gate integration tests |

### Reference (read-only) — verified

| Reference | path:line | Proves |
|---|---|---|
| Cache lifecycle (TTL+LRU+invalidate) | `.claude/knowledge-base/references/r2r/py/core/providers/database/prompts_handler.py:31` | `Cache[T]` get/set/invalidate/clear + `_evict_lru` |
| KV multi-backend + namespace | `.claude/knowledge-base/references/llama-index/llama-index-core/llama_index/core/storage/kvstore/types.py:15` | `put/get/delete` + `collection` namespacing |
| Embedding cache hit/miss split | `.claude/knowledge-base/references/llama-index/llama-index-core/llama_index/core/base/embeddings/base.py:157` | cache miss → API call only for misses |
| Tenant-scoped relational cache | `.claude/knowledge-base/references/anythingllm/server/prisma/schema.prisma:224` | `cache_data.belongsTo` + `expiresAt` |
| Selection helper to mirror | `packages/api/src/server/providers/analytics-selection.ts:30` | explicit→env→pool→default resolution |
| Embedder port to decorate | `packages/core/src/domain/embedders/types.ts:34` | `provider`/`model`/`embed`/`embedBatch` shape |

### Current callers / dependents — verified

- `pipeline.answer` is invoked at `packages/api/src/server/handlers/answers.ts:136`; analytics emitted at `answers.ts:149` via `recordAnalyticsSafe`.
- `pipeline.query` is invoked in `packages/api/src/server/handlers/retrievals.ts`; analytics emitted at `retrievals.ts:189`.
- `embedder.embed` (query) is called at `packages/core/src/domain/retrievers/vector-retriever.ts:101`; the embedder is built in `buildPipelineDeps` at `packages/api/src/server/app.ts:280` via `selectEmbedder`.
- `QueryEvent` is defined at `packages/api/src/server/store/analytics-sink.ts:16`; `recordAnalyticsSafe` at `analytics-sink.ts:69`.
- `collections` table is defined at `packages/core/src/infrastructure/db/schema.ts:111`.

### Domain glossary

| Term | Definition |
|---|---|
| `cache_epoch` | Monotonic integer per collection; included in the answer-cache key; bumped on every corpus mutation so all prior cached answers for that collection become unreachable atomically. |
| fail-open | A cache backend error never breaks the request: `get` returns `undefined` (miss), `set`/`delete` swallow + log. |
| `ns` (namespace) | Workspace-prefixed key namespace ensuring multi-tenant isolation (`{workspace_id}:{kind}:{collection_id}`). |
| embedding cache | A transparent `Embedder` decorator keyed `sha256(model+content)`; content-hash means it needs NO invalidation. |
| semantic cache | OFF-by-default similarity lookup: reuse a cached answer when a new query's embedding is cosine ≥ threshold to a cached query in the same namespace. |

### Architecture boundaries affected

- New domain port `caches/` (DIP), mirroring `embedders/`. In-memory + decorator impls live in core; the Postgres impl + selection helper live in the API composition layer (per `.claude/rules/architecture.md` — domain defines the interface, infrastructure implements it).
- The answer/retrieval cache orchestration lives in the API handlers (like M5 analytics), keeping the core pipeline pure. The embedding cache is a transparent core decorator.

## Prior Art & Related Work

- Internal blueprint `.claude/knowledge-base/discoveries/blueprints/cache-layer-blueprint.md` (the design source; 4 corners + 4 ADRs + cross-cutting comparison).
- Peer prior art: `r2r` `Cache[T]` (TTL+LRU), `llama-index` `BaseKVStore` (multi-backend + namespace) + embedding cache, `anythingllm` tenant-scoped `cache_data`. **Honest negative findings (blueprint Corner 4):** NO peer ships epoch-invalidation (they TTL/file-delete) and NO peer ships a semantic answer-cache — D2 + D3 are looprag-original.
- In-repo precedent: the M5 analytics selection-helper + no-op-default pattern (`providers/analytics-selection.ts`) and the M7 provider-decorator pattern are the structural templates this plan mirrors.

## ADRs

### D1 — `Cache` port: get/set/delete + `ns`, fail-open as an invariant

**Decision:** a 3-method async `Cache` port (`get`/`set`/`delete`) taking a `ns` namespace; `get` returns `undefined` on miss OR backend error; `set`/`delete` swallow backend errors (log once). Lives at `packages/core/src/domain/caches/` mirroring `embedders/`.

**Rationale:** union of `BaseKVStore` namespacing + `Cache[T]` lifecycle, minus unused methods (KISS/YAGNI). Fail-open is what makes a cache safe on the hot path (`.claude/rules/architecture.md` resilience).

**Alternatives considered:** (a) expose `has`/`get_all` (rejected — YAGNI); (b) throw on backend error (rejected — a Redis/PG hiccup would break every request, violating fail-open); (c) place the port in the API layer (rejected — core use cases + the embedder decorator need it → domain port per DIP).

### D2 — Invalidation by collection `cache_epoch` bump (not TTL, not delete)

**Decision:** add `cache_epoch integer not null default 0` to `collections`; include it in the answer/retrieval cache key; bump it on every corpus mutation (document ingest/delete/re-ingest, collection update/delete). Embedding cache (content-hash) needs no invalidation.

**Rationale:** M9's #1 risk is stale answers. TTL leaves a race window; file-hash delete (anythingllm) only handles single-file removal. An epoch in the key makes all prior answers for a collection unreachable atomically, coherent in the shared store, no scan. No peer does this — deliberate correctness improvement.

**Alternatives considered:** (a) TTL-only (rejected — serves stale answers within the window, breaks the M0/M2 thesis); (b) explicit per-key delete on mutation (rejected — requires tracking all dependent keys, O(n) + race-prone); (c) full cache flush on any write (rejected — discards unrelated collections' hits).

### D3 — Semantic cache OFF by default, gated by an M2 faithfulness-no-regression test

**Decision:** the semantic cache ships `LOOPKNOWLEDGE_SEMANTIC_CACHE=off`; the exact + embedding caches ship ON (correctness-neutral). A committed M2 eval test asserts enabling the semantic cache does NOT drop faithfulness below a documented threshold.

**Rationale:** similarity ≠ identity — an always-on semantic cache could serve subtly-wrong answers, contradicting M0/M2. Exact (key match) + embedding (deterministic hash) caches carry no such risk. No peer caches answers by similarity — shipping it gated is the conservative path.

**Alternatives considered:** (a) semantic on-by-default (rejected — unproven correctness, documented M9 risk #2); (b) drop semantic entirely (rejected — explicit M9 DoD; ship gated so operators opt in with evidence); (c) static threshold, no M2 check (rejected — a threshold without a faithfulness measurement is a guess).

### D4 — In-memory default + Postgres shared (zero new dep); Redis deferred

**Decision:** V1 ships an in-memory `Cache` (default) + a Postgres-backed `Cache` (`cache_entries` table, reuses existing `pg`), selected by `LOOPKNOWLEDGE_CACHE=off|memory|postgres`. Redis is documented future, not added.

**Rationale:** Rule 9 / YAGNI / M9 risk #4 — looprag already runs Postgres, so the shared case needs zero new dep; Redis would be an unrequested dependency. anythingllm proves a relational tenant-scoped cache table works.

**Alternatives considered:** (a) Redis-first (rejected — new dep + infra for a case PG already covers); (b) in-memory only (rejected — no cross-instance sharing for multi-node RaaS); (c) build PG + Redis both in V1 (rejected — YAGNI).

## Dependencies

### New — to be introduced

| Package | Version | Ecosystem | Rule 9 rationale | Why |
|---|---|---|---|---|
| (none) | — | — | The in-memory impl is a `Map` + injected clock (r2r proves ~10 LoC); the shared impl reuses the existing `pg` dependency (pg-boss/pgvector already declared). Redis (`ioredis`) evaluated + DEFERRED — Postgres covers the shared case with zero new dep. | Zero new runtime dependency. |

### Existing — use as-is

| Package | Version | Ecosystem | Why |
|---|---|---|---|
| `pg` | (existing) | npm | Postgres-backed shared cache + the `cache_epoch` column live on the existing pool. |
| `drizzle-orm` | (existing) | npm | The `cache_epoch` schema change + migration use the existing ORM. |

## Dependency Graph

```
Phase 1 (Cache port + memory + noop + selection)  ─┐
        ↓                                           │
Phase 2 (embedding cache decorator + wire) ─────────┤ (Phase 2 needs the port)
        ↓                                           │
Phase 3 (cache_epoch column + migration + bump) ────┤ (independent of P2; needs P1 for nothing — schema only)
        ↓                                           │
Phase 4 (answer + retrieval cache + M5 signals) ────┤ (needs P1 port + P3 epoch)
        ↓                                           │
Phase 5 (opt-in semantic cache + M2 gate) ──────────┤ (needs P4 answer-cache + P1 port)
        ↓                                           │
Phase 6 (Postgres-backed Cache impl + selection) ───┤ (needs P1 port; selection from P1 extended)
        ↓                                           │
Phase 7 (Integration Validation) ───────────────────┘ (needs all)
```

Phase 1 blocks all. Phases 2 and 3 are parallelizable. Phase 4 needs 1+3. Phase 5 needs 4. Phase 6 needs 1. Phase 7 needs all.

## Phase 1 — Cache port + in-memory + no-op + selection

### T1.1 — `Cache` port + `CacheError` + clock

#### Why this step
The port is the DIP seam every other phase depends on; defining it first lets the decorator, handlers, and backends code against a stable interface. Reasoning: mirrors `embedders/types.ts` so the codebase stays idiomatic; fail-open is encoded in the doc-contract so impls cannot diverge.

#### Files to edit
- `packages/core/src/domain/caches/types.ts` (NEW), `types.test.ts` (NEW), `index.ts` (NEW), `packages/core/package.json` (add `./caches` export).

#### Deep file dependency analysis
No runtime deps. `index.ts` re-exports; `package.json` subpath mirrors `./embedders`. Consumers: every later phase.

#### TDD
RED: `test_cache_port_shape` — a hand-rolled `Cache` with `get/set/delete` type-checks against the interface; `CacheError` extends `Error` with `name==='CacheError'`. GREEN: define the interface + error. REFACTOR: extract a `Clock` type (`() => number`) for TTL injection.

#### Concurrency tests
(none — single-threaded) — a type/interface definition has no runtime behavior.

#### Acceptance criteria
- `import type { Cache } from 'looprag/caches'` resolves; `assert` a stub impl satisfies it; `expect(new CacheError('x').name).equals('CacheError')`.

#### DoD
`pnpm --filter looprag typecheck` Done; `test_cache_port_shape` green.

### T1.2 — In-memory cache (Map + TTL via injected clock + LRU bound)

#### Why this step
The default backend; deterministic TTL needs an injected clock (per `.claude/rules/testing.md` — no real time in unit tests). Reasoning: r2r proves TTL+LRU is ~10 LoC; injecting the clock makes expiry assertions deterministic.

#### Files to edit
- `packages/core/src/domain/caches/memory-cache.ts` (NEW), `memory-cache.test.ts` (NEW), `index.ts`.

#### Deep file dependency analysis
Depends on T1.1 types. A `Map<string, {value, expiresAt}>` keyed `${ns}:${key}`; LRU via insertion-order eviction when size > bound.

#### TDD
RED: `test_memory_cache_get_returns_set_value`, `test_memory_cache_ttl_expires_with_injected_clock` (advance clock past ttl → miss), `test_memory_cache_lru_evicts_oldest_over_bound`, `test_memory_cache_get_is_fail_open` (a value that throws on access path → undefined, never throws). GREEN: implement. REFACTOR: extract `_isExpired(entry, now)` mirroring r2r `_clean_expired` (`prompts_handler.py:92`).

#### Concurrency tests
`test_memory_cache_concurrent_set_get_no_corruption` — a **concurrent test** (`Promise.all` of N interleaved set/get on distinct keys) asserts each key yields its own value; Map ops are synchronous in Node's single thread, so the **concurrent test** documents that no `await` interleaves a partial write.

#### Acceptance criteria
- TTL expiry, LRU eviction, fail-open all asserted with an injected clock; `expect` exact values.

#### DoD
`pnpm --filter looprag test` green for memory-cache; typecheck Done.

### T1.3 — No-op cache + `resolveCache` selection helper

#### Why this step
`LOOPKNOWLEDGE_CACHE=off` must disable the whole layer (a DoD line); the selection helper is the composition seam mirroring analytics. Reasoning: a no-op cache (always miss / discard) lets every call site stay unconditional — no `if (cache)` branches scattered around.

#### Files to edit
- `packages/core/src/domain/caches/noop-cache.ts` (NEW) + test; `packages/api/src/server/providers/cache-selection.ts` (NEW) + test.

#### Deep file dependency analysis
`resolveCache({explicit?, pool?, env?})` mirrors `analytics-selection.ts:30`: explicit wins → `LOOPKNOWLEDGE_CACHE=off` → noop → `LOOPKNOWLEDGE_CACHE=postgres` (+pool) → PG impl (Phase 6, imported lazily / behind a factory arg to avoid a P1→P6 cycle) → default memory. For Phase 1 the postgres branch returns memory with a TODO until Phase 6 lands (documented; Phase 6 fills it).

#### TDD
RED: `test_noop_cache_always_misses` (get→undefined after set), `test_resolve_cache_off_returns_noop`, `test_resolve_cache_explicit_wins`, `test_resolve_cache_default_is_memory`. GREEN: implement. REFACTOR: share the env-read idiom.

#### Concurrency tests
(none — single-threaded) — pure selection + a stateless no-op.

#### Acceptance criteria
- Each selection branch asserted; `LOOPKNOWLEDGE_CACHE=off` → a cache whose `get` always returns `undefined`.

#### DoD
test green; typecheck Done; lint 0.

## Phase 2 — Embedding cache (transparent decorator)

### T2.1 — `createCachingEmbedder(inner, cache)` keyed `sha256(model+content)`

#### Why this step
Embedding is a per-query + per-ingest API cost; a content-hash cache cuts repeat embeds with zero correctness risk (same content ⇒ same vector). Reasoning: a decorator preserves the `Embedder` contract so it drops into `buildPipelineDeps` without touching the retriever; llama-index proves the hit/miss split (`base.py:157`).

#### Files to edit
- `packages/core/src/domain/caches/caching-embedder.ts` (NEW) + test; `index.ts`.

#### Deep file dependency analysis
Implements `Embedder` (`embedders/types.ts:34`): wraps `inner.embed`/`embedBatch`; `provider`/`model` passthrough; uses `node:crypto` `createHash('sha256')` (stdlib — Rule 9) over `${inner.model}\0${text}`. `embedBatch` checks each item, only calling `inner.embedBatch` for the misses (mirrors llama-index). Cache namespace `emb:${inner.model}`.

#### TDD
RED: `test_caching_embedder_returns_cached_vector_on_repeat` (second `embed` of same text does NOT call inner), `test_caching_embedder_batch_only_embeds_misses`, `test_caching_embedder_passes_through_provider_and_model`, `test_caching_embedder_fail_open_on_cache_error` (cache throws → still returns inner's vector), `test_caching_embedder_key_includes_model_not_just_text` (EC-5 — two embedders with different `model` for the same text → different cache entries; never serve a Cohere vector for an OpenAI query). GREEN: implement. REFACTOR: extract `_key(model, text)`.

#### Concurrency tests
`test_caching_embedder_concurrent_same_key_single_inner_call` — a best-effort **concurrent test**: two concurrent `embed` of the same uncached text MAY both miss (acceptable — same vector, no correctness impact); the **concurrent test** asserts BOTH return the correct vector (no in-flight dedup in V1; documented acceptable double-compute).

#### Acceptance criteria
- Repeat embed served from cache (inner call count asserted via a spy); batch embeds only misses; provider/model identical to inner; fail-open verified.

#### DoD
test green; typecheck Done.

### T2.2 — Wire the caching embedder into `buildPipelineDeps`

#### Why this step
The decorator is inert until composed; wrapping at the composition root makes every retrieval + ingest embed cached without changing call sites. Reasoning: `app.ts:280` is the single embedder construction point.

#### Files to edit
- `packages/api/src/server/app.ts` (buildPipelineDeps line 275-289).

#### Deep file dependency analysis
After `selectEmbedder`, wrap: `const embedder = cache ? createCachingEmbedder(base, cache) : base`. The resolved `cache` (from `resolveCache`) is threaded in. When `LOOPKNOWLEDGE_CACHE=off`, `cache` is the no-op → decorator is a transparent passthrough (every get misses) — so the wrap is always safe.

#### TDD
RED: `test_app_embedder_is_cached_when_cache_enabled` — an integration-style test injecting a spy embedder + memory cache asserts the second identical retrieval does not re-call the spy's embed. GREEN: wire. REFACTOR: none.

#### Concurrency tests
(none — single-threaded) — wiring only; concurrency covered by T2.1.

#### Acceptance criteria
- With cache enabled, two identical `/v1/retrievals` calls embed once; with `LOOPKNOWLEDGE_CACHE=off`, embed twice (no caching).

#### DoD
api test green; typecheck Done.

## Phase 3 — Collection cache-epoch column + invalidation bump

### T3.1 — Add `cache_epoch` column + Drizzle migration

#### Why this step
The epoch is the invalidation primitive (D2); it must exist on the collection row before the answer key can include it. Reasoning: a default `0` is backward-compatible (existing rows start at epoch 0).

#### Files to edit
- `packages/core/src/infrastructure/db/schema.ts` (collections, line 111); `packages/core/src/infrastructure/db/migrations/0008_*.sql` (NEW, generated via drizzle-kit).

#### Deep file dependency analysis
Add `cache_epoch: integer('cache_epoch').notNull().default(0)` to the `collections` pgTable. Generate the migration with the project's drizzle-kit command. Existing snapshots under `migrations/meta/` are appended by the generator.

#### TDD
RED: `test_collections_schema_has_cache_epoch` — a schema-introspection test asserts the column exists with default 0 (mirrors `query-events-schema.test.ts`). GREEN: add column + migration. REFACTOR: none.

#### Concurrency tests
(none — single-threaded) — schema definition.

#### Acceptance criteria
- Schema test asserts `cache_epoch` present, `notNull`, default 0; migration file generated + checked in.

#### DoD
`pnpm --filter looprag test` green; migration applies cleanly (verified in T7 integration against pgvector).

### T3.2 — `bumpCacheEpoch` repo method + expose epoch on `get`

#### Why this step
Mutations must atomically increment the epoch; the answer-cache must read it. Reasoning: an atomic `SET cache_epoch = cache_epoch + 1` is race-safe (DB does the increment) — no read-modify-write in app code.

#### Files to edit
- `packages/api/src/server/store/collections-store.ts` (interface) + `collections-store-pg.ts` (impl) + test.

#### Deep file dependency analysis
Add `bumpCacheEpoch(workspaceId, collectionId): Promise<void>` running `UPDATE collections SET cache_epoch = cache_epoch + 1 WHERE workspace_id=$1 AND id=$2`. Ensure the existing `get` returns `cache_epoch` (extend the row mapping).

#### TDD
RED: `test_bump_cache_epoch_increments_atomically` (mock pool asserts the `+ 1` SQL), `test_get_returns_cache_epoch`. GREEN: implement. REFACTOR: none.

#### Concurrency tests
`test_bump_cache_epoch_uses_atomic_increment` — asserts the SQL is `cache_epoch = cache_epoch + 1` (DB-side atomic), NOT a read-then-write in app code. This is the **atomic-counter invariant**: under two concurrent mutations both increments land without a lost update (a **concurrent test** in T3.3 exercises it end-to-end).

#### Acceptance criteria
- `bumpCacheEpoch` issues the atomic `+ 1` UPDATE; `get` exposes `cache_epoch`.

#### DoD
api test green; typecheck Done.

### T3.3 — Bump epoch at every mutation site

#### Why this step
Invalidation only works if EVERY corpus change bumps the epoch; missing one re-opens the stale-answer hazard (D2). Reasoning: the blueprint enumerated the sites — ingest, delete, re-ingest, collection update/delete.

#### Files to edit
- `packages/api/src/server/handlers/documents.ts` (ingest enqueue line 250, delete line 568, re-ingest line 687); `packages/api/src/server/handlers/collections.ts` (update/delete); **the pg-boss ingest WORKER** (completion site — the authoritative bump, EC-1).

#### Deep file dependency analysis
After each successful mutation, call `deps.collectionsRepo.bumpCacheEpoch(workspaceId, collectionId)`. Best-effort fail-soft: a bump failure logs but does NOT fail the mutation (the next mutation bumps; worst case a brief stale window — acceptable + logged). **EC-1: ingest is ASYNC (queued at line 250) — the AUTHORITATIVE bump is in the WORKER on ingest COMPLETION (after chunks are persisted), because only then is the new content queryable. The enqueue-side bump is defense-only (invalidates the now-changing collection immediately); the completion-bump guarantees the new corpus is reflected.** Sync mutations (delete, collection update/delete) bump in the handler.

#### TDD
RED: `test_document_ingest_worker_bumps_epoch_on_completion` (EC-1 — the worker, after persisting chunks, bumps), `test_document_delete_bumps_epoch`, `test_collection_update_bumps_epoch` (each asserts `bumpCacheEpoch` called with the right ids). GREEN: add the calls (worker completion + sync handlers). REFACTOR: a small `bumpEpochSafe(repo, ws, col, logger)` helper (fail-soft) to avoid duplication.

#### Concurrency tests
`test_concurrent_mutations_both_increment_epoch` — a **concurrent test** upholding the **atomic-counter invariant**: two concurrent ingests both call the atomic bump and the final epoch reflects both (relies on T3.2's DB-side `+ 1`, no lost update).

#### Acceptance criteria
- Every mutation site calls `bumpCacheEpoch`; failure is fail-soft (logged, mutation still succeeds).

#### DoD
api test green; typecheck Done; lint 0.

## Phase 4 — Exact answer + retrieval cache + M5 signals

### T4.1 — Answer-cache key builder + lookup/store helpers

#### Why this step
A deterministic, tenant-scoped, epoch-aware key is the heart of the exact cache; isolating it as a pure function makes it unit-testable without HTTP. Reasoning: peers use `sha256(canonical config)` — we extend it with the epoch + workspace prefix; conservative normalization (trim + whitespace-collapse, NO lowercase — EC-5) avoids collapsing distinct questions.

#### Files to edit
- `packages/core/src/domain/caches/answer-cache.ts` (NEW) + test; `index.ts`.

#### Deep file dependency analysis
`answerCacheKey({workspaceId, collectionId, epoch, query, top_k, strategy, rerank, recency_bias, filter, self_check, corrective})` → `ns = ${workspaceId}:ans:${collectionId}`, `key = sha256(stableStringify(canonical tuple incl. epoch + normalized query))`. **EC-3: `stableStringify` recursively SORTS object keys before serialization** so an equivalent `filter` (`{a,b}` vs `{b,a}`) hashes identically (`JSON.stringify` does NOT canonicalize key order → silent miss inflation). `normalizeQuery(q) = q.trim().replace(/\s+/g,' ')`. `top_k=0` (valid per R0.1 EC-19) + empty-but-trimmed query key deterministically. Retrieval variant `retrievalCacheKey(...)` with `ns = ${workspaceId}:ret:${collectionId}`. Uses `node:crypto` (stdlib).

#### TDD
RED: `test_answer_cache_key_is_deterministic` (same inputs → same key), `test_answer_cache_key_changes_with_epoch` (epoch bump → different key), `test_answer_cache_key_is_tenant_scoped` (different workspace → different ns), `test_normalize_query_trims_and_collapses_not_lowercase` (`'  A  B '`→`'A B'`, `'API'` stays upper), `test_answer_cache_key_is_filter_key_order_independent` (EC-3 — `{a:1,b:2}` and `{b:2,a:1}` → same key), `test_answer_cache_key_top_k_zero_is_deterministic`. GREEN: implement `stableStringify` (recursive key sort). REFACTOR: share normalization + stableStringify between answer + retrieval keys.

#### Concurrency tests
(none — single-threaded) — pure functions.

#### Acceptance criteria
- Determinism, epoch-sensitivity, tenant-scoping, conservative normalization all asserted with exact `equals`.

#### DoD
test green; typecheck Done.

### T4.2 — Answer + retrieval cache orchestration in handlers + M5 `cache_hit`

#### Why this step
Wires the cache into the request path where workspace + collection (with epoch) + full params live, and records the win. Reasoning: keeping orchestration in the handler (like M5 analytics) keeps the core pipeline pure; emitting `cache_hit`/`saved_latency_ms` makes the win measurable (a DoD line).

#### Files to edit
- `packages/api/src/server/store/analytics-sink.ts` (add `cache_hit`/`saved_latency_ms` to `QueryEvent` line 16); `packages/api/src/server/handlers/answers.ts` (around line 136 + emit line 149); `packages/api/src/server/handlers/retrievals.ts` (+ emit line 189); `packages/api/src/server/app.ts` (thread `cache` into handler deps).

#### Deep file dependency analysis
In `answers.ts`: build the key from the request + `collection.cache_epoch`; `const cached = await cache.get<{answer:Answer, baseline_ms:number}>(ns, key)`; on hit → **EC-2: re-validate via `AnswerSchema.parse(cached.answer)` inside the fail-open wrapper — a parse failure is treated as a MISS (fall through to live), never a throw** → record `cache_hit:true, saved_latency_ms` + return; on miss → run `pipeline.answer`, store `{answer, baseline_ms: liveLatency}`, record `cache_hit:false`. **EC-4: `saved_latency_ms = max(0, baseline_ms - hitLatency)`** (never negative). Identical shape in `retrievals.ts` for `ScoredChunk[]` (re-validate the array shape; parse-fail → miss). `cache` defaults to the no-op when disabled (every get misses → today's behavior preserved byte-for-byte).

#### TDD
RED: `test_answer_second_identical_request_is_cache_hit` (pipeline.answer called once across two identical requests; second records `cache_hit:true`), `test_answer_cache_miss_after_epoch_bump` (ingest between two asks → second is a miss), `test_retrieval_cache_hit`, `test_cache_off_never_hits` (`LOOPKNOWLEDGE_CACHE=off` → pipeline called twice), `test_cache_hit_with_bad_shape_falls_through_to_live` (EC-2 — a stored value failing `AnswerSchema.parse` → MISS not throw), `test_saved_latency_ms_is_nonnegative` (EC-4 — a slow hit records `0`, never negative). GREEN: implement. REFACTOR: extract a `withCache(cache, ns, key, ttl, compute, validate, onEvent)` helper shared by both handlers.

#### Concurrency tests
`test_concurrent_identical_asks_are_correct` — a **concurrent test**: two concurrent identical asks both return a correct Answer (one may miss + compute, one may hit, or both miss — acceptable; no stale/cross-tenant result). The **concurrent test** asserts no cross-request value bleed.

#### Failure-scenarios (external I/O — the cache backend)
`test_answer_succeeds_when_cache_get_throws` + `test_answer_succeeds_when_cache_set_throws` — a backend that throws on get/set still returns a correct live answer (fail-open at the orchestration layer, defense-in-depth over the port invariant).

#### Acceptance criteria
- Identical request served from cache; epoch bump invalidates; `LOOPKNOWLEDGE_CACHE=off` disables; `cache_hit`/`saved_latency_ms` recorded; fail-open on backend error.

#### DoD
api test green; typecheck Done; lint 0; CHANGELOG `[Unreleased]` updated.

## Phase 5 — Opt-in semantic cache + M2 faithfulness gate

### T5.1 — `semantic-cache.ts` (cosine ≥ threshold, OFF by default)

#### Why this step
The opt-in similarity layer is an explicit DoD item; isolating the similarity logic makes it testable + keeps it OFF unless enabled. Reasoning: similarity ≠ identity, so it ships OFF behind `LOOPKNOWLEDGE_SEMANTIC_CACHE` (D3).

#### Files to edit
- `packages/core/src/domain/caches/semantic-cache.ts` (NEW) + test; `index.ts`.

#### Deep file dependency analysis
`semanticLookup(cache, ns, queryVec, threshold)` scans the namespace's stored `(queryVec, answer)` entries (the in-memory backend exposes a namespace iterator; PG via a bounded recent-entries scan) and returns the answer whose cosine ≥ threshold (default 0.97), else undefined. **EC-6: `ns` MUST include the collection epoch (`${workspace}:sem:${collection}:${epoch}`) so an epoch bump makes prior semantic entries unreachable — same invalidation guarantee as the exact cache.** `cosine(a,b)` is a pure helper. Enabled only when `LOOPKNOWLEDGE_SEMANTIC_CACHE=on` (read in the selection/handler); OFF → the function is never called.

#### TDD
RED: `test_semantic_lookup_hits_above_threshold`, `test_semantic_lookup_misses_below_threshold`, `test_semantic_cache_off_by_default_never_called` (handler with default env never invokes semanticLookup), `test_cosine_identical_is_one`, `test_semantic_lookup_namespace_includes_epoch` (EC-6 — after an epoch bump, a prior semantic entry is unreachable). GREEN: implement. REFACTOR: extract `cosine`.

#### Concurrency tests
(none — single-threaded) — pure similarity scan over a snapshot.

#### Acceptance criteria
- Above-threshold hit, below-threshold miss, off-by-default, cosine correctness — all asserted.

#### DoD
test green; typecheck Done.

### T5.2 — M2 faithfulness-no-regression gate test

#### Why this step
The gate is the correctness contract that allows enabling the semantic cache (D3); without it, the feature is an unproven hazard. Reasoning: the M2 eval harness (`eval/evaluator.ts:80`) already scores faithfulness — we assert enabling the semantic cache does not drop it below a documented threshold on the fixture dataset.

#### Files to edit
- `packages/core/tests/integration/caches/semantic-faithfulness-gate.test.ts` (NEW).

#### Deep file dependency analysis
Runs the eval harness twice on the fixture dataset (`eval/run-fixtures.ts` pattern) — once with the semantic cache OFF, once ON (with a stub embedder/grader so it's deterministic + offline) — and asserts `faithfulness_on >= faithfulness_off - DELTA` (documented DELTA, e.g. 0.0 for the deterministic stub where identical queries must match). Documents that the real-provider gate runs via dogfood-run.

#### TDD
RED: `test_semantic_cache_does_not_regress_faithfulness` — fails if enabling the semantic cache drops fixture faithfulness beyond DELTA. GREEN: ensure the semantic threshold + key scoping make the deterministic fixture pass. REFACTOR: none.

#### Concurrency tests
(none — single-threaded) — sequential eval runs.

#### Failure-scenarios (external I/O — eval uses the grader/embedder ports)
Deterministic stubs (no network) — documented that real-provider regression is measured in dogfood-run, not this unit gate.

#### Acceptance criteria
- The gate test asserts no faithfulness regression beyond the documented DELTA with the semantic cache enabled on the fixture set.

#### DoD
integration test green; typecheck Done.

## Phase 6 — Postgres-backed shared Cache + selection

### T6.1 — `cache-store-pg.ts` (`cache_entries` table impl)

#### Why this step
Multi-node RaaS needs a shared cache; Postgres gives it with zero new dep (D4). Reasoning: anythingllm proves a relational tenant-scoped cache table; we add TTL via `expires_at` + lazy expiry on read.

#### Files to edit
- `packages/api/src/server/store/cache-store-pg.ts` (NEW) + test; a migration for `cache_entries` (extend T3.1's migration OR a new `0009_*.sql`).

#### Deep file dependency analysis
`cache_entries(workspace_id text, namespace text, key text, value jsonb, expires_at timestamptz, PRIMARY KEY(workspace_id, namespace, key))`. `get` → `SELECT value WHERE ... AND (expires_at IS NULL OR expires_at > now())`; expired/missing → `undefined`. `set` → `INSERT ... ON CONFLICT DO UPDATE`. `delete` → `DELETE`. ALL methods wrapped fail-open (catch → log → undefined/void). **EC-2: `jsonb` round-trips the value; the orchestration-layer re-validation in T4.2 (`AnswerSchema.parse` → miss-on-fail) is what guards a shape-mismatched read, so the PG impl returns the raw parsed `value` and never throws on a hit.** Implements the `Cache` port (T1.1).

#### TDD
RED (mock pool): `test_pg_cache_get_returns_unexpired_value`, `test_pg_cache_get_skips_expired`, `test_pg_cache_set_upserts`, `test_pg_cache_get_fail_open_on_pool_error` (pool throws → undefined), `test_pg_cache_roundtrips_jsonb_value` (EC-2 — a stored Answer round-trips through `jsonb` preserving the JSON-serializable fields). GREEN: implement. REFACTOR: share the row→value mapping.

#### Concurrency tests
`test_pg_cache_set_uses_upsert` — a **concurrent test** of the race-safe upsert: asserts `ON CONFLICT DO UPDATE` so two concurrent sets on the same key converge with no duplicate-key error.

#### Failure-scenarios (external I/O — Postgres)
`test_pg_cache_get_returns_undefined_when_pool_unreachable`, `test_pg_cache_set_swallows_pool_error` — a DB outage degrades to "no cache", never breaks the request.

#### Acceptance criteria
- get/set/delete correct; TTL via `expires_at`; upsert on conflict; fail-open on pool error.

#### DoD
api test green; typecheck Done.

### T6.2 — Wire PG impl into `resolveCache`

#### Why this step
Completes the `LOOPKNOWLEDGE_CACHE=postgres` branch left as a TODO in T1.3. Reasoning: closes the selection contract so the shared backend is reachable via config.

#### Files to edit
- `packages/api/src/server/providers/cache-selection.ts` + test.

#### Deep file dependency analysis
Fill the postgres branch: `LOOPKNOWLEDGE_CACHE=postgres` (+ pool) → `createPostgresCache(pool, logger)`. Default stays memory; `off` stays noop; explicit wins.

#### TDD
RED: `test_resolve_cache_postgres_returns_pg_impl` (env=postgres + pool → PG impl), `test_resolve_cache_postgres_without_pool_falls_back_to_memory`. GREEN: wire. REFACTOR: none.

#### Concurrency tests
(none — single-threaded) — pure selection.

#### Acceptance criteria
- postgres branch returns the PG impl when a pool is present; falls back to memory without a pool.

#### DoD
api test green; typecheck Done; lint 0.

## Phase 7 — Integration Validation

### T7.1 — End-to-end cache integration + gates

#### Why this step
The "eat your own cooking" gate: prove the layers compose correctly (invalidation, multi-tenant, fail-open, off-switch) against a real pgvector. Reasoning: unit tests mock; integration proves the epoch + PG cache + handlers compose.

#### Files to edit
- `packages/core/tests/integration/caches/cache-invalidation.test.ts` (NEW), `cache-multitenant.test.ts` (NEW), `cache-failopen.test.ts` (NEW).

#### Deep file dependency analysis
Env-gated (`LOOPKNOWLEDGE_PG_URI`) like existing integration tests. Scenarios: (1) ask → ingest (bumps epoch) → ask again returns a FRESH (uncached) answer; (2) workspace A's cached answer is NOT served to workspace B; (3) a deliberately-broken cache backend → requests still succeed; (4) `LOOPKNOWLEDGE_CACHE=off` → no caching.

#### Failure-scenarios chaos pass
A cache backend stubbed to throw on every get/set → the full `/v1/answers` + `/v1/retrievals` flow still returns correct results (fail-open end-to-end).

#### Concurrency tests
`test_concurrent_asks_after_mutation_never_stale` — a **concurrent test**: interleave a mutation with concurrent asks and assert no ask after the mutation's epoch bump returns a pre-mutation cached answer.

#### Acceptance criteria
- Invalidation-on-mutation, multi-tenant isolation, fail-open, off-switch all green; `pnpm -r test`/`typecheck`/`lint` green; `/deps-audit` PASS (0 new dep); CHANGELOG updated; `run_validation.py` exit 0.

#### DoD
Full chain green; `/code-quality` not FAIL_HARD/INVALID; CHANGELOG `[Unreleased]` has the M9 entry.

## Coverage Matrix

| DoD item (ROADMAP M9) | Task(s) |
|---|---|
| Injectable `Cache` port (DIP) + in-memory impl | T1.1, T1.2 |
| Shared impl (Postgres) selectable via config | T6.1, T6.2 |
| Per-tenant (workspace) key isolation | T4.1 (ns prefix), T7.1 (isolation test) |
| Fail-open | T1.2, T4.2, T6.1, T7.1 |
| Embedding cache (content-hash) + TTL + size bound | T1.2 (TTL/LRU), T2.1, T2.2 |
| Exact answer/retrieval cache keyed on request | T4.1, T4.2 |
| Invalidation on collection mutation (epoch) | T3.1, T3.2, T3.3 |
| Opt-in semantic cache, OFF by default | T5.1 |
| M2 faithfulness-no-regression gate | T5.2 |
| M5 cache hit/miss + saved-cost/latency | T4.2 |
| `LOOPKNOWLEDGE_CACHE=off` disables the layer | T1.3, T4.2 |
| `/deps-audit` PASS on new deps | T7.1 (0 new dep) |
| `pnpm -r test`/typecheck/lint green; CHANGELOG; `/review` READY_TO_MERGE | T7.1 |

**Coverage: 13/13 DoD items mapped (100%).**

## Failure scenarios

The cache backend is external I/O (in-memory is local, but the Postgres impl is a network dependency). Required scenarios:

| Dependency | Failure mode | Test reproduces it | Expected behavior |
|---|---|---|---|
| Cache backend (get) | throws / pool unreachable | T4.2 + T6.1 + T7.1 chaos pass | miss → live path; request succeeds |
| Cache backend (set) | throws / pool unreachable | T4.2 + T6.1 | swallow + log; request succeeds |
| Epoch bump | mutation bump fails | T3.3 | fail-soft; mutation still succeeds; next mutation bumps |
| Eval grader/embedder (semantic gate) | n/a (deterministic stubs offline) | T5.2 | real-provider regression measured via dogfood-run |

## Drawbacks & Risks

| Risk | Severity | Mitigation | Owner |
|---|---|---|---|
| Stale answer from a missed bump site | HIGH | Epoch in the key + bump at EVERY enumerated mutation site (T3.3) + an invalidation integration test (T7.1); enqueue-bump + completion-bump defense-in-depth | paulohenriquevn |
| Semantic cache serves a subtly-wrong answer | HIGH | OFF by default (D3) + tunable threshold + M2 faithfulness-gate test (T5.2) that must pass before enabling | paulohenriquevn |
| Multi-tenant key leakage | HIGH | Workspace-prefixed `ns` (T4.1) + a cross-tenant isolation test (T7.1) | paulohenriquevn |
| Embedding-cache memory growth | MEDIUM | LRU size bound + TTL (T1.2) | paulohenriquevn |
| PG cache table growth | MEDIUM | `expires_at` lazy expiry on read (T6.1); a sweep job is deferred (documented) | paulohenriquevn |
| Concurrent identical cold requests both compute (EC-7) | LOW | Correctness-neutral (same content ⇒ same vector/answer); in-flight single-flight dedup is OUT of V1 scope (YAGNI — steady-state hit rate makes cold races rare); accepted + documented (T2.1/T4.2 concurrency tests assert correctness, not single-compute) | paulohenriquevn |

## Unresolved Questions

(none — every decision is resolved at plan time: the port shape (D1), invalidation mechanism (D2), semantic-cache gating (D3), and backend choice (D4) are all locked by the blueprint; the only deferred items — Redis backend, a PG-cache sweep job, in-flight embed dedup — are explicitly out of V1 scope with documented rationale, not open questions.)

## Global Definition of Done

Per `.claude/rules/testing.md` + `.claude/rules/architecture.md` + ROADMAP M9 DoD: all 13 Coverage-Matrix items delivered; `pnpm -r test` + `typecheck` + `lint` green; `/deps-audit` PASS (0 new runtime dep); CHANGELOG `[Unreleased]` updated; fail-open + invalidation + multi-tenant + TTL + semantic-gate tests green; `/code-quality` ∉ {FAIL_HARD, INVALID}; `/review` = READY_TO_MERGE. File-size budget 500 LoC per changed file.

## Final Phase: Integration Validation

T7.1 is the integration gate — the plan is NOT complete until the full chain (test, typecheck, lint, coverage, failure-scenarios chaos pass, invalidation + multi-tenant + fail-open integration tests) passes green against a real pgvector. If integration fails or types break, the plan failed.
