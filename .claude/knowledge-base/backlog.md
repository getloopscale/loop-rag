# Backlog

Tracked future work that was deliberately deferred (YAGNI / out-of-scope / pre-existing debt). Each item names the slice or ADR that deferred it.

## Correctness / multi-provider

- **`m7-embedder-identity-consistency-guard`** — fail-fast guard so a collection ingested with one embedder identity `(provider, model)` cannot be queried with a different one (cross-model vectors are incomparable → silent garbage retrieval). M7 blueprint ADR D3 / EC-2. **Deferred** during M7 implementation per the plan's EC-1 honest-wiring contract: the retrieval path does NOT read a collection's stored embedder identity today, so wiring requires a new retriever-contract method + a per-retrieval read (`SELECT DISTINCT provider, model FROM embeddings WHERE collection…`) — disproportionate to M7's adapter+selection scope. A pure `assertEmbedderMatchesCollection` helper was prototyped + tested then removed (no orphan/dead export shipped). **Operational constraint until shipped (documented in `selectEmbedder`):** do NOT change `LOOPKNOWLEDGE_EMBEDDER_PROVIDER`/model on a populated collection. Follow-up milestone wires the guard at the answer/retrieval boundary.

## Architecture / SRP

- **`r-api-documents-ts-srp-split`** — `packages/api/src/server/handlers/documents.ts` is 685 LoC (pre-existing overflow; >500 budget). Extract the pure helpers (`parseMultipartUpload`, `fetchPinned`, `createOrReturnCached`, validation helpers) and/or split the ingest handlers into co-located modules to bring it within the architecture.md §3 file-size budget. Deferred by ADR 0004 (r4-api-openapi-public) — out of scope for an additive OpenAPI-documentation slice + the slice's "handlers unchanged" / "sem re-trabalho" constraint. Already flagged by the 2026-06-19 architecture audit (documents.ts SRP).

## OpenAPI / DRY consistency

- **`r-api-openapi-shared-helpers`** — the `bearerAuth` security tuple (`[{ bearerAuth: [] }]`) and the inline error-envelope schema (`z.object({ error: z.string() }).passthrough()`) are duplicated across the 8 migrated handlers under per-file aliases (review finding F-arch-1, MEDIUM). Extract a shared `_internal/openapi.ts` exporting `BEARER_SECURITY` + `errorEnvelope()` once the next OpenAPI touch happens (Rule-of-3 already crossed). Low risk, documentation-only.
- **`r-api-openapi-uniform-registration-locus`** — two registration loci coexist (in-handler for 6 domains; composition-root `app.ts` for retrievals/answers, which mount conditionally — see ADR 0004). Consider making every handler export its `*RouteDefs` and registering all from a single composition-root loop for one invariant (review finding F-arch-2, MEDIUM).

## Audit-rotation tooling

- **`/audit-rotate`** — promotion trigger for `.claude/rules/audit-trail-rotation.md` (not yet implemented; rotation is manual until then).

- ~~**`r4-api-elements-put-file-reextract`**~~ — RESOLVED in r4-api-elements /review (commit bd782dc): PUT `/v1/documents/{id}/file` now deletes + re-extracts elements (documents-content.ts + app.ts wiring).

- **`r4-api-elements-pdf-bbox-ingest-unpdf-worker`** — wire PDF **bbox** element extraction into the ingest path. Blocked: unpdf's `extractText` (used by `fileToText` for `raw_content`) and `getDocumentProxy` (used by the bbox `createUnpdfReader`) cannot coexist in one process (pdfjs worker `DataCloneError`); `fileToText` also flattens md/html. Multipart uploads currently extract `char_index` over the parsed text. The bbox capability ships + is integration-tested standalone (getDocumentProxy alone). Fix needs either a single-pass PDF read (text for raw_content + bbox from the same getDocumentProxy document) or an unpdf worker-isolation config.
