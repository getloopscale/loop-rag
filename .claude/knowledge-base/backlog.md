# Backlog

Tracked future work that was deliberately deferred (YAGNI / out-of-scope / pre-existing debt). Each item names the slice or ADR that deferred it.

## Architecture / SRP

- **`r-api-documents-ts-srp-split`** — `packages/api/src/server/handlers/documents.ts` is 685 LoC (pre-existing overflow; >500 budget). Extract the pure helpers (`parseMultipartUpload`, `fetchPinned`, `createOrReturnCached`, validation helpers) and/or split the ingest handlers into co-located modules to bring it within the architecture.md §3 file-size budget. Deferred by ADR 0004 (r4-api-openapi-public) — out of scope for an additive OpenAPI-documentation slice + the slice's "handlers unchanged" / "sem re-trabalho" constraint. Already flagged by the 2026-06-19 architecture audit (documents.ts SRP).

## OpenAPI / DRY consistency

- **`r-api-openapi-shared-helpers`** — the `bearerAuth` security tuple (`[{ bearerAuth: [] }]`) and the inline error-envelope schema (`z.object({ error: z.string() }).passthrough()`) are duplicated across the 8 migrated handlers under per-file aliases (review finding F-arch-1, MEDIUM). Extract a shared `_internal/openapi.ts` exporting `BEARER_SECURITY` + `errorEnvelope()` once the next OpenAPI touch happens (Rule-of-3 already crossed). Low risk, documentation-only.
- **`r-api-openapi-uniform-registration-locus`** — two registration loci coexist (in-handler for 6 domains; composition-root `app.ts` for retrievals/answers, which mount conditionally — see ADR 0004). Consider making every handler export its `*RouteDefs` and registering all from a single composition-root loop for one invariant (review finding F-arch-2, MEDIUM).

## Audit-rotation tooling

- **`/audit-rotate`** — promotion trigger for `.claude/rules/audit-trail-rotation.md` (not yet implemented; rotation is manual until then).

- **`r4-api-elements-put-file-reextract`** — wire element re-extraction into PUT `/v1/documents/{id}/file` (documents-content.ts), mirroring the PUT /raw+/url re-extract (T4.2). Deferred in r4-api-elements (documents-content.ts has its own deps surface). Chunk re-ingest on /file is unaffected.
