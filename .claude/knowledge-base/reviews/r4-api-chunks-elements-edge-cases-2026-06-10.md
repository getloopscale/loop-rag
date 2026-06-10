# Edge Case Review — r4-api-chunks-elements

Date: 2026-06-10
Tasks analyzed: 4
Edge cases found: 8 (MUST FIX: 2, SHOULD TEST: 4, DOCUMENT: 2)

## MUST FIX

### EC-1: Cursor pagination uses `id > $cursor` but ordering is by `index` — cursor semantics mismatch
- **Affected task:** T1.2
- **Family:** State / Boundary
- **Scenario:** Plan says `WHERE document_id = $1 AND id > $cursor ORDER BY index ASC LIMIT $limit`. Cursor is chunk `id` (cuid2), but ordering is by `index`. cuid2 ids are NOT lexicographically monotonic with `index` order. A client paginating with `?cursor=chk_xyz` may skip or duplicate rows because `id > cursor` filters on id space while results are sorted by index space.
- **Impact:** Pagination returns inconsistent pages — rows skipped or duplicated.
- **Suggested fix:** Use `index > $cursor_index` as the cursor predicate (cursor = last item's `index`), matching the ORDER BY column. The unique index `chunks_document_id_index(document_id, index)` guarantees uniqueness within a document, so `index` is a safe cursor key.

### EC-2: `parseLimit` is duplicated per handler file — DRY violation
- **Affected task:** T2.1
- **Family:** Integration
- **Scenario:** webhooks.ts already defines a local `parseLimit` (default 50, cap 200). The plan says to mirror the pattern. The new `handlers/chunks.ts` will need the same function, creating a copy.
- **Impact:** Not a crash, but violates DRY (Unbreakable Rule 12 — third occurrence triggers extraction). With collections, webhooks, and now chunks, this is the 3rd handler with limit parsing.
- **Suggested fix:** Extract `parseLimit` to `packages/api/src/server/lib/parse-limit.ts` (shared utility, ~5 LoC) and import from all handlers. Do this during REFACTOR phase of T2.1.

## SHOULD TEST

### EC-3: `limit=0` and `limit=-1` and `limit=abc` query parameter
- **Affected task:** T2.1
- **Suggested test:** `test_list_chunks_with_invalid_limit_defaults_to_50` — seed 60 chunks, request with `?limit=0`, assert items.length === 50 (default). Same for `?limit=-1` and `?limit=abc`.

### EC-4: Cursor pointing to non-existent chunk id
- **Affected task:** T2.1
- **Suggested test:** `test_list_chunks_with_invalid_cursor_returns_empty` — request `?cursor=chk_doesnotexist` for a document with chunks; verify the query does not error and returns items where id > cursor (likely empty or full set depending on sort).

### EC-5: Document with a single chunk — pagination next_cursor should be null
- **Affected task:** T2.1
- **Suggested test:** `test_single_chunk_document_returns_null_next_cursor` — seed 1 chunk, request with default limit, assert `next_cursor === null` and `items.length === 1`.

### EC-6: Chunk with null `token_count` and null `page_number` — response shape still valid
- **Affected task:** T2.1
- **Suggested test:** `test_chunk_with_nullable_fields_serializes_correctly` — seed a chunk where `token_count: null, page_number: null, section_title: null`, request GET single, assert response includes those fields as `null` (not omitted) per ChunkSchema.

## DOCUMENT

### EC-7: Very large `metadata` JSONB field — no size validation on read
- **Affected task:** T1.2
- **Accepted risk:** This is a read-only endpoint. The ingest pipeline wrote whatever metadata exists. Validating or truncating on read would be incorrect. If a chunk has 1MB of metadata, the GET response will be large. This is acceptable — the API consumer chose to store it. No action needed.

### EC-8: Concurrent ingest writing new chunks while paginating
- **Affected task:** T1.2
- **Accepted risk:** Cursor-based pagination is inherently tolerant of concurrent inserts (new rows with higher index values appear in future pages, not retroactively in past pages). No special handling needed. This is a documented advantage of cursor pagination over offset pagination.

## Summary

| Task | Edges found | MUST FIX | SHOULD TEST | DOCUMENT |
|------|-------------|----------|-------------|----------|
| T1.1 | 0 | 0 | 0 | 0 |
| T1.2 | 3 | 1 | 0 | 2 |
| T2.1 | 5 | 1 | 4 | 0 |
| T2.2 | 0 | 0 | 0 | 0 |

**Verdict:** PLAN NEEDS ADJUSTMENT

EC-1 (cursor/ordering mismatch) is a real pagination bug that must be corrected in the plan before implementation. EC-2 (parseLimit DRY) should be absorbed into the REFACTOR phase. The 4 SHOULD TEST items are straightforward additions to the T2.1 contract test suite.
