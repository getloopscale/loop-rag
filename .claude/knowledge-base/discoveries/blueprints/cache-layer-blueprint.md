# Blueprint: Caching layer (embedding / answer / semantic) for RaaS — M9

**Slug:** `cache-layer` · **Owner:** paulohenriquevn · **Created:** 2026-06-24 · **Verdict target:** SHIPPABLE
**Source plan:** `.claude/knowledge-base/discoveries/plans/cache-layer-plan.md` (SHIPPABLE 100)

## Context

M9 adds a correctness-safe, multi-tenant caching layer to cut RaaS cost + latency. The dominant per-`ask` cost is LLM calls (generate at `packages/core/src/domain/pipeline/answer.ts:55`, M0 grader at `answer.ts:69`, M1 rewriter); query embedding happens at `packages/core/src/domain/retrievers/vector-retriever.ts:101`. Ports are wired at the composition root via selection helpers mirroring `packages/api/src/server/providers/analytics-selection.ts:30`. The #1 hazard is a stale answer after a corpus change — so invalidation (not TTL convenience) is the keystone. This blueprint resolves the `Cache` port shape, the key tuples, the epoch-bump invalidation + its exact in-repo call sites, the off-by-default semantic cache + its M2 gate, multi-tenant isolation, and the M5 observability hooks, citing three peers (`llama-index`, `r2r`, `anythingllm`) + one TTL idiom peer (`bullmq`).

## Objective

Give M9's `/to-plan` a citation-backed design for: (1) a `Cache` domain port + in-memory impl + Postgres-backed shared impl + selection helper + fail-open; (2) an embedding cache (content-hash key) wrapping the embedder; (3) an exact answer cache keyed on `(workspace, collection, epoch, normalized query, params)` invalidated by a collection epoch bumped on every mutation; (4) an OFF-by-default semantic cache gated by an M2 faithfulness-regression check; (5) per-tenant key isolation; (6) M5 hit/miss + savings signals.

## Coverage Corner 1 — Integration Tests

looprag co-locates unit tests beside source (`packages/core/src/domain/embedders/*.test.ts`) and keeps boundary tests under `packages/core/tests/integration/` (subdirs per concern: `embedders/`, `retrievers/`, `eval/`, `pipeline/`). Env-gated live tests follow the `LOOPKNOWLEDGE_*`-present pattern (e.g. the eval fixture runner). The peer pattern for deterministic cache tests is an in-memory backend + injected clock: `r2r`'s `Cache[T]` makes TTL testable because expiry is computed from `entry.created_at` against `datetime.now()` (`.claude/knowledge-base/references/r2r/py/core/providers/database/prompts_handler.py:55`) — looprag will inject a clock so TTL tests are deterministic (per `.claude/rules/testing.md` "inject a clock/RNG").

**Mandatory cache tests (per `.claude/rules/testing.md`):**
- **fail-open** — a backend that throws on `get`/`set` MUST fall through to the normal path and return the live result (negative-case test asserting the request still succeeds).
- **invalidation-on-mutation** — after an ingest/update/delete bumps the collection epoch, a previously-cached answer key MUST miss (the epoch is part of the key).
- **multi-tenant isolation** — workspace A's cached answer MUST NOT be served to workspace B (cross-tenant key miss).
- **TTL expiry** — with an injected clock advanced past TTL, the entry MUST be evicted (mirrors `.claude/knowledge-base/references/r2r/py/core/providers/database/prompts_handler.py:92-97` `_clean_expired`).
- **semantic-cache faithfulness gate** — enabling the semantic cache MUST NOT drop M2 faithfulness beyond the documented threshold (uses `packages/core/src/domain/eval/evaluator.ts:80`).

New integration dir: `packages/core/tests/integration/caches/`. Unit tests co-located at `packages/core/src/domain/caches/*.test.ts`.

## Coverage Corner 2 — Dependencies

