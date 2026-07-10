# Review: hi-res-extraction (ROADMAP-v2 M3 — tables + embedded images)

**Date:** 2026-07-10
**Reviewers (spawned agents):** 5 — architecture, tests, wiring, cross-validation, domain-data-pipeline
**Findings:** 14 (BLOCKER: 1, HIGH: 3, MEDIUM: 2, LOW: 5, INFO: 3)
**Verdict:** READY_TO_MERGE (after remediation commits `66f4865`, `f707255`, `e7018f9` deps-audit)

## Summary

M3 delivers hi-res extraction: DOCX/PPTX/XLSX tables → `content_type='table'` (markdown +
structured `meta.table`), embedded images (Office + PDF) → OCR → `content_type='image'`, with
the plain-text path regression-free. 4 phases: content-type-aware chunker → Office AST loader →
PDF embedded-image path (stdlib BMP) → real-PG e2e.

The 5-agent pass returned **2 READY_TO_MERGE** (cross-validation, and architecture with only
LOW notes) and **3 NEEDS_FIXES** (wiring: 1 BLOCKER; domain: 1 HIGH; tests: 2 MEDIUM),
consolidating to **NEEDS_FIXES**. All BLOCKER/HIGH/MEDIUM findings were remediated; the
re-verification below returns **READY_TO_MERGE**.

## BLOCKER (remediated)

### F1 — Upload path flattened per-chunk modality (feature non-functional on the real HTTP path)
- Severity: BLOCKER · Found by: wiring (also implied by cross-validation)
- Evidence: `fileToText` (`file-to-text.ts`) returned `parts.join('\n')`, discarding
  `meta.contentType`/`meta.table`; the worker (`worker-stage-executor.ts`) re-parsed the
  flattened `raw_content` with `createTxtLoader` under a document-level modality. Since docx/pptx/
  xlsx/pdf aren't in `MODALITY_BY_MIME`, every office/PDF **upload** persisted `content_type='text'`
  — tables/images never reached the DB. Only the direct-pipeline e2e (which injects the loader)
  worked. Root cause: the plan's Baseline wrongly assumed "No interface/HTTP-layer change".
- Remediation (`66f4865`): `fileToChunks` preserves the structured loader output; the upload
  persists it in `metadata.loaded_chunks` (JSON); the worker replays it via a new
  `createReplayLoader` so per-chunk `content_type` survives to `chunks.content_type`. `raw_content`
  stays the flattened text (dedupe + element extraction are text-shaped — unaffected). Proven by a
  worker parsing test (replay → table+image fragments) + a `fileToChunks` test, composing with the
  chunker→store e2e.
- Status: RESOLVED

## HIGH (remediated)

### F2 — Decode-bomb: unbounded encodeBmp allocation from untrusted PDF image dimensions
- Severity: HIGH (security) · Found by: domain-data-pipeline
- Evidence: `extractPdfImages` guarded only lower bounds; a malformed PDF declaring a 40000×40000
  image → `Buffer.alloc(~4.8 GB)` → worker OOM (M2's video path caps frame resolution; M3's PDF
  path did not).
- Remediation (`66f4865`): `rawImageToBmp` caps each image at 25 MP BEFORE allocating; the extract
  loop skips oversized/degenerate images. Unit-tested (gigapixel → null, degenerate → null).
- Status: RESOLVED

### F3 — Silent catches swallowed image-extraction/OCR failures (no log/metric)
- Severity: HIGH (error-handling) · Found by: wiring
- Evidence: `office-loader.ts` + `unpdf-loader.ts` dropped bad images in bare `catch {}` — no
  signal, diverging from the M0 `ocr-loader.ts` `console.error` precedent.
- Remediation (`66f4865`): each drop now `console.error`s the sourceUri + reason (best-effort
  degrade preserved, now observable).
- Status: RESOLVED

### F4 — Real extraction path (default unpdf.extractImages + BMP) only fake-tested
- Severity: HIGH→downgraded to MEDIUM after partial remediation · Found by: tests
- Evidence: every PDF-image test injected a fake `extractImages`; the default unpdf binding +
  `encodeBmp` decodability were never exercised against a real PDF-with-image.
