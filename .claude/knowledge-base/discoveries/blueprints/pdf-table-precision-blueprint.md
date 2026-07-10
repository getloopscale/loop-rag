# Blueprint — PDF Table Precision (kill geometry-heuristic false positives)

**Slug:** `pdf-table-precision`
**Date:** 2026-07-10
**Kind:** prior-art blueprint (cycle-discover terminal artifact)
**Fixes:** bullet-lists & multi-column prose misclassified as data tables by the tier-1 geometry heuristic.
**Code under fix:** `packages/core/src/domain/loaders/pdf-tables.ts` (`reconstructTables`, `columnsAlign`, `groupIntoRows`).
**Evidence base:** `.claude/knowledge-base/audits/m4-tier1-geometry-ceiling-2026-07-10.md` + raw samples `packages/core/eval/baselines/pdf-ceiling-probe.json`.

> Scope discipline (KISS/YAGNI): this is a **precision fix inside the existing cheap heuristic**, not an escalation to a heavyweight backend. The evidence study (finding 3) shows genuine tables are NOT garbled — the defect is over-detection. Fix the over-detection; add no dependency.

---

## 1. Problem statement

`reconstructTables` treats a "table" as a run of ≥3 consecutive y-clustered rows that all share the SAME cell count (≥2) with left-edge-aligned columns (`COL_ALIGN_TOL=15px`). This purely geometric contract has no notion of *cell content*. Three content-blind failure modes slip through, each confirmed in our probe samples. The consequence is not benign: the hi_res path REMOVES the matched items from the text stream and re-emits them as `content_type='table'` markdown chunks (`packages/core/src/domain/loaders/unpdf-loader.ts:90-95`) — so prose gets fragmented out of context AND the table-chunk population is polluted (audit finding 2).

---

## 1a. False-positive TAXONOMY (grounded in probe samples)

Each row below is a distinct false-positive class, its **observable signal**, and the **real sample** in `pdf-ceiling-probe.json → results[].hi_res.table_samples` that exhibits it.

| # | Class | Observable signal in the grid | Real sample (verified in JSON) |
|---|---|---|---|
| **T1** | **Marker/bullet column** | A whole column whose every cell is a bullet/marker glyph (`•`, `-`, `*`, `▪`, `◦`, `‣`) or an ordinal (`1.`, `a)`, `(i)`). It aligns perfectly (all `•` share one x) and repeats for many rows → passes the run test, but carries zero data. | `lyft_2021` sample: rows are `["•", " ", "the demand for our platform…"]`; `uber_2021`: `["•", " ", "our ability to successfully compete…"]` (ncols=3, col-0 constant `•`, col-1 whitespace). |
| **T2** | **Long-text / prose column** | A "column" whose cells are long running sentences (dozens–hundreds of chars), not short tabular tokens. Left edges align only because it's a single justified text block, or an empty gutter column pairs with one prose column. | `billionaires_page` sample: `["", "assets to get a final estimate of an individual's estimated worth…"]` (ncols=2, col-0 empty, col-1 long prose). |
| **T3** | **2-column running prose** | BOTH columns are long text — a two-column page layout (academic / newspaper) whose left edges align because it's a real 2-column grid of *prose*, not data. Hardest case: geometry is genuinely a grid; only content distinguishes it. | `mathpaper` sample: `["tion for our method – denoted Game Ridge Rider", "Our method, Game Ridge Rider (GRR) branches from these"]` (ncols=2, both cells long sentences). |

**Why the current proxy under-counts (Rule 3 honesty):** the probe's `table_false_positives` proxy counts a row as "genuine" if ≥2 cells are non-empty (`pdf-ceiling-probe.ts:91`). A bullet marker `•` is non-empty, so **T1 evades the proxy entirely** — reported FP% (6–38%) is a *lower bound*; the true rate is higher. T2 (empty gutter + prose) is the class the proxy *does* catch.

---

## 2. GUARDS to add to `reconstructTables`

