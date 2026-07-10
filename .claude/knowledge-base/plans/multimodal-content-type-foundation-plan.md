---
slug: multimodal-content-type-foundation
milestone_id: M0
roadmap: ROADMAP-v2.md
created_at: 2026-07-05
goal: Persist a per-chunk `content_type` column end-to-end so retrieval reports true modality and callers can filter by it, proven against real Postgres.
---

# Plan — Multimodal chunk-typing foundation (`content_type` end-to-end) — ROADMAP-v2 M0

## Context

ROADMAP-v2 (Multimodal Ingestion) M0. The competitive teardown of Ragie
(`.claude/knowledge-base/competitive/ragie-analysis-2026-07-03.md`) named multimodal the #1
remaining gap. Every later modality (M1 audio, M2 video, M3 tables/images) needs a **correct,
queryable per-chunk modality primitive** first. Today `content_type` is a response-only default
(`scored-chunk.ts:27`), read from `metadata.content_type` by a resolver (`content-type.ts`), with
**no persistence, no filterability, and a latent reserved-key hazard** (`chunk_content_type` is
reserved yet the resolver reads the unreserved `content_type` — `metadata-value.ts:31`). This
milestone makes modality a typed, filterable column, and proves it on the OCR→`image` path we
already own. Grounded in the discovery blueprint
`.claude/knowledge-base/discoveries/blueprints/multimodal-content-type-foundation-blueprint.md`
(ADR D1: dedicated column; D2: naming reconciliation; D3: legacy fallback).

Complies with `.claude/rules/architecture.md` (DIP — the column write rides the existing
Loader→Chunker→insert path; no cross-layer leak), `.claude/rules/testing.md` (TDD + real-PG
integration for the DB boundary), `.claude/rules/error-handling.md` (typed contract validation at
the Zod boundary), and Unbreakable Rule 9/KISS (zero new deps — reuses drizzle-kit, the M4
filter-composer, and the M10 seams).

## Goal

Add a typed, filterable `chunks.content_type` column populated end-to-end (OCR→`image` as first
proof), such that modality-filtered retrieval against real Postgres returns the correctly-typed
chunks — verified by a green `pnpm -r test` including a new real-PG integration test.

**Metric:** the new real-PG integration test (`content-type-foundation.integration.test.ts`)
passes — ingest a PNG → `SELECT content_type FROM chunks` = `'image'` → retrieval with
`filter={content_type:{$eq:'image'}}` returns it and excludes a `text` doc.

## Baseline Context

### Files that will be touched

| File | LoC | Last touch (git) | Role |
|---|---|---|---|
| `packages/core/src/infrastructure/db/schema.ts` | ~400 | `0016_connections` (M16) | Drizzle schema; `chunks` at `:326-340` (no `content_type`) |
| `packages/core/src/infrastructure/db/migrations/0017_*.sql` | NEW | — | additive column migration (drizzle-generated) |
| `packages/core/src/domain/chunkers/types.ts` | ~80 | M8 | `ChunkedFragmentMeta` (`:41-58`, no content_type) |
| `packages/core/src/domain/loaders/types.ts` | ~60 | M8 | `LoadedChunkMeta` (`:11-18`, no content_type) |
| `packages/core/src/domain/loaders/ocr-loader.ts` | 61 | M8 | emits `{sourceUri,chunkIndex}` (`:52-58`) |
| `packages/core/src/domain/pipeline/_internal/insert-chunks-embeddings.ts` | 96 | #60/#74 | INSERT chunks (`:60-76`) |
| `packages/core/src/domain/retrievers/vector-retriever.ts` | ~210 | M10 | `mapRow` `:180`, content_type at `:197` |
| `packages/core/src/domain/retrievers/keyword-retriever.ts` | ~130 | M10 | `mapKeywordRow` `:115`, content_type at `:123` |
| `packages/core/src/domain/retrievers/build-retrieve-sql.ts` | ~80 | M10 | SELECT list (`:52-61`), WHERE (`:63`) |
| `packages/core/src/domain/retrievers/filter-composer.ts` | ~290 | M4 | filter→SQL; `composeField` `:207`, value `:223` |
| `packages/core/src/domain/retrievers/_internal/content-type.ts` | 13 | M10 | `extractContentType` resolver |
| `packages/core/src/contract/chunk/scored-chunk.ts` | 29 | M10 | `content_type` response field (`:27`) |

