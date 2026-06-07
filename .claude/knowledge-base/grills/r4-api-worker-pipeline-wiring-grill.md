---
slug: r4-api-worker-pipeline-wiring
date: 2026-06-06
questions_asked: 7
decisions_resolved: 7
verdict: READY_FOR_PLAN
---

# Grill: r4-api-worker-pipeline-wiring

Replaces the placeholder `executeStage` in `packages/api/src/worker.ts` with real `looprag` pipeline composition. Trigger: F-arch-1 + F-xval-4 + F-dom-8 from `r4-api-documents-review-2026-06-06.md` absorption + Risk 7 (`F-pipe-6/15`) + Risk 10 (Goal renegotiation) in `r4-api-documents-plan.md` v1.3.

This slice is the FIRST mandatory unblocker for the R4.1.3 production-ready claim — removes the fail-closed `LOOPKNOWLEDGE_ALLOW_PLACEHOLDER_WORKER=1` boot gate.

## Decision tree resolved

1. **ROOT — Pipeline composition pattern**: lib exposes per-stage closures (`parseStage`, `chunkStage`, `embedStage`, `storeStage`); api worker composes them via existing `executeStage(stage, doc)` signature. `createAnswerPipeline().ingest()` retained as thin orchestrator over the same 4 stages (zero breaking change for R1.5 consumers OTHER than Q7 below).
2. **Q2 — Retry economy**: honest in-memory; no skip-on-retry economy in this slice. `storeStage` is idempotent natively via Postgres `ON CONFLICT` on existing unique indexes. Backlog `r4-api-documents-retry-economy` declared for future BlobStore-backed economy.
3. **Q3 — Token-bucket consume site**: per `embedder.embedBatch()` call inside `embedStage`. 1 RPM tick per OpenAI call. tokenBucket + embedKey threaded through `embedStage` deps.
4. **Q4 — AbortController scope**: per-job worker-owned; background `setInterval` polls doc.status every 500ms; flips `controller.abort()` on `status='deleting'`; signal threaded to `embedStage(_, {signal})` → `embedder.embedBatch(_, {signal})`. `clearInterval` in `finally` block.
5. **Q5 — R1.5 backward compat**: `createAnswerPipeline().ingest()` unchanged at the surface. `ingestImpl` internally rewritten as thin orchestrator over the 4 new stage functions. New EXPORTS added: `parseStage`, `chunkStage`, `embedStage`, `storeStage` under `looprag/pipeline` subpath.
6. **Q6 — POST /retry behavior**: `listCompletedStages` removed from worker iteration loop (was cosmetic with Q2=(i)). Handler unchanged (re-enqueues failed job). Worker re-runs all stages on retry; `storeStage` idempotency absorbs re-execution safely. `readCheckpoints` retained for audit. CHANGELOG documents the supersession of F-arch-4 fix scope.
7. **Q7 — Lib documents row ownership** (surfaced during decision tree walk): lib stages do NOT `INSERT documents`. Document row creation is 100% owned by api handler (existing pattern). `pipeline.ingest()` orchestrator's input shape changes from `{source, collection_id, metadata?}` → `{source, doc_id, collection_id, metadata?}`. CONTROLLED breaking change: the only R1.5 consumer is the in-tree e2e test + dogfood script — updated atomically in this slice.

## Q&A log

### Q1: How should the api worker compose `pipeline.ingest`?

**Codebase-first findings (read before asking):**
- `packages/rag/src/pipeline/ingest.ts:85-208` — `ingestImpl(deps, input)` is monolithic: `makeId('doc')` → `INSERT documents (status='processing')` → loader → chunker → embedBatch → BEGIN/insert chunks+embeddings/COMMIT → `UPDATE documents SET status='completed'`. **Lib owns the documents lifecycle today.**
- `packages/rag/src/embedders/types.ts:16-22` — `Embedder.EmbedOptions.signal: AbortSignal` ALREADY exists. F-dom-8 "add AbortSignal" is already satisfied at interface level; wiring gap only.
- `packages/api/src/worker.ts:316-318` — placeholder `executeStage` writes `placeholder://stage/${s}/doc/${d.id}` marker. F-arch-1 fail-closed boot gate (`LOOPKNOWLEDGE_ALLOW_PLACEHOLDER_WORKER=1`) prevents production deploys with this code.
- `packages/api/src/worker.ts:156-159` — `listCompletedStages` consumed; F-arch-4 fix wired skip-on-retry path.