Design principle borrowed from llama-index `unstructured_element.py:127` — when a candidate fails the table test, **keep it as text, do not drop it** ("if not a table, keep it as Text as we don't want to lose context"). In our code the equivalent is: **do not push a `ReconstructedTable`** for a rejected run; the items then stay in the normal text stream (they are only removed if consumed by a table — see the caller in `unpdf-loader.ts`). So each guard's failure action is simply "reject the run" — non-destructive by construction.

The guards operate on the candidate `run: PdfTextItem[][]` *before* it is pushed at `pdf-tables.ts:91`. They compose (all must pass). Each maps to the class it kills.

### Guard A — Strip marker-only columns, then re-count real columns → kills **T1**

- **Algorithm:** for each column index `k`, compute the fraction of cells in that column matching a marker regex (`^\s*([•·▪◦‣*\-–]|\(?[0-9]{1,2}[.)]|\(?[a-z][.)]|\(?[ivxlc]+[.)])\s*$`) OR pure-whitespace. If that fraction ≥ `MARKER_COL_RATIO`, mark column `k` as **non-data**. Drop non-data columns from the count. **Reject the run if fewer than 2 real columns remain.**
- **Rationale / prior art:** this is the content-aware refinement of llama-index's `filter_table` shape check (`unstructured_element.py:143` — "more than one row AND more than one column"). llama-index counts *DataFrame* columns after HTML parse has already discarded layout glyphs; we must discard the glyph column ourselves because our upstream is raw positioned text, not parsed HTML. Camelot's `stream` flavor similarly derives columns from whitespace gaps between *text* tokens, not from marker glyphs (domain knowledge — camelot stream column detection).
- **Kills:** `lyft`/`uber` bullet lists — after dropping the constant `•` column and the whitespace `" "` column, `["•"," ","text"]` collapses to 1 real column → rejected.

### Guard B — Reject columns that are predominantly long text → kills **T2** and **T3**

- **Algorithm:** for each surviving (post-Guard-A) column, compute the **median cell character length**. If EVERY surviving column has median cell length ≥ `LONG_TEXT_MEDIAN_CHARS`, reject the run (it is prose, not tabular data). Rationale: tabular cells are short tokens (numbers, labels, dates); prose cells are sentences.
- **Threshold:** `LONG_TEXT_MEDIAN_CHARS = 40` (heuristic — see §3 sourcing). Chosen so the probe's real FPs are caught (billionaires prose cells run 50–200+ chars; mathpaper cells 45–65 chars) while genuine 10-K cells stay well under it (financial labels/numbers e.g. `"Revenue"`, `"1,234"`, `"December 31, 2021"` are ≤ ~20 chars). Use median (not mean) so one long header cell in an otherwise-numeric column does not trip the guard.
- **Prior art:** pdfplumber's `text` table strategy uses `text_tolerance` / `min_words_vertical` / `min_words_horizontal` to require *multiple short word-runs* to form a column boundary — i.e. it, too, refuses to treat a single long text block as a multi-column table (domain knowledge — pdfplumber text strategy). unstructured's table partitioning likewise separates `NarrativeText` from `Table` by content, not geometry alone (domain knowledge).
- **Kills:** T2 (billionaires — surviving prose column median ≥ 40 → reject) and T3 (mathpaper — both columns median ≥ 40 → reject). This is the ONLY guard that catches T3, because T3 is a genuine 2-column *grid* geometrically; only content length distinguishes prose from data.

### Guard C — Require per-column value diversity → hardens **T1**, defends against constant-column FPs

- **Algorithm:** for each surviving column, if the number of **distinct** trimmed cell values across the run is 1 (every cell identical), that column carries no information. Require at least one surviving column to have ≥ 2 distinct values; a run where all surviving columns are constant is rejected.
- **Rationale:** a real data column *varies* down the rows; a marker/decoration column is constant. This is a cheap information-content check and a defense-in-depth backstop to Guard A (if a novel marker glyph escapes the regex, its column is still constant → caught here). Camelot/pdfplumber do not name this rule explicitly, but "a column that never varies is not a data column" is standard table-mining domain knowledge.
- **Kills:** residual T1 variants where the marker isn't in the regex; guards the run-extension logic against decorative separator columns.

**Guard order:** A (strip → re-count, reject if <2 real cols) → B (long-text reject) → C (diversity reject). A must run first because B and C operate on *surviving* (real) columns only.

