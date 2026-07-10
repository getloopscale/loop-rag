# Blueprint — Multimodal chunk-typing foundation (`content_type` end-to-end) — ROADMAP-v2 M0

**Slug:** `multimodal-content-type-foundation`
**Date:** 2026-07-05
**Milestone:** ROADMAP-v2 M0
**Verdict target:** SHIPPABLE_WITH_CAVEATS — right-sized internal discovery (prior art is dominantly in-repo; two peers scanned for the modeling pattern). ADR D1 resolves the design fork.

## Research question

How should theo-rag persist and expose a per-chunk `content_type` (`text|image|audio|video|table`) so that (a) retrieval responses report the true modality, (b) callers can **filter** by modality, and (c) the write path lets a loader (starting with OCR→`image`) tag its chunks — reusing existing seams (M4 filter, M10 `content_type` field, the loaders/chunkers ports) without a parallel pipeline?

## Baseline (verified file:line)

| Seam | Anchor | State |
|---|---|---|
| Response field `content_type` | `packages/core/src/contract/chunk/scored-chunk.ts:27` | `z.string().default('text')` — forward-compatible, read-path only |
| Resolver (read) | `packages/core/src/domain/retrievers/_internal/content-type.ts:7-13` | reads `metadata['content_type']`, default `text` |
| Vector retriever read-site | `packages/core/src/domain/retrievers/vector-retriever.ts:197` | `content_type: extractContentType(row.metadata)` |
| Keyword retriever read-site | `packages/core/src/domain/retrievers/keyword-retriever.ts:123` | same |
| M4 filter → SQL | `packages/core/src/domain/retrievers/filter-composer.ts:3-4,223` | emits `c.metadata->>$KEY::text = $VAL::text` — targets **chunk** metadata jsonb; key is a bound param (injection-safe) |
| `chunks` table | `packages/core/src/infrastructure/db/schema.ts:326-340` | `metadata jsonb NOT NULL default '{}'`; **NO `content_type` column** |
| column-discriminator precedent | `elements.kind` at `schema.ts:391` | a sibling table already models content kind as a typed column |
| write path (insert) | `packages/core/src/domain/pipeline/_internal/insert-chunks-embeddings.ts:60-76` | INSERT columns fixed; `metadata` = `JSON.stringify(fragment.meta)` |
| chunk meta type | `packages/core/src/domain/chunkers/types.ts:41-58` (`ChunkedFragmentMeta`) | **no** content_type/media field |
| OCR loader | `packages/core/src/domain/loaders/ocr-loader.ts:52-58` | emits `{sourceUri, chunkIndex:0}` — no modality hint (natural injection point) |
| migration convention | `migrations/0015_document_version.sql` | drizzle-kit generated `ALTER TABLE … ADD COLUMN … DEFAULT … NOT NULL`; next = `0017` |
| **reserved-key hazard** | `packages/core/src/contract/_shared/metadata-value.ts:31,38-40` | `chunk_content_type` is a RESERVED metadata key (rejected from user metadata) — **but the resolver reads the bare, unreserved `content_type`** |

## ADR D1 — dedicated `chunks.content_type` column (Option B), not the metadata jsonb (Option A)

**Decision:** persist modality as a typed, additive `chunks.content_type text NOT NULL DEFAULT 'text'` column (migration `0017`), make it the response authority, teach the filter-composer that `content_type` is a **promoted column field** (emit `c.content_type` instead of `c.metadata->>'content_type'`), and give the write path a way to set it (loader/chunker meta → column at insert). OCR tags `image`.

**Alternatives considered:**
- **Option A — ride the existing `metadata` jsonb** (`content_type` as a metadata key). Rejected: (1) **the reserved-key hazard** — the system reserves `chunk_content_type` yet the resolver reads the unreserved `content_type`; a user's metadata could shadow the system discriminator (a real correctness bug, `metadata-value.ts:31` vs `content-type.ts:9`). A column cannot be shadowed. (2) Not cheaply indexable for modality-filtered recall (the north-star metric). (3) Typo-prone string key. Peer precedent exists (r2r rides the metadata dict — `r2r/py/core/providers/ingestion/unstructured/base.py:404-437`) but its weaknesses are exactly what the hazard exposes.
- **Do nothing (defer to M1).** Rejected: M1 (audio) and every later modality need a correct, queryable typing primitive first; the M10 seams were pre-wired specifically for this milestone.

**Why Option B is FAANG-correct:** matches llama-index's first-class discriminator (`ObjectType`/`Modality` enum TEXT/IMAGE/AUDIO/VIDEO — `llama-index/.../schema.py:227,235`, `get_type()` at `:324`) and the repo's own `elements.kind` column precedent. Typed, indexable, honest schema, immune to user-metadata shadowing.