### Current callers / dependents

- `chunks` table: written only by `insert-chunks-embeddings.ts:60` (single write site); read by
  `build-retrieve-sql.ts` (vector) + `keyword-retriever.ts` SELECTs.
- `extractContentType`: called by `vector-retriever.ts:197` + `keyword-retriever.ts:123`.
- `filter-composer.composeFilter`: called by `vector-retriever.ts:127` + `keyword-retriever.ts:76`.
- `ScoredChunk.content_type`: consumed by the SDK (`packages/sdk`) + OpenAPI generation.
- `ocr-loader`: keyed by image MIME in `MIME_TO_LOADER` (`file-to-text.ts:43`).

### Domain glossary

- *chunk* — a stored text fragment (row in `chunks`).
- *content_type* — per-chunk modality discriminator (`text|image|audio|video|table`).
- *promoted field* — a filter key that maps to a dedicated column instead of `metadata->>`.
- *M4 filter-composer* — the Mongo-style filter → SQL translator.

### Architecture boundaries affected

The column write stays inside the domain pipeline (loader meta → chunker meta → insert helper).
The Zod contract (`scored-chunk.ts`) is the public surface. No interface/DIP boundary changes —
only a new optional meta field + a new column. Complies with `architecture.md` (typed schema,
composition-root-free change).

## Prior Art & Related Work

- **llama-index** — typed node discriminator `ObjectType`/`Modality` (TEXT/IMAGE/AUDIO/VIDEO),
  `get_type()` per node (`.claude/knowledge-base/references/llama-index/.../schema.py:227,235,324`).
  Validates the typed-column choice.
- **r2r** — content-type in the metadata dict (`.../r2r/py/core/providers/ingestion/unstructured/base.py:404-437`) — the Option-A pattern rejected (blueprint ADR D1).
- **In-repo** — `elements.kind` column precedent (`schema.ts:391`); M10 pre-wired the resolver + field; M4 filter-composer; M11 `documents.version` additive-migration precedent (`0015`).

## ADRs

### D1 — dedicated `chunks.content_type text NOT NULL DEFAULT 'text'` column (not metadata jsonb)
**Rationale:** the reserved-key hazard (`chunk_content_type` reserved vs `content_type` read —
`metadata-value.ts:31` vs `content-type.ts:9`) means a metadata key can be shadowed by user
metadata; a column cannot. Also indexable (north-star = modality-filtered recall) and typed.
**Alternatives:** (A) ride metadata jsonb — rejected (shadowing hazard, not indexable, typo-prone;
r2r precedent but exposes the exact hazard). (B) defer to M1 — rejected (every modality needs the
primitive first). **Cites:** `architecture.md` (typed schema over stringly-typed metadata),
Rule 9 (llama-index/elements.kind precedent).

### D2 — column named `content_type` (matches the public response field), `chunk_content_type` stays reserved
**Rationale:** the response contract (`scored-chunk.ts:27`), resolver, and SDK all use
`content_type`; the column adopts the same name. `chunk_content_type` remains in
`RESERVED_METADATA_KEYS` as defensive reservation (harmless). **Alternatives:** rename the column to
`chunk_content_type` — rejected (would diverge from the already-public `content_type` response
field, a breaking rename for zero gain).

### D3 — column is authority; `extractContentType(row.metadata)` kept as legacy fallback
**Rationale:** both retrievers read `row.content_type ?? extractContentType(row.metadata)`. The
`NOT NULL DEFAULT 'text'` means all rows have a column value; the fallback costs nothing and
de-risks migration ordering / any hand-seeded row. **Alternatives:** delete the resolver — rejected
(needless churn + removes the safety net; YAGNI cuts the other way here — keeping 6 lines is cheaper
than proving no legacy row exists).

### D4 — filter-composer promotes `content_type` to the column via a small allowlist
**Rationale:** `{content_type:{$eq|$in}}` must target `c.content_type`, not `c.metadata->>`. A
one-field promoted-column allowlist in `composeField` keeps the bound-parameter injection defense
and is the minimal change. **Alternatives:** dual-write content_type into metadata too so the
existing jsonb filter works unchanged — rejected (dual source of truth; DRY violation).

