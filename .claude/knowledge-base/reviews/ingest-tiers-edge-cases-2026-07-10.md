# Edge Case Review — ingest-tiers (ROADMAP-v2 M4)

Date: 2026-07-10
Tasks analyzed: 4 (T1.1 loader textOnly, T2.1 multipart routing, T3.1 surfaces, T4.1 e2e)
Cases found: 5 (EDGE: 2, NEGATIVE: 3 | MUST FIX: 2, SHOULD TEST: 2, DOCUMENT: 1)

## MUST FIX

### EC-1: `hi_res` on a non-hi-res MIME must degrade, not error (Ragie fallback parity)
- **Affected task:** T2.1
- **Kind:** NEGATIVE (unsupported combination)
- **Family:** Input
- **Scenario:** A caller sends `ingest_mode=hi_res` with a `text/plain` / `text/csv` / `image/png`
  / audio / video upload. There are no tables/images to hi-res-extract from those.
- **Impact:** If the router assumes hi_res ⇒ office/pdf, a non-hi-res MIME could take an
  inapplicable path or error.
- **Suggested fix:** The gate is `mode==='hi_res' && isHiResMime(mime)` — a non-hi-res MIME with
  `hi_res` simply falls through to the normal path (never an error). Add a contract test:
  `hi_res` on `text/plain` still ingests (202/503), no 422.

### EC-2: object-form `mode` (MediaModeParam) must not crash the string IngestMode gate
- **Affected task:** T2.1 / T3.1
- **Kind:** NEGATIVE (wrong shape)
- **Family:** Format
- **Scenario:** `ModeSchema` is a union of `TextualMode` (string) | `MediaModeParam` (object). A
  caller could send the object form on raw/url. The handler reads `body.mode` as an
  `IngestMode` string; an object → `ALLOWED_MODES.has(object)` is false.
- **Impact:** `resolveIngestMode` must treat a non-string / non-{fast,hi_res} value as invalid →
  422, not a crash or silent wrong-tier.
- **Suggested fix:** `resolveIngestMode(raw)` returns `null` for anything not in {'fast','hi_res'}
  (including objects/undefined→default fast); the handler returns 422 `invalid_ingest_mode` on null
  when the field was present. Add a negative test.

## SHOULD TEST

### EC-3: re-ingest (#74) with a changed mode
- **Affected task:** T3.1
- **Kind:** EDGE
- **Suggested test:** `test_reingest_mode_change` — a doc first ingested `fast`, re-uploaded
  `hi_res`, ends with `metadata.ingest_mode==='hi_res'` and structured chunks (reingestMetadata
  carries the new mode).

### EC-4: default `fast` produces the SAME text as the pre-M3 office path (no regression)
- **Affected task:** T1.1 / T4.1
- **Kind:** EDGE
- **Suggested test:** `test_fast_office_text_matches_baseline` — the `textOnly` office loader's
  text output for a table+image fixture contains the paragraph text + table cell text and no image
  OCR (asserting the fast path did not silently drop document text).

## DOCUMENT

### EC-5: `agentic_ocr` remains rejected
- **Kind:** NEGATIVE
- **Accepted risk:** `agentic_ocr` stays in the schema but rejected by `ALLOWED_MODES` (YAGNI —
  only fast/hi_res ship). A 422 for `agentic_ocr` is intended behavior, documented in ADR D2.

## Summary

| Task | EDGE | NEGATIVE | MUST FIX | SHOULD TEST | DOCUMENT |
|------|------|----------|----------|-------------|----------|
| T1.1 | 1 | 0 | 0 | 1 | 0 |
| T2.1 | 0 | 2 | 2 | 0 | 1 |
| T3.1 | 1 | 1 | (EC-2 shared) | 1 | 0 |
| T4.1 | 0 | 0 | 0 | 0 | 0 |

**Verdict:** PLAN NEEDS ADJUSTMENT — absorb EC-1 (hi_res on non-hi-res MIME degrades) + EC-2
(`resolveIngestMode` rejects non-string/unknown → 422) as MUST-FIX tests in T2.1; add EC-3/EC-4
tests.