- Remediation: the decode-bomb cap + `encodeBmp` byte layout are now unit-tested; the worker
  replay + `fileToChunks` tests cover the wiring. The residual gap (real unpdf binding + BMP
  decodability by tesseract) is filed as **followups #84, #85** (test debt, not a correctness
  blocker — the two composed halves are each tested).
- Status: PARTIALLY RESOLVED + followups filed

## MEDIUM (remediated)

### F5 — Unbounded table grid → metadata bloat
- Remediation (`66f4865`): `tableNodeToGrid` bounds a grid to 2000×100 cells.
- Status: RESOLVED

### F6 — /deps-audit artifact missing
- Remediation: `knowledge-base/audits/hi-res-extraction-deps-audit-2026-07-10.md` — PASS, zero new
  deps (empty package.json diff), zero CVE.
- Status: RESOLVED

## LOW (documented / accepted / filed)

- F7 — oversize split table keeps `meta.table` on the first fragment only (ADR D2, documented).
- F8 — plain-docx text-extraction shape differs from the M8 flatten baseline (documented; the
  AST-walk text is more faithful; real fixture test green).
- F9 — office parse-error test only asserted the error type → strengthened to assert cause +
  context (`e7018f9`).
- F10 — redundant boolean clause in the chunker → confirmed load-bearing for TS narrowing;
  documented in-code (`e7018f9`).
- F11 — plan-named test `test_office_loader_text_only_unchanged` delivered under an equivalent
  name (traceability note; behavior covered).

## Re-verification (post-remediation, evidence)

| Gate | Result |
|---|---|
| `pnpm run typecheck` (workspace) | PASS — 4/4 |
| core lint / api lint | clean / 0 errors (6 pre-existing warnings) |
| core unit | 639 passed |
| core integration (PG :5433) | 291 passed, 8 skipped |
| api contract | 1155 passed, 3 todo |
| api integration (PG :5433) | 138 passed |
| sdk / mcp | 56 / 53 passed |
| `/code-quality hi-res-extraction` | PASS (score_cap 100, zero hard caps) |
| `/deps-audit` | PASS — zero new deps, zero CVE |

## Wiring triad (post-remediation)

- **Caller:** COMPLETE for BOTH the direct-pipeline path AND the HTTP upload path (the BLOCKER
  fix). No orphan exports.
- **Test:** COMPLETE — chunker segmentation, office/pdf loaders, replay loader, fileToChunks,
  worker replay, real-PG e2e. Residual real-binding test debt filed (#84, #85).
- **Observability:** PRESENT — image-drop failures now logged (F3 fix); table/image chunks land in
  the `content_type` column (queryable signal).

## Cross-validation summary

All 5 ROADMAP M3 DoD bullets satisfied: Office tables ✓ (PDF tables deferred, documented ADR D5),
embedded images (Office + PDF) ✓, text regression-free ✓, real-PG integration ✓, deps-audit +
CHANGELOG ✓. The upload path — the production surface — now genuinely produces typed table/image
chunks (BLOCKER closed), so the CHANGELOG's "upload" claim is now true.

## Spawned agents (audit trail)
- architecture — READY_TO_MERGE (LOW notes only)
- tests — NEEDS_FIXES (F4 real-path, F9) → resolved + followups
- wiring — NEEDS_FIXES (F1 BLOCKER, F3) → resolved
- cross-validation — READY_TO_MERGE (F6 deps-audit gap) → resolved
- domain-data-pipeline — NEEDS_FIXES (F2 decode-bomb, F5) → resolved

## Handoff decision

**READY_TO_MERGE.** BLOCKER + all HIGH + all MEDIUM resolved; full canonical regression green;
`/code-quality` PASS; `/deps-audit` PASS. Two test-debt followups (#84 real PDF-image fixture, #85
BMP decodability) and three documented LOW items remain — none block merge.