## Drawbacks & Risks

| Risk | Severity | Mitigation | Owner |
|---|---|---|---|
| Additive migration on a live corpus | MEDIUM | `NOT NULL DEFAULT 'text'` = metadata-only change on PG ≥ 11 (no rewrite, no backfill); schema-introspection integration test asserts the live column | impl |
| Promoted-field filter special-case introduces a SQL-injection seam | HIGH | reuse the existing bound-parameter path (`filter-composer.ts:221-224`); the column name is a compile-time literal, the value stays a bound `$param`; negative test asserts no interpolation | impl |
| Filter now targets a column some old rows defaulted to `text` | LOW | default `'text'` means old rows correctly answer `content_type='text'`; documented | impl |
| `extractContentType` fallback masks a missing column read | LOW | integration test asserts the value comes from the column (seed a row whose metadata says `image` but column says `text` → response is `text`) | impl |

## Unresolved Questions

- PG `enum` vs `text` for the column → **resolved: `text`** (forward-compat for future modalities
  without an ALTER TYPE; validated at the Zod layer like `documents.status`).
- Index on `chunks.content_type` → **resolved: defer** (YAGNI until modality-filter volume needs it;
  logged as a Followup).
- (none open at implement time.)

## Failure scenarios (external I/O — Postgres)

- Migration fails mid-apply → the migrate runner is transactional per file; a failed `0017` leaves
  the column absent (no partial column); integration harness re-applies. Expected: typed startup
  error, never a silent half-migrated schema.
- Retrieval SELECT references `c.content_type` before the migration ran → fails fast with a clear
  PG "column does not exist" (caught by the schema-introspection test in CI before any retrieval).

## Dependency Graph

```
Phase 1 (schema + write path) ──▶ Phase 2 (read + filter) ──▶ Phase 3 (real-PG integration proof)
   T1.1 migration ──▶ T1.2 write path ──▶ T1.3 OCR tag        (T2.* depend on the column existing)
```

## Phase 1 — Schema + write path

### T1.1 — Add `content_type` column to `chunks` + generate migration 0017
- **Why this step:** every read/filter/write below needs the column to exist. Additive, non-volatile
  default → no table rewrite (blueprint Coverage Corner 3). Follows the `0015_document_version`
  precedent.
- **Files to edit:** `packages/core/src/infrastructure/db/schema.ts` (add
  `content_type: text('content_type').notNull().default('text')` to `chunks`);
  `packages/core/src/infrastructure/db/migrations/0017_*.sql` (NEW, drizzle-generated);
  `migrations/meta/*` (drizzle journal, generated).
- **Deep dependency analysis:** `chunks` is written by `insert-chunks-embeddings.ts:60` and read by
  both retrievers + `build-retrieve-sql.ts`. Adding a defaulted column does not break the existing
  fixed-column INSERT (it omits the new column → default applies) until T1.2 adds it.
- **TDD:** `packages/core/tests/integration/_schema/schema-introspection.test.ts` — RED: assert
  `chunks` has a `content_type` column (`text`, `NOT NULL`, default `'text'`). GREEN: add the column
  + generate + apply the migration.
- **Acceptance criteria:** `information_schema.columns` shows `chunks.content_type text NOT NULL
  default 'text'`; migration file is drizzle-generated (quoted idents + statement-breakpoint).
- **DoD:** `pnpm --filter @usetheo/rag test` schema-introspection green against real PG; migration
  applies idempotently.
#### Concurrency tests
(none — single-threaded) — a DDL migration is applied once at startup; no runtime race.

### T1.2 — Thread `contentType` through loader/chunker meta → the column at insert
- **Why this step:** the write path is the actual gap (read path already exists). A loader signals
  modality via meta; the insert writes it to the authoritative column.
