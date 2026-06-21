# Implementation summary — r4-api-elements (R4.1.7 elements)

- **Slug:** r4-api-elements
- **Date:** 2026-06-21
- **Branch:** develop
- **Plan:** `.claude/knowledge-base/plans/r4-api-elements-plan.md` (plan-confidence SHIPPABLE 94.8)
- **Blueprint:** `.claude/knowledge-base/discoveries/blueprints/r4-api-elements-blueprint.md` (SHIPPABLE_WITH_CAVEATS)
- **Validation:** `run_validation.py` exit 0 (overall PARTIAL — code_quality PASS, 0 FAIL; only WARN is dogfood_run, non-blocking by design)

## What shipped (11/11 tasks)

| Task | Commit | Summary |
|---|---|---|
| T0.1 | 8efbe697 | ElementExtractor interface + makeExtractElements dispatcher + UnknownElementFormatError |
| T1.1 | 67038efd | Markdown extractor (mdast position.offset + remark-gfm tables) |
| T1.2 | b1741971 | HTML extractor (hast position.offset; text-span for char_index round-trip) |
| T2.1 | 2f38e912 | Text extractor (paragraph split, char_index) |
| T2.2 | dfeed409 | PDF extractor (unpdf extractTextItems → bbox, top-left/y-down y-flip; PdfReader DIP seam) |
| T3.1 | bbc387cc | elements table + drizzle migration 0006 (journal idx:6) |
| T3.2 | 715bc316 | ElementsRepository (in-memory + pg), Element↔ElementRecord mappers, insertMany idempotent |
| T4.1+T4.2 | 14f92db2 | element-ingest orchestrator (best-effort, counters) wired at create boundary + re-extract on PUT |
| T5.1+T5.2 | f7affb40 | read-only API GET /v1/documents/{doc_id}/elements + /v1/elements/{id} + contract test (38 ops) |

## Verification

- `pnpm -r typecheck` — PASS
- `pnpm --filter @usetheo/rag lint` + `@usetheo/rag-api lint` — PASS (0 errors)
- core suite: 365 passed (53 files); api contract: 545 passed | 3 todo (49 files); api integration: 55 passed (13 files)
- `/v1/openapi.json`: 38 operations (incl. the 2 element routes, bearerAuth); healthz exempt
- Runtime-metric proof: `elements_extracted_total` observed non-zero in the ingest integration test (pillar c)

## Wiring triad

- Pillar (a) caller: `createNativeExtractElements` (constructs all 4 extractors) called by `element-ingest`, wired in `app.ts`; the read API handlers wired in `app.ts`.
- Pillar (b) integration test: elements-pg / elements-ingest / elements-api integration suites against real Postgres.
- Pillar (c) runtime metric: `elementMetrics.extracted_total` non-zero in integration.

## Deviations & deferrals (for /review)

1. **`remark-gfm@^4` added** — the plan declared "zero new deps", but GFM markdown tables require it. It is a native/deterministic parser plugin (MIT, no external service), within the Rule 9 spirit (which vetoes external layout SERVICES). `pnpm audit` clean. Deviation documented here + in the CHANGELOG.
2. **PDF bbox** — delivered for **multipart uploads** (the original buffer is available at the boundary). **URL-fetched PDFs** lack a buffer → extract `char_index` over the fetched text (ADR D4/D6). Honest limitation.
3. **PUT `/v1/documents/{id}/file` (documents-content.ts) element re-extract — DEFERRED.** PUT `/raw` + `/url` re-extract (T4.2); the multipart `/file` replace path lives in `documents-content.ts` with its own deps and was not wired for element re-extract this slice. Backlog: `r4-api-elements-put-file-reextract`. Chunk re-ingest on `/file` is unaffected.
4. **EC-7 (top-level walk)** + **EC-8 (URL-HTML-as-text)** — accepted v1 limitations per the edge-case review.

## Next

`/code-quality` then `/review` → READY_TO_MERGE.
