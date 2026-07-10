# Blueprint: Cheap PDF quality wins — header/footer noise + multi-column reading order

**Slug:** `pdf-noise-columns`
**Milestone:** ROADMAP-v3 M1
**Discovery plan:** `.claude/knowledge-base/discoveries/plans/pdf-noise-columns-plan.md`
**Executed:** 2026-07-10
**`/discover-confidence` verdict:** SHIPPABLE_WITH_CAVEATS (89)
**References investigated:** unpdf 1.6.2 + pdfjs-dist 5.6.205 (our own tree — the coordinate source); r2r example PDFs (real fixtures). llama-index / r2r ship NO header/footer or column reader (verified grep-empty) — the technique is algorithmic, not reference-derived (ADR D2).

## Context

`packages/core/src/domain/loaders/unpdf-loader.ts` uses `unpdf.extractText` → text **per page, no
coordinates** — so it cannot detect repeated running headers/footers (Unstract PDF-hell #4) or reorder
multi-column pages (Unstract #2). Both pollute chunks/embeddings and hurt retrieval. ROADMAP-v3 M1 closes
these two cheap wins in the digital-PDF path with **zero new dependency** — the coordinate data is already
reachable through the existing `unpdf`/`pdfjs` dep.

## Objective

Decide HOW to obtain per-item coordinates from unpdf and specify the two pure-TS algorithms (running-header
detection + multi-column reading order) precisely enough to implement + unit-test deterministically, with
an M0-harness proof of a non-negative recall delta.

## Coverage Corner 1 — Integration Tests

**Q4 — deterministic test + gain proof.**
- **Pure unit tests, no live PDF:** the two cleanups are pure functions over text-item arrays —
  `stripRunningHeaders(pages: TextItem[][]): TextItem[][]` and `orderReadingColumns(items: TextItem[]):
  TextItem[]`. Synthetic `TextItem` fixtures (hand-built `{str, transform:[…,x,y], width, height}`) make
  them deterministic (mirrors the M2/M3 seam-injection precedent already used for `office-loader` /
  `unpdf-loader` — `extractImages`/`recognize` are injected, `packages/core/src/domain/loaders/unpdf-loader.ts:44-48`).
- **Integration proof via M0 harness:** build a labeled corpus over the committed real multi-column
  financial PDFs `.claude/knowledge-base/references/r2r/py/core/examples/data/uber_2021.pdf` +
  `lyft_2021.pdf` (both 2-column, header-noisy 10-Ks), ingest with the current vs. cleaned loader, and run
  `@usetheo/rag/eval` (`packages/core/src/domain/eval/run-live.ts` `eval:live`) asserting a **non-negative
  recall@k delta** (cleanup must never regress; ideally improves).
- **Negative cases:** empty page, single-column page (must be a no-op, not mis-split), a page whose "header"
  is actually body text on one page only (must NOT be stripped — repetition threshold protects this).

## Coverage Corner 2 — Dependencies

**Q5 — zero new dependency.**
- The coordinate data comes from the EXISTING `unpdf` 1.6.2 (`unpdf.extractTextItems` returns
  `{ totalPages, items: StructuredTextItem[][] }` — verified `node_modules/.pnpm/unpdf@1.6.2_*/node_modules/unpdf/dist/index.d.ts:123`)
  which wraps `pdfjs-dist` 5.6.205 (`getDocumentProxy`, `index.d.ts:168`). No new npm package (Rule 9).
- Integration matches the existing seam: `createUnpdfLoader` already injects `extractImages` / `recognize`
  (`unpdf-loader.ts:44-48`); we add an injectable `extractTextItems` in the same style so tests stay
  deterministic without a real PDF.

## Coverage Corner 3 — Tools

**Q1 — the coordinate API in our tree.**
- **`unpdf.extractTextItems(data)`** → `{ totalPages: number; items: StructuredTextItem[][] }` — per-page
  arrays of text items (`unpdf/dist/index.d.ts:123`). This is the cleanest entry (already page-grouped).
- Underlying **pdfjs `TextItem`** (`node_modules/.pnpm/pdfjs-dist@5.6.205/…/types/src/display/api.d.ts:328`):
  `str: string` (:332), `transform: Array<any>` (:340 — the 6-element affine matrix; `transform[4]` = x,
  `transform[5]` = y baseline), `width: number` (:344), `height: number` (:348), `hasEOL: boolean` (:357).
- So each item gives text + absolute position — everything the two algorithms need. Fallback: if
  `extractTextItems` shape differs at runtime, `getDocumentProxy` → `page.getTextContent()` yields the same
  `TextItem[]` (documented alt path).

## Coverage Corner 4 — Techniques

**Q2 — running-header/footer detection (cross-page repetition).**
1. For each page, take items in the top y-band (highest `transform[5]`, e.g. top ~12% of page height) and
   bottom y-band (lowest) — candidate header/footer lines.
2. Normalize each candidate line's text (trim; replace digit runs with a `#` token so "Page 3"/"Page 4"
   collapse; lowercase).
3. A normalized line that appears in the same band on **≥ threshold fraction of pages** (default 0.5, and
   ≥ 3 pages absolute so a 2-page doc is never over-stripped) is a running header/footer → drop those items
   from every page. Page-number-only lines (numeric or `# of #`) in a band are always dropped.
4. Single-occurrence lines are body text — never stripped (protects the "header-looking body text" negative
   case).

**Q3 — multi-column reading order (x-clustering).**
1. Compute each item's x-center (`transform[4] + width/2`). Build a histogram / sort of x-centers.
2. Detect column boundaries as large horizontal gaps (a gap > `columnGapFactor × medianCharWidth`, default
   factor ~8) with no items — splits the page into 1..N column bands.
3. Within each column band, sort items **top→bottom** (descending `transform[5]`, since pdf y grows upward),
   breaking ties left→right; then concatenate columns **left→right**. Join with `hasEOL`/y-gap-aware
   newlines.
4. A page with no significant x-gap = single column → the algorithm degenerates to plain top→bottom
   (no-op ordering), so single-column PDFs are unaffected.

## Cross-cutting Comparison

| Dimension | unpdf/pdfjs (our dep) | llama-index / r2r readers | Docling (M4, deferred) |
|---|---|---|---|
| Per-item coordinates | ✅ `extractTextItems` / `getTextContent` `transform` | (readers wrap text extractors; no layout code shipped) | ✅ DL layout model (heavier) |
| Header/footer removal | ❌ not built-in → **we add it (M1)** | ❌ not shipped | ✅ layout model |
| Multi-column order | ❌ pdfjs glyph order → **we add x-clustering (M1)** | ❌ | ✅ reading-order model |
| Cost | zero (pure TS over existing dep) | n/a | GPU/service (demand-gated) |

**Takeaway:** M1 is a pure-TS, zero-dep post-process over coordinates the existing dep already exposes —
the KISS/Rule-9 win. Docling (M4) is the heavy ML alternative, correctly deferred to a demand signal.

## ADRs

### D1 — Use `extractTextItems` from the existing unpdf, add an injectable seam (zero dep, Rule 9)
**Decision:** obtain coordinates via `unpdf.extractTextItems` (already in the tree); expose it as an
injectable option on `createUnpdfLoader` (like `extractImages`) for deterministic tests.
**Rationale:** the coordinate data is already shipped by unpdf/pdfjs; a new layout dep would violate Rule 9
and KISS. Verified in `node_modules` (index.d.ts:123).
**Alternatives rejected:** add a layout library (redundant dep); call pdfjs directly (unpdf already wraps it —
DRY).

### D2 — Algorithms are algorithmic prior art, honestly not reference-derived
**Decision:** cite the two algorithms to document-layout literature + the Unstract source, not to a
`references/` reader (none exists).
**Rationale:** grep of llama-index/r2r readers for header/footer/column returned empty — forcing a
reference citation would be fabrication (Rule 3). The r2r PDFs are cited only as real test FIXTURES.
**Alternatives rejected:** fabricate a reference pattern (dishonest); skip discovery (the coordinate-API
feasibility genuinely needed grounding).

### D3 — Pure functions over `TextItem[]`, threshold-guarded, test-first
**Decision:** both cleanups are pure `TextItem[]`→cleaned functions with conservative thresholds
(repetition ≥ 0.5 & ≥ 3 pages; single-column no-op); unit-tested on synthetic items; gain proven by the M0
harness on the real r2r financial PDFs.
**Rationale:** purity = deterministic unit tests (rules/testing.md); conservative thresholds prevent
over-stripping (the dangerous failure mode — losing body text). The M0 harness turns "feels cleaner" into a
measured recall delta (ROADMAP-v3 north-star).
**Alternatives rejected:** ML layout model in TS (Rule 9, over-engineering); aggressive stripping (risks
body-text loss).

## Recommendations

1. **Add `stripRunningHeaders` + `orderReadingColumns` as pure functions** over unpdf `TextItem[]`, wired
   into `createUnpdfLoader` behind an injectable `extractTextItems` seam. Zero new dep.
2. **Conservative thresholds** (repetition ≥ 0.5 & ≥ 3 pages; column gap factor ~8×median char width;
   single-column → no-op) — never lose body text.
3. **Prove the gain with M0**: labeled corpus over `uber_2021.pdf`/`lyft_2021.pdf`, assert non-negative
   recall@k delta (`eval:live`). Ship only if the delta is ≥ 0.
4. **Deterministic unit tests** on synthetic `TextItem` fixtures for both algorithms + negative cases
   (single-column no-op, single-occurrence body text kept, page-number stripping).

## Blocked questions

(none — all 5 questions answered with verified in-tree citations)

## Sources

- `.claude/knowledge-base/references/r2r/py/core/examples/data/uber_2021.pdf` + `lyft_2021.pdf` — real multi-column header-noisy 10-Ks (test fixtures).
- unpdf 1.6.2 `node_modules/.pnpm/unpdf@1.6.2_@napi-rs+canvas@0.1.100/node_modules/unpdf/dist/index.d.ts:123,168` — `extractTextItems` / `getDocumentProxy`.
- pdfjs-dist 5.6.205 `node_modules/.pnpm/pdfjs-dist@5.6.205/node_modules/pdfjs-dist/types/src/display/api.d.ts:328` — `TextItem` (str/transform/width/height/hasEOL).
- `packages/core/src/domain/loaders/unpdf-loader.ts:44-48` — the injectable-seam precedent.
- `packages/core/src/domain/eval/run-live.ts` — M0 harness (the gain proof).
- `.claude/knowledge-base/competitive/rag-maturity-gap-analysis-2026-07-10.md` + [Unstract PDF hell](https://unstract.com/blog/pdf-hell-and-practical-rag-applications/) — the two gaps (#2, #4).
