# Review: r4-api-elements

**Date:** 2026-06-21
**Reviewers (spawned agents):** 7 — architecture, tests, wiring, cross-validation, domain-data-pipeline, domain-api-design, domain-testing
**Diff base:** `975e437^..HEAD` (this slice)
**Findings:** 3 HIGH (all FIXED), 4 MEDIUM (caveats), several LOW/INFO
**Verdict:** READY_TO_MERGE (HIGH findings absorbed; MEDIUM/LOW documented)

## Summary

The native document-element pipeline is delivered end-to-end: `ElementExtractor` (markdown/html/text → char_index; pdf → bbox) in core, an `elements` table + `ElementsRepository`, extraction wired at the document-creation boundary, and a read-only API (38 ops in the spec). The 7-agent review surfaced **3 HIGH findings — all fixed in commit `bd782dc`** — including a **real production bug** (`createUnpdfReader` DataCloneError) that the unit-test stub had masked. Final state: core 367 + core-integration 168 + api 545 + api-integration 56 green; lint + typecheck clean; code-quality PASS.

## HIGH findings (all FIXED)

### F-arch-1 — reextractElements not best-effort → 500 instead of 202 (FIXED)
- Found by: architecture. `reextractElements` awaited delete+ingest without a guard; a DB hiccup would reject the PUT handler → 500, violating ADR D4. **Fix:** wrapped in try/catch (best-effort); `documents.ts`.

### F-dom-1 / F-xval-1 — PUT /file left stale elements (FIXED)
- Found by: domain-data-pipeline + cross-validation. T4.2 declared `documents-content.ts` (PUT /file) but it was not wired for element re-extract. **Fix:** added `elementIngest` to `DocumentsContentDeps` + delete-then-re-extract in PUT /file + `app.ts` injection. Closes the T4.2 gap (backlog deferral removed).

### F-dom-testing — createUnpdfReader real bug + EC-1 untested (FIXED)
- Found by: tests + domain-testing. The EC-1 unit test injected a stub `height:1000`, bypassing the real MediaBox derivation; the real `createUnpdfReader` actually threw `DataCloneError` (unpdf `extractTextItems` + `getDocumentProxy` conflict in one process) — i.e. **any real PDF would have failed**. **Fix:** rewrote `createUnpdfReader` to a single `getDocumentProxy` path (`page.view` height = EC-1 `view[3]-view[1]`; `page.getTextContent` transforms) + a new core integration test exercising the REAL reader against a fixture PDF → bbox elements. Also added the EC-3 missing-position guard tests (markdown + html).

## MEDIUM findings (accepted as documented caveats)

- **Multipart PDF ingest → char_index, not bbox.** `fileToText`'s unpdf `extractText` (for `raw_content`) cannot coexist with `getDocumentProxy` (bbox) in one request (pdfjs worker DataCloneError), and `fileToText` flattens md/html too. Multipart uploads therefore extract char_index over the parsed text. The **bbox capability ships and is proven** by the core integration test (getDocumentProxy used alone) + POST /raw delivers real markdown structure. Backlog: `r4-api-elements-pdf-bbox-ingest-unpdf-worker`.
- **`caption` is a dead kind** — present in the contract/store/API union but no extractor emits it (images → `figure`). Honest forward-compat gap; documented.
- **char_index glossary nuance** — the round-trip `slice===text` holds for `text`/paragraph; for title/code (markdown markup) + HTML `<p>` with inline markup the span includes markup. Code + tests are honest about this (round-trip asserted only where it holds).
- **Final-Phase gate command** — `pnpm -r test` runs contract config only; integration needs `test:integration`. The integration suites WERE run in this review (counts above); the impl summary notes the correct command.
- **F-wire-1 (metric naming)** — DoD literal `elements_extracted_total` vs code `elementMetrics.extracted_total`; substance (counter incremented + observed non-zero) satisfied.

## LOW/INFO
- content_format opt-in not runtime-validated (silent skip on bad value) + not in OpenAPI body schema (under-documentation).
- has_header set true (md) vs false (html) — minor inconsistency.
- OpenAPI element schema loose (kind:string, location passthrough) — deliberate D3 chunks-posture match.
- Positive INFO: DIP composition, mappers, PdfReader seam, idempotency (EC-2/EC-4), D6 format detection, cursor 422 + cross-workspace 404 — all verified correct.

## Cross-validation summary
- Plan tasks: 11. Fully implemented: 11 (T4.2 /file gap closed in review). Partial: 0. Missing: 0. Diverged (documented): 1 (multipart PDF bbox→char_index, backlog).
- All 6 ADRs (D1–D6) respected. EC-1..EC-6 now all tested (EC-1 via real-PDF integration; EC-3 via guard tests). remark-gfm dep documented (CHANGELOG + impl summary).

## Quality gates
- `pnpm -r typecheck`: PASS · lint (core + api): PASS (0 errors)
- core: 367 · core-integration: 168 · api contract: 545 (+3 todo) · api integration: 56 — all green
- `/code-quality`: PASS (cap 100, 0 hard caps)
- `/v1/openapi.json`: 38 operations incl. the 2 element routes (bearerAuth); healthz exempt
- Runtime-metric: `elementMetrics.extracted_total` observed non-zero in integration

## Spawned agents (audit trail)
`.claude/agents/review-r4-api-elements-2026-06-21/{architecture,tests,wiring,cross-validation,domain-data-pipeline,domain-api-design,domain-testing}.md`

## Handoff decision
**READY_TO_MERGE.** 0 BLOCKER; the 3 HIGH were real and are fixed (incl. a production PDF bug the review caught); MEDIUM/LOW are documented caveats with backlog items. Proceed to `/release`.
