# Plan: r4-api-chunks-elements — `GET /v1/documents/{id}/chunks` + `GET /v1/chunks/{id}` (read-only)

> **Version 1.0** — implements the chunks-read-only half of R4.1.7. Two GET endpoints expose chunks already persisted by the ingest pipeline (R4.1.3). Elements endpoints (`GET /v1/documents/{id}/elements`) are DEFERRED — the DB has no `elements` table; the lib's parsing pipeline does not persist element rows (elements are intermediate artifacts discarded after chunking). Elements require a schema migration + pipeline change — a separate slice. This plan is deliberately small (~4 tasks) to match the scope: two read-only handlers + one repository method + contract tests.

## Goal

> "Enable `@usetheo/rag-api` consumers to retrieve chunks for a document via `GET /v1/documents/{doc_id}/chunks` (paginated) and a single chunk via `GET /v1/chunks/{chunk_id}` so that the response body contains `ChunkSchema`-compliant records with `text`, `metadata`, `token_count`, and `page_number` fields, measured by `packages/api/tests/contract/chunks.contract.test.ts` returning GREEN with ≥ 8 assertions covering both endpoints + 404 + pagination."

## Context

R4.1.6 Webhooks shipped as `v0.0.0-rc.15` (2026-06-10). R4.1.7 is the last domain slice per `packages/api/ROADMAP.md § R4.1.7`. The `chunks` table is already populated by the R4.1.3 ingest pipeline; this slice merely READS from it.

### Scope adjustment from ROADMAP

ROADMAP § R4.1.7 declares both chunks AND elements endpoints. **This plan covers chunks only.** Elements are deferred because:
1. No `elements` table exists in `packages/rag/src/vectorstore/schema.ts` (0 matches for "elements" in the schema file)
2. The lib's parsing pipeline (`packages/rag/src/pipeline/stages/`) does not persist element rows — elements are intermediate parsing artifacts consumed by the chunker and then discarded
3. Adding an `elements` table requires a Drizzle migration + pipeline change (persist elements alongside chunks) — that is a SEPARATE lib-side slice, not an api-side read-only slice

The ROADMAP § R4.1.7 gate will be partially satisfied: chunks endpoints work; elements gate deferred.

### Project rules consulted (Step 0)

