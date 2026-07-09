---
slug: hi-res-extraction
milestone_id: M3
created_at: 2026-07-09
goal: Extract structured tables and embedded images from DOCX/PPTX/XLSX (and embedded images from PDF) into modality-typed chunks, proven by a real-Postgres integration test, with the plain-text path regression-free.
---

# Plan — Hi-res extraction: tables + embedded images from PDF/Word/PPT (ROADMAP-v2 M3)

## Goal

Make a table-bearing DOCX/PPTX/XLSX produce chunks stored `content_type='table'` (markdown in
`text` + row/col structure in `meta.table`) and an image-bearing document (Office or PDF) produce
`content_type='image'` chunks, **proven by a real-Postgres integration test**, while a plain-text
document's chunks stay `content_type='text'` (regression-free). Single observable metric: the M3
integration test asserting `content_type='table'` AND `content_type='image'` chunks are stored and
modality-filterable, plus the existing suite green.

## Context

Ragie's "Hi-res extracts text, images, AND tables" gap. Today `office-loader.ts` flattens the
`officeparser` AST to plain text and `unpdf-loader.ts` extracts PDF text only — both discard tables
and images that are already reachable. This plan consumes the M3 discovery blueprint
(`knowledge-base/discoveries/blueprints/hi-res-extraction-blueprint.md`, verdict SHIPPABLE) which
established: (1) `officeparser@7`'s AST already exposes typed `table`/`row`/`cell` nodes +
`attachments[]` (Base64 images) → OOXML tables + images need **zero new deps**; (2) PDF embedded
images are reachable via the pdfjs operator-list technique; (3) PDF **tables** are deferred (no
reference does them without a heavy hi-res/VLM model); (4) tables should be represented as
markdown-in-text + structure-in-meta (llama-index pattern) with a `≥2 columns` filter.

## Baseline Context

### Files that will be touched

| File | LoC (sha 60a63ff) | Role today | M3 change |
|---|---|---|---|
| `packages/core/src/domain/chunkers/recursive-character-chunker.ts` | 235 | `collectInput` concatenates ALL loaded chunks into one text + one `contentType` (first-non-undefined wins, line 174) | Segment by `contentType` so a heterogeneous document (text + table + image) keeps per-segment modality |
| `packages/core/src/domain/chunkers/types.ts` | ~50 | `ChunkedFragmentMeta` has `contentType?` (M0) | Add `table?: { rows: string[][]; columns?: string[] }` |
| `packages/core/src/domain/loaders/types.ts` | 76 | `LoadedChunkMeta` has `contentType?`, `mediaTrack?`, `segments?` | Add `table?: { rows: string[][]; columns?: string[] }` |
| `packages/core/src/domain/loaders/office-loader.ts` | 54 | `parseOffice` → `generate(ast,'text')` (flatten) | Walk `ast.content` (tables) + `ast.attachments` (images); keep text |
| `packages/core/src/domain/loaders/unpdf-loader.ts` | 53 | `unpdf.extractText` (text per page) | Add embedded-image path via pdfjs operator-list; text unchanged |
| `packages/core/src/domain/loaders/ocr-loader.ts` | 64 | M0 OCR loader (`createOcrLoader`, image → text, `content_type='image'`) | **Reused as-is** (image buffer → OCR text) |

### Current callers / dependents

- `createRecursiveCharacterChunker` — used by the ingest pipeline (`packages/core/src/domain/pipeline/*`) and every integration test; the chunker is the single funnel from loader output to stored chunks. Changing its segmentation affects ALL loaders, so the change MUST be backward-compatible for homogeneous documents (M0 image / M1 audio / M2 video), proven by the existing suites staying green.
- `createOfficeLoader` — registered in `MIME_TO_LOADER` for docx/pptx/xlsx (`packages/api/src/server/ingest/file-to-text.ts:42-44`).
- `createUnpdfLoader` — registered for `application/pdf` (`file-to-text.ts:40`).
- `createOcrLoader` — registered for `image/png`/`image/jpeg` (M0) and will be called internally by the Office/PDF loaders for embedded images.

