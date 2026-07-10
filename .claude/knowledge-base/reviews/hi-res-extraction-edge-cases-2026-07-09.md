# Edge Case Review — hi-res-extraction (ROADMAP-v2 M3)

Date: 2026-07-09
Tasks analyzed: 4 (T1.1 chunker, T2.1 office, T3.1 pdf, T4.1 integration)
Cases found: 6 (EDGE: 3, NEGATIVE: 3 | MUST FIX: 3, SHOULD TEST: 2, DOCUMENT: 1)

## MUST FIX

### EC-1: Unbounded image/table extraction (resource explosion)
- **Affected task:** T2.1 (Office attachments) + T3.1 (PDF images)
- **Kind:** NEGATIVE (adversarial input)
- **Family:** Resource
- **Scenario:** A crafted DOCX/PDF with thousands of embedded images (or tables) forces thousands of OCR/parse operations — a denial-of-service via one upload. M2 already learned this (bounded `maxFrames`).
- **Impact:** CPU/memory exhaustion; the ingest worker hangs on one document.
- **Suggested fix:** Bound both loaders with a `maxImages` (default 50) + `maxTables` (default 100) option; stop after the cap and log. Mirrors M2's `maxFrames`.

### EC-2: A cell containing a pipe `|` corrupts the markdown grid
- **Affected task:** T2.1 (table markdown)
- **Kind:** EDGE (valid but extreme content)
- **Family:** Format
- **Scenario:** A table cell text contains `|` (e.g. "revenue | 2024"); naive join produces a malformed markdown row and a wrong column count.
- **Impact:** Corrupted `text`; a downstream markdown parser miscounts columns.
- **Suggested fix:** In `tableNodeToMarkdown`, escape `|` → `\|` (and collapse newlines) per cell before joining. `meta.table.rows` keeps the raw unescaped cells.

### EC-3: Invalid/oversized Base64 attachment data → must drop, never crash
- **Affected task:** T2.1 (attachment decode)
- **Kind:** NEGATIVE (malformed input)
- **Family:** Input
- **Scenario:** `attachment.data` is not valid Base64, or decodes to a non-image buffer; `Buffer.from(data,'base64')` yields garbage that tesseract rejects.
- **Impact:** An uncaught throw aborts the whole document ingest.
- **Suggested fix:** Wrap decode + `recognize` per attachment in try/catch → drop that image (best-effort, mirrors M2 blank-frame handling); the rest of the document still ingests. Assert with a negative test.

## SHOULD TEST

### EC-4: XLSX with multiple sheets → one table chunk per sheet
- **Affected task:** T2.1
- **Kind:** EDGE
- **Suggested test:** `test_office_loader_xlsx_multi_sheet` — a fixture AST with two `sheet` nodes → two `content_type='table'` chunks, each with its own `meta.table.rows`.

### EC-5: Table with empty cells / ragged rows
- **Affected task:** T2.1
- **Kind:** EDGE
- **Suggested test:** `test_office_loader_ragged_table` — a table whose rows have differing cell counts → pad short rows to the column count; assert `meta.table.rows` is rectangular (no crash, no undefined cell in markdown).

## DOCUMENT

### EC-6: Nested table (a table inside a cell)
- **Kind:** EDGE
- **Accepted risk:** v1 extracts top-level tables only; a table nested inside a cell is flattened into that cell's text. Rare in practice; documented as a followup, not built now (KISS).

## Summary

| Task | EDGE | NEGATIVE | MUST FIX | SHOULD TEST | DOCUMENT |
|------|------|----------|----------|-------------|----------|
| T1.1 | 0 | 0 | 0 | 0 | 0 |
| T2.1 | 3 | 2 | 3 | 2 | 1 |
| T3.1 | 0 | 1 | (EC-1 shared) | 0 | 0 |
| T4.1 | 0 | 0 | 0 | 0 | 0 |

**Verdict:** PLAN NEEDS ADJUSTMENT — absorb EC-1, EC-2, EC-3 as MUST-FIX into T2.1/T3.1 (bounds, pipe-escape, decode-guard) + add EC-4/EC-5 tests.