**Primary shared backend = Postgres (ZERO new dependency).** looprag already depends on `pg`/pgvector (pg-boss worker), so a `cache_entries` table keyed by `(workspace_id, namespace, key)` with a `value jsonb` + `expires_at timestamptz` column gives a shared, per-tenant, TTL-capable cache with no new runtime dep — the strongest Rule-9/YAGNI outcome. anythingllm proves the shape: a relational `cache_data` table with `belongsTo` (tenant) + `expiresAt` columns (`.claude/knowledge-base/references/anythingllm/server/prisma/schema.prisma:224-230`).

**In-memory impl = ZERO new dependency** — a `Map` + `created_at` TTL + LRU bound, exactly as `r2r` implements in ~10 lines (`.claude/knowledge-base/references/r2r/py/core/providers/database/prompts_handler.py:31-110`: `_ttl`, `_evict_lru`, `_clean_expired`). This keeps single-node deployments dependency-free (matches the rerankers/embedders "stub/default needs nothing" pattern).

**Redis = OPTIONAL alternative, deferred.** `bullmq` demonstrates the Redis TTL idiom (`.claude/knowledge-base/references/bullmq/src/types/deduplication-options.ts` — `ttl` on a dedup key) and `llama-index` ships a `redis`-backed KVStore (`.claude/knowledge-base/references/llama-index/llama-index-integrations/storage/kvstore/llama-index-storage-kvstore-redis/llama_index/storage/kvstore/redis/base.py`). If adopted later, the client (`ioredis`, MIT) goes through `/deps-audit`; it is NOT required for V1 because Postgres already covers the shared case. **Decision: V1 ships in-memory + Postgres only; Redis is a documented future backend, no new dep now.**

## Coverage Corner 3 — Tools

**The `Cache` port (DIP, domain) — minimal surface from two peers.** `llama-index`'s `BaseKVStore` is the multi-backend abstraction: `put(key, val, collection)` / `get(key, collection)` / `delete(key, collection)` with a `collection` namespace (`.claude/knowledge-base/references/llama-index/llama-index-core/llama_index/core/storage/kvstore/types.py:15,51,69` + `DEFAULT_COLLECTION` at `:7`). `r2r`'s `Cache[T]` adds the lifecycle: `get`/`set`/`invalidate`/`clear` (`.claude/knowledge-base/references/r2r/py/core/providers/database/prompts_handler.py:46,63,75,79`). A clean facade-over-KV example is llama-index's `IngestionCache.get`/`put` delegating to the KV with a `collection` namespace (`.claude/knowledge-base/references/llama-index/llama-index-core/llama_index/core/ingestion/cache.py:27-41`). looprag's port (mirroring `packages/core/src/domain/embedders/types.ts:34`) will expose:

```
interface Cache {
  get<T>(ns: string, key: string): Promise<T | undefined>;   // miss/error → undefined (fail-open)
  set<T>(ns: string, key: string, val: T, ttlMs?: number): Promise<void>;
  delete(ns: string, key: string): Promise<void>;
}
```

- **`ns` (namespace) carries the workspace prefix** → multi-tenant isolation (Corner 4).
- **fail-open is a port invariant**: every method swallows backend errors (logs once) and `get` returns `undefined` so the caller proceeds to the live path. This is the resilience contract from `.claude/rules/architecture.md` (a cache error never breaks a request).

**Selection helper** mirrors `packages/api/src/server/providers/analytics-selection.ts:30`: `selectCache({explicit?, env?})` → explicit injection wins → `LOOPKNOWLEDGE_CACHE=off` returns a no-op cache → `LOOPKNOWLEDGE_CACHE=postgres` returns the PG impl → default in-memory. The no-op cache satisfies the `LOOPKNOWLEDGE_CACHE=off` DoD by making every `get` a miss + every `set` a discard.

**Observability (M5).** `QueryEvent` (`packages/api/src/server/store/analytics-sink.ts:15-32`) already carries `latency_ms` + tokens (privacy-first, no raw text). Extend it with `cache_hit: boolean` + `saved_latency_ms?: number` and emit at the existing `recordAnalyticsSafe` call sites: `packages/api/src/server/handlers/answers.ts:149` + `packages/api/src/server/handlers/retrievals.ts:189`. `saved_latency_ms` is the measured live-path baseline minus the cache-hit latency (recorded on the first miss, reused to estimate savings on hit).