### Domain glossary

- **officeparser AST** — `OfficeParserAST` from `officeparser@7`: `{ content: OfficeContentNode[], attachments: OfficeAttachment[], metadata, type }`. `OfficeContentNodeType` includes `'table' | 'row' | 'cell' | 'image' | 'paragraph' | ...`.
- **OfficeAttachment** — `{ type: 'image' | 'chart'; mimeType; data: string /* Base64 */; name }` — an embedded binary.
- **content_type** — the M0 `chunks.content_type` column enum (`text|image|audio|video|table`); the sink for modality.
- **table markdown** — a compact grid `|c1|c2|\n|---|---|\n|r1|r2|` embedded in `chunk.text` (llama-index pattern).
- **operator-list technique** — pdfjs `page.getOperatorList()` + `paintImageXObject` + `page.objs.get(name)` to pull an embedded image buffer out of a PDF page.

### Architecture boundaries affected

- All changes are in the `domain/loaders` + `domain/chunkers` layers of `@usetheo/rag` (core). No interface/HTTP-layer change: the MIME dispatch already routes docx/pptx/xlsx/pdf to these loaders. The `content_type` sink (`chunks.content_type` column + `_internal/content-type.ts` resolver) already exists from M0 — no migration. DIP preserved: the OCR/parse steps are injectable seams (mirrors M1 `transcribe` / M2 `sample`).

## Prior Art & Related Work

- Internal blueprint: `knowledge-base/discoveries/blueprints/hi-res-extraction-blueprint.md` (SHIPPABLE) — the source of the table/image techniques + the officeparser-AST viability verdict.
- Reference `llama-index` (`node_parser/relational/base_element.py`, `unstructured_element.py`) — table markdown + structured-metadata separation + `filter_table` (≥2 cols).
- Reference `anythingllm` (`collector/utils/OCRLoader/index.js`) — pdfjs operator-list image extraction.
- Internal precedent: M0 (content_type column), M1 (`TranscriptionProvider` injectable seam), M2 (`video-loader` fixture-based tests + fail-fast typed errors).

## ADRs

### D1 — Content-type-aware chunker: segment by `contentType`, split within a segment
`collectInput` currently flattens all chunks to one text + one contentType. Rewrite it to group
CONSECUTIVE loaded chunks by `contentType`, then run the existing concatenate+recursiveSplit per
segment. A homogeneous document (one contentType) collapses to exactly today's behavior
(backward-compatible: M0/M1/M2 unchanged). A heterogeneous document keeps text/table/image
segments distinct, each fragment carrying its own contentType.
**Alternatives rejected:** (a) route each modality through a separate chunker invocation in the
pipeline — leaks chunking concerns into the pipeline, more surface; (b) make every non-text chunk
atomic (no split) — regresses M1/M2 (a long audio transcript MUST still split); (c) leave the
chunker and post-filter — impossible, the contentType is already lost at collect time.

### D2 — Table representation: markdown in `text` + `{rows, columns}` in `meta.table`
A table chunk's `text` is a compact markdown grid (embeddable/retrievable); its `meta.table`
carries `{ rows: string[][], columns?: string[] }` (caller-consumable, DoD "preserve row/col").
The chunker propagates `meta.table` when a table segment yields a single fragment (the common
case — a table fits one chunk); an oversize table that splits keeps `content_type='table'` on
every fragment but `meta.table` only on the first (documented degradation).
**Alternatives rejected:** (a) markdown only — loses machine-readable structure the DoD requires;
(b) serialized JSON dict in `text` — poor embedding/retrieval (llama-index deliberately embeds
the markdown/summary, not the dict).

### D3 — Table filter: emit `content_type='table'` only for grids with ≥ 2 columns and ≥ 1 body row
Mirrors llama-index `filter_table`. A degenerate 1-column "table" is emitted as normal text.
**Alternative rejected:** emit every `<table>` node — pollutes retrieval with single-cell noise.

