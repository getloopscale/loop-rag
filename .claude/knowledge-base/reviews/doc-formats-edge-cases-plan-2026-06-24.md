# Edge Case Review — doc-formats (implementation plan)

Date: 2026-06-24
Plan: knowledge-base/plans/doc-formats-plan.md
Tasks analyzed: 5 (T1.1, T2.1, T3.1, T4.1, T5.1)
Edge cases found: 4 (MUST FIX: 1, SHOULD TEST: 1, DOCUMENT: 2)

Pre-validation:
- `file-to-text.test.ts` pattern: `fileToText(Buffer.from(...), mime, name)` → assert text contains sentinel; `FileParseError` for unsupported mime ✅
- txt-loader async-generator shape confirmed ✅

## MUST FIX

### EC-1: the 422 `supported` list in documents.ts is HARDCODED — it will drift from MIME_TO_LOADER
- **Affected task:** T4.1
- **Family:** State / Consistency
- **Scenario:** the plan says "`isSupportedMime` + the 422 `supported` list derive from the map automatically". `isSupportedMime` DOES derive (it reads the map keys). But the 422 error body hardcodes `supported: ['text/plain', 'text/markdown', 'text/html', 'application/pdf']` (`documents.ts:145`). After M8 adds docx/pptx/xlsx/csv/png/jpeg to `MIME_TO_LOADER`, `isSupportedMime` accepts them, but a rejected unknown upload would still report the STALE 4-format list — lying to the client about what's supported.
- **Impact:** client-facing inconsistency; the API accepts docx but its own error says docx is unsupported. A drift bug exactly like the M4 operator-set drift.
- **Suggested fix:** export the supported-mime list as the single source of truth from `file-to-text.ts` (e.g. `export const SUPPORTED_MIMES: readonly string[] = Object.keys(MIME_TO_LOADER)`), and consume it in `documents.ts:145` (`supported: SUPPORTED_MIMES`) instead of the hardcoded array. Add a test asserting the 422 body lists the new formats. (Add this to T4.1's Files-to-edit: `documents.ts`.)

## SHOULD TEST

### EC-2: a parity-style test that the 422 supported list == MIME_TO_LOADER keys (drift guard)
- **Affected task:** T4.1
- **Suggested test:** `test_422_supported_list_matches_dispatch_map` — assert the `supported` array returned on an unknown-mime upload equals `Object.keys(MIME_TO_LOADER)` (or the exported `SUPPORTED_MIMES`). Mirrors the M4 parity-test discipline so the two never drift again.

## DOCUMENT

### EC-3: OCR real test needs offline model — gate it
- **Affected task:** T5.1
- **Accepted risk:** tesseract.js downloads wasm + a trained-data model on first real `recognize`. CI/offline runs can't fetch it. The real OCR test MUST be `it.skipIf` (no network / model absent); CI determinism comes from the T3.1 injected-`recognize` unit tests. The real OCR proof is a gated/manual verification (or dogfood-run). Document the first-run download.

### EC-4: officeparser v7 AST→text exact call must be pinned at implement time
- **Affected task:** T1.1
- **Accepted risk:** discovery confirmed officeparser v7 `parseOffice(buffer)` returns an AST (not the old `parseOfficeAsync` plain text). The exact text-extraction call (`OfficeGenerator.generate(ast,'text')` vs a config flag vs an `ast.text`) must be pinned against the installed `node_modules/officeparser` during T1.1 — the injected-seam unit tests are insulated from this, but the default `parse` impl + the real-fixture integration test depend on getting it right.

## Summary

| Task | Edges | MUST FIX | SHOULD TEST | DOCUMENT |
|------|-------|----------|-------------|----------|
| T1.1 | 1 | 0 | 0 | 1 (EC-4) |
| T3.1 | (EC-3) | 0 | 0 | 0 |
| T4.1 | 2 | 1 (EC-1) | 1 (EC-2) | 0 |
| T5.1 | 1 | 0 | 0 | 1 (EC-3) |

**Verdict:** PLAN NEEDS ADJUSTMENT — absorb EC-1 (derive the 422 supported list from MIME_TO_LOADER; add `documents.ts` to T4.1) + EC-2 (drift-guard test). EC-3/EC-4 are implement-time notes already partly captured.