- **Files to edit:** `packages/core/src/domain/loaders/types.ts` (`LoadedChunkMeta` +
  `contentType?: string`); `packages/core/src/domain/chunkers/types.ts` (`ChunkedFragmentMeta` +
  `contentType?: string`); the chunkers that copy meta
  (`recursive-character-chunker.ts`, `heading-aware-chunker.ts`) propagate it;
  `packages/core/src/domain/pipeline/_internal/insert-chunks-embeddings.ts` (add `content_type` to
  the INSERT column list + value `fragment.meta.contentType ?? 'text'`).
- **Deep dependency analysis:** `insert-chunks-embeddings.ts:60-76` INSERT is the single write site;
  the ON CONFLICT clause (`:62`) must also set `content_type = EXCLUDED.content_type` so a re-ingest
  updates it (consistent with #74 re-ingest semantics).
- **TDD:** unit test (chunker meta propagation — a `LoadedChunk` with `meta.contentType='image'`
  yields a `ChunkedFragment` with `meta.contentType='image'`) + integration test (a fragment with
  `meta.contentType='image'` → `SELECT content_type FROM chunks` = `'image'`; absent → `'text'`).
- **Acceptance criteria:** column reflects `fragment.meta.contentType`; default `'text'` when unset;
  ON CONFLICT updates it on re-ingest.
- **DoD:** unit + integration green; no change to existing text-ingest behavior (still `'text'`).
#### Concurrency tests
(none — single-threaded) — the `INSERT … ON CONFLICT (document_id, index) DO UPDATE` upsert is
atomic at the DB; the existing #74 re-ingest concurrency tests already cover the racing-writer case
on this row, and `content_type` rides the same atomic statement (no new race surface).

### T1.3 — OCR loader tags its chunks `content_type='image'` (first non-text proof)
- **Why this step:** proves the write path end-to-end on a modality we already extract; the smallest
  real modality injection point.
- **Files to edit:** `packages/core/src/domain/loaders/ocr-loader.ts` (emit
  `meta.contentType: 'image'` on its `LoadedChunk`).
- **Deep dependency analysis:** `ocr-loader.ts:52-58` is the only emit site; keyed by image MIME in
  `MIME_TO_LOADER` (`file-to-text.ts:43`).
- **TDD:** unit test — the OCR loader's emitted `LoadedChunk.meta.contentType === 'image'` (stub the
  tesseract worker; deterministic, no real OCR).
- **Acceptance criteria:** OCR-emitted chunks carry `contentType:'image'`; text loaders unchanged.
- **DoD:** unit green.
#### Concurrency tests
(none — single-threaded) — a loader is a pure per-document transform with no shared state.

## Phase 2 — Read + filter

### T2.1 — Retrievers read `content_type` from the column (fallback to resolver)
- **Why this step:** make the column the response authority (ADR D3) so the true modality is
  reported, not the default.
- **Files to edit:** `packages/core/src/domain/retrievers/build-retrieve-sql.ts` (add `c.content_type`
  to SELECT); `vector-retriever.ts:197` (`content_type: row.content_type ?? extractContentType(row.metadata)`);
  `keyword-retriever.ts` SELECT + `:123` (same).
- **Deep dependency analysis:** the `mapRow`/`mapKeywordRow` row types gain `content_type`;
  `extractContentType` retained as fallback (ADR D3).
- **TDD:** integration test — a row with `content_type='image'` in the column → ScoredChunk
  `content_type='image'`; a row whose metadata says `image` but column is `text` → response `text`
  (proves the column is authority, not the metadata).
- **Acceptance criteria:** response `content_type` sourced from the column; fallback only when column
  is null (legacy).
- **DoD:** integration green for both retrievers.
#### Concurrency tests
(none — single-threaded) — a read-path SELECT + row mapping; no shared mutable state.

### T2.2 — Promote `content_type` to a filterable column in the filter-composer
- **Why this step:** the north-star is modality-filtered recall; `{content_type:{$eq|$in}}` must hit
  the column (ADR D4).
- **Files to edit:** `packages/core/src/domain/retrievers/filter-composer.ts` (`composeField` `:207`
  — a `PROMOTED_COLUMNS = new Set(['content_type'])`; when the field is promoted, emit
  `c.content_type` with the operator instead of `c.metadata->>$KEY`, keeping the value bound).
