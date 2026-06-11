# Phase 3 — Maturity Findings Report

**Agent:** maturity-detective
**Date:** 2026-06-10
**Scope:** `packages/core/src/` + `packages/api/src/` (TypeScript)
**Files inspected:** 81
**Findings:** 14 (4 medium, 10 low)

---

## Summary

The codebase shows strong engineering maturity overall: well-documented modules,
thorough error handling with typed domain errors, consistent DIP via interfaces,
and a clear architectural layering. The findings below are refinement signals,
not structural issues.

The dominant pattern is **copy-paste duplication in the API handler layer** (3
medium-severity findings targeting the same cross-cutting concern). A secondary
pattern is **magic literal proliferation** for the embedding dimension constant.

---

## Medium Severity (aggregate signal: handler layer duplication)

### M-1: `readJsonBody` helper duplicated across 3 handler files

| Field | Value |
|-------|-------|
| Files | `documents.ts:113`, `collections.ts:63`, `webhooks.ts:29` |
| Principle | DRY (Hunt & Thomas) |

Identical `readJsonBody<T>` function (try/catch JSON parse with `{} as T`
fallback) is copy-pasted into three handler modules. The `handler-errors.ts`
module already serves as a shared handler utility -- `readJsonBody` belongs
there.

**Remediation:** Extract into `_internal/handler-errors.ts` or a new
`_internal/handler-utils.ts`. The webhooks variant (returns `unknown` vs `T`)
should be unified to the generic version.

### M-2: `notFound` helper duplicated across 3 handler files

| Field | Value |
|-------|-------|
| Files | `documents.ts:125`, `collections.ts:75`, `webhooks.ts:37` |
| Principle | DRY (Hunt & Thomas) |

Each file defines its own `notFound(c, id)` returning `{ error:
"<entity>_not_found", id }` with status 404. Shape is identical; only the entity
name differs.

**Remediation:** Extract `notFoundResponse(c, entityName, id)` into
`handler-errors.ts`. Call as `notFoundResponse(c, "document", id)`.

### M-3: Inline fetcher closure repeated in `documents.ts`

| Field | Value |
|-------|-------|
| File | `documents.ts` lines 338-353 and 611-625 |
| Principle | DRY (Hunt & Thomas) |

The default `fetch`-with-size-cap closure is duplicated between `POST
/v1/documents/url` and `PUT /v1/documents/:id/url`. Both carry identical
Content-Length cap, byte-length check, and error messages.

**Remediation:** Extract a named `defaultFetchWithSizeCap(url, maxBytes)`
function at the top of the file.

### M-4: Magic literal 1536 defined independently in 3 production files

| Field | Value |
|-------|-------|
| Files | `vector-retriever.ts:39` (exported), `ingest.ts:37` (private), `worker-stage-executor.ts:171` (raw literal) |
| Principle | DRY (Hunt & Thomas), Clean Code Ch.17 (Named Constants) |

The pgvector schema dimension `1536` is defined or used independently in three
production modules. `vector-retriever.ts` already exports `EMBEDDINGS_DIM` --
the other two should import it rather than re-declare.

**Remediation:** Import `EMBEDDINGS_DIM` from `@usetheo/rag/retrievers` (or
move the constant to the DB schema module as the single canonical source).
Replace the raw `1536` in `worker-stage-executor.ts` and the private `const` in
`ingest.ts`.

---

## Low Severity

### L-1: WHAT comment at `store-stage.ts:62`

Comment "Return aborted sentinel; orchestrator skips status transition."
verb-paraphrases the return statement. Clean Code Ch.4. Rewrite to lead with the
WHY.

### L-2: WHAT comment at `webhook-endpoints-store-pg.ts:232`

Comment "Increment attempt_count + set delivered_at" paraphrases the SQL UPDATE.
Lead with the Drizzle-specific rationale instead.

### L-3: TODO without ticket reference at `token-bucket.ts:65`

`TODO(EC-LRU)` references a plan-internal label, not an external issue tracker.
File a GitHub issue and reference it.

### L-4: Vague variable `result` at `vector-retriever.ts:131`

In a 75-LOC `retrieve()` method, `result` carries no semantic signal. Rename to
`queryResult` or `retrievalRows`. Clean Code Ch.2.

### L-5: Vague variable `result` at `worker.ts:246`

In a 140-LOC handler closure, `result` holds a stage execution output. Rename to
`stageOutput`. Clean Code Ch.2.

### L-6: `PipelineCtx` fields typed as `unknown` at `worker.ts:103-108`

All inter-stage fields (`parsed`, `chunked`, `embedded`, `stored`) are `unknown`,
forcing unsafe `as` casts in `worker-stage-executor.ts`. Type them with their
actual shapes (`ParsedDoc`, `ChunkedDoc`, `EmbeddedDoc`, `StoreResult`).
Effective TypeScript Item 43.

### L-7: Silent catch at `documents.ts:409`

Empty catch block swallows pg-boss cancel error. Comment promises "log +
continue" but has no log call. Add `logger.warn` or remove the misleading
comment. Unbreakable Rule 8.

### L-8: Silent catch at `collections.ts:55`

Empty catch block in `emitCollectionEvent` swallows the error entirely. The
`logger` dep exists on `CollectionsWebhookDeps` but is not used in the catch.

### L-9: `readJsonBody` returns `{} as T` -- type-level lie

The generic parameter `T` provides false type safety when `{} as T` is returned.
Downstream code uses typeof guards anyway. Adopt the Zod-based parsing pattern
used by `retrievals.ts` and `answers.ts`. Effective TypeScript Item 43.

### L-10: `isInfraRetrieverError` uses string-includes on error messages

Classifying infra vs client `RetrieverError` by `message.includes(...)` is
fragile -- breaks silently if core lib rewrites the message. Add a structured
error `kind` field to `RetrieverError`. Clean Code Ch.7.

---

## Patterns NOT found (positive signals)

- **No `range(len())` antipattern** -- N/A (TypeScript project; pattern is
  Python-specific).
- **No verbose boolean returns** -- the `url-safety.ts` functions use concise
  `if (cond) return true` chains, which are appropriate for their lookup-table
  structure.
- **No `try/catch: pass` (silent swallow)** -- the two empty-catch findings
  above are the only instances; both are documented as best-effort with explicit
  rationale. The codebase otherwise exhibits strong error-handling discipline.
- **No placeholder variable names** -- no `foo`, `bar`, `baz`, `xyz`, `tmp` in
  production code.
- **Comments are overwhelmingly WHY-focused** -- the codebase's comment culture
  is excellent (citing ADRs, edge-case IDs, plan references). Only 2 minor
  WHAT-comment instances found.