## Coverage Corner 4 — Techniques

**(a) Keying.** Two key constructions, both deterministic:
- **Embedding cache:** `sha256(model + "\0" + content)` → vector. llama-index caches query + batch embeddings, separating hits from misses and only calling the API for misses (`.claude/knowledge-base/references/llama-index/llama-index-core/llama_index/core/base/embeddings/base.py:95,119,157`). looprag wraps `embedder.embed` (query, at `vector-retriever.ts:101`) + the ingest batch embed stage. Content-hash (not raw text) keeps keys bounded + avoids storing user text as a key.
- **Answer cache:** `sha256` of the canonical tuple `(workspace_id, collection_id, collection_epoch, normalized_query, strategy, top_k, rerank, recency_bias, filter)`. The hash-of-canonical-config idiom is llama-index's transformation hash `sha256(nodes_str + transform_string)` (`.claude/knowledge-base/references/llama-index/llama-index-core/llama_index/core/ingestion/pipeline.py:69`) + r2r's sorted-dict key. **Query normalization (conservative, EC-5):** trim + collapse internal whitespace ONLY — NO lowercasing (acronym/case-sensitive corpora would otherwise collide two distinct questions onto one cached answer).

**(b) Invalidation — the keystone (epoch bump).** No peer does epoch-bump: anythingllm DELETES a per-file vector cache by `uuidv5(filename)` on document removal (`.claude/knowledge-base/references/anythingllm/server/utils/files/index.js:175`) driven by `Document.removeDocuments` in `.claude/knowledge-base/references/anythingllm/server/utils/files/purgeDocument.js:20`, and r2r only offers manual `invalidate(key)`/`clear()` (`.claude/knowledge-base/references/r2r/py/core/providers/database/prompts_handler.py:75,79`); anythingllm's relational cache relies on `expiresAt` TTL (`.claude/knowledge-base/references/anythingllm/server/prisma/schema.prisma:230`). **Honest negative finding: none of the peers guarantees "a changed corpus never serves a stale answer" — they file-hash-delete or TTL-expire.** looprag's correctness-first design: each collection carries a monotonic `cache_epoch` integer; the answer-cache key INCLUDES the epoch; every corpus mutation BUMPS the epoch so all prior answer keys for that collection become unreachable instantly (no scan, no race). **Exact bump sites:** document ingest (`packages/api/src/server/handlers/documents.ts` + `packages/core/src/domain/pipeline/ingest.ts`), document delete (`documents.ts`), and collection update/delete (`packages/api/src/server/handlers/collections.ts`). Embedding-cache entries are content-hash keyed and need NO invalidation (same content ⇒ same vector).

**(c) Semantic cache — OFF by default + M2 gate.** **Honest negative finding: no peer ships a query→answer semantic cache.** anythingllm's `similarityThreshold` is a *retrieval* filter and llama-index's `SimilarityMode` (`.claude/knowledge-base/references/llama-index/llama-index-core/llama_index/core/base/embeddings/base.py`) is an *embedding-comparison* enum — neither is a cache. looprag's design (first-principles): when `LOOPKNOWLEDGE_SEMANTIC_CACHE=on`, embed the normalized query, look up the nearest cached query in the same `(workspace, collection, epoch)` namespace; if cosine ≥ a tunable threshold (default high, e.g. 0.97), reuse its answer. **Gate:** it ships OFF by default and may only be enabled after the M2 eval harness (`packages/core/src/domain/eval/evaluator.ts:80`, which scores `faithfulness` via the M0 grader) proves enabling it does NOT regress faithfulness/groundedness beyond a documented threshold. Similarity ≠ same question, so this is the riskiest layer — the gate is non-negotiable.