**Recommended**: (a) Per-stage closures in lib (extract `parse`, `chunk`, `embed`, `store` as separately-callable functions; `createAnswerPipeline().ingest()` becomes thin orchestrator). Honors ADR D6 per-stage checkpoint mandate; honors F-arch-4 skip-on-retry path; honors F-dom-8 per-stage AbortSignal; honors EC-2 SHA256 dedupe (api still owns pre-INSERT check); honors EC-3 deleting state (api still owns 5-state machine). Cost: ~200 LoC mechanical extraction in lib + ~30 LoC switch in worker.

**User decision**: (a) Per-stage closures in lib.

### Q2: Should POST /retry economize OpenAI cost on re-runs?

**Codebase-first findings:**
- `output_ref` is written by worker (`checkpointsRepo.writeCheckpoint`) but NEVER read by production code. Only `listCompletedStages` (returns stage names) is consumed at `worker.ts:156`.
- No `BlobStore` implementation exists anywhere (`packages/rag/`, `packages/api/`). CLAUDE.md open question #9 declares BlobStore deferred until 2nd consumer asks.
- Tests reference `'s3://parsed/doc_abc/embedding.json'` as aspirational fixture only.
- Backlog AC for this slice (declared in `r4-api-documents-review-2026-06-06.md` absorption) mentions: raw SELECT counts > 0; Embedder AbortSignal; token-bucket consume before embedding. **No mention of retry economy.**

**Recommended**: (i) Honest in-memory + storeStage idempotente nativo via `ON CONFLICT`. `chunks.(document_id, index)` is already UNIQUE (`schema.ts:192`); `embeddings.(chunk_id, provider, model)` is already UNIQUE (`schema.ts:210`). storeStage uses `ON CONFLICT DO NOTHING/UPDATE` → re-runs safe without schema migration. Backlog `r4-api-documents-retry-economy` declared.

**User decision**: FAANG-grade autonomous call → (i) Honest in-memory with native idempotency.

### Q3: Where does `tokenBucket.consume()` happen in the new pipeline?

**Recommended**: per `embedder.embedBatch()` call inside the extracted `embedStage`. 1 RPM tick per OpenAI HTTP call (matches OpenAI tier-1 ceiling unit). tokenBucket + embedKey passed via `embedStage` deps so the consumption is at the actual call site rather than at stage-iteration boundary in the worker.

**User decision**: FAANG-grade autonomous → per-embedder-call inside embedStage.

### Q4: How does mid-stage cancellation work (F-dom-8)?

**Recommended**: per-job `AbortController` created in worker handler. Background `setInterval(500)` polls `docsRepo.get(docId).status`; flips `controller.abort()` if `status === 'deleting'`. Signal threaded through stage call chain: `embedStage(deps, prev, {signal})` → `embedder.embedBatch(_, {signal})` → undici fetch propagation. `clearInterval` in `finally` block.

**User decision**: FAANG-grade autonomous → poll + AbortController.

### Q5: What's the impact on R1.5 lib consumers?

**Codebase-first findings:**
- Only consumer of `pipeline.ingest()` outside packages/api is `packages/rag/tests/integration/pipeline/e2e.test.ts` + `packages/rag/scripts/dogfood-pipeline-e2e.sh`. Both are in-tree; no external consumers.

**Recommended**: preserve `createAnswerPipeline()` surface entirely. Internal refactor extracts 4 stage functions; `ingestImpl` rewritten as thin orchestrator over them. New EXPORTS under `looprag/pipeline`. **Q7 introduces a SMALL controlled breaking change** (orchestrator input now requires `doc_id`) — atomically updated in same slice; only consumer is in-tree.