### D4 — Embedded images → the existing M0 OCR loader → `content_type='image'` (no new dep)
OOXML images come from `ast.attachments` (decode Base64); PDF images from the pdfjs operator-list.
Each buffer flows through `createOcrLoader().load(buffer)`. A blank/failed OCR yields no chunk
(best-effort, mirrors M2 visual track). Zero new OCR dependency (tesseract already declared).
**Alternative rejected:** VLM captioning (r2r) — DoD says OCR; a vision dependency is heavier and
out of scope.

### D5 — Defer PDF **tables** with an explicit documented note
Ship PDF **images** (operator-list → OCR) + PDF **text** (unchanged) now. PDF tables need a heavy
hi-res/VLM model no reference avoids; they are a documented followup, not a silent gap.
**Alternative rejected:** a hand-rolled PDF-geometry table heuristic — high complexity, low
reliability, violates KISS for a first slice.

### D6 — Injectable parse/ocr seams for deterministic tests
The Office loader takes an injectable `parse` (AST producer) + `recognize` (image→text) seam; the
PDF loader takes an injectable `extractImages` + `recognize` seam. Unit tests feed a fixture AST /
fake operator list — no real binary parse, no real tesseract (mirrors M1/M2).
**Alternative rejected:** test against real sample files — slow, flaky, non-deterministic.

## Dependencies

| Dependency | Version | Status | Rule-9 justification |
|---|---|---|---|
| `officeparser` | ^7.2.1 | already declared (`packages/core/package.json`) | AST already exposes tables + attachments; no replacement needed |
| `unpdf` | ~1.6.2 | already declared | re-exports pdfjs `getDocumentProxy` for the operator-list technique |
| `tesseract.js` | ^7.0.0 | already declared | M0 OCR loader reused for embedded images |

**Zero new runtime dependencies.** No new dev dependencies. `/deps-audit` must confirm no CVE on
the three and record the Rule-9 reuse.

## Phase 1 — Content-type-aware chunker (foundation)

### T1.1 — Segment `collectInput` by `contentType`; propagate `meta.table`

#### Why this step
The chunker is the single funnel from loader output to stored chunks; today it assumes one
modality per document (line 174 comment). M3 introduces heterogeneous documents, so the chunker
must segment by contentType BEFORE any loader can emit mixed modalities. Doing this first means
Phases 2-3 have a correct sink. Reasoning: per blueprint D1 + Baseline Context "Current callers",
backward compatibility for homogeneous docs is the invariant that keeps M0/M1/M2 green.

#### TDD
- RED: `recursive-character-chunker.test.ts` — `test_chunker_segments_by_content_type`: given an
  input iterable `[{text:'intro', meta:{}}, {text:'|a|b|\n|-|-|\n|1|2|', meta:{contentType:'table', table:{rows:[['a','b'],['1','2']], columns:['a','b']}}}, {text:'ocr words', meta:{contentType:'image'}}]`,
  assert the emitted fragments include one with `meta.contentType==='table'` AND
  `meta.table.rows` preserved, one with `meta.contentType==='image'`, and the intro fragment with
  no contentType (→ text). Given-When-Then.
- RED: `test_chunker_homogeneous_unchanged`: an all-`audio` input yields the SAME fragment shape as
  today (contentType='audio' on every fragment) — backward-compat guard.
- GREEN: rewrite `collectInput` to yield `Segment[]` grouped by contentType; `chunk()` iterates
  segments, running the existing recursiveSplit per segment and stamping `contentType` + (when a
  segment is one fragment and carries a table) `meta.table`.
- REFACTOR: keep `collectInput` single-source guard intact.

#### Concurrency tests
(none — single-threaded) — async iteration, no shared mutable state