- `.claude/rules/architecture.md § 2 (DIP)` — handler depends on repository interface; concrete impl injected via `createApp`
- `.claude/rules/testing.md § 2 Pyramid` — contract tests with in-memory repo
- **Unbreakable Rule 11 (YAGNI)** — no filtering, no search, no sorting beyond `index` ASC (the table's natural order)
- **Unbreakable Rule 9** — reuse existing Drizzle + pg patterns from rc.10-15

## Baseline Context (deep review of current state)

### Files that will be touched

| File | LoC today | Last commit | Why it exists | Invariants |
|---|---|---|---|---|
| `packages/rag/src/vectorstore/schema.ts:175-195` | 251 | `76f27e1` | `chunks` table (id, document_id, collection_id, index, text, metadata, token_count, page_number, section_title, created_at) | NO modification — pure consumer |
| `packages/api/src/server/app.ts` | 233 | `99c12f1` | Composition root | Add `registerChunksRoutes(app, chunksRepo)` call; LoC budget ≤ 260 |
| `packages/api/src/server/handlers/chunks.ts` (NEW) | 0 | — | GET /v1/documents/{id}/chunks + GET /v1/chunks/{id} | ≤ 100 LoC |
| `packages/api/src/server/store/chunks-store.ts` (NEW) | 0 | — | `ChunksRepository` interface + in-memory impl | ≤ 120 LoC |
| `packages/api/src/server/store/chunks-store-pg.ts` (NEW) | 0 | — | Drizzle Postgres impl | ≤ 100 LoC |
| `packages/api/tests/contract/chunks.contract.test.ts` (NEW) | 0 | — | Contract tests | ≤ 150 LoC |

### Current callers / dependents

- **Symbol:** `chunks` table — consumed by `@usetheo/rag` pipeline (ingest writes rows); NOT yet consumed by any api handler
- **Symbol:** `ChunkSchema` — lib contract; consumed by retrievals handler (returns `ScoredChunkSchema` which embeds `ChunkSchema` fields)

### Domain glossary

- **chunk** — a segment of a document's text, stored in the `chunks` table with `index` (position within document), `text`, `metadata`, `token_count`, `page_number`
- **element** — a structured sub-document entity (title, table, figure, code block) with location coordinates; NOT YET PERSISTED in DB (deferred)

### Architecture boundaries affected

None changed. Handler → Repository → Pool — same DIP pattern as all prior slices (rc.10-15).

## Prior Art & Related Work

- **Internal precedent:** `packages/api/src/server/handlers/retrievals.ts` (rc.13) — read-only handler pattern; `registerRetrievalsRoutes(app, {collectionsRepo, retriever})`
- **Internal precedent:** `packages/api/src/server/store/collections-store.ts` + `collections-store-pg.ts` (rc.10) — repository interface + Drizzle impl pattern
- **Internal precedent:** `packages/api/src/server/store/webhook-endpoints-store.ts` (rc.15) — cursor pagination `{items, next_cursor}` pattern
- (no blueprints or patterns skills — `--depth=none` skipped discover)

## Objective

- [ ] Sub-goal 1 — `GET /v1/documents/{doc_id}/chunks?limit=&cursor=` returns paginated chunks (index-sorted ASC)
- [ ] Sub-goal 2 — `GET /v1/chunks/{chunk_id}` returns a single chunk or 404
- [ ] Sub-goal 3 — Response bodies are `ChunkSchema`-compliant (lib Zod shape)
- [ ] Sub-goal 4 — `pnpm --filter @usetheo/rag-api typecheck && lint && test` all GREEN

## ADRs

### D1 — Read-only endpoints only; no mutation

**Decision:** No POST/PATCH/DELETE on chunks. The ingest pipeline (R4.1.3) is the sole writer. Chunks are immutable from the API consumer's perspective.

**Rationale:** YAGNI (Unbreakable Rule 11). No consumer use case requires chunk mutation via REST. Mutation via pipeline ensures consistency (chunker + embedder + retriever integrity).

**Alternatives rejected:**
- PATCH chunk text (breaks embeddings — would require re-embedding)
- DELETE chunk (cascade complexity; ingest pipeline owns lifecycle)

### D2 — Elements endpoints DEFERRED (no DB table)

**Decision:** `GET /v1/documents/{id}/elements` is NOT shipped in this slice. The DB schema has no `elements` table; the lib's parsing pipeline does not persist element rows.

**Rationale:** Implementing elements requires a lib-side schema migration (`CREATE TABLE elements`) + pipeline stage change (persist elements instead of discarding after chunking) — that crosses the lib/api boundary and is a SEPARATE slice (`r4-lib-elements-persistence`).

**Alternatives rejected:**
- Derive elements from chunk metadata at query time: rejected — chunk metadata is free-form `Record<string, MetadataValue>` without structured element fields
- Add elements table in this api-side plan: rejected — migrations belong to the lib package; api is a consumer

### D3 — Wiring triad pillar (c) DEFERRED (same as rc.13-15)

**Decision:** Runtime metric deferred to `r4-api-observability` (mirrors the wiring-triad-pillar-c deferral pattern from rc.14/rc.15).

**Alternatives rejected:** Same as prior slices.

## Dependency Graph

```
### T1.1 (ChunksRepository + in-mem)
     ↓
### T1.2 (ChunksRepository Postgres)
     ↓
### T2.1 (handlers/chunks.ts + contract tests)
     ↓
### T2.2 (createApp wiring + ROADMAP + CHANGELOG + final gates)
```

Linear — each task depends on the prior.

## Phases

### T1.1 — `ChunksRepository` interface + in-memory impl

#### Why this step
**Action:** Define `ChunksRepository` with `listByDocumentId(docId, {limit?, cursor?})` + `getById(chunkId)`. In-memory impl mirrors rc.15 webhook-endpoints-store pattern.

**Reasoning:** DIP (architecture.md § 2). Contract tests need in-memory variant. Same pattern as 5 prior repository implementations (collections, documents, webhook-endpoints).

#### Files to edit
- `packages/api/src/server/store/chunks-store.ts` (NEW)

#### TDD
```ts
const repo = createInMemoryChunksRepository();
// seed a chunk
const chunk = await repo.seed({ id: 'chk_1', document_id: 'doc_1', collection_id: 'c1', index: 0, text: 'hello', metadata: {}, token_count: 1, page_number: 1, section_title: null, created_at: '2026-06-10T00:00:00.000Z' });
expect(chunk.id).toBe('chk_1');
const list = await repo.listByDocumentId('doc_1', { limit: 10 });
expect(list.items).toHaveLength(1);
expect(list.items[0].text).toBe('hello');
const single = await repo.getById('chk_1');
expect(single).not.toBeNull();
expect(await repo.getById('chk_nonexist')).toBeNull();
```

#### Deep file dependency analysis
- Imports: `ChunkSchema` type from `@usetheo/rag/contract/chunk` (subpath already exists per the rc.14 subpath-export precedent)
- Consumers: T2.1 handler + T1.2 Postgres sibling

#### Acceptance criteria
- [ ] `listByDocumentId` returns `{items, next_cursor}` (index-sorted ASC; cursor = chunk id)
- [ ] `getById` returns `Chunk | null`
- [ ] `seed` method for test fixtures (in-memory only)
- [ ] 5+ unit tests GREEN

#### DoD
- Unit tests GREEN; typecheck clean.

### T1.2 — `ChunksRepository` Postgres impl (Drizzle)

#### Why this step
**Action:** Implement `createPostgresChunksRepository(pool)` reading from `chunks` table via Drizzle. Pagination: `WHERE document_id = $1 AND id > $cursor ORDER BY index ASC LIMIT $limit`.

**Reasoning:** Mirror of rc.10-15 pattern. Read-only — no INSERT/UPDATE/DELETE.

#### Files to edit
- `packages/api/src/server/store/chunks-store-pg.ts` (NEW)

#### TDD
```ts
const repo = createPostgresChunksRepository(fakePool);
expect(typeof repo.listByDocumentId).toBe('function');
expect(typeof repo.getById).toBe('function');
```

#### Deep file dependency analysis
- Imports: `chunks` table from `@usetheo/rag/vectorstore`; Drizzle `eq`, `and`, `gt`, `asc`
- NO writes — purely SELECT queries

#### Acceptance criteria
- [ ] `listByDocumentId` issues `SELECT ... WHERE document_id = $1 ORDER BY index ASC LIMIT $limit`
- [ ] `getById` issues `SELECT ... WHERE id = $1 LIMIT 1`
- [ ] Factory shape test (typeof checks) — full E2E deferred to integration env

#### DoD
- Smoke test GREEN; typecheck clean.

### T2.1 — `handlers/chunks.ts` + contract tests

#### Why this step
**Action:** Register `GET /v1/documents/:doc_id/chunks?limit=&cursor=` + `GET /v1/chunks/:id` via `registerChunksRoutes(app, repo)`. Contract tests inject in-memory repo seeded with 3+ chunks.

**Reasoning:** Mirror of rc.10 collections list + rc.15 webhook-endpoints GET pattern. Zod schema not needed for request (no body); response shape is lib's ChunkSchema (imported via subpath).

#### Files to edit
- `packages/api/src/server/handlers/chunks.ts` (NEW)
- `packages/api/tests/contract/chunks.contract.test.ts` (NEW)

#### TDD
```ts
const repo = createInMemoryChunksRepository();
await repo.seed({ id: 'chk_a', document_id: 'doc_1', collection_id: 'c1', index: 0, text: 'chunk 0', metadata: {}, token_count: 3, page_number: 1, section_title: null, created_at: '2026-06-10T00:00:00.000Z' });
await repo.seed({ id: 'chk_b', document_id: 'doc_1', collection_id: 'c1', index: 1, text: 'chunk 1', metadata: {}, token_count: 4, page_number: 1, section_title: null, created_at: '2026-06-10T00:00:00.000Z' });
const app = createApp({ chunksRepository: repo });
// GET list
const res = await app.request('/v1/documents/doc_1/chunks');
expect(res.status).toBe(200);
const body = await res.json();
expect(body.items).toHaveLength(2);
expect(body.items[0].index).toBe(0); // sorted ASC
// GET single
const single = await app.request('/v1/chunks/chk_a');
expect(single.status).toBe(200);
// 404
expect((await app.request('/v1/chunks/chk_nonexist')).status).toBe(404);
// empty document
expect(((await (await app.request('/v1/documents/doc_nonexist/chunks')).json()) as any).items).toEqual([]);
```

#### Deep file dependency analysis
- Imports: `ChunksRepository` from store; `jsonErr` from `_internal/handler-errors.ts`
- Wired by: T2.2 createApp

#### Acceptance criteria
- [ ] GET list returns `{items, next_cursor}` with index-sorted chunks
- [ ] GET single returns chunk or 404 `{error: 'chunk_not_found', id}`
- [ ] GET list for unknown document returns 200 + empty items (NOT 404)
- [ ] Pagination works (`?limit=1` returns 1 item + `next_cursor`)
- [ ] 8+ contract tests GREEN

#### DoD
- Contract tests GREEN; lint + typecheck clean.

### T2.2 — createApp wiring + ROADMAP + CHANGELOG + final gates

#### Why this step
**Action:** Add `chunksRepository?: ChunksRepository` slot to `CreateAppOptions`; resolve from pool or in-memory; call `registerChunksRoutes`. Update ROADMAP § R4.1.7 (partial DONE — chunks only; elements deferred). CHANGELOG entry. Run final gates.

**Reasoning:** Composition root pattern (architecture.md § 2 DIP). Mirrors every prior handler registration (collections, documents, retrievals, answers, webhooks).

#### Files to edit
- `packages/api/src/server/app.ts` (modify; +~10 LoC)
- `packages/api/ROADMAP.md` (modify)
- `CHANGELOG.md` (modify)

#### TDD
```ts
const app = createApp({});
const res = await app.request('/v1/documents/doc_1/chunks');
expect(res.status).toBe(200); // route registered (in-memory fallback)
expect(typeof (await res.json()).items).toBe('object');
```

Final gates:
```bash
expect(pnpm -r typecheck && echo ok).toContain('ok')
expect(pnpm -r lint && echo ok).toContain('ok')
expect(pnpm --filter @usetheo/rag-api test && echo ok).toContain('ok')
expect(pnpm --filter @usetheo/rag test && echo ok).toContain('ok')
```

#### Acceptance criteria
- [ ] `createApp({})` registers chunks routes (in-memory fallback)
- [ ] `createApp({pool})` registers chunks routes (Postgres)
- [ ] ROADMAP § R4.1.7 updated (chunks DONE; elements deferred)
- [ ] CHANGELOG `[Unreleased] § Added` has entry
- [ ] All 4 final gate commands exit 0

#### DoD
- All gates GREEN; app.ts ≤ 260 LoC.

## Coverage Matrix

| # | Requirement | Source | Mapped to |
|---|---|---|---|
| 1 | GET /v1/documents/{id}/chunks (paginated, index-sorted) | ROADMAP R4.1.7 | T1.1, T1.2, T2.1 |
| 2 | GET /v1/chunks/{id} (single or 404) | ROADMAP R4.1.7 | T1.1, T1.2, T2.1 |
| 3 | Elements endpoints DEFERRED (no DB table) | ADR D2 | (deferred — no task) |
| 4 | Response bodies ChunkSchema-compliant | Goal metric | T2.1 contract tests |
| 5 | createApp DI wiring | architecture.md § 2 | T2.2 |
| 6 | ROADMAP + CHANGELOG updated | Unbreakable Rule 6 | T2.2 |
| 7 | All gates GREEN | Global DoD | T2.2 |

**Coverage: 7/7 mapped (100%).**

## Drawbacks & Risks

| # | Risk | Severity | Mitigation | Owner |
|---|---|---|---|---|
| 1 | Elements endpoints NOT shipped — ROADMAP R4.1.7 gate only partially satisfied | MEDIUM | Document deferral in ROADMAP + ADR D2; elements require lib-side migration first | follow-up slice `r4-lib-elements-persistence` |
| 2 | Chunks table may be empty if no documents have been ingested — GET returns empty list, not an error | LOW | Documented behavior; 200 + empty items is correct REST semantics | n/a |
| 3 | `collection_id` in chunks table is a string, not a FK — no cascade guarantee | LOW | Inherited from R0.2 schema design; out of scope for read-only slice | lib schema owner |

## Failure scenarios

External I/O: Postgres reads (SELECT on `chunks` table via Drizzle).

| # | Dependency | Failure mode | How test reproduces | Expected behavior |
|---|---|---|---|---|
| 1 | Postgres pool | Connection refused / pool exhausted | Contract tests use in-memory repo (no real pg needed); integration tests deferred to env with THEORAG_PG_URI | Handler receives repository rejection → return 500 with structured error (Hono default error handler catches unhandled rejections) |
| 2 | Postgres query | Malformed id / SQL injection attempt | Contract test: pass `'; DROP TABLE--` as chunk_id | Repository returns null → handler returns 404 (Drizzle parameterizes all queries — no injection risk) |

Note: this slice is READ-ONLY — no write failure scenarios. The ingest pipeline (R4.1.3) owns write integrity.

## Unresolved Questions

- Q1 — Should `GET /v1/documents/{id}/chunks` verify the document exists first (404 if doc not found) OR return 200 + empty items? **Plan default:** 200 + empty items (same pattern as `GET /v1/webhook_deliveries?endpoint_id=unknown` from rc.15 EC-8). Simpler; avoids cross-repo join.

## Global Definition of Done

- [ ] `pnpm -r typecheck` GREEN
- [ ] `pnpm -r lint` GREEN (0 errors)
- [ ] `pnpm --filter @usetheo/rag-api test` GREEN (≥ +8 new tests)
- [ ] `pnpm --filter @usetheo/rag test` GREEN (no regression)
- [ ] Every NEW file ≤ 500 LoC
- [ ] Wiring triad pillar (a) + (b) for every new public symbol; (c) DEFERRED via ADR D3
- [ ] CHANGELOG `[Unreleased] § Added` has entry
- [ ] ROADMAP § R4.1.7 updated

## Final Phase: Integration Validation

T2.2 IS this phase. Final gate commands enumerated in T2.2 TDD section.

## Absorbed MUST-FIX items (from /edge-case-plan)

### EC-1 (auto-absorbed): Cursor pagination uses `id > $cursor` but ordering is by `index` — cursor semantics mismatch
- **Source:** edge-case-plan MUST FIX
- **Affected task:** T1.2
- **Family:** State / Boundary
- **Scenario:** Plan says `WHERE document_id = $1 AND id > $cursor ORDER BY index ASC LIMIT $limit`. Cursor is chunk `id` (cuid2), but ordering is by `index`. cuid2 ids are NOT lexicographically monotonic with `index` order. A client paginating with `?cursor=chk_xyz` may skip or duplicate rows because `id > cursor` filters on id space while results are sorted by index space.
- **Impact:** Pagination returns inconsistent pages — rows skipped or duplicated.
- **Suggested fix:** Use `index > $cursor_index` as the cursor predicate (cursor = last item's `index`), matching the ORDER BY column. The unique index `chunks_document_id_index(document_id, index)` guarantees uniqueness within a document, so `index` is a safe cursor key.

### EC-2 (auto-absorbed): `parseLimit` is duplicated per handler file — DRY violation
- **Source:** edge-case-plan MUST FIX
- **Affected task:** T2.1
- **Family:** Integration
- **Scenario:** webhooks.ts already defines a local `parseLimit` (default 50, cap 200). The plan says to mirror the pattern. The new `handlers/chunks.ts` will need the same function, creating a copy.
- **Impact:** Not a crash, but violates DRY (Unbreakable Rule 12 — third occurrence triggers extraction). With collections, webhooks, and now chunks, this is the 3rd handler with limit parsing.
- **Suggested fix:** Extract `parseLimit` to `packages/api/src/server/lib/parse-limit.ts` (shared utility, ~5 LoC) and import from all handlers. Do this during REFACTOR phase of T2.1.