**User decision**: FAANG-grade autonomous → backward-compat preserved at the orchestrator's public name; Q7 input-shape change applied atomically.

### Q6: What happens to `listCompletedStages` after this slice?

**Recommended**: REMOVE the `for-of` skip-on-retry usage in worker (`worker.ts:156`). With Q2=(i), every retry re-runs every stage; `storeStage` idempotency absorbs duplicates. `readCheckpoints` retained as audit-only API; `listCompletedStages` deprecated in code comments + slated for removal in backlog `r4-api-documents-retry-economy` (when BlobStore restores its meaning).

**User decision**: FAANG-grade autonomous → remove the cosmetic skip; honest about what the checkpoint table represents in this slice.

### Q7: Who owns the documents row INSERT? (surfaced during Q5)

**Codebase-first findings:**
- `packages/api/src/server/handlers/documents.ts` already INSERTs documents row at POST /raw time via `repository.create(input)`. Worker receives `{doc_id}` via `IngestJobPayload.data.doc_id`. **Api worker EXPECTS the row to exist.**
- `packages/rag/src/pipeline/ingest.ts:100,106-116` ALSO creates documents row via `makeId('doc')` + `pool.query('INSERT documents ...')`. **Conflict.**

**Recommended**: lib stages must NOT INSERT documents. Lifecycle is 100% api-owned. `pipeline.ingest()` orchestrator's input shape changes from `{source, collection_id, metadata?}` → `{source, doc_id, collection_id, metadata?}`. The orchestrator's behavior for non-api consumers: caller passes `doc_id`, lib operates on pre-existing row. Internal e2e test + dogfood script updated atomically.

**User decision**: FAANG-grade autonomous → lib stages are data-pure (parse/chunk/embed) + storeStage receives doc_id from caller; no INSERT documents anywhere in lib.

## Architectural outputs for `/to-plan` to consume

### Lib refactor scope (`packages/rag/`)

- NEW directory `packages/rag/src/pipeline/stages/`:
  - `parse-stage.ts` — `parseStage(deps: {loader: Loader<unknown>}, input: {source}): Promise<ParsedDoc>`
  - `chunk-stage.ts` — `chunkStage(deps: {chunker: Chunker<unknown>}, parsed: ParsedDoc): Promise<ChunkedDoc>`
  - `embed-stage.ts` — `embedStage(deps: {embedder: Embedder, tokenBucket?: TokenBucket, embedKey?: string}, chunked: ChunkedDoc, opts?: {signal?: AbortSignal}): Promise<EmbeddedDoc>`
  - `store-stage.ts` — `storeStage(deps: {pool: Pool}, embedded: EmbeddedDoc, target: {doc_id: string, collection_id: string}): Promise<StoreResult>` — uses `ON CONFLICT` for idempotency
- REFACTOR `packages/rag/src/pipeline/ingest.ts`:
  - Drop `makeId('doc')` and `INSERT documents` (moves to api handler)
  - Drop `UPDATE documents SET status=...` (moves to api worker)
  - `ingestImpl` becomes: `parseStage → chunkStage → embedStage → storeStage`
  - `IngestInput.doc_id: string` ADDED as required (Q7 breaking change)
- UPDATE `packages/rag/src/pipeline/index.ts` — re-export 4 stage functions
- UPDATE `packages/rag/tests/integration/pipeline/e2e.test.ts` — pass `doc_id` (atomic Q7 migration)
- UPDATE `packages/rag/scripts/dogfood-pipeline-e2e.sh` — same

### Api change scope (`packages/api/`)

