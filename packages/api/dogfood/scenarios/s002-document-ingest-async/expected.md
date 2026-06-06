# s002-document-ingest-async — Expected outcomes

Async document ingest via real HTTP + real Postgres. Validates the
`/v1/documents` HTTP→Postgres surface ahead of the worker pipeline
composition (deferred to backlog `r4-api-worker-pipeline-wiring`).

## Sub-cases

| # | Name                            | What it proves                                                                                                  |
|---|---------------------------------|-----------------------------------------------------------------------------------------------------------------|
| 1 | `post_raw_creates_pending_doc`  | POST `/v1/documents/raw` returns 202 with `id: doc_*` + `status: 'pending'` + matching `collection_id`           |
| 2 | `duplicate_returns_cached`      | Second POST same content → 200 + `X-Idempotent: cached` + SAME id (proves real Postgres partial unique idx dedupe) |
| 3 | `invalid_collection_returns_404`| POST referencing non-existent collection → 404 `collection_not_found` (proves T4.2 23503 FK-violation mapping)   |
| 4 | `persistence_roundtrip_pg`      | env-gated by `SLICE_SLUG=r4-api-documents` — opens independent `pg.Client`, raw SELECT confirms documents row reached the DB (not just the in-process repo) |

## Verdict matrix

- All 4 PASS → `outcome: pass`
- Any sub-case fails → `outcome: partial` or `fail`
- Sub-case 4 is **skipped-as-passed** when `SLICE_SLUG` is NOT in
  `PG_BOUND_SLUGS` (no LOOPKNOWLEDGE_PG_URI, no DB roundtrip possible)

## Deferred from plan

- Full ingest happy-path polling until `status='ready'` — requires real
  worker pipeline composition (backlog `r4-api-worker-pipeline-wiring`)
  + worker subprocess spawn (backlog `r4-api-dogfood-worker-subprocess`)
- `SELECT chunks + embeddings counts > 0` after ingest — same reason
  (placeholder executeStage in worker.ts doesn't emit chunks/embeddings)
- POST `/v1/documents/:id/retry` — deferred at T4.2 to backlog
  `r4-api-documents-retry-endpoint`

## How to run

```bash
SLICE_SLUG=r4-api-documents \
LOOPKNOWLEDGE_PG_URI=postgresql://therag:therag@localhost:5433/therag \
OPENAI_API_KEY=sk-... \
  pnpm --filter looprag-api dogfood-run
```

OPENAI_API_KEY is required by the dogfood-run-golden-rule § 3 hard cap
even though this scenario does not call OpenAI (the placeholder
`executeStage` returns a marker output_ref without touching the embedder).