- **Deep dependency analysis:** the promotion must preserve the bound-parameter path
  (`:221-224`) — only the LHS changes from `c.metadata->>$KEY::text` to `c.content_type`; the RHS
  stays `$VAL` bound. `$in`/`$eq`/`$ne` supported; numeric ops N/A for a string column.
- **TDD:** unit test — `composeFilter({content_type:{$eq:'image'}})` emits a fragment referencing
  `c.content_type` (not `c.metadata`), with `image` as a **bound param** (assert the SQL string
  contains `c.content_type` and the params array contains `'image'`); a **negative test** —
  `{content_type:{$eq:"x'; DROP TABLE chunks;--"}}` keeps the value bound (no interpolation into the
  SQL string).
- **Acceptance criteria:** promoted field → column; injection defense intact; non-promoted keys still
  route to `c.metadata->>`.
- **DoD:** unit green (positive + negative/injection).
#### Concurrency tests
(none — single-threaded) — the filter-composer is a pure function (filter AST → SQL fragment); no
I/O, no shared state.

## Phase 3 — Integration proof (real Postgres)

### T3.1 — End-to-end real-PG proof: ingest PNG → filter by modality
- **Why this step:** the milestone's north-star metric; proves all pieces together against real PG.
- **Files to edit:** `packages/core/tests/integration/retrievers/content-type-foundation.integration.test.ts`
  (NEW).
- **Deep dependency analysis:** reuses the existing integration harness (Pool + migrate) like
  `vector-retriever.integration.test.ts`.
- **TDD:** the integration assertions below are the RED-first proof (write PNG → assert column + filter).
#### Concurrency tests
(none — single-threaded) — a sequential ingest-then-retrieve path; no shared mutable state.
- **Failure scenarios:** covered by the schema-introspection guard (column-missing fails fast) — see
  § Failure scenarios.
- **Acceptance criteria:** ingest a PNG (OCR, stubbed extractor for determinism) → raw
  `SELECT content_type FROM chunks WHERE document_id=…` = `'image'`; retrieval with
  `filter={content_type:{$eq:'image'}}` returns the image chunk; a co-ingested text doc has
  `content_type='text'` and is excluded by the filter; `{content_type:{$in:['image','text']}}`
  returns both.
- **DoD:** the new integration test green against `therag_pgvector`.

## Coverage Matrix

| Goal claim | Task(s) |
|---|---|
| Typed `chunks.content_type` column (additive migration) | T1.1 |
| Write path populates the column (loader/chunker meta → column) | T1.2 |
| OCR tags `image` (first non-text proof) | T1.3 |
| Response `content_type` sourced from the column | T2.1 |
| Modality is filterable (`$eq`/`$in`) | T2.2 |
| Real-PG end-to-end proof | T3.1 |
| Zero new deps | (deps-audit; no `package.json` change) |
| Backward-compat (existing corpora stay `text`) | T1.1 default + T2.1 fallback + T3.1 text-doc assertion |

## Global Definition of Done

- [ ] `pnpm -r test` green (unit + integration incl. the new real-PG proof).
- [ ] `pnpm -r typecheck` + `pnpm -r lint` clean (0 warnings).
- [ ] Migration `0017` drizzle-generated, applies idempotently against real PG.
- [ ] No new runtime dependency (`package.json` delta empty — deps-audit confirms).
- [ ] `CHANGELOG.md [Unreleased]` updated (Added: per-chunk `content_type` persistence + modality filter).
- [ ] SDK/OpenAPI: no surface change (the `content_type` response field already exists since M10) —
      confirm no drift; if the field's semantics doc needs a note, update it.
- [ ] `/code-quality` = PASS/PASS_WITH_CAVEATS; `/review` = READY_TO_MERGE.
- [ ] File-size budget: no touched file exceeds 500 LoC after edits.

## Final Phase — Integration Validation

Run the full chain: `pnpm -r test && pnpm -r typecheck && pnpm -r lint`, the real-PG integration
suite, and `/code-quality`. The plan is not complete until modality-filtered retrieval works
end-to-end against real Postgres and every Global DoD box is checked with evidence.

## Followups (out of scope, logged)

- Index on `chunks.content_type` when modality-filter volume justifies it.
- M1 (audio) will add `TranscriptionProvider` + `audio` content_type on this foundation.
