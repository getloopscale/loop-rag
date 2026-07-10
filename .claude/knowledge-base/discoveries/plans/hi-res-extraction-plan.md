---
slug: hi-res-extraction
version: 1.0
owner: paulohenriquevn
created_at: 2026-07-09
updated_at: 2026-07-09
---

# Discovery Plan — Hi-res extraction: tables + embedded images from PDF/Word/PPT

## Context

ROADMAP-v2 **M3** asks theo-rag to extract **structured tables** (`content_type='table'`,
row/col preserved in `meta`) and **embedded images** (OCR'd → `content_type='image'`) from
PDF/Word/PPT, beyond today's plain-text extraction (`unpdf`/`officeparser`). Triggered by
the Ragie competitor gap ("Hi-res extracts text, images, AND tables").

Baseline evidence (this repo, verified 2026-07-09):
- `packages/core/src/domain/loaders/unpdf-loader.ts:32` — PDF path uses `unpdf.extractText` only (text-per-page; no images, no tables).
- `packages/core/src/domain/loaders/office-loader.ts:22-28` — Office path calls `officeparser.parseOffice` then `generate(ast,'text')` — **flattens the rich AST to plain text**, discarding tables/images already present in the AST.
- `packages/core/src/domain/loaders/ocr-loader.ts` — M0 tesseract OCR loader (image buffer → text, `content_type='image'`) already exists and is reusable.
- `packages/core/package.json` — `unpdf ~1.6.2`, `officeparser ^7.2.1`, `tesseract.js ^7.0.0` already declared.

The ROADMAP note "unstructured-class reference already cloned" is **inaccurate** — no
`unstructured` clone exists under `knowledge-base/references/`. The usable references are
`llama-index`, `r2r`, `anythingllm` (all cloned). This plan investigates those three.

## Objective

Produce a blueprint that answers HOW to extract structured tables + embedded images from
PDF/DOCX/PPTX/XLSX **reusing the already-installed deps** (Rule 9), with a concrete
recommendation on the table representation (markdown-in-text + structure-in-meta), the
embedded-image path (→ existing OCR loader), and the PDF-table decision (defer vs. heuristic).
Success = every research question answered with a real citation; ≥ 2 independent references per
technique claim; a clear per-format viability verdict (DOCX/PPTX/XLSX vs. PDF).

## In scope

- `knowledge-base/references/anythingllm/collector/**` (Node.js doc collector — same stack).
- `knowledge-base/references/r2r/py/core/parsers/**` (Python parsers, hi-res via `unstructured`).
- `knowledge-base/references/llama-index/llama-index-core/llama_index/core/**` (table/image node modeling).
- `packages/core/node_modules/officeparser/dist/types.d.ts` (installed AST surface — viability probe).

## Out of scope

- Cloning/adopting the `unstructured` Python lib (it is Python + heavy; theo-rag is TS — Rule 9/KISS).
- Vision-model captioning of images (r2r's VLM path) — M3 DoD says OCR, not captioning (defer to a later slice).
- PDF table geometry reconstruction beyond a documented decision (spike only, not a build in this discovery).

## ADRs (how to investigate)

### D1 — Three references, no `unstructured` clone
Investigate `anythingllm` (Node, closest stack), `r2r` (hi-res partitioning contract), and
`llama-index` (richest table/image node model). Do NOT chase `unstructured` internals — it is
not cloned and not a candidate dependency for a TS project.

### D2 — Probe the installed officeparser v7 AST as a first-class source
Because `officeparser` is already installed and its `.d.ts` advertises `table`/`row`/`cell`
node types + an `attachments` array, the discovery MUST verify the AST actually carries table
structure + embedded-image bytes (Base64) — this decides whether DOCX/PPTX/XLSX need any new dep.

### D3 — PDF tables are a separate, harder question
PDF text has no table semantics (only glyph geometry). Investigate how the references handle it
and record whether M3 should ship PDF tables via a heuristic or explicitly defer them with a note.

## Research questions

Corner mapping (each Q → exactly one of tests/deps/tools/techniques):

| Qid | Focus | Corner | Method |
|---|---|---|---|
| Q1 | Deterministic parser tests | tests | Read llama-index unstructured test fixture |
| Q2 | Reference parsing libs + structure | deps | Read anythingllm + r2r converters |
| Q3 | officeparser v7 AST sufficiency | deps | Read installed .d.ts |
| Q4 | PDF embedded-image extraction (pdfjs) | tools | Read anythingllm OCRLoader |
| Q5 | Table markdown + structured serialization | tools | Read llama-index base_element |
| Q6 | Hi-res typed-element + table filter | techniques | Read llama-index/r2r partitioners |
| Q7 | Element content-type tagging → M0 column | techniques | Read llama-index schema + repo content-type |

### Coverage Corner 1 — Integration tests

**Q1 (tests):** How do the references unit-test their table/image parsers **deterministically**
(no real hi-res/VLM calls)? What fixture shape proves "N tables + M images extracted"?
- Method: Read `llama-index/llama-index-core/tests/node_parser/test_unstructured.py`; grep `anythingllm/collector` for converter tests.
- Expected: a fixture-driven assertion pattern theo-rag can mirror with a stubbed parser AST.

### Coverage Corner 2 — Dependencies

**Q2 (deps):** Which libraries do the references use for PDF/DOCX/PPTX/XLSX, and does any of
them preserve table row/col structure vs. flatten to text/CSV?
- Method: Read `anythingllm/collector/processSingleFile/convert/*` + `package.json`; `r2r/py/core/parsers/media/*`.
- Expected: a comparison table (lib → format → structure-preserving?).

**Q3 (deps):** Does the already-installed `officeparser v7` AST expose (a) `table`/`row`/`cell`
nodes and (b) embedded-image bytes, sufficient to build M3 with **zero new deps** for OOXML?
- Method: Read `packages/core/node_modules/officeparser/dist/types.d.ts` (OfficeContentNodeType, OfficeAttachment, OfficeParserAST).
- Expected: a yes/no verdict + the exact fields to walk.

### Coverage Corner 3 — Tools

**Q4 (tools):** How does one pull **embedded images out of a PDF** in a pdfjs-based stack
(the `unpdf` engine) — the operator-list approach — and hand each to an OCR step?
- Method: Read `anythingllm/collector/utils/OCRLoader/index.js` (getOperatorList / paintImageXObject / objs.get).
- Expected: the exact pdfjs API sequence to extract image XObjects as buffers.

**Q5 (tools):** What markdown/serialization format do the references use to make a table both
**embeddable** (as text) and **structure-preserving** (for callers)?
- Method: Read `llama-index/.../node_parser/relational/base_element.py` (table_md format, table_df metadata).
- Expected: the `|col|col|\n|---|---|\n|row|row|` convention + separate structured field.

### Coverage Corner 4 — Techniques

**Q6 (techniques):** How does a "hi-res partitioning" contract separate a document into typed
elements (text vs. table vs. image), and how is an invalid/degenerate table filtered out?
- Method: Read `llama-index/.../node_parser/relational/unstructured_element.py` (Element.type, filter_table); `r2r/.../pdf_parser.py` (PDFParserUnstructured hi_res).
- Expected: the typed-element contract + the `≥2 columns, non-empty` table filter.

**Q7 (techniques):** How is an extracted table/image element **tagged with a content type** end
to end, and how does that map onto theo-rag's existing `content_type` column (M0)?
- Method: Read `llama-index/.../schema.py` (ImageNode/ImageDocument, Element.type); cross-ref theo-rag `content-type.ts` + `chunks.content_type`.
- Expected: a mapping — table element → `content_type='table'`, image element → `content_type='image'`.

## Coverage Matrix

| Question | Corner | Method | Reference path (verified to exist) |
|---|---|---|---|
| Q1 | Integration tests | Read test fixture | `references/llama-index/llama-index-core/tests/node_parser/test_unstructured.py` |
| Q2 | Dependencies | Read converters + manifests | `references/anythingllm/collector/processSingleFile/convert/`, `references/r2r/py/core/parsers/media/` |
| Q3 | Dependencies | Read installed .d.ts | `packages/core/node_modules/officeparser/dist/types.d.ts` |
| Q4 | Tools | Read OCR/pdf extractor | `references/anythingllm/collector/utils/OCRLoader/index.js` |
| Q5 | Tools | Read table serializer | `references/llama-index/llama-index-core/llama_index/core/node_parser/relational/base_element.py` |
| Q6 | Techniques | Read hi-res partitioner | `references/llama-index/llama-index-core/llama_index/core/node_parser/relational/unstructured_element.py`, `references/r2r/py/core/parsers/media/pdf_parser.py` |
| Q7 | Techniques | Read node schema + repo cross-ref | `references/llama-index/llama-index-core/llama_index/core/schema.py`, `packages/core/src/domain/retrievers/content-type.ts` |

All 4 corners have ≥ 1 question; 7 questions total (within the 5-10 budget); ≤ 3 per corner.

## Halt-loop checkpoints (for /discover-execute)

- Before marking a question DONE, the cited reference path must be `Read`-confirmed (no fabricated citation).
- Q3 must end with an explicit YES/NO on officeparser AST sufficiency (it gates the whole DOCX/PPTX/XLSX design).
- Q6 must produce the concrete table-filter rule (columns ≥ 2, non-empty) that the plan will implement.

## Acceptance Criteria

- Every Q1–Q7 answered with a real `references/...` (or installed `node_modules/...`) citation.
- ≥ 2 independent references support the table-representation recommendation.
- A per-format viability verdict: DOCX/PPTX/XLSX (via officeparser AST) vs. PDF (images via pdfjs; tables = decision).
- Blueprint has all 4 coverage corners populated + ≥ 1 ADR.

## Global Definition of Done

Blueprint scores ≥ SHIPPABLE_WITH_CAVEATS at `/discover-confidence` (per
`discover-blueprint-golden-rule.md`), with zero fabricated citations and all four coverage
corners non-empty.
