# Plan: r4-api-documents-file-upload — Multipart file upload + document content replacement

> **Version 1.1** — absorbs EC-1/EC-2/EC-3 MUST FIX + EC-4/EC-5 SHOULD TEST from edge-case review 2026-06-10. Adds `POST /v1/documents` (multipart/form-data file upload) and `PUT /v1/documents/:id/raw` + `PUT /v1/documents/:id/url` (content replacement that re-triggers ingest). Closes the two biggest endpoint gaps vs Ragie's API surface. `PUT /v1/documents/:id/file` deferred because the worker's `parseStage` only supports `source_type='raw'` today (non-raw throws per `worker-stage-executor.ts:109`); the file upload endpoint (`POST /v1/documents`) converts the uploaded file to raw text on the handler side using the lib's loaders (PDF → text, MD → text, HTML → text, TXT → passthrough).

## Goal

> "Enable `@usetheo/rag-api` consumers to (1) upload files via multipart `POST /v1/documents` that are converted to text and ingested, and (2) replace document content via `PUT /v1/documents/:id/raw` and `PUT /v1/documents/:id/url` (re-triggering async ingest with new content), measured by `packages/api/tests/contract/documents-upload.contract.test.ts` + `documents-update.contract.test.ts` returning GREEN with ≥ 12 assertions covering: file upload → 201, unsupported type → 422, size cap → 413, PUT raw re-ingest → 202, PUT url re-ingest → 202, not-found → 404."

## Context

Current state (rc.19): `POST /v1/documents/raw` (text body) and `POST /v1/documents/url` (fetch URL) exist. No multipart file upload. `PATCH /v1/documents/:id` updates metadata only — no content replacement. The worker only processes `source_type='raw'` (`worker-stage-executor.ts:109` throws for non-raw). The lib has 4 loaders: PDF (`unpdf`), MD (`remark`), HTML (`rehype`), TXT (stdlib).

### Project rules consulted

