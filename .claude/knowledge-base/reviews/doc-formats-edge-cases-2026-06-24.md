# Discover Edge Case Review — doc-formats

Date: 2026-06-24
Discovery plan analyzed: .claude/knowledge-base/discoveries/plans/doc-formats-plan.md
Research questions analyzed: 6
Edge cases found: 4 (MUST FIX: 1, SHOULD TEST: 1, DOCUMENT: 2)

Citation pre-validation:
- `anythingllm/collector/processSingleFile/convert/asOfficeMime.js:20` → `officeParser.parseOfficeAsync(fullFilePath)` ✅ (note: passes a PATH — see EC-1)
- `anythingllm/collector/utils/OCRLoader/index.js` (tesseract worker lifecycle) ✅
- `anythingllm/collector/processSingleFile/convert/asXlsx.js:16-26,38-46` (row→CSV-text + sheet names) ✅
- `packages/api/src/server/ingest/file-to-text.ts` (MIME_TO_LOADER dispatch) ✅
- `packages/api/src/server/ingest/file-to-text.test.ts` exists (test pattern) ✅

## MUST FIX

### EC-1: officeparser must accept a Buffer — anythingllm passes a file PATH
- **Affected question:** Q1
- **Family:** Method / Interface
- **Scenario:** anythingllm calls `officeParser.parseOfficeAsync(fullFilePath)` with a file **path** (it writes the upload to disk first). looprag's `Loader.load(input: Buffer)` is **buffer-based** (`file-to-text.ts` passes `buf`). If officeparser v7.2.1 only accepts a path, the docx/pptx/xlsx loaders would need to write a temp file (fs complexity + cleanup + a failure mode), which the buffer-based contract was designed to avoid.
- **Impact:** the whole office-loader design (single buffer→text) breaks or needs a temp-file shim.
- **Suggested fix:** the execute/plan phase MUST verify `parseOfficeAsync` accepts a `Buffer` directly in v7.2.1 (it is documented to accept `Buffer | string` in v7+). If buffer IS supported → pass `buf` directly (clean). If NOT → the plan adds a documented temp-file helper with guaranteed cleanup as a sub-task. Verify BEFORE writing the loaders.

## SHOULD TEST

### EC-2: binary fixtures must be tiny, real, and sentinel-bearing
- **Affected question:** Q6
- **Suggested halt-loop checkpoint:** the test fixtures (a real .docx/.pptx/.xlsx/.csv/.png) must each embed a known sentinel string (e.g. "LOOPKNOWLEDGE_FIXTURE_OK") so the loader test asserts `extractedText.includes('LOOPKNOWLEDGE_FIXTURE_OK')` — proving real extraction, not an empty pass. Keep each fixture < a few KB. For the OCR png, render the sentinel as plain high-contrast text so tesseract reads it deterministically.

## DOCUMENT

### EC-3: OCR is heavy + best-effort — model download, wasm, worker lifecycle, latency
- **Affected question:** Q2
- **Accepted risk → design rule for the blueprint:** tesseract.js downloads a wasm core + a per-language trained-data model (~10-15 MB for `eng`) on first use, and OCR of one image takes seconds. In a Loader that runs inside the pg-boss ingest worker this is acceptable (async, off the request path) but the loader MUST: (a) create + **terminate** the worker per invocation (no leak), (b) be **best-effort** — an unreadable image yields empty/low text, NOT a hard failure that kills the ingest (decide: empty `LoadedChunk` vs LoaderError; lean empty-with-warning so a bad scan doesn't fail a multi-file ingest), (c) document the model-download/latency cost so operators expect the first-run delay. OCR is the riskiest format — keep it isolated behind the port.

### EC-4: officeparser xlsx returns flat text (loses sheet/row structure)
- **Affected question:** Q1, Q3
- **Accepted risk:** `officeparser` extracts xlsx as flat text, losing the per-sheet/per-row structure that anythingllm's `node-xlsx` path preserves (`asXlsx.js:16-26` renders rows as CSV lines + sheet names). For RAG, text is the goal, so flat text is acceptable for V1 (DRY — one office lib). If structured xlsx (sheet names, row alignment) proves valuable later, swap the xlsx mime to a dedicated `exceljs`/`node-xlsx` loader — the port makes that a localized change. Document the trade-off.

## Summary

| Question | Edges | MUST FIX | SHOULD TEST | DOCUMENT |
|----------|-------|----------|-------------|----------|
| Q1 | 2 | 1 (EC-1) | 0 | 1 (EC-4) |
| Q2 | 1 | 0 | 0 | 1 (EC-3) |
| Q3 | (EC-4 shared) | 0 | 0 | 0 |
| Q6 | 1 | 0 | 1 (EC-2) | 0 |

**Verdict:** DISCOVERY PLAN OK — the single MUST FIX (EC-1) is a plan-time verification of officeparser's buffer support (with a documented temp-file fallback), not a structural rewrite. EC-2/EC-3/EC-4 are test + design rules the blueprint must encode.