### Guard-to-failure-mode map

| Guard | T1 marker/bullet | T2 prose column | T3 2-col prose |
|---|---|---|---|
| A — strip marker cols, ≥2 real | ✅ primary | — | — |
| B — reject long-text columns | (assists) | ✅ primary | ✅ **only** killer |
| C — require value diversity | ✅ backstop | — | — |

---

## 3. Threshold recommendations — with honest sourcing labels

| Threshold | Value | Source label | Rationale |
|---|---|---|---|
| `minRows` (existing) | 3 | **heuristic-we-chose** (already in code, `DEFAULT_MIN_ROWS`) | ≥3 rows to call a run a table; unchanged. |
| `COL_ALIGN_TOL` (existing) | 15px | **heuristic-we-chose** (already in code) | Left-edge spread tolerance; unchanged — the defect is content-blindness, not alignment. |
| ≥2 real columns after marker-strip | 2 | **consensus** | Mirrors llama-index `filter_table` (`len(table_df.columns) > 1`, `unstructured_element.py:143`) and our own `office-table.ts:61 isEmittableTable` (`width >= 2`). A 1-column "table" is prose everywhere in the field. |
| `MARKER_COL_RATIO` | 0.8 | **heuristic-we-chose** | A column is "marker/non-data" if ≥80% of its cells are markers/whitespace. 0.8 (not 1.0) tolerates the occasional numbered item breaking the glyph pattern in a bullet run. |
| `LONG_TEXT_MEDIAN_CHARS` | 40 | **heuristic-we-chose** (informed by pdfplumber philosophy, not a pdfplumber default) | Empirically separates our probe's prose cells (≥45 chars) from 10-K data cells (≤~20 chars). NOT a copied library constant — pdfplumber uses word-count/tolerance knobs, not a char-length cut. Tune against the corpus (§4); document any change in CHANGELOG. |
| Column value-diversity min distinct | 2 (≥1 column) | **consensus** | "A data column varies" — universal table-mining assumption. |

> No pdfplumber/camelot *default* is copied verbatim — those tools operate on word-runs and ruling lines, a different substrate than our positioned-item runs. The numbers above are **ours**, chosen against **our** evidence, and labeled as such (Rule 3).

---

## 4. Risk — do not drop GENUINE tables (recall protection)

The audit's decision hinges on: **genuine tables are mostly correct today** (finding 3 — on the 10-Ks the majority of detected tables are grid-like by the proxy). An over-aggressive guard that also rejects real financial tables would trade a precision bug for a *recall* bug — strictly worse, because a lost table is unrecoverable data whereas a false-positive is (arguably) still searchable prose.

**Recall-protection contract:**

1. **The probe's non-FP tables MUST survive.** Before/after the guards, run `pdf-ceiling-probe.ts` on the 7-PDF corpus. Acceptance: `table_false_positives` and FP% drop materially (target: T1/T2/T3 samples no longer emitted as tables) **AND** the count of *genuine* tables (`table_chunks − table_false_positives`) on `lyft_2021`, `uber_2021`, `irs_1040` does **not** decrease. A drop in genuine-table count is a BLOCKER.
2. **Guard B uses MEDIAN, not max.** A genuine table with one long descriptive header cell (e.g. a footnote row) must not be rejected — median resists a single long cell.
3. **Guard B requires EVERY surviving column to be long-text before rejecting.** A mixed table (one prose column + one numeric column, e.g. a line-item table) is preserved: the numeric column's median is short → guard does not fire. This is deliberate — real tables often pair a label column with value columns.
4. **`irs_1040` is the canary for short-token tables.** Its cells (`"(3)"`, `"SSN"`, `"Relationship"`) are short → must sail through all guards. If a guard rejects `irs_1040`'s form grid, the threshold is wrong.

---

## 5. ADRs

### ADR-1 — Guard inside the geometry heuristic, NOT escalate everything to docling

**Decision:** Add content-aware guards (A/B/C) to `reconstructTables` in the pure-TS tier-1 path. Keep docling as the opt-in escalation it already is.