- `.claude/rules/architecture.md § 2 (DIP)` — loaders injected, not imported directly in handler
- **Unbreakable Rule 9** — Hono built-in `c.req.parseBody()` for multipart; no `multer`/`busboy`
- **Unbreakable Rule 11 (YAGNI)** — `PUT .../file` deferred (worker can't parse non-raw); no streaming upload; no resumable upload

## Baseline Context

### Files that will be touched

| File | LoC today | Why | Invariants |
|---|---|---|---|
| `packages/api/src/server/handlers/documents.ts` | ~450 | Add `POST /v1/documents` (multipart) + `PUT .../raw` + `PUT .../url` | LoC ≤ 620 |
| `packages/api/src/server/lib/file-to-text.ts` (NEW) | 0 | Convert uploaded Buffer → text using lib loaders | ≤ 60 LoC |
| `packages/api/src/server/lib/file-to-text.test.ts` (NEW) | 0 | Unit tests for conversion | ≤ 60 LoC |
| `packages/api/src/server/lib/ingest-state-machine.ts` | ~110 | EC-1: add `ready→pending` transition | LoC ≤ 115 |
| `packages/api/src/server/store/chunks-store.ts` | ~80 | EC-2: add `deleteByDocumentId` to interface + impls | LoC ≤ 95 |
| `packages/api/tests/contract/documents-upload.contract.test.ts` (NEW) | 0 | Multipart upload contract tests | ≤ 80 LoC |
| `packages/api/tests/contract/documents-update.contract.test.ts` (NEW) | 0 | PUT content replacement tests | ≤ 100 LoC |
| `CHANGELOG.md` | — | Entry | — |

### Callers & consumers

- `POST /v1/documents` → `file-to-text.ts` → `@usetheo/rag/loaders` (existing lib)
- `PUT /v1/documents/:id/raw` → reuses `createOrReturnCached` pattern (sha256 dedupe + enqueue)
- `PUT /v1/documents/:id/url` → reuses `POST /url` SSRF guard + fetch + enqueue

## Prior Art & Related Work

- **External (Ragie):** `POST /documents` multipart + `PUT /documents/{id}/raw` + `PUT /documents/{id}/url`
- **Internal:** `POST /v1/documents/raw` handler (reuse validation + sha256 + enqueue pattern)
- **Internal:** `@usetheo/rag/loaders` — `createUnpdfLoader`, `createRemarkMdLoader`, `createRehypeHtmlLoader`, `createTxtLoader`
- **Internal:** DELETE handler cancel-then-delete pattern (`documents.ts:387-414`) — reused by EC-3 cancel-then-replace

## Objective

- [ ] `POST /v1/documents` accepts multipart/form-data with `file` field + `collection_id` + optional `name`/`metadata` → 201
- [ ] Supported MIME: `text/plain`, `text/markdown`, `text/html`, `application/pdf` → handler converts to text using lib loaders
- [ ] Unsupported MIME → 422 `{error: 'unsupported_file_type'}`
- [ ] File too large → 413 (reuse `MAX_RAW_CONTENT_BYTES` cap)
- [ ] `PUT /v1/documents/:id/raw` replaces content + re-enqueues ingest → 202
- [ ] `PUT /v1/documents/:id/url` replaces via URL fetch + re-enqueues → 202
- [ ] Not-found → 404 for PUT endpoints
- [ ] EC-1: `ready→pending` state transition enabled
- [ ] EC-2: old chunks deleted before re-ingest
- [ ] EC-3: active worker job cancelled before re-ingest (409 if cancel fails)
- [ ] All existing tests still pass

## ADRs

### D1 — File upload converts to raw text at the handler level

**Decision:** The handler uses the lib's loaders (`createUnpdfLoader`, etc.) to convert the uploaded `Buffer` into text, then follows the same path as `POST /raw` (sha256, persist as `source_type='raw'` with `metadata.raw_content`). The worker's `parseStage` receives raw text as usual.

**Rationale:** The worker only supports `source_type='raw'` today. Converting at the handler is pragmatic: it reuses all existing infrastructure (sha256 dedupe, idempotency, state machine). Adding binary file storage (`BlobStore`) + worker-side format detection is a larger scope (CLAUDE.md question #9).

**Alternatives rejected:**
- Store binary + parse in worker: rejected — requires BlobStore (S3/MinIO) + worker format detection; YAGNI for MVP
- Reject file upload entirely: rejected — largest gap vs Ragie; users expect it

### D2 — PUT replaces content + re-triggers ingest

**Decision:** `PUT /v1/documents/:id/raw` and `PUT /v1/documents/:id/url` update the document's content (new sha256, new `metadata.raw_content` or `source_uri`), transition status to `'pending'`, delete existing chunks via `deleteByDocumentId`, cancel in-flight job, and enqueue a new ingest job.

**Rationale:** Ragie's PUT endpoints replace content, not just metadata. Content replacement that doesn't re-ingest would leave stale chunks/embeddings — semantically wrong. EC-2 mandates chunk cleanup; EC-3 mandates job cancellation.

**Alternatives rejected:**
- PATCH with content field: rejected — PATCH is partial update (metadata); PUT is full replacement (different HTTP semantics)
- Delete + recreate: rejected — loses document ID + metadata + webhook subscriptions

### D3 — `PUT /v1/documents/:id/file` DEFERRED

**Decision:** Multipart PUT requires the same loader conversion as POST. Acceptable but deferred to keep scope manageable (3 new endpoints is already large). Follow-up slice.

### D4 — Wiring triad pillar (c) DEFERRED

Consistent with rc.13-19.

### D5 — EC-3: cancel-then-replace for PUT on processing documents (MUST FIX)

**Decision:** PUT on a `processing` document cancels the active job (same pattern as DELETE: `queue.cancel(JOB_NAMES.INGEST_DOCUMENT, metadata.job_id)`). If cancellation fails (no queue or no job_id), return 409 Conflict. The cancel is best-effort — the worker self-aborts on next per-stage status check.

**Rationale:** Without cancellation, old and new worker jobs race on the same document, producing mixed chunks from different content versions. Silent data corruption.

**Alternatives rejected:**
- Reject PUT on processing: rejected — too restrictive; users expect to be able to update at any time
- No cancel (let worker self-abort): rejected — race window between job cancel and new enqueue can produce mixed state

## Dependency Graph

```
### T0.1 (EC-1: state machine ready→pending)
### T0.2 (EC-2: ChunksRepository.deleteByDocumentId)
     ↓
### T1.1 (file-to-text converter + EC-5 corrupted PDF test)
     ↓
### T1.2 (POST /v1/documents multipart + EC-4 string-field guard)
     ↓
### T2.1 (PUT /v1/documents/:id/raw + EC-3 cancel-then-replace)
### T2.2 (PUT /v1/documents/:id/url + EC-3 cancel-then-replace)  [parallel with T2.1]
     ↓
### T3.1 (contract tests + CHANGELOG + final gates)
```

## Phases

### Phase 0 — Infrastructure (EC-1 + EC-2 absorbed)

#### T0.1 — EC-1: Add `ready→pending` transition to state machine

##### Why this step
PUT on a `ready` document must transition to `pending` for re-ingest. Without this, `canTransition('ready', 'pending')` returns false and the update silently fails.

##### Files to edit
- `packages/api/src/server/lib/ingest-state-machine.ts` (modify)
- `packages/api/src/server/lib/ingest-state-machine.test.ts` (modify — add transition test)

##### TDD
```ts
expect(canTransition('ready', 'pending')).toBe(true);
```

##### Acceptance criteria
- [ ] `canTransition('ready', 'pending')` returns `true`
- [ ] All existing state machine tests still pass
- [ ] `ready` is no longer a terminal state (update `TERMINAL` set if needed, OR keep terminal semantics and bypass via explicit handler logic — prefer the former)

##### DoD
- Unit test GREEN; typecheck clean.

#### T0.2 — EC-2: Add `deleteByDocumentId` to ChunksRepository

##### Why this step
PUT re-ingest must delete old chunks before enqueuing new ingest. Without this, surplus chunks from the old content survive with stale embeddings.

##### Files to edit
- `packages/api/src/server/store/chunks-store.ts` (modify — add to interface + in-memory impl)
- Postgres impl (if separate file — add `DELETE FROM chunks WHERE document_id = $1`)

##### TDD
```ts
// In-memory: seed 3 chunks for doc_1, call deleteByDocumentId('doc_1'), verify list returns 0
const repo = createInMemoryChunksRepository();
repo.seed([{document_id: 'doc_1', ...}, ...]);
const deleted = await repo.deleteByDocumentId('doc_1');
expect(deleted).toBe(3);
const page = await repo.listByDocumentId('doc_1', {});
expect(page.items).toHaveLength(0);
```

##### Acceptance criteria
- [ ] `ChunksRepository` interface has `deleteByDocumentId(documentId: string): Promise<number>`
- [ ] In-memory impl works
- [ ] Postgres impl works (`DELETE FROM chunks WHERE document_id = $1 RETURNING id`)
- [ ] Returns count of deleted chunks

##### DoD
- Unit test GREEN; typecheck clean.

### Phase 1 — File upload

#### T1.1 — `file-to-text.ts` converter (+ EC-5 corrupted PDF test)

##### Why this step
Isolates the Buffer → text conversion logic (DIP: loaders injected) so the handler stays lean.

##### Files to edit
- `packages/api/src/server/lib/file-to-text.ts` (NEW)
- `packages/api/src/server/lib/file-to-text.test.ts` (NEW)

##### TDD
```ts
// Unit: known MIME → text
const result = await fileToText(Buffer.from('hello'), 'text/plain', 'test.txt');
expect(result).toBe('hello');
// Unit: unsupported MIME → throws
await expect(fileToText(Buffer.from('x'), 'image/png', 'img.png'))
  .rejects.toThrow(/unsupported/i);
// EC-5: corrupted PDF → typed error with cause preserved
await expect(fileToText(Buffer.from('not a pdf'), 'application/pdf', 'bad.pdf'))
  .rejects.toThrow(/parse/i);
```

##### Acceptance criteria
- [ ] `fileToText(buf, mime, filename)` returns `Promise<string>`
- [ ] Supports: `text/plain`, `text/markdown`, `text/html`, `application/pdf`
- [ ] Throws typed `FileParseError` for unsupported MIME
- [ ] EC-5: Throws typed `FileParseError` with `cause` preserved for corrupted files
- [ ] 5+ unit tests GREEN

##### DoD
- Unit tests GREEN; typecheck clean.

#### T1.2 — `POST /v1/documents` multipart handler (+ EC-4 string-field guard)

##### Why this step
The main file upload endpoint that users interact with.

##### Files to edit
- `packages/api/src/server/handlers/documents.ts` (modify)

##### TDD
```ts
// Contract: multipart upload → 201
const form = new FormData();
form.append('file', new Blob(['hello world'], {type: 'text/plain'}), 'test.txt');
form.append('collection_id', collectionId);
const res = await app.request('/v1/documents', { method: 'POST', body: form });
expect(res.status).toBe(201);
// EC-4: file field is plain string → 422
const form2 = new FormData();
form2.append('file', 'not a file');
form2.append('collection_id', collectionId);
const res2 = await app.request('/v1/documents', { method: 'POST', body: form2 });
expect(res2.status).toBe(422);
```

##### Acceptance criteria
- [ ] `POST /v1/documents` with `multipart/form-data` containing `file` + `collection_id` → 201
- [ ] Optional `name` (defaults to filename) and `metadata` fields
- [ ] `file` field missing → 422
- [ ] EC-4: `file` field is string (not File/Blob) → 422 `{error: 'invalid_file_field'}`
- [ ] `collection_id` missing → 422
- [ ] Unsupported MIME → 422
- [ ] File too large → 413
- [ ] sha256 dedupe works (same file + same collection → 200 cached)

##### DoD
- Typecheck clean; wired to existing `createOrReturnCached`.

### Phase 2 — Content replacement (+ EC-3 cancel-then-replace)

#### T2.1 — `PUT /v1/documents/:id/raw` (+ EC-3 absorbed)

##### Why this step
Replace document content with new raw text and re-ingest. EC-3: cancel active job before re-ingest.

##### Files to edit
- `packages/api/src/server/handlers/documents.ts` (modify)

##### TDD
```ts
// Contract: PUT raw → 202
const res = await app.request(`/v1/documents/${docId}/raw`, {
  method: 'PUT',
  headers: {'content-type': 'application/json'},
  body: JSON.stringify({content: 'updated content'}),
});
expect(res.status).toBe(202);
```

##### Acceptance criteria
- [ ] `PUT /v1/documents/:id/raw` with `{content}` body → 202
- [ ] Updates sha256_hash, metadata.raw_content, status='pending', enqueues new job
- [ ] EC-2: calls `chunksRepo.deleteByDocumentId(id)` BEFORE enqueue
- [ ] EC-3: if `status='processing'`, cancel existing job via `queue.cancel()` before transition
- [ ] EC-3: if cancel fails AND status is processing → 409 Conflict
- [ ] Document not found → 404
- [ ] Empty content → 422

##### DoD
- Typecheck clean; existing tests pass.

#### T2.2 — `PUT /v1/documents/:id/url` (+ EC-3 absorbed)

##### Why this step
Replace document content by fetching new URL and re-ingest. EC-3: same cancel-then-replace.

##### Files to edit
- `packages/api/src/server/handlers/documents.ts` (modify)

##### TDD
```ts
// Contract: PUT url → 202
const res = await app.request(`/v1/documents/${docId}/url`, {
  method: 'PUT',
  headers: {'content-type': 'application/json'},
  body: JSON.stringify({url: 'https://example.com/updated.txt'}),
});
expect(res.status).toBe(202);
```

##### Acceptance criteria
- [ ] `PUT /v1/documents/:id/url` with `{url}` body → 202
- [ ] SSRF guard (reuse `assertPublicUrl`)
- [ ] Updates sha256_hash, source_uri, status='pending', enqueues new job
- [ ] EC-2: calls `chunksRepo.deleteByDocumentId(id)` BEFORE enqueue
- [ ] EC-3: if `status='processing'`, cancel existing job before transition
- [ ] Document not found → 404

##### DoD
- Typecheck clean; existing tests pass.

### Phase 3 — Tests + final

#### T3.1 — Contract tests + CHANGELOG + final gates

##### Why this step
Dedicated contract tests for new endpoints + housekeeping.

##### Files to edit
- `packages/api/tests/contract/documents-upload.contract.test.ts` (NEW)
- `packages/api/tests/contract/documents-update.contract.test.ts` (NEW)
- `CHANGELOG.md` (modify)

##### TDD
```ts
// Upload: multipart → 201, missing file → 422, bad mime → 422, too large → 413, EC-4 string field → 422
// Update raw: PUT → 202, not-found → 404, empty → 422
// Update url: PUT → 202, not-found → 404
```

Final gates:
```bash
pnpm -r typecheck && pnpm -r lint && pnpm --filter @usetheo/rag-api test
```

##### Acceptance criteria
- [ ] 14+ contract tests GREEN covering all sub-goals + EC-4
- [ ] CHANGELOG entry
- [ ] All gates exit 0

##### DoD
- All gates GREEN.

## Coverage Matrix

| # | Requirement | Source | Mapped to |
|---|---|---|---|
| 1 | POST /documents multipart → 201 | Goal | T1.2, T3.1 |
| 2 | Supported MIME conversion | ADR D1 | T1.1 |
| 3 | Unsupported MIME → 422 | Goal | T1.1, T1.2, T3.1 |
| 4 | File too large → 413 | Goal | T1.2, T3.1 |
| 5 | PUT raw → 202 + re-ingest | Goal | T2.1, T3.1 |
| 6 | PUT url → 202 + re-ingest | Goal | T2.2, T3.1 |
| 7 | Not-found → 404 | Goal | T2.1, T2.2, T3.1 |
| 8 | sha256 dedupe on upload | Existing pattern | T1.2 |
| 9 | SSRF guard on PUT url | Existing pattern | T2.2 |
| 10 | CHANGELOG entry | Rule 6 | T3.1 |
| 11 | PUT file DEFERRED | ADR D3 | (deferred) |
| 12 | EC-1: ready→pending transition | Edge case review | T0.1 |
| 13 | EC-2: deleteByDocumentId before re-ingest | Edge case review | T0.2, T2.1, T2.2 |
| 14 | EC-3: cancel active job before re-ingest | Edge case review | T2.1, T2.2 |
| 15 | EC-4: string file field → 422 | Edge case review | T1.2, T3.1 |
| 16 | EC-5: corrupted PDF → typed error | Edge case review | T1.1 |

**Coverage: 16/16 mapped (100%).**

## Drawbacks & Risks

| # | Risk | Severity | Mitigation |
|---|---|---|---|
| 1 | PDF-to-text at handler level holds entire file in memory | MEDIUM | Bounded by `MAX_RAW_CONTENT_BYTES` (10 MiB); `unpdf` is fast for small PDFs. BlobStore (question #9) solves this for large files. |
| 2 | ~~PUT re-ingest doesn't delete old chunks~~ | ~~MEDIUM~~ | EC-2 ABSORBED: `deleteByDocumentId` called before enqueue. |
| 3 | Content replacement loses chunk-level embeddings during re-processing window | LOW | Acceptable: document transitions to `processing` status; retrievals filter by `status='ready'`. |
| 4 | EC-3 cancel is best-effort — small race window | LOW | Worker self-aborts on next per-stage status check; correctness preserved via state machine. |

## Unresolved Questions

(none — every decision resolved via existing patterns + YAGNI + edge-case review)

## Failure scenarios

| Scenario | Behavior |
|---|---|
| PDF parsing fails (corrupted file) | EC-5: `FileParseError` with cause → 422 `{error: 'file_parse_error', detail: ...}` |
| URL fetch fails on PUT | Fetch error → 502 `{error: 'url_fetch_failed'}` (same as existing POST /url) |
| Queue unavailable | 503 `{error: 'queue_unavailable'}` (same as existing) |
| PUT on processing doc + cancel fails | EC-3: 409 Conflict `{error: 'document_processing', detail: 'cancel failed'}` |

## Global Definition of Done

- [ ] `pnpm -r typecheck` GREEN
- [ ] `pnpm -r lint` GREEN
- [ ] `pnpm --filter @usetheo/rag-api test` GREEN (≥ +14 new tests)
- [ ] CHANGELOG entry present

## Final Phase: Integration Validation

T3.1 IS this phase.

## Edge Cases Absorbed (v1.1)

| EC | Classification | Absorbed in | Description |
|---|---|---|---|
| EC-1 | MUST FIX | T0.1 | `ready→pending` state transition |
| EC-2 | MUST FIX | T0.2 + T2.1 + T2.2 | `deleteByDocumentId` before re-ingest |
| EC-3 | MUST FIX | T2.1 + T2.2 + ADR D5 | Cancel active job before re-ingest |
| EC-4 | SHOULD TEST | T1.2 + T3.1 | String file field → 422 |
| EC-5 | SHOULD TEST | T1.1 | Corrupted PDF → typed error |
| EC-6 | DOCUMENT | — | MIME mismatch: trust Content-Type, loader will throw |
| EC-7 | DOCUMENT | — | PUT on `deleting` doc: terminal state → 404 |
