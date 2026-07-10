---
slug: hi-res-extraction
version: 1.0
owner: paulohenriquevn
created_at: 2026-07-09
source_plan: knowledge-base/discoveries/plans/hi-res-extraction-plan.md
---

# Blueprint: Hi-res extraction — tables + embedded images from PDF/Word/PPT

## Context

ROADMAP-v2 **M3** requires theo-rag to extract **structured tables** (`content_type='table'`,
row/col preserved) and **embedded images** (OCR'd → `content_type='image'`) from
PDF/DOCX/PPTX/XLSX, beyond today's plain-text extraction. Baseline (verified 2026-07-09):

- `packages/core/src/domain/loaders/office-loader.ts:22-28` — calls `officeparser.parseOffice`
  then **collapses the rich AST to plain text** via `generate(ast,'text')`, discarding tables
  and images the AST already carries.
- `packages/core/src/domain/loaders/unpdf-loader.ts:32` — PDF path is `unpdf.extractText` only.
- `packages/core/src/domain/loaders/ocr-loader.ts` — M0 tesseract OCR loader (image → text,
  `content_type='image'`) already exists and is reusable.

This blueprint distills how `anythingllm` (Node), `r2r` (Python), and `llama-index` (Python)
solve the same problem, plus a direct probe of the **installed** `officeparser@7` AST, and
recommends a zero-new-dep design for OOXML plus a documented decision for PDF tables.

## Objective

Recommend a concrete, parsimonious M3 design: table representation (markdown-in-text +
structure-in-meta), embedded-image path (→ existing OCR loader), per-format viability
(DOCX/PPTX/XLSX vs PDF), and a deterministic test strategy — all citing ≥ 2 independent
references per technique claim.

## Coverage Corner 1 — Integration Tests

**How the field tests hi-res parsers deterministically (no real hi-res/VLM calls):**

- **llama-index** uses a **MockLLM + a hard-coded HTML fixture** and asserts the exact node
  count/type shape: an HTML with 4 `<table>` + 1 `<p>` yields 6 nodes (TextNode, IndexNode,
  paired TextNode, …). Fixture + assertions:
  `references/llama-index/llama-index-core/tests/node_parser/test_unstructured.py` (MockLLM at
  the parser; expected 6-node shape asserted). The key idea: **feed a known element list, assert
  the typed output shape** — no real model, no real file parsing.
- **anythingllm** has **NO** unit tests for its PDF/DOCX/XLSX converters (verified — the
  `collector/__tests__/` tree covers only URL/HTTP/integration helpers). A cautionary data
  point: shipping parsers without deterministic tests is exactly what theo-rag's cycle forbids.

**Lesson for theo-rag:** inject the parser output (an officeparser-shaped AST / a fake PDF
operator list) into the loader under test — assert "N table chunks + M image chunks, correctly
typed" against a fixed fixture, never a real binary parse. This mirrors the existing M2 pattern
(`video-loader.test.ts` uses a fake sampler + stub transcribe/recognize).

## Coverage Corner 2 — Dependencies

**What each reference uses, and whether structure survives:**

| Project | PDF | DOCX | PPTX | XLSX | Table structure | Embedded images |
|---|---|---|---|---|---|---|
| anythingllm | `pdf-parse` (pdfjs) | LangChain `DocxLoader` | `officeparser` | `node-xlsx` | **flattened** (XLSX→CSV; rest text) | PDF only, via pdfjs operator-list → tesseract (`collector/utils/OCRLoader/index.js`) |
| r2r | `pypdf` / `unstructured` hi_res / VLM / Mistral-OCR | `python-docx` (text only) | `python-pptx` (text only) | `openpyxl` | only via `unstructured` hi_res (`r2r/py/core/parsers/media/pdf_parser.py`) | via `unstructured` + VLM captioning (not OCR) |
| llama-index | (reader integrations) | — | — | — | **rich**: `Element.type='table'` + pandas DataFrame + markdown | ImageNode/ImageDocument (`schema.py`) |

**Q3 — the decisive probe (installed `officeparser@7`):** its type surface already models
structure and attachments — verified in `packages/core/node_modules/officeparser/dist/types.d.ts`:

- `OfficeContentNodeType = 'paragraph' | 'heading' | 'table' | 'list' | 'text' | 'image' | 'chart'
  | 'drawing' | 'slide' | 'note' | 'sheet' | 'row' | 'cell' | 'page' | …` — **table/row/cell/image
  are first-class node types**.
- `OfficeParserAST` exposes `content` (a hierarchical node tree) **and** `attachments:
  OfficeAttachment[]`.
- `OfficeAttachment = { type: 'image' | 'chart'; mimeType: OfficeMimeType; data: string /* Base64 */;
  name: string }` — **embedded image bytes are handed to us directly**.

**Verdict: DOCX/PPTX/XLSX table + embedded-image extraction is achievable with ZERO new deps** —
walk `ast.content` for `table` nodes, and `ast.attachments` for images. `officeparser.generate(ast,'text')`
already parses the AST today; M3 stops throwing that structure away.

## Coverage Corner 3 — Tools

**PDF embedded images (pdfjs / `unpdf` engine) — the operator-list technique (anythingllm):**
`references/anythingllm/collector/utils/OCRLoader/index.js` — iterate `page.getOperatorList()`,
match the image ops (`paintImageXObject` / `paintInlineImageXObject` / `paintJpegXObject`), fetch
the object via `page.objs.get(name)`, convert to a PNG buffer, then OCR. `unpdf` re-exports the
same pdfjs primitives (`getDocumentProxy`), so this is reachable with the installed dep.

**Table serialization — make a table both embeddable and structure-preserving (llama-index):**
`references/llama-index/llama-index-core/llama_index/core/node_parser/relational/base_element.py`
serializes a table to a compact markdown grid `|col|col|\n|---|---|\n|row|row|` for the embeddable
`text`, while keeping the structured form (`table_df` / `col_schema`) in **metadata excluded from
embeddings**. This is the pattern theo-rag should copy: markdown table in `chunk.text`
(retrievable), row/col structure in `chunk.meta` (caller-consumable, not embedded).

## Coverage Corner 4 — Techniques

**Hi-res typed-element contract + the table filter (llama-index + r2r):**
`references/llama-index/llama-index-core/llama_index/core/node_parser/relational/unstructured_element.py`
partitions into typed `Element`s (`type='table'` when the element is a Table, else `type='text'`),
converts a table to a DataFrame, and **filters degenerate tables** — `filter_table` requires the
frame to be non-empty AND have `> 1` column. `references/r2r/py/core/parsers/media/pdf_parser.py`
(`PDFParserUnstructured`) confirms the same contract via `unstructured.partition_pdf(strategy="hi_res")`
→ typed elements. **Takeaway:** emit a `table` chunk only when the extracted grid has ≥ 2 columns and
≥ 1 body row; otherwise treat it as text (avoids junk single-column "tables").

**Content-type tagging → theo-rag's M0 column:**
`references/llama-index/llama-index-core/llama_index/core/schema.py` distinguishes ImageNode/
ImageDocument (image + separate OCR/text resource) from TextNode; the `Element.type` string
(`'table'`/`'text'`) is the typed discriminator. theo-rag already has the sink: the M0
`chunks.content_type` column + `packages/core/src/domain/retrievers/content-type.ts` resolver
(`text|image|audio|video|table`). Map: table element → `content_type='table'`; embedded image →
existing OCR loader → `content_type='image'`.

## Cross-cutting Comparison

- **Structure preservation is the differentiator.** anythingllm flattens (XLSX→CSV, rest text);
  r2r basic parsers flatten and only its `unstructured`/VLM path preserves structure (heavy, Python,
  not portable to TS). llama-index is the gold standard (typed elements + structured metadata) but
  is a Python framework, not a dependency.
- **theo-rag's edge:** the installed `officeparser@7` already produces the typed AST that the
  heavyweight `unstructured` lib exists to produce — so theo-rag gets llama-index-grade structure for
  OOXML **without** the Python/`unstructured` dependency (Rule 9 win).
- **Images:** OOXML images come free from `ast.attachments` (Base64 bytes); PDF images require the
  pdfjs operator-list dance. Both feed the **existing** M0 OCR loader — no new OCR dep.
- **Tables in PDF are the one genuinely hard gap** — no reference does it without a heavy hi-res/VLM
  model. All three either defer or delegate to `unstructured`/VLM. theo-rag should **defer PDF tables**
  with an explicit note (documented, not silently missing) and ship DOCX/PPTX/XLSX tables + all
  embedded images now.
- **Test discipline:** llama-index's fixture+mock pattern is directly portable; anythingllm's lack of
  parser tests is the anti-pattern to avoid.

## ADRs

### D1 — OOXML tables + images via the installed `officeparser@7` AST (zero new deps)
Walk `ast.content` for `type:'table'` nodes (children `row`→`cell`) → build a markdown grid + row/col
structure; iterate `ast.attachments` (`type:'image'`, Base64 `data`) → decode → existing OCR loader.
**Alternatives rejected:** (a) adopt Python `unstructured` (r2r's path) — wrong language, heavy, Rule-9
violation; (b) add `mammoth`/`node-xlsx`/`pptx-parser` — redundant deps that overlap officeparser
(parsimony rung 4); (c) keep flattening and post-process text with regex — fragile, loses structure.

### D2 — Table representation: markdown-in-`text` + structure-in-`meta` (llama-index pattern)
Emit a `content_type='table'` chunk whose `text` is a compact markdown table (embeddable/retrievable)
and whose `meta` carries the structured `{ rows, columns }` (caller-consumable, not embedded).
**Alternatives rejected:** (a) store only markdown (loses machine-readable structure the DoD asks for);
(b) store only a serialized DataFrame/JSON in text (poor embedding/retrieval — llama-index deliberately
embeds the summary/markdown, not the raw dict).

### D3 — Table filter: emit `table` only for grids with ≥ 2 columns and ≥ 1 body row
Mirrors llama-index `filter_table` + r2r hi_res. Degenerate 1-column "tables" fall back to text.
**Alternative rejected:** emit every detected table — pollutes retrieval with single-cell noise.

### D4 — Embedded images → the existing M0 OCR loader → `content_type='image'` (no new OCR dep)
OOXML images from `ast.attachments`; PDF images via the pdfjs operator-list technique (anythingllm).
Each decoded image buffer flows through `createOcrLoader()` (already shipped). A blank/failed OCR frame
yields no chunk (best-effort, mirrors M2 visual track). **Alternative rejected:** VLM captioning (r2r) —
the M3 DoD says OCR, and a vision-model dependency is out of scope/heavier (defer to a later slice).

### D5 — Defer PDF **tables** with an explicit documented note
No reference extracts PDF tables without a heavy hi-res/VLM model. Ship PDF **images** (operator-list →
OCR) + PDF **text** (unchanged) now; PDF tables are a documented followup, not a silent gap.
**Alternative rejected:** a hand-rolled geometry heuristic — high complexity, low reliability, violates
KISS for a first slice; better as its own scoped spike.

### D6 — Regression-free text path (fail-safe)
A document with no tables/images MUST still produce the same text chunks as today (M8 path). The new
extraction is additive: text nodes still yield `content_type` default; only table/image nodes get the
new typing. **Alternative rejected:** re-routing all Office parsing through a new code path — risks
regressing the M8 text guarantee; instead extend the existing loader.

## Recommendations

1. **Rewrite `office-loader.ts` to walk the AST, not flatten it** — yield: text chunks (as today,
   default `content_type`), `table` chunks (markdown text + `meta.table` structure, D2/D3), and route
   `ast.attachments` images through the OCR loader as `image` chunks (D1/D4). Keep the `parse` seam
   injectable for deterministic tests (fixture AST).
2. **Add a PDF embedded-image path** to (or alongside) `unpdf-loader.ts` using the pdfjs operator-list
   technique → OCR loader → `image` chunks (D4). Keep PDF text unchanged; **defer PDF tables** (D5).
3. **Thread `content_type` through** the existing M0 sink (`content-type.ts` + `chunks.content_type`) —
   `table`/`image` values already exist in the column enum; no migration needed.
4. **Test like llama-index:** inject a fixture AST (Office) + a fake pdfjs operator list (PDF); assert
   "N table chunks (typed, structure in meta) + M image chunks (typed) + unchanged text chunks". Add a
   real-PG integration test: a table-bearing DOCX/XLSX → `content_type='table'` queryable; an image-
   bearing doc → `content_type='image'` (D6 regression case: a plain text doc stays text).
5. **`/deps-audit`:** confirm **zero** new runtime deps (officeparser/unpdf/tesseract already declared);
   document the Rule-9 reuse verdict explicitly.

## Key evidence citations

- `references/anythingllm/collector/utils/OCRLoader/index.js` — pdfjs operator-list image extraction.
- `references/anythingllm/collector/processSingleFile/convert/asXlsx.js` — XLSX→CSV flattening (anti-pattern).
- `references/r2r/py/core/parsers/media/pdf_parser.py` — hi_res partitioning via `unstructured`.
- `references/r2r/py/core/parsers/media/docx_parser.py` — python-docx text-only (flattens tables).
- `references/llama-index/llama-index-core/llama_index/core/node_parser/relational/base_element.py` — table markdown + structured metadata separation.
- `references/llama-index/llama-index-core/llama_index/core/node_parser/relational/unstructured_element.py` — typed Element + `filter_table` (≥2 cols).
- `references/llama-index/llama-index-core/llama_index/core/schema.py` — ImageNode/ImageDocument model.
- `references/llama-index/llama-index-core/tests/node_parser/test_unstructured.py` — deterministic fixture+MockLLM test shape.
