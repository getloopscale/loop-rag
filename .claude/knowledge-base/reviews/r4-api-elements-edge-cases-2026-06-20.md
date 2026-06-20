# Edge Case Review — r4-api-elements

Date: 2026-06-20
Tasks analyzed: 11 (T0.1, T1.1, T1.2, T2.1, T2.2, T3.1, T3.2, T4.1, T4.2, T5.1, T5.2)
Edge cases found: 8 (MUST FIX: 3, SHOULD TEST: 3, DOCUMENT: 2)

## MUST FIX

### EC-1: PDF page-height formula must use the full MediaBox, not `view[3]` alone
- **Affected task:** T2.2
- **Family:** Format / Math
- **Scenario:** The pseudo-code hints `[,,,h]=page.view`, but pdfjs `page.view` is `[x0,y0,x1,y1]` (MediaBox); the page height is `view[3]-view[1]`, not `view[3]`. PDFs whose MediaBox `y0≠0` (common for cropped/offset pages) would get a wrong y-flip → bbox off by `y0`.
- **Impact:** Incorrect bbox coordinates on a class of PDFs — silently wrong data, the worst kind.
- **Suggested fix:** In T2.2 Deep Dives + pseudo-code: `pageHeight = view[3] - view[1]` (use `getViewport({scale:1}).height` as the authoritative source); add a fixture page with non-zero MediaBox y0 to the bbox test.

### EC-2: `insertMany([])` on an element-less document must be a guarded no-op
- **Affected task:** T3.2
- **Family:** Input / Boundary
- **Scenario:** An empty or whitespace-only document yields `extractElements → []`. A naive multi-row `INSERT ... VALUES` with zero rows is malformed SQL (syntax error), which would throw inside element-ingest.
- **Impact:** Without the best-effort catch it would surface; even with it, every empty doc would spuriously increment `elements_extract_failed_total` and log noise.
- **Suggested fix:** In T3.2: `insertMany` returns early (`if (elements.length === 0) return 0;`) before building the statement. Add a unit test `elements_insertMany_empty_is_noop`.

### EC-3: mdast/hast nodes with missing `position` must be skipped, not crash
- **Affected task:** T1.1, T1.2
- **Family:** Format
- **Scenario:** Although `remark-parse`/`rehype-parse` populate `position` by default, a node can lack `position.start.offset` (e.g., synthetic nodes, or a parser edge with `position: null`). Reading `node.position.start.offset` on such a node throws `TypeError: cannot read 'start' of null`.
- **Impact:** A single malformed node aborts extraction for the whole document.
- **Suggested fix:** In T1.1/T1.2: guard `if (node.position?.start?.offset == null || node.position?.end?.offset == null) continue;` (skip position-less nodes). Add a RED test feeding a node without position → element skipped, no throw.

## SHOULD TEST

### EC-4: Idempotent re-create must not duplicate elements
- **Affected task:** T4.1
- **Suggested test:** `element_ingest_idempotent_on_recreate()` — ingest the same document twice; assert `listByDocumentId` returns the same N elements (no duplicates). Relies on the `(document_id,index)` `ON CONFLICT DO NOTHING` from T3.2 — this test proves it. (The create paths already return a cached doc on dedupe — EC-2 of documents.ts — so element-ingest may run again on the same doc_id; the conflict clause is the safety net.)

### EC-5: Markdown/HTML table cells with inline formatting must render to plain text
- **Affected task:** T1.1, T1.2
- **Suggested test:** `markdown_table_cell_with_bold_renders_plain_text()` — a cell `**x**` → row string `"x"` (not `"**x**"` nor the inline AST). Asserts the cell-text reducer walks inline children. Same for HTML `<td><b>x</b></td>` → `"x"`.

### EC-6: char_index offsets must be byte-safe for multi-byte content
- **Affected task:** T1.1, T1.2, T2.1
- **Suggested test:** `markdown_offsets_round_trip_with_unicode()` — content containing `é`/`emoji` → `content.slice(start,end) === element.text` still holds (mdast offsets are UTF-16 code-unit indices, matching JS `String.slice`, so this should pass — the test pins the assumption so a future tokenizer swap can't silently break it).

## DOCUMENT

### EC-7: Extraction walks top-level nodes only (nested structure not flattened)
- **Affected task:** T1.1, T1.2
- **Accepted risk:** MVP emits elements from top-level mdast/hast children; a heading inside a blockquote or a table inside a list item is not separately extracted. This matches the chunk-level granularity already shipped and keeps the extractor simple (KISS). Recorded as a v1 limitation; deep nesting is a future enhancement.

### EC-8: URL-fetched HTML extracts as `text` when content-type is absent
- **Affected task:** T4.1 (D6)
- **Accepted risk:** `POST /url` stores fetched content as a string; when the fetched content-type is unavailable, format defaults to `text` (D6), so an HTML page fetched via URL yields paragraph `text` elements, not structural HTML elements. Multipart HTML uploads (mime known) get full structure. Acceptable; documented in D4/D6.

## Summary

| Task | Edges found | MUST FIX | SHOULD TEST | DOCUMENT |
|------|-------------|----------|-------------|----------|
| T0.1 | 0 | 0 | 0 | 0 |
| T1.1 | 4 | 1 (EC-3) | 3 (EC-5,EC-6 + shared) | 1 (EC-7) |
| T1.2 | 3 | 1 (EC-3) | 2 (EC-5,EC-6) | 1 (EC-7) |
| T2.1 | 1 | 0 | 1 (EC-6) | 0 |
| T2.2 | 1 | 1 (EC-1) | 0 | 0 |
| T3.2 | 1 | 1 (EC-2) | 0 | 0 |
| T4.1 | 2 | 0 | 1 (EC-4) | 1 (EC-8) |

**Verdict:** PLAN NEEDS ADJUSTMENT — 3 MUST FIX (all small, in-scope code guards), absorbed into plan v1.1; 3 SHOULD TEST added to the relevant tasks' TDD; 2 DOCUMENT recorded.
