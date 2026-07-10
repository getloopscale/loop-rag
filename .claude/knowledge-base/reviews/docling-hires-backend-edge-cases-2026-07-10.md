# Edge Case Review — docling-hires-backend (M4)

Date: 2026-07-10 · Tasks analyzed: 3 (T1.1, T2.1, T3.1) · MUST FIX: 0 (all absorbed into TDD + ADRs)

The dangerous failure modes for a weak-coupled external-service backend are: (a) losing a document on
service failure, (b) leaking customer bytes to a third party, (c) a strong hidden coupling. All three are
ADR-guarded + tested. Verdict: PLAN OK — proceed to /deps-audit (zero new deps) + /plan-confidence (SHIPPABLE_WITH_CAVEATS 86.8).

## Covered by the plan (no action needed)

- **EC-1 (NEGATIVE): docling-serve down/5xx/timeout → lost document.** Covered by ADR D4 fail-soft +
  `test_degrades_to_fast_when_docling_fails` + `test_loader_convert_failure_raises_typed_LoaderError` + the
  `## Failure scenarios` rows. The doc always ingests (via fast) — never a crash/500.
- **EC-2 (NEGATIVE): customer bytes to a public docling endpoint.** Covered by ADR D4 + R4 (Model-B: docling-serve
  runs in-cluster only; `convert` targets an internal URL). Config convention enforced.
- **EC-3 (EDGE): strong hidden coupling.** Covered by ADR D1 — injectable `convert`, stdlib fetch (zero npm dep),
  domain never imports docling; AC greps assert 0 docling imports in the domain.
- **EC-4 (EDGE): empty DoclingDocument / doc with only headers.** Covered by `test_empty_doc_is_empty` +
  `test_drop_page_header_footer` (headers/footers dropped as furniture).
- **EC-5 (EDGE): spanned table cells.** Covered by `test_flatten_spanned_cell` (D3 flattened grid; markdown-in-text keeps spans).
- **EC-6 (NEGATIVE): docling not configured (dev/non-adopters).** Covered by ADR D4 opt-in + the no-regression AC
  (existing PDF tests green without `LOOPKNOWLEDGE_DOCLING_URL`).

## Summary
| Task | EDGE | NEGATIVE | MUST FIX | Covered by |
|------|------|----------|----------|-----------|
| T1.1 | 2 | 0 | 0 | mapping tests (empty/headers/spans) |
| T2.1 | 0 | 1 | 0 | typed LoaderError test |
| T3.1 | 1 | 2 | 0 | ADR D4 opt-in + fail-soft degrade + no-regression |

**Verdict:** PLAN OK — the 3 dangerous modes (lost doc / data leak / strong coupling) are ADR-guarded + tested.