**Rejected alternative — route all hi_res PDFs to the docling backend for "real" table detection.**
Rejected because the evidence study explicitly forecloses it (audit §Decision): (a) the data shows tier-1 *over-detects*, not garbles — docling would treat the wrong problem; (b) docling is a 4–11 GB in-cluster service with Model-B tenancy overhead — heavyweight for a defect that lives in a ~100-line heuristic (YAGNI, KISS, Don't-Reinvent); (c) the fix here is content inspection of data we already have (`PdfTextItem.str`), needing zero new dependency. Docling stays correctly positioned for the two axes tier-1 genuinely cannot win: OCR/scanned (audit finding 4, `graphrag`) and truly borderless tables.

**Consequence:** the precision fix ships in the cheap path; the guardrail is the existing probe (tool, not a new service).

### ADR-2 — Reject-to-text on guard failure (never drop), and re-count columns rather than reject on marker presence

**Decision:** A rejected run pushes NO `ReconstructedTable`; its items remain in the text stream (non-destructive, per llama-index `unstructured_element.py:127`). Guard A *strips* marker columns and re-counts, rather than rejecting any run that merely *contains* a marker column.

**Rejected alternative — reject any run containing a marker column outright.**
Rejected because a legitimate table can have a leading bullet/numbering column (e.g. a numbered list of financial line items with real value columns). Stripping-then-recounting preserves such tables (their value columns survive) while still killing pure bullet lists (nothing survives). Blanket rejection would create a recall regression that violates §4.

---

## 6. Coverage corners

### Coverage Corner 1 — Integration tests

- **Corpus regression (primary):** extend `packages/core/src/domain/loaders/pdf-tables.test.ts` (currently 5 cases) with fixtures reconstructed from the three FP samples — feed the exact `table_samples` grids from `pdf-ceiling-probe.json` (as `PdfTextItem[]` with plausible coordinates) into `reconstructTables` and assert **zero tables** returned for the lyft/uber (T1), billionaires (T2), mathpaper (T3) grids.
- **Recall guards:** synthesize `irs_1040`-style short-token grids and a mixed label+numeric 10-K grid; assert they **still** return a table (protects §4.3, §4.4).
- **End-to-end probe:** run `pnpm --filter @usetheo/rag exec node --import tsx eval/pdf-ceiling-probe.ts` on the 7-PDF corpus before/after; assert FP% down, genuine-table count not down (the §4.1 contract). Reproduce steps in the audit (`.claude/knowledge-base/audits/m4-tier1-geometry-ceiling-2026-07-10.md` lines 105-109).
- **Unit tests per guard:** table-driven tests for Guard A (marker regex hits `•·▪◦‣*-` and ordinals `1.`/`a)`/`(i)`), Guard B (median vs max behavior; mixed-column non-rejection), Guard C (constant column → no diversity).

### Coverage Corner 2 — Dependencies

- **NONE new.** Guards operate on `PdfTextItem.str` already extracted by the M1 loader (`packages/core/src/domain/loaders/pdf-layout.ts:17`). No pandas/lxml/camelot (those are the *rejected* heavyweight path). Parsimony ladder rung 4: reuse installed capability. The marker regex is stdlib RegExp; median is a `sort()[mid]` (same pattern already in `groupIntoRows`, `pdf-tables.ts:36`).

### Coverage Corner 3 — Tools

- **`packages/core/eval/pdf-ceiling-probe.ts`** — the existing ceiling probe becomes the **guardrail metric**. Its `table_false_positives` proxy (`pdf-ceiling-probe.ts:84-92`) is the before/after signal. Honest limit (from the audit): the proxy under-counts T1 (bullet `•` reads as populated) — so *additionally* assert the specific FP samples vanish from `table_samples`, not just that the aggregate FP% dropped.
- **Corpus manifest:** `packages/core/eval/fixtures/pdf-corpus/hard-manifest.json` (7 real hard PDFs — 6 in-repo references + IRS 1040 public).
- **Baseline JSON:** `packages/core/eval/baselines/pdf-ceiling-probe.json` (regenerate as the new baseline once guards land).

### Coverage Corner 4 — Techniques

- **Content-aware column classification:** strip marker/whitespace columns before counting (Guard A) — the refinement of a shape-only check for a substrate that has no HTML parse to discard glyphs.
- **Median cell-length prose rejection** (Guard B): the pdfplumber-philosophy signal (short word-runs make columns; a long text block does not) ported to positioned-item runs.
- **Value-diversity information check** (Guard C): "a constant column carries no data" table-mining heuristic as defense-in-depth.
- **Reject-to-text, never drop** (ADR-2): the llama-index `unstructured_element.py:127` non-destructive fallback.

---

## Prior art — what actually exists locally (honest)

| Reference (verified path) | What it actually is | Usable signal |
|---|---|---|
| `.claude/knowledge-base/references/llama-index/llama-index-core/llama_index/core/node_parser/relational/unstructured_element.py:138-143` | Real `filter_table`: keeps a Table only if DataFrame not empty AND `columns > 1`; **non-tables kept as Text** (line 127). | The ≥2-column consensus + reject-to-text pattern (ADR-2). Coarse (shape only) — does not classify column *content*. |
| `.claude/knowledge-base/references/r2r/py/core/providers/ingestion/unstructured/base.py` | **Service wrapper** — sends a `PartitionRequest` to the unstructured API (line 362) with `pdf_infer_table_structure` (line 62). No detection logic in-repo. | Confirms mature stacks *delegate* table detection to a service; no algorithm to copy. |
| `.claude/knowledge-base/references/llama-index/llama-index-integrations/readers/llama-index-readers-pdf-table/llama_index/readers/pdf_table/base.py:47-50` | **Camelot wrapper** — `import camelot; camelot.read_pdf(...)`. Detection internals live in camelot (not vendored here). | Confirms camelot is the industry text/lattice detector; internals not inspectable locally — cited as domain knowledge only. |
| `packages/core/src/domain/loaders/office-table.ts:61 isEmittableTable` | **Our own** shape guard: `width >= 2 && rows.length >= 2`. | Local precedent for a boolean table-shape guard; guards A–C extend this idea with content. |

**Domain-knowledge claims** (NOT local-file-cited; established extractor behavior): pdfplumber `text` strategy knobs (`text_tolerance`, `min_words_vertical`, `min_words_horizontal`, intersection tolerance); camelot `stream` (whitespace-gap column detection) vs `lattice` (ruling lines); unstructured `Table` vs `NarrativeText` content-based partitioning. These frame the *why* of the guards; the *numbers* are ours (§3).

---

## 10-line summary

1. The tier-1 geometry heuristic (`reconstructTables`) is content-blind: it makes tables from any ≥3-row aligned run, so bullet lists and multi-column prose become fake tables.
2. Three FP classes, all confirmed in `pdf-ceiling-probe.json`: T1 marker/bullet column (lyft/uber `["•"," ","text"]`), T2 prose column (billionaires `["","long prose"]`), T3 2-column prose (mathpaper both cells long).
3. Guard A: strip marker/whitespace columns (regex `•·▪◦‣*-` + ordinals), re-count real columns, reject if <2 remain — kills T1.
4. Guard B: reject a run where every surviving column's MEDIAN cell length ≥ 40 chars (prose, not data) — the only killer of T3, also kills T2.
5. Guard C: require ≥1 surviving column with ≥2 distinct values (a data column varies) — backstops T1.
6. Thresholds labeled honestly: ≥2 columns = consensus; MARKER_COL_RATIO 0.8, LONG_TEXT_MEDIAN_CHARS 40 = heuristics-we-chose (informed by, not copied from, pdfplumber).
7. Recall protection (BLOCKER if violated): genuine 10-K + irs_1040 tables must survive; use MEDIAN not max; require ALL columns long before rejecting (mixed label+numeric tables preserved).
8. ADR-1: fix in the cheap heuristic, do NOT escalate to docling — the evidence shows over-detection, not garbling; docling stays opt-in for OCR/borderless only.
9. ADR-2: reject-to-text (never drop items, per llama-index) + strip-and-recount markers (never blanket-reject runs with a bullet column) to protect numbered-list tables.
10. Zero new dependencies; the existing `pdf-ceiling-probe.ts` is the guardrail — assert FP% down AND genuine-table count unchanged on the 7-PDF corpus.