#### Files to edit
- `packages/core/src/domain/chunkers/recursive-character-chunker.ts` (MODIFY — stays < 500 LoC)
- `packages/core/src/domain/chunkers/recursive-character-chunker.test.ts` (MODIFY — add 2 tests)
- `packages/core/src/domain/chunkers/types.ts` (MODIFY — add `table?` to `ChunkedFragmentMeta`)
- `packages/core/src/domain/loaders/types.ts` (MODIFY — add `table?` to `LoadedChunkMeta`)

#### Deep file dependency analysis
`createRecursiveCharacterChunker` is called by every ingest pipeline + integration test (Baseline
Context). The change is additive: homogeneous input (the only shape any current loader produces)
collapses to a single segment = today's behavior. New field `table?` is optional on both meta
interfaces (no breakage).

#### Acceptance criteria
- `test_chunker_segments_by_content_type` asserts a heterogeneous `[text, table, image]` input emits exactly one fragment with `meta.contentType==='table'` (with `meta.table.rows` preserved), one with `meta.contentType==='image'`, and one with no `contentType`.
- `test_chunker_homogeneous_unchanged` asserts an all-`audio` input emits fragments byte-identical in shape to the current output (backward-compat).
- `wc -l` on every touched file returns ≤ 500; `pnpm --filter @usetheo/rag run test -- recursive-character-chunker.test.ts` exits 0.

#### DoD
- `pnpm --filter @usetheo/rag run test -- recursive-character-chunker.test.ts` green.
- `pnpm run typecheck` + core `lint` clean.

## Phase 2 — Office hi-res loader (tables + embedded images)

### T2.1 — Walk the officeparser AST for tables + attachments

#### Why this step
This is the primary DoD payload for OOXML: DOCX/PPTX/XLSX tables → `content_type='table'` and
embedded images → `content_type='image'`. Per blueprint D1/D2/D3 the officeparser AST already
carries the structure; we stop flattening it. Reasoning: reusing the installed dep (Rule 9) with
the segmented chunker from Phase 1 delivers the feature with zero new deps.

#### TDD
- RED: `office-loader.test.ts` — `test_office_loader_emits_table_chunk`: inject a fixture `parse`
  returning an AST with a `table` node (2 columns, 2 rows) + a text paragraph; assert the loader
  yields a text chunk (no contentType) AND a chunk with `meta.contentType==='table'`, markdown in
  `text` (`|`-delimited), and `meta.table.rows` = the 2×2 grid.
- RED: `test_office_loader_filters_single_column_table`: a 1-column table node → emitted as text,
  NOT `content_type='table'` (D3).
- RED: `test_office_loader_emits_image_chunk`: an AST `attachments:[{type:'image', mimeType:'image/png', data:<base64>, name}]` + injected `recognize` returning `'logo text'` → a chunk with
  `meta.contentType==='image'` and `text==='logo text'`.
- RED: `test_office_loader_blank_ocr_dropped`: `recognize` returns `'   '` → no image chunk.
- RED (EC-2): `test_office_loader_escapes_pipe_in_cell`: a cell text `'a|b'` → markdown escapes it (`a\|b`), column count stays correct, and `meta.table.rows` keeps the raw `'a|b'`.
- RED (EC-3): `test_office_loader_bad_base64_attachment_dropped`: an attachment with non-decodable `data` (or `recognize` throwing) → that image is dropped, other chunks still emitted (no throw).
- RED (EC-1): `test_office_loader_bounds_images_and_tables`: an AST with more attachments than `maxImages` (and more tables than `maxTables`) → emitted counts are capped at the bounds.
- RED (EC-4): `test_office_loader_xlsx_multi_sheet`: two `sheet` nodes → two `content_type='table'` chunks, each with its own `meta.table.rows`.
- RED (EC-5): `test_office_loader_ragged_table`: rows with differing cell counts → padded to the column count; `meta.table.rows` rectangular; no crash.
- GREEN: rewrite `createOfficeLoader` to accept injectable `parse` (default officeparser) +
  `recognize` (default `createOcrLoader`) + `maxImages` (default 50) + `maxTables` (default 100);
  walk `ast.content` recursively for top-level `table` nodes → build markdown (escaping `|`) +
  `meta.table` (padded rectangular rows); iterate `ast.attachments` (`type:'image'`) → decode
  Base64 in a per-image try/catch → `recognize`; stop at the bounds.
