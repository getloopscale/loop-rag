# M4 tier-1 geometry — heuristic ceiling probe (Option C dogfood)

**Date:** 2026-07-10
**Kind:** dogfood evidence study (post-release M4 / rc.65). Decision: promote docling to default, or keep tier-1?
**Method:** `packages/core/eval/pdf-ceiling-probe.ts` runs the pure-TS hi_res geometry loader
(`createUnpdfLoader({ textOnly:false })`) over 7 real hard PDFs, capturing deterministic
extraction-quality evidence (no DB / no network / no LLM). Corpus manifest:
`packages/core/eval/fixtures/pdf-corpus/hard-manifest.json`. Raw results:
`packages/core/eval/baselines/pdf-ceiling-probe.json`.

## Corpus (all real, difficult; 6 in-repo references + 1 public IRS form)

| id | axis | source |
|---|---|---|
| lyft_2021 / uber_2021 | borderless financial tables | SEC 10-K (r2r examples) |
| billionaires_page | dense table | llama-index pdf_tables example |
| deepseek_r1 / graphrag | academic multi-column + tables | arXiv (r2r examples) |
| mathpaper | OCR/2-column | nougat-ocr example |
| irs_1040 | pure form | irs.gov public form 1040 |

## Results

| id | axis | tables | FP (proxy) | FP% | text chars | OCR gap |
|---|---|---|---|---|---|---|
| lyft_2021 | borderless-financial | 47 | 3 | 6% | 835,213 | . |
| uber_2021 | borderless-financial | 64 | 19 | 30% | 1,244,734 | . |
| billionaires_page | dense-table | 26 | 10 | 38% | 74,314 | . |
| deepseek_r1 | academic-multicol | 7 | 2 | 29% | 54,602 | . |
| graphrag | academic-multicol | 0 | 0 | — | **910** | **YES** |
| mathpaper | ocr-2col | 8 | 0 | 0% | 43,944 | . |
| irs_1040 | pure-form | 1 | 0 | 0% | 12,075 | . |

`FP (proxy)` = detected "tables" whose rows are column-dominant (<50% of rows have ≥2 populated
cells) → prose/list misclassified as a table. **The proxy is a LOWER BOUND** (Rule 3): a bullet
marker `•` counts as a populated cell, so bullet-list false positives evade it — the true FP rate is
higher than shown.

## Findings (evidence-backed)

1. **Text extraction is strong.** Coherent, readable text on every text-layer PDF (835K–1.2M chars on
   the 10-Ks; correct headings; M1 header/footer/column ordering holds). This is tier-1's foundation
   and it works.