## ADR D2 — reconcile the `content_type` vs `chunk_content_type` naming

The response field, resolver, and roadmap comments all use **`content_type`**; the reserved-metadata-key list uses **`chunk_content_type`**. The column adopts **`content_type`** (matches the public response contract — `scored-chunk.ts:27`). `chunk_content_type` stays in `RESERVED_METADATA_KEYS` as defensive reservation (harmless; prevents a user from re-introducing the shadow via that alias too). The plan documents this so the naming is intentional, not accidental.

## ADR D3 — keep `extractContentType` as a legacy fallback, column is authority

Both retrievers switch to `content_type: row.content_type ?? extractContentType(row.metadata)` — the column is the source of truth; the metadata resolver remains only as a fallback for any row written before the column existed (defensive; the `NOT NULL DEFAULT 'text'` means there are none in practice, but the fallback costs nothing and de-risks the migration ordering).

## Coverage Corner 1 — Integration tests (how peers/this repo prove it)

- This repo pins schema/retrieval against **real Postgres** in `packages/core/tests/integration/**` (e.g. `retrievers/vector-retriever.integration.test.ts`, `_schema/schema-introspection.test.ts`). M0's proof: ingest a PNG (OCR) → chunk row has `content_type='image'` (raw SELECT) → modality-filtered retrieval (`{content_type:{$eq:'image'}}`) returns it; a text doc stays `text` and is excluded by the filter. Precedent for real-PG additive-column tests: the M11 `documents.version` integration tests + the #74 `documents-reingest-pg.integration.test.ts`.
- Migration applied against real PG in the integration harness (the schema-introspection test asserts the live column set).

## Coverage Corner 2 — Dependencies

- **Zero new runtime dependencies.** M0 uses only: drizzle-kit (already the migration tool, `drizzle.config.ts`), the existing `pg` driver, the existing filter-composer, and `tesseract.js` (already an optionalDependency for OCR). No new package enters `package.json`. (`/deps-audit` will confirm the empty delta.)

## Coverage Corner 3 — Tools

- **Migration:** drizzle-kit `db:generate` emits `0017_*.sql` (`ALTER TABLE "chunks" ADD COLUMN "content_type" text DEFAULT 'text' NOT NULL`). Additive non-volatile default → metadata-only change on PG ≥ 11 (no table rewrite, no backfill SQL). Apply via the existing migrate runner.
- **Test runner:** vitest (`vitest.integration.config.ts` for the real-PG proof; unit config for the loader/filter unit tests).
- **Lint/type:** eslint + tsc (`pnpm -r`), the existing gates.

## Coverage Corner 4 — Techniques

- **Promoted-field filtering:** teach `filter-composer.ts` a small allowlist of column-promoted fields (`content_type`) → emit `c.content_type <op> $VAL` instead of `c.metadata->>$KEY`. Mirrors how `page_number`/`section_title` are already dedicated columns (but not yet filterable — content_type is the first promoted filterable column). Keep the bound-parameter injection defense.
- **Write-path threading:** add an optional `contentType?: string` to `LoadedChunkMeta` + `ChunkedFragmentMeta`; the OCR loader sets `image`; `insert-chunks-embeddings.ts` writes `fragment.meta.contentType ?? 'text'` into the new column (in addition to whatever stays in the jsonb). Single source of truth = the column.
- **Backward-compat:** `NOT NULL DEFAULT 'text'` + the `?? extractContentType(row.metadata)` fallback means existing corpora and existing consumers are unaffected (the field was already defaulted in the response).

## Prior Art & Related Work

- **llama-index** — first-class node discriminator: `ObjectType` enum (`schema.py:227`), `Modality` enum TEXT/IMAGE/AUDIO/VIDEO (`schema.py:235`), `get_type()` per node (`schema.py:324,806-808,889-890`), typed subclass carries payload (`ImageNode`, `schema.py:852-890`). → validates the **typed-field** (column) approach.
- **r2r** — `DocumentType` enum by MIME/modality (`r2r/py/shared/abstractions/document.py:18-75`) + per-chunk element type carried in the metadata dict (`r2r/py/core/providers/ingestion/unstructured/base.py:404-437`). → the Option-A pattern we reject for the reserved-key hazard.
- **In-repo** — `elements.kind` column (`schema.py:391`); M10 pre-wired `content_type` field + resolver + reserved-key slot; M4 filter engine.

## Open questions (→ resolved in the plan)

- Should modality be a Postgres `enum` type or a plain `text` column? → plan: **plain `text`** (forward-compat for future modalities without a migration to alter the enum; validated at the Zod contract layer, not the DB — matches `documents.status` being `text` not a PG enum).
- Index on `chunks.content_type`? → plan: **defer the index** (YAGNI) until modality-filtered recall volume justifies it; the column is indexable when needed. Document as a follow-up.