- REFACTOR: extract a `office-table.ts` helper (`tableNodeToMarkdown` + row padding + pipe escape);
  keep the loader < 500 LoC.

#### Concurrency tests
(none — single-threaded) — async generator, no shared state

#### Files to edit
- `packages/core/src/domain/loaders/office-loader.ts` (MODIFY)
- `packages/core/src/domain/loaders/office-table.ts` (NEW — table-node → markdown + rows/cols helper, if extraction needed for LoC)
- `packages/core/src/domain/loaders/office-loader.test.ts` (MODIFY — add 4 tests)

#### Deep file dependency analysis
`createOfficeLoader` is registered for the 3 OOXML MIMEs (`file-to-text.ts:42-44`). Its output
already flows loader→chunker→store. With Phase 1's segmented chunker, mixed text/table/image
chunks land as distinct typed rows. The default `parse` seam wraps `officeparser.parseOffice`
(replacing today's `generate(ast,'text')`); `defaultParse` errors still rewrap into `LoaderError`
(fail-fast preserved).

#### Acceptance criteria
- `test_office_loader_emits_table_chunk` asserts a fixture AST with a 2×2 table yields one chunk with `meta.contentType==='table'`, `|`-delimited markdown in `text`, and `meta.table.rows` equal to the 2×2 grid.
- `test_office_loader_filters_single_column_table` asserts a 1-column table node yields a chunk with NO `contentType` (text, per D3).
- `test_office_loader_emits_image_chunk` asserts an `attachments` image yields a chunk with `meta.contentType==='image'` and `text` equal to the injected OCR string; `test_office_loader_blank_ocr_dropped` asserts a whitespace OCR yields zero image chunks.
- `test_office_loader_text_only_unchanged` asserts a table/image-free AST yields text chunks with no `contentType` (regression).
- `test_office_loader_escapes_pipe_in_cell`, `test_office_loader_bad_base64_attachment_dropped`, and `test_office_loader_bounds_images_and_tables` assert (EC-2) pipes are escaped in markdown, (EC-3) a bad attachment is dropped without throwing, and (EC-1) emitted images/tables are capped at `maxImages`/`maxTables`.

#### DoD
- `pnpm --filter @usetheo/rag run test -- office-loader.test.ts` green.
- Typecheck + lint clean; no touched file > 500 LoC.

## Phase 3 — PDF embedded-image path

### T3.1 — Extract embedded images from PDF via the pdfjs operator-list, OCR them

#### Why this step
Completes the DoD's "embedded images from PDF/Office". PDF text is unchanged; PDF tables are
deferred (D5). Per blueprint Corner 3 (anythingllm technique). Reasoning: reuses `unpdf`'s pdfjs
engine + the M0 OCR loader — zero new deps, additive to the existing text path.

#### TDD
- RED: `unpdf-loader.test.ts` — `test_pdf_loader_emits_image_chunk`: inject a fake `extractImages`
  seam returning `[Buffer]` + a `recognize` returning `'diagram text'`; assert the loader yields
  the existing text chunk(s) AND a `meta.contentType==='image'` chunk with `text==='diagram text'`.
- RED: `test_pdf_loader_no_images_unchanged`: `extractImages` returns `[]` → output identical to
  today's text-only extraction (regression guard).
- RED: `test_pdf_loader_blank_ocr_dropped`: `recognize` returns `''` → no image chunk.
- RED (EC-1): `test_pdf_loader_bounds_images`: `extractImages` returning more than `maxImages` buffers → emitted image chunks capped at the bound.
- RED (EC-3): `test_pdf_loader_ocr_error_dropped`: `recognize` throws on one image → that image dropped, text chunks + other images intact (no throw).
- GREEN: add an injectable `extractImages(buf) → Promise<Buffer[]>` seam (default: pdfjs
  operator-list via `unpdf`'s `getDocumentProxy`) + `recognize` seam + `maxImages` (default 50);
  after the text pages, emit up-to-`maxImages` image chunks, each `recognize` wrapped in try/catch.
  Text path untouched.
- REFACTOR: extract `pdf-images.ts` helper if the loader would exceed the LoC budget.

#### Concurrency tests
(none — single-threaded) — async generator, no shared state

#### Files to edit
- `packages/core/src/domain/loaders/unpdf-loader.ts` (MODIFY)
- `packages/core/src/domain/loaders/pdf-images.ts` (NEW — operator-list image extractor helper)
- `packages/core/src/domain/loaders/unpdf-loader.test.ts` (MODIFY — add 3 tests)

#### Deep file dependency analysis
`createUnpdfLoader` is registered for `application/pdf` (`file-to-text.ts:40`). Adding image chunks
after text pages, with Phase 1's segmentation, lands them as distinct `content_type='image'` rows.
The text path is byte-identical when no images are present (regression guard test).

#### Acceptance criteria
- `test_pdf_loader_emits_image_chunk` asserts a fake `extractImages` returning one buffer yields the existing text chunk(s) plus one chunk with `meta.contentType==='image'` and `text` equal to the injected OCR string.
- `test_pdf_loader_no_images_unchanged` asserts an empty `extractImages` yields output identical to today's text-only extraction (regression).
- `test_pdf_loader_blank_ocr_dropped` asserts a whitespace OCR yields zero image chunks.

#### DoD
- `pnpm --filter @usetheo/rag run test -- unpdf-loader.test.ts` green.
- Typecheck + lint clean; no touched file > 500 LoC.

## Phase 4 — Integration validation (real Postgres e2e)

### T4.1 — Real-PG e2e: table + image chunks stored, typed, filterable; text regression-free

#### Why this step
The "eat your own cooking" gate — proves the full loader→chunker→embed→store→retrieve chain lands
`content_type='table'` and `content_type='image'` rows in real Postgres and that a plain text doc
stays `text`. Reasoning: mirrors the M2 e2e precedent (`video-indexing.integration.test.ts`).

#### TDD
- RED: `packages/core/tests/integration/retrievers/hi-res-extraction.integration.test.ts` — ingest
  a document via the Office loader with a fixture AST (a 2×2 table + an attachment image, stub
  recognize) → assert raw SELECT shows a `content_type='table'` chunk AND a `content_type='image'`
  chunk for that document; a co-ingested plain-text doc has only `content_type='text'`; a modality
  filter `{content_type:{$eq:'table'}}` returns the table chunk and excludes the text doc.
- GREEN: wire the test with the real pipeline (real PG on :5433, stub embedder, fixture AST).
- REFACTOR: header documents any honest limitation (e.g., markdown-table exactness).

#### Concurrency tests
(none — single-threaded) — sequential ingest in the test

#### Files to edit
- `packages/core/tests/integration/retrievers/hi-res-extraction.integration.test.ts` (NEW)
- `CHANGELOG.md` (MODIFY — M3 entry under `[Unreleased] § Added`)

#### Deep file dependency analysis
Reuses the M2 e2e helpers (`_helpers/db.ts`, `factories.ts`, `stub-embedder.ts`). The pipeline
(`createAnswerPipeline`) is unchanged — the test proves the loader+chunker changes are sufficient.

#### Acceptance criteria
- The integration test's raw `SELECT content_type FROM chunks WHERE document_id=$1` returns at least one `'table'` row AND at least one `'image'` row for the hi-res document.
- The same query for a co-ingested plain-text document returns only `'text'` rows (regression).
- A `pipeline.query` with `filter={content_type:{$eq:'table'}}` returns only chunks whose `content_type==='table'` (asserted per hit).

#### DoD
- `pnpm --filter @usetheo/rag run test:integration -- hi-res-extraction.integration.test.ts` green.
- CHANGELOG updated.

## Coverage Matrix

| DoD / requirement | Task |
|---|---|
| Table extraction from PDF/Office → `content_type='table'`, structure in meta | T2.1 (Office); PDF tables deferred (D5, documented) |
| Embedded-image extraction from PDF/Office → OCR → `content_type='image'` | T2.1 (Office attachments) + T3.1 (PDF operator-list) |
| Text extraction unchanged/regression-free (M8 path) | T1.1 (homogeneous unchanged) + T2.1/T3.1 regression tests + T4.1 |
| Heterogeneous doc modality preserved through the chunker | T1.1 |
| Integration test (real PG): table chunks queryable; image chunk | T4.1 |
| Dependency evaluated at /deps-audit (Rule 9 + CVE); zero new deps | Dependencies section + /deps-audit gate |
| CHANGELOG; /review = READY_TO_MERGE | T4.1 + cycle |

## Failure scenarios

External I/O touched: `officeparser` parse, `unpdf`/pdfjs decode, `tesseract` OCR.

- **officeparser throws on a corrupt OOXML** → `LoaderError` (typed, preserved `cause`), surfaced as `422 file_parse_error` at the boundary — never a 500. Test: injected `parse` rejects → loader rejects with `LoaderError` (T2.1 negative case).
- **pdfjs operator-list fails on an encrypted/corrupt PDF** → the image path catches per-image and continues (best-effort); a total decode failure of the text path already raises `LoaderError` today. Test: `extractImages` rejects → image path degrades to text-only, loader still yields text (T3.1).
- **tesseract OCR fails on a malformed image buffer** → that image yields no chunk (best-effort, mirrors M2 visual track); the rest of the document still ingests. Test: `recognize` throws → image dropped, other chunks intact (T2.1/T3.1).

## Drawbacks & Risks

| Risk | Severity | Mitigation | Owner |
|---|---|---|---|
| Chunker change is load-bearing — `collectInput` feeds every loader; a regression breaks all ingestion | HIGH | Backward-compat test (`test_chunker_homogeneous_unchanged`) + full existing suite stay green; homogeneous docs collapse to today's exact path | implementer |
| Table markdown fidelity — merged/nested cells may not round-trip to a flat markdown grid | MEDIUM | D3 filter drops degenerate grids; `meta.table.rows` carries the raw cell matrix; complex-cell fidelity is a documented followup | implementer |
| PDF tables deferred — the DoD's "tables from PDF" is only partially met (Office yes, PDF no) | MEDIUM (accepted) | D5 documents it explicitly + a followup issue; no reference does PDF tables without a heavy model | product |
| officeparser AST shape assumptions — the walk relies on `type:'table'`/`row`/`cell` + `attachments` populated as the `.d.ts` advertises | MEDIUM | Fixture-AST unit tests + a real-file smoke in the integration test guard against drift | implementer |

## Unresolved Questions

- Exact `meta.table` shape for merged/spanned cells — deferred; v1 uses a rectangular `rows: string[][]` and documents the limitation (not blocking the DoD, which asks for row/col preservation of well-formed tables).
- Whether an oversize table that splits should replicate `meta.table` on every fragment — v1 keeps it on the first only (D2); revisit if a caller needs per-fragment structure.

## Global Definition of Done

- All four phases' DoD met; every task's TDD green.
- Full canonical regression green: `pnpm run typecheck` (4/4), core unit + integration, api contract + integration, core+api lint clean.
- `/code-quality hi-res-extraction` verdict ∈ {PASS, PASS_WITH_CAVEATS}.
- CHANGELOG `[Unreleased]` updated; zero new runtime/dev dependencies (confirmed by `/deps-audit`).
- No touched file exceeds 500 LoC.
- `/review` = READY_TO_MERGE.

## Final Phase: Integration Validation

Phase 4 (T4.1) IS the integration validation gate: the real-Postgres e2e proving the full chain
lands typed `table`/`image` chunks and preserves the text path. The plan is not complete until
T4.1 + the full canonical regression are green.