**(d) Multi-tenant isolation.** Every key namespace is prefixed with `workspace_id` (the `ns` arg of the port), exactly as anythingllm scopes `cache_data` by `belongsTo` (`.claude/knowledge-base/references/anythingllm/server/prisma/schema.prisma:228`) + llama-index namespaces by `collection`. A cross-tenant isolation test (Corner 1) proves workspace B never reads workspace A's entry.

## Cross-cutting Comparison

| Dimension | llama-index | r2r | anythingllm | looprag (M9 decision) |
|---|---|---|---|---|
| Port shape | `BaseKVStore` put/get/delete + `collection` | `Cache[T]` get/set/invalidate/clear | relational `cache_data` table | `Cache` get/set/delete + `ns` (fail-open) |
| Backends | in-mem + Redis + Postgres + … | in-mem (TTL+LRU) | Postgres (Prisma) | in-mem + **Postgres (zero new dep)**; Redis future |
| Embedding key | raw text | n/a | uuidv5(filename) | **sha256(model+content)** |
| Answer key | sha256(content+config) | sorted-dict | n/a | sha256(canonical tuple incl. **epoch**) |
| Invalidation | n/a | manual invalidate/clear | file-hash delete + TTL | **collection epoch bump (none of the peers do this)** |
| Semantic cache | ❌ (SimilarityMode is retrieval) | ❌ | ❌ (similarityThreshold is retrieval) | **opt-in + M2 faithfulness gate (novel)** |
| Multi-tenant | `collection` namespace | ❌ | `belongsTo` column | `workspace_id` key prefix |
| Fail-open | skip-if-None | implicit | n/a | **explicit port invariant** |

Two design points are looprag-original because the field has no prior art: the **epoch-bump invalidation** (peers tolerate staleness via TTL/file-delete) and the **M2-gated semantic cache** (no peer caches answers by similarity at all). Both are the M9 risk mitigations made concrete.

## ADRs

### D1 — `Cache` port: get/set/delete + namespace, fail-open as an invariant

**Decision:** a 3-method async `Cache` port with a `ns` namespace arg; `get` returns `undefined` on miss OR backend error; `set`/`delete` swallow backend errors (log once). Lives at `packages/core/src/domain/caches/` mirroring `embedders/`.

**Rationale:** the union of `BaseKVStore` (namespacing) + `Cache[T]` (lifecycle) minus async-duplication; fail-open is what makes a cache safe to add to the hot path (`.claude/rules/architecture.md` resilience). KISS — no `has`/`get_all`/`put_all` (YAGNI for V1).

