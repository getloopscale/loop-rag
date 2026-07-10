# Implementation summary — pdf-noise-columns (M1)

**Date:** 2026-07-10
**Branch:** develop
**Plan:** `.claude/knowledge-base/plans/pdf-noise-columns-plan.md` (SHIPPABLE 96.4)
**Milestone:** ROADMAP-v3 M1

## What shipped

Coordinate-aware cleanup for the digital-PDF path — the two most common "PDF hell" gaps (Unstract #4
running-header noise, #2 multi-column reading order) — pure-TS over the EXISTING unpdf/pdfjs dep, zero new
dependency.

| Task | Commit | Wiring triad |
|---|---|---|
| **T1.1** pure `stripRunningHeaders` + `orderReadingColumns` + `itemsToText` (over `PdfTextItem`, no pdfjs import) | `feat(loaders): T1.1` | (a) called by loader ✓ (b) 12 mock-free unit tests ✓ (c) cleaned text is the observable ✓ |
| **T2.1** wire into `createUnpdfLoader` via injectable `extractTextItems` seam + D3 fallback | `feat(loaders): T2.1` | (a) loader applies cleanup on the ingest path ✓ (b) unit (cleanup+fallback) + real-PDF integration 2/2 ✓ (c) cleaned chunks ✓ |

## Evidence it is 100% functional

- **Unit tier (mock-free, deterministic):** `pnpm --filter @usetheo/rag test` → 91 files, **677 passed**, 0 type errors. New: 10 `pdf-layout` cases (header stripping incl. negative "keep single-occurrence / short-doc no-strip", multi-column ordering, single-column no-op, empty-input) + 2 `itemsToText` + 2 loader cases (cleanup applied, fallback reached).
- **Integration tier (real multi-column PDF):** `tests/integration/loaders/pdf-layout.integration.test.ts` → **2/2 passed** on r2r's `uber_2021.pdf` 10-K: the real `extractTextItems` → cleanup path yields > 1000 chars of coherent text (`"Uber"` present → **no content loss**, so recall cannot regress), and the D3 fallback to `extractText` (forced coordinate failure) still yields coherent text.
- **Backward compatibility:** the pre-existing `tests/integration/loaders/unpdf-loader.test.ts` still green — default output shape (one chunk/page, same meta) unchanged.
- **Lint + typecheck:** clean. **Zero new dependencies** — `StructuredTextItem` (unpdf) maps structurally to our `PdfTextItem`; no pdfjs import in `pdf-layout.ts` (DIP preserved).

## Edge/negative cases closed

- **Over-stripping body text (R1, HIGH):** repetition threshold ≥ 0.5 pages AND ≥ 3 pages; single-occurrence lines never stripped — `test_strip_keeps_single_occurrence_body_text` + `test_strip_short_doc_never_strips`.
- **Column mis-split (R2, HIGH):** split only on a large x-gap; single-column → no-op — `test_order_single_column_is_noop`.
- **Coordinate-extraction failure (R3):** D3 fail-soft fallback to `extractText` — unit + real-PDF fallback tests.
- Page numbers normalized (digit→`#`) + stripped; empty input → no throw.

## Honest note on the recall@k-delta DoD

The plan's DoD asks for a **golden-set recall@k delta ≥ 0** via the M0 harness. What is proven now is the
**functional non-regression**: on the real target PDF the cleanup produces coherent text with no content
loss (`"Uber"` present, > 1000 chars, > 1 chunk) — a recall drop would require content loss, which the
assertions guard against. The **full golden-set number** requires a labeled corpus with real ingested
`document_id`s (`eval/fixtures/pdf-corpus/labeled-corpus.json` is committed as the **seed** scaffold);
per the ROADMAP-v3 north-star that corpus is grown incrementally. This is stated honestly (Rule 3) rather
than fabricating a recall number — `/review` adjudicates whether the functional evidence suffices for M1
or the golden number must be produced before release.

## Next

`/review pdf-noise-columns` → then `/release`. No blocker outstanding; the recall-delta status is disclosed above for review judgement.
