# ADR 0005 — `@usetheo/rag/vectorstore` schema coupling contract for R4.1.3

**Status:** Accepted (extends ADR 0003)
**Date:** 2026-06-06
**Slice:** `r4-api-documents` (R4.1.3)
**Review finding:** F-arch-14 (LOW) — review report `.claude/knowledge-base/reviews/r4-api-documents-review-2026-06-06.md`
**Related ADRs:** 0003 (collections subpath export), plan D7 (schema additions in lib), plan D10 (Drizzle in @usetheo/rag-api)

## Context

R4.1.3 added Drizzle table imports from `@usetheo/rag/vectorstore` into two NEW api modules:

- `packages/api/src/server/store/documents-store-pg.ts` — imports `documents`, `DocumentRow`
- `packages/api/src/server/store/checkpoints-store-pg.ts` — imports `document_checkpoints`, `DocumentCheckpointRow`

This extends the ADR-0003 trade-off (lib stays stateless but schema is a public boundary) from `collections` (one table, R4.1.2) to `documents` + `document_checkpoints` + `collection_quotas` (three tables) plus their `$inferSelect` row types. Without an explicit contract documenting WHICH columns are "public" vs "internal", any lib refactor that touches a column type will silently break api typecheck across the workspace — a coupling regression that the review correctly flagged.

## Decision

Until the `@usetheo/rag-schema` extraction ships (triggered when a third consumer appears per Unbreakable Rule 11 Rule of 3 — counting `@usetheo/rag` + `@usetheo/rag-api` as the two existing consumers), the schema coupling contract is:

### Schema columns covered by SEMVER (breaking change → lib major bump)

For tables exported via the `./vectorstore` subpath, the following columns are PUBLIC contract:

**`collections`** (full table — already public per ADR 0003):
- `id`, `name`, `metadata_schema`, `created_at`

**`documents`** (added by R4.1.3 T1.2):
- `id`, `collection_id`, `status`, `name`, `source_type`, `source_uri`, `sha256_hash`, `idempotency_key`, `metadata`, `created_at`, `updated_at`

**`document_checkpoints`** (added by R4.1.3 T1.2):
- `doc_id`, `stage_name`, `output_ref`, `completed_at`

**`collection_quotas`** (added by R4.1.3 T1.2, currently unused per F-arch-11):
- `collection_id`, `monthly_doc_count_limit`, `monthly_storage_gb_limit`, `monthly_embed_usd_limit`, `created_at`, `updated_at`

Breaking changes to these columns (rename, type change, drop) require:
1. A lib MAJOR version bump (semver MAJOR for `@usetheo/rag`).
2. Coordinated update of consuming api modules in the same release cycle.
3. A migration script in `packages/rag/src/vectorstore/migrations/` capturing the rewrite.
4. CHANGELOG entries in BOTH packages under `[Unreleased] § Changed`.

### Schema columns NOT covered by semver (lib may mutate freely)

The following columns may be added, removed, or retyped within MINOR releases of `@usetheo/rag`:

**`documents`**: `current_step`, `external_id`, `size_bytes`, `page_count`, `chunk_count`, `errors`.

These are intentionally omitted from the `CreateDocumentInput` slice-mínimo shape (see F-db-7 inline doc at `packages/api/src/server/store/documents-store-pg.ts:84-100`); they are written by the real `pipeline.ingest` (backlog `r4-api-worker-pipeline-wiring`) or by future lib-internal denormalisation. The api package does NOT read these fields today.

### Non-schema lib exports

Drizzle's `$inferSelect` row types (`DocumentRow`, `DocumentCheckpointRow`, `CollectionRow`) propagate column changes at TYPE level. Breaking lib changes to ANY exported column — even one classed as "internal" above — WILL break api typecheck through the row types. This is intentional: the typecheck failure is the early-warning signal that prompts a coordinated bump.

## Consequences

### Positive

- The contract is explicit: api maintainers know which columns are safe to depend on.
- Future lib refactors of "internal" columns (e.g., `errors` schema migration) do not require api recompilation.
- The Rule of 3 trigger for `@usetheo/rag-schema` extraction is documented — when a 3rd consumer lands (e.g., `@usetheo/rag-sdk-ts`), this ADR is the input for the extraction.

### Negative

- The api package has compile-time coupling to lib's schema evolution; minor refactors that touch "public" columns require workspace-wide testing.
- This ADR is text, not code — there is no automated enforcement that a column added/removed in lib triggered the coordinated update. Mitigation: the workspace-wide `pnpm -r typecheck` catches breaking type changes; the CI pipeline runs both packages.
- The `collection_quotas` table is shipped today but unused (F-arch-11); the contract above puts its columns in "public" — when the quota-enforcement slice lands, callers will already be on a versioned contract.

## Alternatives considered

| Option | Rejected because |
|---|---|
| Extract `@usetheo/rag-schema` now | Rule 11 YAGNI — two consumers do not justify a new workspace package; the cost (refactor of all packages/rag imports + ROADMAP updates + version coordination) is higher than the benefit (decoupling a workspace already managed by a single repo). |
| Mark the entire `./vectorstore` export as `@experimental` | Hides the contract from readers; semver hedging without specifics is worse than a documented contract. |
| Define column-level annotations via JSDoc `@public`/`@internal` on the schema | Future improvement once api package matures; today the table above is the canonical map. |

## Promotion trigger to `@usetheo/rag-schema` extraction

The Rule of 3 fires when the 3rd consumer lands. Likely candidates:
- `@usetheo/rag-sdk-ts` (R4.2 — TypeScript SDK that needs typed row mirrors)
- `@usetheo/rag-dashboard` (R4.4 — if dashboard does any direct Drizzle reads)
- `theocloud-rag` (R4.5 — if the cloud runtime co-locates schema for migration management)

When triggered, this ADR is superseded by `@usetheo/rag-schema` package README + ROADMAP entry + ADR 0006.

## Cross-references

- ADR 0003 — `@usetheo/rag/vectorstore` subpath export (the precedent this ADR extends)
- Plan D7 + D10 — `r4-api-documents-plan.md`
- Review finding F-arch-14 (LOW) — `r4-api-documents-review-2026-06-06.md`
- Unbreakable Rule 11 (YAGNI) — `/home/paulo/.claude/CLAUDE.md § 11`
- Architecture rule § DIP — `.claude/rules/architecture.md § 2`