- REFACTOR `packages/api/src/worker.ts`:
  - Remove placeholder `executeStage` and the `LOOPKNOWLEDGE_ALLOW_PLACEHOLDER_WORKER` env gate (slice's main deliverable)
  - REMOVE the `LOOPKNOWLEDGE_ALLOW_PLACEHOLDER_WORKER` env check in `bootWorker`
  - Add `AbortController` + background `setInterval(500)` status poll; abort on `status='deleting'`
  - Remove `listCompletedStages` skip-on-retry usage (cosmetic per Q6)
  - Inject lib deps: `loader: Loader<unknown>`, `chunker: Chunker<unknown>`, `embedder: Embedder`, `pool: Pool` (already available)
  - `executeStage(stage, doc)` becomes `switch(stage) { case 'parsing': return parseStage(...) ... }`
  - Wire tokenBucket + embedKey through to `embedStage` deps (currently consumed at `worker.ts:166-168`; move INTO the embed-stage call)
- Update `packages/api/src/worker.test.ts` + `worker-boot.test.ts` — new stage call expectations; drop placeholder env check
- Update Dockerfile or docker-compose worker `command:` if any env opt-in remains (none should after slice)

### Goal SMART metric (replaces Risk 10 in R4.1.3 plan)

`SLICE_SLUG=r4-api-worker-pipeline-wiring LOOPKNOWLEDGE_PG_URI=... OPENAI_API_KEY=... pnpm --filter looprag-api dogfood-run` returns **DOGFOOD_PASS** with extended s002 scenario asserting:
- `documents.status = 'ready'` after POST /raw + ≤30s wait
- raw `SELECT count(*) FROM chunks WHERE document_id = $1` returns ≥ 1
- raw `SELECT count(*) FROM embeddings WHERE chunk_id IN (SELECT id FROM chunks WHERE document_id = $1)` returns ≥ 1
- `openai_cost_usd > 0` in evidence file (proves real embedder call occurred)
- Resolves R4.1.3 plan Risk 10 (Goal renegotiation) — Goal is now FULL-loop verifiable

### Wiring triad per new symbol

- `parseStage` / `chunkStage` / `embedStage` / `storeStage` (lib):
  - (a) caller: `pipeline.ingest()` orchestrator + api worker `executeStage`
  - (b) integration test: extended `tests/integration/pipeline/e2e.test.ts` exercises each stage independently AND via orchestrator
  - (c) runtime metric: existing R1.5 e2e gate (`dogfood-pipeline-e2e.sh`) extended to assert per-stage call counts via spy embedder
- `bootWorker` (api): no longer requires `LOOPKNOWLEDGE_ALLOW_PLACEHOLDER_WORKER`; worker-boot.test.ts updates
- Mid-stage abort flow:
  - (a) caller: worker's `setInterval` status poll
  - (b) integration test: NEW test in `tests/integration/worker-pipeline-abort.test.ts` — POST DELETE during mid-batch; assert no chunks/embeddings written for cancelled doc
  - (c) runtime metric: `worker_abort_mid_stage_observed` evidence field

### Honesty notes (operator-visible after slice)

1. POST /retry RE-PAYS OpenAI cost on re-embed (Q2 deferral). Documented in OpenAPI + release notes.
2. No BlobStore — CLAUDE.md #9 remains deferred. storeStage's `output_ref` checkpoint payload is a marker only (`'completed:<docId>:<stage>'`); audit-only.
3. Removal of `LOOPKNOWLEDGE_ALLOW_PLACEHOLDER_WORKER` boot gate — production deploys no longer require the env opt-in. **R4.1.3 plan Risk 7 resolved; production-ready story unlocked for the worker path.**

### Out-of-scope (rolling into other backlog)

- Auth — `r4-api-documents-tenancy-and-authz` (separate slice; `LOOPKNOWLEDGE_ACK_NO_AUTH=1` boot gate remains until then)
- DNS rebind — `r4-api-documents-dns-rebind-pin` (separate; egress firewall mitigation in place)
- Skip-on-retry economy — `r4-api-documents-retry-economy` (separate; this slice intentionally re-pays)
- Multi-worker scale — `r4-api-worker-horizontal-scale` (separate; `replicas: 1` cap remains)

## Recommended next step

`/to-plan r4-api-worker-pipeline-wiring` — the plan reads this grill output as primary context.
