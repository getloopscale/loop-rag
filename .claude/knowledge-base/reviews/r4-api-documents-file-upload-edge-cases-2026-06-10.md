# Edge Case Review — r4-api-documents-file-upload

Date: 2026-06-10
Tasks analyzed: 5
Edge cases found: 7 (MUST FIX: 3, SHOULD TEST: 2, DOCUMENT: 2)

## MUST FIX

### EC-1: PUT re-ingest on `ready` document — state machine blocks `ready→pending`
- **Affected task:** T2.1, T2.2
- **Family:** State
- **Scenario:** User calls `PUT /v1/documents/:id/raw` on a document with `status='ready'`. The plan says "transition status to `'pending'`" but the state machine (`ingest-state-machine.ts:71`) declares `ready: Object.freeze(new Set<DocumentStatus>())` — NO outgoing transitions. `canTransition('ready', 'pending')` returns `false`. The `PostgresDocumentsRepository.update()` likely guards on `canTransition` or the raw SQL update silently no-ops.
- **Impact:** PUT on ready documents silently fails or throws. Content replacement only works on `failed` documents (which have `failed→processing`). This defeats the primary use case — users update READY documents.
- **Suggested fix:** Add `'pending'` to the `ready` set in `ingest-state-machine.ts`: `ready: new Set(['pending'])`. This is semantically clean: "a ready doc can be re-ingested". Add one unit test for `canTransition('ready', 'pending')`.

### EC-2: Stale chunks survive content replacement — no `deleteByDocumentId` in ChunksRepository
- **Affected task:** T2.1, T2.2
- **Family:** State
- **Scenario:** Plan Risk #2 acknowledges "stale chunks beyond new count need explicit cleanup — add `deleteChunksByDocumentId` before enqueue." But `ChunksRepository` interface has only `listByDocumentId` and `getById` — no delete method. The worker's chunk-stage uses upsert on `(document_id, index)` which replaces chunks at existing indices but leaves surplus chunks (e.g., old doc had 50 chunks, new has 10 → chunks 11-50 survive with stale embeddings).
- **Impact:** Retrieval returns stale content from old chunks. Data corruption from user perspective.
- **Suggested fix:** Add `deleteByDocumentId(documentId: string): Promise<number>` to `ChunksRepository` interface + Postgres impl (`DELETE FROM chunks WHERE document_id = $1`). Call it in the PUT handler before enqueue.

### EC-3: PUT on `processing` document — race with active worker
- **Affected task:** T2.1, T2.2
- **Family:** Timing
- **Scenario:** User calls PUT while the worker is actively processing the same document (status='processing'). Handler transitions to 'pending' and enqueues a new job. The old worker job is still running — it may write chunks/embeddings from the OLD content concurrently with the new job.
- **Impact:** Mixed old/new chunks in the final state. Silent data corruption.
- **Suggested fix:** Before transitioning to 'pending', cancel the existing job (same pattern as DELETE handler: read `metadata.job_id`, call `queue.cancel()`). Add a guard: reject PUT with 409 Conflict if `status='processing'` and job cancellation fails.

## SHOULD TEST

### EC-4: Multipart `file` field is not a File (string instead of Blob)
- **Affected task:** T1.2
- **Suggested test:** `test_post_documents_file_field_is_string_not_blob` — When `file` is sent as a plain string field (not a file), Hono's `c.req.parseBody()` returns a `string`, not a `File`. Handler should detect this and return 422 `{error: 'invalid_file_field'}`.

### EC-5: PDF loader throws on corrupted/encrypted PDF
- **Affected task:** T1.1
- **Suggested test:** `test_file_to_text_corrupted_pdf_returns_typed_error` — Pass a Buffer with `application/pdf` MIME but garbage content. `fileToText` should catch `LoaderError` and throw a typed `FileParseError` with the cause preserved (Unbreakable Rule 8 — fail-fast with context).

## DOCUMENT

### EC-6: MIME type mismatch — extension says `.txt` but Content-Type says `application/pdf`
- **Accepted risk:** Trust the MIME type from `Content-Type` header (browser sets it from the file). If MIME is wrong, the loader will throw, and we return 422. No magic MIME detection needed (YAGNI).

### EC-7: PUT on `deleting` document
- **Accepted risk:** `canTransition('deleting', 'pending')` returns false (terminal state). Handler returns 404 or 422. Acceptable — a document being deleted should not be updated. Document this in the 404 response: "document not found or being deleted."

## Summary

| Task | Edges found | MUST FIX | SHOULD TEST | DOCUMENT |
|------|-------------|----------|-------------|----------|
| T1.1 | 1 | 0 | 1 | 0 |
| T1.2 | 2 | 0 | 1 | 1 |
| T2.1 | 3 | 3 | 0 | 0 |
| T2.2 | 3 | 3 | 0 | 0 |
| T3.1 | 0 | 0 | 0 | 1 |

**Verdict:** PLAN NEEDS ADJUSTMENT — 3 MUST FIX items require plan revision before implementation:
1. **EC-1** — state machine needs `ready→pending` transition
2. **EC-2** — `ChunksRepository` needs `deleteByDocumentId` method
3. **EC-3** — PUT on processing doc needs cancel-then-replace semantics