**Alternatives considered:** (a) expose `has` + `get_all` (rejected — unused, YAGNI); (b) throw on backend error (rejected — violates fail-open, a Redis hiccup would break every request); (c) put the port in the API layer (rejected — the use cases in `core` need it, so it's a domain port per DIP).

### D2 — Invalidation by collection epoch bump (not TTL, not file-delete)

**Decision:** each collection has a monotonic `cache_epoch`; the answer-cache key includes it; every corpus mutation bumps it. Embedding cache (content-hash) needs no invalidation.

**Rationale:** M9's #1 risk is stale answers. TTL leaves a race window; file-hash delete (anythingllm) only handles single-file removal, not "any change to the corpus invalidates dependent answers". An epoch in the key makes all prior answers for a collection unreachable atomically, with no scan and no cross-node coherence problem (the epoch lives in the shared store). **No peer does this — it is a deliberate correctness improvement over the prior art.**

**Alternatives considered:** (a) TTL-only (rejected — serves stale answers within the window, breaks the M0/M2 thesis); (b) explicit key enumeration + delete on mutation (rejected — requires scanning/tracking all dependent keys, O(n) + race-prone); (c) flush the whole cache on any write (rejected — discards unrelated collections' hits).

### D3 — Semantic cache OFF by default, gated by M2 faithfulness regression

**Decision:** the semantic (similarity-threshold) cache ships `LOOPKNOWLEDGE_SEMANTIC_CACHE=off`; enabling it is allowed only after the M2 eval harness shows no faithfulness regression beyond a documented threshold; the exact + embedding caches ship ON (they are correctness-neutral).

**Rationale:** similarity ≠ identity — a "close" query can have a materially different answer, so an always-on semantic cache could serve subtly-wrong answers, contradicting M0/M2. The exact + embedding caches carry no such risk (exact key match / deterministic content hash), so they are safe-on. **No peer caches answers by similarity at all — shipping it gated is the conservative path.**

**Alternatives considered:** (a) semantic cache on-by-default (rejected — unproven correctness, the documented M9 risk #2); (b) drop the semantic cache entirely (rejected — it's an explicit M9 DoD; ship it gated so RaaS operators can opt in with evidence); (c) gate on a static threshold only, no M2 check (rejected — a threshold without a faithfulness measurement is a guess).

### D4 — Postgres-backed shared cache as primary (zero new dependency); Redis deferred

**Decision:** V1 ships an in-memory impl (default, single-node) + a Postgres-backed shared impl (`cache_entries` table, reuses existing `pg`). Redis is a documented future backend, not added now.

**Rationale:** Rule 9 / YAGNI / M9 risk #4 — looprag already runs Postgres, so the shared case needs zero new dep; adding Redis now would be a dependency nobody requested. anythingllm proves a relational tenant-scoped cache table works (`.claude/knowledge-base/references/anythingllm/server/prisma/schema.prisma:224-230`).

**Alternatives considered:** (a) Redis-first (rejected — new runtime dep + infra burden for a case Postgres already covers); (b) in-memory only (rejected — no cross-instance sharing for multi-node RaaS); (c) build both PG + Redis in V1 (rejected — YAGNI, ship the zero-dep path first).

## Recommendations

1. **Add `packages/core/src/domain/caches/`** — `types.ts` (`Cache` port + `CacheError`), `memory-cache.ts` (Map + TTL + LRU), `noop-cache.ts` (for `LOOPKNOWLEDGE_CACHE=off`); public barrel `looprag/caches`. (Corner 3, D1)
2. **Add a Postgres-backed `cache_entries`** impl in the API store layer (`(workspace_id, namespace, key)` PK, `value jsonb`, `expires_at`), selected by `LOOPKNOWLEDGE_CACHE=postgres`; mirror the store-triad pattern. (Corner 2, D4)
3. **Wrap the embedder** with a content-hash embedding cache at the query site (`vector-retriever.ts:101`) + the ingest batch stage; keys `sha256(model+content)`, TTL + size bound. (Corner 4a, D1)
4. **Add the exact answer cache** in the `ask` use case keyed on the canonical tuple incl. the collection epoch; conservative query normalization (trim + whitespace-collapse, no lowercase). (Corner 4a)
5. **Add a `cache_epoch` per collection** + bump it at every mutation site: `handlers/documents.ts`, `pipeline/ingest.ts`, `handlers/collections.ts`. Add an invalidation integration test. (Corner 4b, D2)
6. **Add the opt-in semantic cache** behind `LOOPKNOWLEDGE_SEMANTIC_CACHE=on`, namespaced by `(workspace, collection, epoch)`, with the M2 faithfulness-regression gate wired through `eval/evaluator.ts`. Ships OFF. (Corner 4c, D3)
7. **Extend `QueryEvent`** with `cache_hit` + `saved_latency_ms`; emit at `handlers/answers.ts:149` + `handlers/retrievals.ts:189`; document before/after p50/p95 + cost. (Corner 3)
8. **Tests** (Corner 1): fail-open, invalidation-on-mutation, multi-tenant isolation, TTL (injected clock), semantic-cache faithfulness gate — under `packages/core/tests/integration/caches/` + co-located unit tests.

### Blocked questions

None — all 7 research questions answered with resolving citations. Two honest negative findings recorded (no peer ships epoch-invalidation; no peer ships a semantic answer-cache), which is why D2 + D3 are looprag-original designs rather than borrowed patterns.
