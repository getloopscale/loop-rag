# SEPA — Iteration 11 (resumed) / Task T3.2 / Phase PRE-RED

**MODE:** TIGHT (self-SEPA — mirror PostgresCollectionsRepository)
**Verdict:** PROCEED

## Locked decisions before RED
1. **Files** (per plan):
   - `packages/api/src/server/store/documents-store-pg.ts` (NEW)
   - `packages/api/src/server/store/documents-store-pg.test.ts` (NEW — ≥10 unit tests on pure helpers)
2. **Pure helpers exported with `_` prefix** (matches collections-store-pg precedent):
   - `_mapRow(row): Document` — Drizzle row → Document type with status/source_type casts
   - `_validateStateTransition(from, to): boolean` — wraps canTransition from T2.4
3. **createPostgresDocumentsRepository(pool: Pool): DocumentsRepository** — same factory shape as collections sibling.
4. **update uses db.transaction + SELECT FOR UPDATE** per plan ("Mirror T1.2 of R4.1.2"). On status change, calls `_validateStateTransition` and throws if invalid.
5. **checkContentHash SQL:** `WHERE collection_id = ? AND sha256_hash = ? AND sha256_hash != '' LIMIT 1` — respects T1.2 partial idx semantics + sentinel skip per T3.1 contract.
6. **INSERT defaults** for non-slice-mínimo columns (current_step, external_id, size_bytes, page_count, chunk_count, errors) — DB defaults handle most; explicit nulls for nullable.
7. **Cast safety:** `status` from DB is `text` (string); cast to DocumentStatus via type assertion. Lib schema currently 4-state but T1.2 adds `deleting` at api layer; the cast is honest about the api-side 5-state superset.
8. **Test count:** ≥10 covering _mapRow (5+ row shapes) + _validateStateTransition (5+ from/to combos) — no real DB connections in this file (T5.1 covers integration).

## Watchouts
- Drizzle's `eq(documents.collection_id, x)` + `eq(documents.sha256_hash, y)` + `ne(documents.sha256_hash, '')` for checkContentHash.
- `_mapRow` MUST preserve nullability for source_uri, idempotency_key.
- Schema has `errors` column NOT NULL DEFAULT [] — slice-mínimo Document does NOT carry it.
- updated_at must be set explicitly on PATCH (not DB-default behavior on UPDATE).