2. **Table detection has a real PRECISION defect — the heuristic over-detects.** Manual inspection of
   the detected "tables" (raw samples in the JSON):
   - `lyft` TABLE#0/#1 → **bullet lists** of risk factors (`• the demand for our platform`, `• our
     ability to attract…`), not data tables.
   - `billionaires` → **prose paragraphs** (`assets to get a final…`, `Annual rankings`, `The rankings
     are publi…`).
   - `mathpaper` → **2-column academic prose** split into a pseudo-table.

   The M4 review claimed "conservative false-positive guards (prose / 2-row blocks NOT tables)". This
   corpus shows those guards are **insufficient**: many-row bullet lists and multi-column prose slip
   through. Even by the conservative proxy, 6–38% of detected tables are column-dominant prose; with
   the bullet-list evasion accounted for, the real share is higher.

   **Why it matters:** a false-positive table is not benign. The hi_res path REMOVES those items from
   the text stream and re-emits them as `content_type='table'` markdown chunks — so prose gets
   fragmented out of its context AND the table-typed chunk population is polluted with non-tables.
   That degrades retrieval, not improves it.

3. **Genuine tables are NOT garbled.** On the 10-Ks the majority of detected tables are grid-like by
   the proxy. Tier-1's handling of real aligned tables is acceptable; the problem is over-detection,
   not mangling. So the bottleneck is **precision, not table fidelity**.

4. **OCR/scanned is a real, separate gap.** `graphrag` extracted only its title page (910 chars, 0
   tables) — the body has no usable text layer (image/scanned). Tier-1 geometry depends on text-item
   coordinates and **fundamentally cannot process image-only PDFs**. This is the OCR axis, where the
   docling opt-in backend (with built-in OCR) is the only one that plays — but it is currently OFF by
   default.

## Decision

**Keep tier-1 as the hi_res default. Docling promotion to default is NOT justified by this evidence.**

- The data does not show tier-1 garbling genuine tables (finding 3); it shows tier-1 OVER-detecting
  tables (finding 2). Promoting a heavyweight in-cluster docling backend to default would treat the
  wrong problem and add operational cost (4–11 GB service, Model-B tenancy) for a defect that lives in
  the cheap heuristic. YAGNI + KISS + Don't-Reinvent.
- Docling remains correctly positioned as the **opt-in escalation** (`LOOPKNOWLEDGE_DOCLING_URL`) for the
  two axes where tier-1 genuinely cannot win: OCR/scanned (finding 4) and truly borderless tables that
  a geometry heuristic can never align.

## Recommended next slice (evidence-driven)

A focused fix CYCLE on the **tier-1 precision defect** — the real bug this dogfood surfaced:

- Tighten `packages/core/src/domain/loaders/pdf-tables.ts` guards so bullet lists and multi-column
  prose are NOT classified as tables (e.g. reject runs whose only "extra" column is a bullet/marker
  glyph; require ≥2 genuinely populated, aligned columns across ≥N rows; treat a single wide text
  column as prose).
- Use these 7 PDFs as the regression corpus; the probe's `table_false_positives` proxy becomes the
  guardrail metric (target: material reduction in FP% with no loss of genuine-table recall on the
  10-Ks).

## OCR-axis gap (documented, not actioned)

`graphrag` and any scanned PDF are unservable by tier-1. The escalation path exists (docling-OCR
opt-in) but is off by default. If a real demand signal for scanned-PDF ingestion appears, the honest
move is to surface the docling opt-in in the ingest default for `ocr_gap` documents — a separate,
demand-gated slice, not part of the precision fix above.

## Post-fix (#91) — guards A/B/C landed

The precision defect this study surfaced was fixed by adding content-aware guards to `reconstructTables`
(plan `pdf-table-precision`, blueprint `pdf-table-precision-blueprint.md`). Re-running the probe on the
same 7-PDF corpus, using a **sound** genuine-table classifier (`isGenuineDataTable` — content check,
independent of the FP proxy that under-counted bullets):

| id | tables pre | tables post | genuine pre (sound) | genuine post (sound) |
|---|---|---|---|---|
| lyft_2021 | 47 | 10 | 10 | 10 |
| uber_2021 | 64 | 21 | 21 | 21 |
| billionaires_page | 26 | 16 | 16 | 16 |
| deepseek_r1 | 7 | 5 | 5 | 5 |
| graphrag | 0 | 0 | 0 | 0 |
| mathpaper | 8 | 0 | 0 | 0 |
| irs_1040 | 1 | 1 | 1 | 1 |
| **TOTAL** | **153** | **53** | **53** | **53** |

**Result:** 100 false-positive tables removed (153 → 53); **genuine tables unchanged (53 → 53, Δ=0)** —
zero recall loss. Post-fix, `table_chunks == table_genuine` for every PDF → the false-positive
population is eliminated, not merely reduced. The old `table_false_positives` proxy caught only 34 of
the 100 real FPs (its bullet-`•` blind spot, audit finding above) — which is why a proxy-based recall
contract false-alarmed; the sound content classifier is the honest oracle.

## Reproduce

```bash
# 6 corpus PDFs are in-repo (references); IRS 1040 is public — fetch then pass --extra
curl -sS -A "contact:getloopscale@gmail.com" -o /tmp/irs_1040.pdf https://www.irs.gov/pub/irs-pdf/f1040.pdf
pnpm --filter looprag exec node --import tsx eval/pdf-ceiling-probe.ts --extra irs_1040=/tmp/irs_1040.pdf
```
